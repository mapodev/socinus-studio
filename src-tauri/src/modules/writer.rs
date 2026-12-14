//! Writes a module file: readers push verses and entries into a [`Writer`] (the [`Sink`]), which
//! stores them in batches inside one transaction, then maps versification, builds the book table
//! and the full-text index, and marks the file complete.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};

use super::canon::{self, RefEdition};
use super::markup::VerseOut;
use super::rich::{self, Block};
use super::schema;
use super::{ModuleError, ModuleKind, ModuleStats, Result};
use crate::commands::search::{fold_for_index, Fold};

/// Metadata of a module, filled by the reader's probe.
#[derive(Debug, Clone, Default)]
pub struct Meta {
    pub kind: Option<ModuleKind>,
    pub format: String,
    pub title: String,
    pub short: String,
    pub lang: String,
    pub license: String,
    pub description: String,
    pub author: String,
    /// The source declares LXX/Russian psalter numbering.
    pub lxx_hint: bool,
}

pub struct CommentaryEntry {
    pub book: i64,
    pub chapter_from: i64,
    pub verse_from: i64,
    pub chapter_to: i64,
    pub verse_to: i64,
    pub marker: Option<String>,
    pub body: Vec<Block>,
}

pub struct DictEntry {
    pub topic: String,
    pub lemma: Option<String>,
    pub translit: Option<String>,
    pub body: Vec<Block>,
}

pub struct XrefEntry {
    pub from: i64,
    pub from_to: i64,
    pub target_from: i64,
    pub target_to: i64,
    pub votes: i64,
}

pub struct DevotionEntry {
    pub day: i64,
    pub title: String,
    pub body: Vec<Block>,
}

pub struct SectionEntry {
    pub level: i64,
    pub title: String,
    pub anchor: Option<String>,
    pub page: Option<i64>,
    pub body: Vec<Block>,
}

/// Receiver of a reader's output.
pub trait Sink {
    fn verse(&mut self, book: i64, chapter: i64, verse: i64, out: VerseOut) -> Result<()>;
    fn book_name(&mut self, book: i64, name: &str, abbr: &str);
    fn commentary(&mut self, e: CommentaryEntry) -> Result<()>;
    fn dict(&mut self, e: DictEntry) -> Result<()>;
    fn xref(&mut self, e: XrefEntry) -> Result<()>;
    fn devotion(&mut self, e: DevotionEntry) -> Result<()>;
    /// Returns the section id (TOC entries point to it).
    fn section(&mut self, e: SectionEntry) -> Result<i64>;
    /// TOC entry pointing into a section (`anchor`: element id inside it).
    fn toc(&mut self, level: i64, title: &str, section_id: i64, anchor: Option<&str>);
    fn skip(&mut self, n: i64);
    fn truncated(&mut self);
    /// Reports progress of the reader (`done` of `total` units, e.g. bytes or rows).
    fn progress(&mut self, done: u64, total: u64);
    /// The title the text itself opens with (a flat document's first line), for books whose
    /// file names none.
    fn title_hint(&mut self, _title: &str) {}
}

/// Most entries (verses, topics …) per module.
pub const MAX_ENTRIES: i64 = 2_000_000;
const BATCH: usize = 2000;

pub struct Writer {
    conn: Connection,
    path: PathBuf,
    kind: ModuleKind,
    code: String,
    pub stats: ModuleStats,
    pending: usize,
    book_names: BTreeMap<i64, (String, String)>,
    note_ordinal: HashMap<(i64, i64, i64), i64>,
    section_ordinal: i64,
    toc_ordinal: i64,
    verse_testaments: [bool; 2],
    progress: Box<dyn FnMut(u64, u64) + Send>,
    /// See [`Sink::title_hint`].
    pub title_hint: Option<String>,
}

fn fold(text: &str) -> String {
    fold_for_index(text, Fold::Module)
}

/// Folded text for the module FTS indexes (shared with the queries).
pub fn fold_query(text: &str) -> String {
    fold(text)
}

impl Writer {
    /// Creates `path` (must not exist) with the schema of `kind`.
    pub fn create(path: &Path, kind: ModuleKind, code: &str, meta: &Meta, progress: Box<dyn FnMut(u64, u64) + Send>) -> Result<Writer> {
        if path.exists() {
            std::fs::remove_file(path)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32000;")?;
        conn.execute_batch(schema::META_DDL)?;
        if kind == ModuleKind::Bible {
            conn.execute_batch(schema::BIBLE_DDL)?;
            conn.execute_batch(&schema::bible_fts_ddl(code))?;
            conn.execute(
                "INSERT INTO version (id, code, lang, title, license_text, attribution) VALUES (1, ?1, ?2, ?3, ?4, ?5)",
                params![code, meta.lang, meta.title, meta.license, meta.author],
            )?;
        } else {
            conn.execute_batch(schema::ENTRY_DDL)?;
            conn.execute_batch(super::refindex::DDL)?;
        }
        let put = |k: &str, v: &str| conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![k, v]);
        put("kind", kind.as_str())?;
        put("code", code)?;
        put("format", &meta.format)?;
        put("title", &meta.title)?;
        put("short", &meta.short)?;
        put("lang", &meta.lang)?;
        put("license", &meta.license)?;
        put("description", &meta.description)?;
        put("author", &meta.author)?;
        put("complete", "0")?;
        conn.execute_batch("BEGIN")?;
        Ok(Writer {
            conn,
            path: path.to_path_buf(),
            kind,
            code: code.to_string(),
            stats: ModuleStats::default(),
            pending: 0,
            book_names: BTreeMap::new(),
            note_ordinal: HashMap::new(),
            section_ordinal: 0,
            toc_ordinal: 0,
            verse_testaments: [false, false],
            progress,
            title_hint: None,
        })
    }

    fn tick(&mut self) -> Result<()> {
        self.pending += 1;
        if self.pending >= BATCH {
            self.conn.execute_batch("COMMIT; BEGIN")?;
            self.pending = 0;
        }
        Ok(())
    }

    fn entry_limit(&self) -> Result<()> {
        if self.stats.verses + self.stats.entries >= MAX_ENTRIES {
            return Err(ModuleError::new("limit", format!("more than {MAX_ENTRIES} entries")));
        }
        Ok(())
    }

    fn expect(&self, kind: ModuleKind) -> Result<()> {
        if self.kind != kind {
            return Err(ModuleError::new("corrupt", format!("{} data in a {} module", kind.as_str(), self.kind.as_str())));
        }
        Ok(())
    }

    fn fts(&self, rowid: i64, text: &str) -> Result<()> {
        self.conn.execute("INSERT INTO fts_entry (rowid, text) VALUES (?1, ?2)", params![rowid, fold(text)])?;
        Ok(())
    }

    /// Completes the module: versification, books, index, statistics. Returns the statistics.
    pub fn finish(mut self, refs: &[RefEdition], lxx_hint: bool) -> Result<(PathBuf, ModuleStats)> {
        if self.kind == ModuleKind::Bible {
            self.finish_bible(refs, lxx_hint)?;
        } else if self.stats.entries == 0 {
            return Err(ModuleError::new("empty", "no entries"));
        }
        if self.kind == ModuleKind::Book {
            (self.progress)(90, 100);
            self.stats.refs = super::reflink::link_book(&self.conn, refs)?;
            self.stats.refs_linked = true;
        }
        if self.kind == ModuleKind::Dictionary {
            let (total, strong): (i64, i64) =
                self.conn.query_row("SELECT count(*), count(strong) FROM dict_entry", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
            self.stats.strong_keyed = total > 0 && strong * 2 >= total;
            if !self.stats.strong_keyed {
                self.conn.execute("UPDATE dict_entry SET testament = NULL, strong = NULL", [])?;
            }
        }
        if self.kind == ModuleKind::Book {
            // `stats.refs` = rows of the reverse index (as after a re-index).
            self.stats.refs = super::refindex::build(&self.conn)?;
            self.conn.execute_batch(schema::SECTION_INDEX_DDL)?;
        }
        self.conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('index_version', ?1)", [super::indexer::INDEX_VERSION.to_string()])?;
        self.conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('stats', ?1)", [serde_json::to_string(&self.stats).unwrap_or_default()])?;
        self.conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('format_version', ?1)", [schema::FORMAT_VERSION])?;
        self.conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('complete', '1')", [])?;
        self.conn.execute_batch("COMMIT")?;
        self.conn.execute_batch("ANALYZE; PRAGMA optimize;")?;
        let path = self.path.clone();
        let stats = self.stats.clone();
        drop(self.conn);
        Ok((path, stats))
    }

    fn finish_bible(&mut self, refs: &[RefEdition], lxx_hint: bool) -> Result<()> {
        if self.stats.verses == 0 {
            return Err(ModuleError::new("empty", "no verses"));
        }
        (self.progress)(90, 100);
        // Verse numbers per chapter.
        let mut verses: HashMap<(i64, i64), Vec<i64>> = HashMap::new();
        {
            let mut stmt = self.conn.prepare("SELECT local_book, local_chapter, local_verse FROM verse")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
            for row in rows {
                let (b, c, v) = row?;
                verses.entry((b, c)).or_default().push(v);
            }
        }
        let mapping = canon::map_versification(&verses, refs, lxx_hint);
        self.conn.execute_batch("CREATE TEMP TABLE cmap (local INTEGER PRIMARY KEY, canon INTEGER NOT NULL)")?;
        {
            let mut ins_map = self.conn.prepare("INSERT OR IGNORE INTO verse_map (version_id, local_book, local_chapter, local_verse, canon_id, relation) VALUES (1, ?1, ?2, ?3, ?4, ?5)")?;
            let mut ins_c = self.conn.prepare("INSERT OR REPLACE INTO cmap (local, canon) VALUES (?1, ?2)")?;
            for ((b, c, v), canons) in &mapping.rows {
                let rel = if canons.len() > 1 { "1:n" } else { "1:1" };
                for canon in canons {
                    ins_map.execute(params![b, c, v, canon, rel])?;
                }
                let local = canon::canon_id(*b, *c, *v);
                if let Some(first) = canons.iter().find(|c| *c % 1000 != 0).or(canons.first()) {
                    if *first != local {
                        ins_c.execute(params![local, first])?;
                    }
                }
            }
        }
        for table in ["verse", "red_letter", "token_strong"] {
            self.conn.execute(
                &format!("UPDATE {table} SET canon_id = (SELECT canon FROM cmap WHERE local = {table}.canon_id) WHERE canon_id IN (SELECT local FROM cmap)"),
                [],
            )?;
        }
        self.stats.mapped_pct = if mapping.total > 0 { (mapping.mapped * 100 + mapping.total / 2) / mapping.total } else { 0 };
        // Books.
        let mut books: Vec<(i64, i64)> = Vec::new();
        {
            let mut stmt = self.conn.prepare("SELECT local_book, max(local_chapter) FROM verse GROUP BY local_book ORDER BY local_book")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
            for row in rows {
                books.push(row?);
            }
        }
        let lang: String = self.conn.query_row("SELECT lang FROM version WHERE id = 1", [], |r| r.get(0))?;
        for (book, chapters) in &books {
            let Some(row) = canon::book_row(*book) else { continue };
            self.conn.execute(
                "INSERT INTO book (id, osis, name_de, name_en, abbr_de, abbr_en, testament, chapter_count) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![book, row.osis, row.name_de, row.name_en, row.abbr_de, row.abbr_en, row.testament, chapters],
            )?;
            if let Some((name, abbr)) = self.book_names.get(book) {
                if !name.is_empty() && !lang.is_empty() {
                    self.conn.execute(
                        "INSERT OR REPLACE INTO book_name (book_id, lang, name, abbr) VALUES (?1, ?2, ?3, ?4)",
                        params![book, lang, name, if abbr.is_empty() { name } else { abbr }],
                    )?;
                }
            }
        }
        self.stats.books = books.len() as i64;
        self.stats.chapters = verses.len() as i64;
        self.stats.testaments = [("OT", self.verse_testaments[0]), ("NT", self.verse_testaments[1])]
            .iter()
            .filter(|(_, on)| *on)
            .map(|(t, _)| t.to_string())
            .collect();
        (self.progress)(95, 100);
        rebuild_bible_fts(&self.conn, &self.code)?;
        Ok(())
    }
}

/// Rebuilds the FTS index of a Bible from its verses.
fn rebuild_bible_fts(conn: &Connection, code: &str) -> Result<()> {
    let table = format!("fts_bible_{}", code.to_ascii_lowercase());
    conn.execute(&format!("INSERT INTO {table}({table}) VALUES ('delete-all')"), [])?;
    let mut stmt = conn.prepare("SELECT rowid, text FROM verse")?;
    let mut ins = conn.prepare(&format!("INSERT INTO {table} (rowid, text, text_norm) VALUES (?1, ?2, ?3)"))?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (id, text) = row?;
        ins.execute(params![id, text, fold(&text)])?;
    }
    Ok(())
}

/// Rows written per transaction by [`rebuild_fts`]: readers of the module (rollback journal) wait
/// at most for one short commit instead of failing on a lock held for the whole rebuild.
pub const FTS_BATCH: usize = 2_000;

/// Meta key set while [`rebuild_fts`] runs: an index left half-filled (crash, quit) is rebuilt by
/// the next indexer run ([`fts_incomplete`]).
pub const FTS_REBUILDING: &str = "fts_rebuilding";

/// The full-text index was left incomplete by an interrupted [`rebuild_fts`].
pub fn fts_incomplete(conn: &Connection) -> bool {
    conn.query_row("SELECT 1 FROM meta WHERE key = ?1", [FTS_REBUILDING], |_| Ok(())).optional().ok().flatten().is_some()
}

/// Rebuilds the full-text index of any module file (re-index in the manager), in transactions of
/// [`FTS_BATCH`] rows, so readers are never locked out for the whole rebuild. Searches meanwhile
/// find what is indexed so far; the marker [`FTS_REBUILDING`] lasts until the last row is in.
pub fn rebuild_fts(conn: &Connection) -> Result<()> {
    let kind: String = conn.query_row("SELECT value FROM meta WHERE key = 'kind'", [], |r| r.get(0))?;
    // (table, source rows as `rowid, text`, the Bible's table also takes the folded text).
    let (table, sources, bible): (String, Vec<&str>, bool) = if kind == "bible" {
        let code: String = conn.query_row("SELECT code FROM version WHERE id = 1", [], |r| r.get(0))?;
        (format!("fts_bible_{}", code.to_ascii_lowercase()), vec!["SELECT rowid, text FROM verse"], true)
    } else {
        (
            "fts_entry".to_string(),
            vec![
                "SELECT id, plain FROM commentary",
                "SELECT id, topic || ' ' || plain FROM dict_entry",
                "SELECT id, title || ' ' || plain FROM devotion",
                "SELECT id, title || ' ' || plain FROM section",
            ],
            false,
        )
    };
    conn.execute_batch("BEGIN")?;
    conn.execute(&format!("INSERT INTO {table}({table}) VALUES ('delete-all')"), [])?;
    conn.execute("INSERT INTO meta (key, value) VALUES (?1, '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [FTS_REBUILDING])?;
    let insert = if bible {
        format!("INSERT INTO {table} (rowid, text, text_norm) VALUES (?1, ?2, ?3)")
    } else {
        format!("INSERT INTO {table} (rowid, text) VALUES (?1, ?2)")
    };
    let filled = (|| -> Result<()> {
        let mut ins = conn.prepare(&insert)?;
        for sql in sources {
            // Keyset pages in rowid order: no statement stays open across a commit.
            let key = if bible { "rowid" } else { "id" };
            let mut page = conn.prepare(&format!("{sql} WHERE {key} > ?1 ORDER BY {key} LIMIT ?2"))?;
            let mut last = i64::MIN;
            loop {
                let rows: Vec<(i64, String)> = page
                    .query_map(params![last, FTS_BATCH as i64], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default())))?
                    .collect::<std::result::Result<_, _>>()?;
                for (id, text) in &rows {
                    if bible {
                        ins.execute(params![id, text, fold(text)])?;
                    } else {
                        ins.execute(params![id, fold(text)])?;
                    }
                }
                match rows.last() {
                    Some((id, _)) if rows.len() == FTS_BATCH => {
                        last = *id;
                        conn.execute_batch("COMMIT; BEGIN")?;
                    }
                    _ => break,
                }
            }
        }
        Ok(())
    })();
    if let Err(e) = filled {
        // The marker stays (committed with the first batch): the next indexer run starts over.
        let _ = conn.execute_batch("ROLLBACK");
        return Err(e);
    }
    conn.execute("DELETE FROM meta WHERE key = ?1", [FTS_REBUILDING])?;
    conn.execute_batch("COMMIT; INSERT INTO meta (key, value) VALUES ('reindexed', datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value;")?;
    Ok(())
}

impl Writer {
    /// Replaces a label of the module (`title`, `lang`) after reading.
    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![key, value])?;
        Ok(())
    }

    /// Language of a book read so far, guessed from its text ("de", "en", "pl", "la"; empty when
    /// unsure): for books whose file declares none (Word, PDF, plain text).
    pub fn guess_lang(&self) -> String {
        let sample: String = {
            let Ok(mut stmt) = self.conn.prepare("SELECT plain FROM section ORDER BY ordinal LIMIT 12") else { return String::new() };
            let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else { return String::new() };
            rows.flatten().collect::<Vec<_>>().join("\n")
        };
        match super::reflink::doc_lang("", &sample) {
            crate::audit::DocLang::De => "de",
            crate::audit::DocLang::En => "en",
            crate::audit::DocLang::Pl => "pl",
            crate::audit::DocLang::La => "la",
            crate::audit::DocLang::Auto => "",
        }
        .to_string()
    }
}

impl Sink for Writer {
    fn verse(&mut self, book: i64, chapter: i64, verse: i64, out: VerseOut) -> Result<()> {
        self.expect(ModuleKind::Bible)?;
        self.entry_limit()?;
        if !(1..=86).contains(&book) || !(1..=200).contains(&chapter) || !(1..=200).contains(&verse) {
            self.stats.skipped += 1;
            return Ok(());
        }
        if out.text.is_empty() && out.headings.is_empty() {
            self.stats.skipped += 1;
            return Ok(());
        }
        let local = canon::canon_id(book, chapter, verse);
        let p = params![1, book, chapter, verse, local, out.text, out.tokens_json];
        let inserted = self.conn.execute(
            "INSERT OR IGNORE INTO verse (version_id, local_book, local_chapter, local_verse, canon_id, text, tokens_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            p,
        )?;
        if inserted == 0 {
            // Duplicate verse number: append to the existing verse (some modules split verses).
            self.stats.skipped += 1;
            return Ok(());
        }
        self.stats.verses += 1;
        self.verse_testaments[usize::from(canon::testament_of(book) == "NT")] = true;
        if out.truncated {
            self.stats.truncated += 1;
        }
        for (ordinal, (s, e)) in out.italics.iter().map(|r| ('i', r)).chain(out.emphs.iter().map(|r| ('e', r))).enumerate() {
            let (kind, (start, end)) = (s, e);
            self.conn.execute(
                "INSERT INTO verse_style (version_id, local_book, local_chapter, local_verse, ordinal, kind, char_start, char_end, label) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
                params![book, chapter, verse, ordinal as i64 + 1, kind.to_string(), *start as i64, *end as i64],
            )?;
        }
        for (s, e) in &out.reds {
            self.conn.execute("INSERT INTO red_letter (version_id, canon_id, char_start, char_end) VALUES (1, ?1, ?2, ?3)", params![local, *s as i64, *e as i64])?;
            self.stats.has_red_letters = true;
        }
        for (i, (at, text)) in out.notes.iter().enumerate() {
            let ord = self.note_ordinal.entry((book, chapter, verse)).or_insert(0);
            *ord += 1;
            let _ = i;
            self.conn.execute(
                "INSERT INTO verse_note (version_id, local_book, local_chapter, local_verse, ordinal, char_offset, kind, text, refs_json, spans_json) VALUES (1, ?1, ?2, ?3, ?4, ?5, 'text', ?6, NULL, NULL)",
                params![book, chapter, verse, *ord, *at as i64, text],
            )?;
            self.stats.has_notes = true;
        }
        for (i, (at, text)) in out.headings.iter().enumerate() {
            self.conn.execute(
                "INSERT INTO verse_heading (version_id, local_book, local_chapter, local_verse, ordinal, kind, char_offset, text, refs_json) VALUES (1, ?1, ?2, ?3, ?4, 's1', ?5, ?6, NULL)",
                params![book, chapter, verse, i as i64 + 1, *at as i64, text],
            )?;
            self.stats.has_headings = true;
        }
        for at in &out.paras {
            self.conn.execute(
                "INSERT INTO verse_layout (version_id, local_book, local_chapter, local_verse, char_offset, style, starts, stanza_before) VALUES (1, ?1, ?2, ?3, ?4, 'p', 1, 0)",
                params![book, chapter, verse, *at as i64],
            )?;
        }
        for (token, t, n) in &out.strongs {
            self.conn.execute(
                "INSERT INTO token_strong (version_id, canon_id, token_index, testament, strong) VALUES (1, ?1, ?2, ?3, ?4)",
                params![local, *token as i64, t, n],
            )?;
            self.stats.has_strongs = true;
        }
        self.tick()
    }

    fn book_name(&mut self, book: i64, name: &str, abbr: &str) {
        let name = super::clean_label(name, 80);
        if !name.is_empty() {
            self.book_names.insert(book, (name, super::clean_label(abbr, 16)));
        }
    }

    fn commentary(&mut self, e: CommentaryEntry) -> Result<()> {
        self.expect(ModuleKind::Commentary)?;
        self.entry_limit()?;
        if !(1..=86).contains(&e.book) {
            self.stats.skipped += 1;
            return Ok(());
        }
        let plain = rich::plain(&e.body);
        if plain.trim().is_empty() {
            self.stats.skipped += 1;
            return Ok(());
        }
        let cf = e.chapter_from.max(0);
        let ct = e.chapter_to.max(cf);
        let canon_from = canon::canon_id(e.book, cf, e.verse_from.max(0));
        // MyBible leaves chapter_number_to/verse_number_to at 0 for a single-verse note (ct == cf).
        let canon_to = if e.verse_to <= 0 || (ct == cf && e.verse_to < e.verse_from) {
            if e.verse_from > 0 && ct == cf {
                canon::canon_id(e.book, cf, e.verse_from)
            } else {
                canon::canon_id(e.book, ct, 999)
            }
        } else {
            canon::canon_id(e.book, ct, e.verse_to)
        };
        let (canon_from, canon_to) = if cf == 0 { (canon::canon_id(e.book, 0, 0), canon::canon_id(e.book, 999, 999)) } else { (canon_from, canon_to) };
        self.conn.execute(
            "INSERT INTO commentary (book, chapter_from, verse_from, chapter_to, verse_to, canon_from, canon_to, marker, body, plain) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![e.book, cf, e.verse_from, ct, e.verse_to, canon_from, canon_to, e.marker, rich::to_json(&e.body), plain],
        )?;
        let id = self.conn.last_insert_rowid();
        self.fts(id, &plain)?;
        self.stats.entries += 1;
        self.tick()
    }

    fn dict(&mut self, e: DictEntry) -> Result<()> {
        self.expect(ModuleKind::Dictionary)?;
        self.entry_limit()?;
        let topic = super::clean_label(&e.topic, 300);
        let plain = rich::plain(&e.body);
        if topic.is_empty() || plain.trim().is_empty() {
            self.stats.skipped += 1;
            return Ok(());
        }
        let strong = strong_topic(&topic);
        self.conn.execute(
            "INSERT INTO dict_entry (topic, topic_fold, testament, strong, lemma, translit, body, plain) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                topic,
                fold(&topic),
                strong.as_ref().map(|s| s.0.clone()),
                strong.as_ref().map(|s| s.1),
                e.lemma,
                e.translit,
                rich::to_json(&e.body),
                plain
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        self.fts(id, &format!("{topic} {plain}"))?;
        self.stats.entries += 1;
        self.tick()
    }

    fn xref(&mut self, e: XrefEntry) -> Result<()> {
        self.expect(ModuleKind::Crossrefs)?;
        self.entry_limit()?;
        if e.from <= 0 || e.target_from <= 0 {
            self.stats.skipped += 1;
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO xref (canon_from, canon_to, target_from, target_to, votes) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![e.from, e.from_to.max(e.from), e.target_from, e.target_to.max(e.target_from), e.votes],
        )?;
        self.stats.entries += 1;
        self.tick()
    }

    fn devotion(&mut self, e: DevotionEntry) -> Result<()> {
        self.expect(ModuleKind::Devotions)?;
        self.entry_limit()?;
        let plain = rich::plain(&e.body);
        if plain.trim().is_empty() || e.day < 1 {
            self.stats.skipped += 1;
            return Ok(());
        }
        let title = super::clean_label(&e.title, 300);
        self.conn.execute(
            "INSERT INTO devotion (day, title, body, plain) VALUES (?1, ?2, ?3, ?4)",
            params![e.day, title, rich::to_json(&e.body), plain],
        )?;
        let id = self.conn.last_insert_rowid();
        self.fts(id, &format!("{title} {plain}"))?;
        self.stats.entries += 1;
        self.tick()
    }

    fn section(&mut self, e: SectionEntry) -> Result<i64> {
        self.expect(ModuleKind::Book)?;
        self.entry_limit()?;
        self.section_ordinal += 1;
        // Note markers apart from their word, so the word is found ("Einleitung¹").
        let plain = rich::plain_for_index(&e.body);
        let title = super::clean_label(&e.title, 300);
        self.conn.execute(
            "INSERT INTO section (parent, ordinal, level, title, anchor, page, body, plain) VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![self.section_ordinal, e.level, title, e.anchor, e.page, rich::to_json(&e.body), plain],
        )?;
        let id = self.conn.last_insert_rowid();
        self.fts(id, &format!("{title} {plain}"))?;
        self.stats.entries += 1;
        if e.page.is_some() {
            self.stats.pages += 1;
        }
        self.tick()?;
        Ok(id)
    }

    fn toc(&mut self, level: i64, title: &str, section_id: i64, anchor: Option<&str>) {
        let title = super::clean_label(title, 300);
        if title.is_empty() {
            return;
        }
        self.toc_ordinal += 1;
        let _ = self.conn.execute(
            "INSERT INTO toc (ordinal, level, title, section_id, anchor) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![self.toc_ordinal, level.clamp(1, 6), title, section_id, anchor.filter(|a| !a.is_empty() && a.len() <= 200)],
        );
    }

    fn skip(&mut self, n: i64) {
        self.stats.skipped += n;
    }

    fn truncated(&mut self) {
        self.stats.truncated += 1;
    }

    fn progress(&mut self, done: u64, total: u64) {
        if total > 0 {
            (self.progress)(done.min(total) * 88 / total, 100);
        }
    }

    fn title_hint(&mut self, title: &str) {
        if self.title_hint.is_none() {
            self.title_hint = Some(title.to_string());
        }
    }
}

/// `H1234`/`G3056` (also `H01234`, `G3056a`) as dictionary topic → testament and number.
pub fn strong_topic(topic: &str) -> Option<(String, i64)> {
    let t = topic.trim();
    let mut chars = t.chars();
    let first = chars.next()?;
    let testament = match first {
        'H' | 'h' => "OT",
        'G' | 'g' => "NT",
        _ => return None,
    };
    let rest: String = chars.collect();
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    let tail = &rest[digits.len()..];
    if digits.is_empty() || tail.chars().count() > 1 || tail.chars().any(|c| !c.is_ascii_alphabetic()) {
        return None;
    }
    let n: i64 = digits.parse().ok()?;
    (1..=9999).contains(&n).then(|| (testament.to_string(), n))
}
