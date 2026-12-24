//! Builds the data document of a template: fetches texts by reference from the content
//! packages, passes them through the export guard and assembles the JSON the template reads.
//!
//! The UI never sends protected text. It sends canon ID ranges with version codes, work/block IDs
//! and the user's own notes; Rust reads the texts itself and sets only what the guard grants.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

use super::labels::{self, Lang};
use super::{translit, Mode, PdfOptions, Template};
use crate::commands::bible::{locate_version, version_id};
use crate::commands::wordstudy::text::WordText;
use crate::commands::wordstudy::{morph, morph_labels};
use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{self, ExportKind, ExportRequest, ExportSource, PendingExport, ReadKind};
use crate::user::Anchor;

pub mod book;
mod reader;
pub use reader::{Placement, ReaderOptions};

// ------------------------------------------------------------------ limits

/// Passages per document.
const MAX_PASSAGES: usize = 40;
/// Versions side by side (comparison table: 2–6).
const MAX_VERSIONS: usize = 6;
/// Verse rows (all versions together) per document; more is cut with a notice.
const MAX_VERSE_ROWS: usize = 600;
/// Verses on an interlinear sheet.
const MAX_INTERLINEAR_VERSES: usize = 60;
/// Verses in the concordance excerpt of a word study.
const MAX_CONCORDANCE: usize = 50;
/// Works and sections per work in the word study's work index (references only).
const WORD_STUDY_WORKS: usize = 10;
const WORD_STUDY_SECTIONS: usize = 3;
/// D3: excerpts from the works per word study and characters per excerpt.
const WORD_STUDY_EXCERPTS: usize = 3;
const WORD_STUDY_EXCERPT_CHARS: u32 = 300;
/// Automatic work quotes per passage.
const QUOTES_PER_PASSAGE: usize = 3;
/// Explicit work quotes per document.
const MAX_EXPLICIT_QUOTES: usize = 20;
/// Characters of one work quote.
const MAX_QUOTE_CHARS: usize = 600;
/// Characters of one user note / outline line / question.
const MAX_NOTE_CHARS: usize = 20_000;
/// Cross references per verse.
const XREFS_PER_VERSE: usize = 8;
/// Verses quoted under one reference of a sermon outline.
const SERMON_REF_VERSES: usize = 4;
/// Sections and questions per section of a Bible study.
const MAX_STUDY_SECTIONS: usize = 20;
const MAX_STUDY_QUESTIONS: usize = 60;
/// Blocks of a note document.
const MAX_DOC_BLOCKS: usize = 3000;

// ------------------------------------------------------------------ request

/// A Bible passage as canon ID range (`BBCCCVVV`, inclusive; whole chapter `…999`).
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PassageRef {
    pub from: i64,
    pub to: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassageNote {
    /// Index into `PdfData::passages`.
    pub passage: usize,
    pub text: String,
}

/// Reference to a passage of a work (never the text itself).
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkQuoteRef {
    pub work_id: i64,
    pub block_id: i64,
    /// Character range in the block; whole block (up to the quote limit) without.
    pub start: Option<u32>,
    pub end: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    pub text: String,
    #[serde(default)]
    pub level: u8,
    #[serde(default)]
    pub refs: Vec<PassageRef>,
    /// `point` (default), `passage`, `illustration` or `note` (sermon editor).
    #[serde(default)]
    pub kind: String,
    /// Number in the outline's own style ("1.2", "A."); absent = the template numbers it.
    #[serde(default)]
    pub number: Option<String>,
}

/// One question of a Bible study (own text, or a work passage by reference only).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudyQuestionRef {
    pub text: String,
    pub answer: String,
    pub anchor: Option<Anchor>,
    pub label: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudySectionRef {
    pub title: String,
    pub questions: Vec<StudyQuestionRef>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyQuoteRef {
    pub anchor: Anchor,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub note: String,
}

/// A Bible study for the handout template: leader version (notes and answers) or participant
/// version (answer lines).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudyData {
    pub leader: bool,
    pub intro: String,
    pub sections: Vec<StudySectionRef>,
    pub quotes: Vec<StudyQuoteRef>,
}

/// One block of a note document (template `document`); embedded passages only by anchor.
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DocBlock {
    /// `heading`, `paragraph`, `bullet`, `ordered`, `quote` or `embed`.
    pub kind: String,
    pub level: u8,
    pub text: String,
    pub anchor: Option<Anchor>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StrongRef {
    pub testament: String,
    pub number: i64,
}

impl StrongRef {
    fn is_ot(&self) -> bool {
        self.testament == "OT"
    }
}

fn yes() -> bool {
    true
}

/// Everything the UI may send for a document (each template uses a subset).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfData {
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub passages: Vec<PassageRef>,
    pub versions: Vec<String>,
    pub notes: Vec<PassageNote>,
    #[serde(default = "yes")]
    pub cross_refs: bool,
    #[serde(default = "yes")]
    pub work_quotes: bool,
    pub quotes: Vec<WorkQuoteRef>,
    pub strong: Option<StrongRef>,
    pub outline: Vec<OutlineItem>,
    pub questions: Vec<String>,
    pub note_lines: u32,
    pub study: Option<StudyData>,
    pub blocks: Vec<DocBlock>,
    /// Reader's edition (N12).
    pub reader: Option<ReaderOptions>,
    /// Own book of the book builder (F17). Never from the UI: the book commands read it from
    /// user.db (`commands::bookbuilder`), the PDF panel commands refuse the book template.
    #[serde(skip)]
    pub book: Option<book::BookData>,
}

// ------------------------------------------------------------------ canon IDs, names

fn split(id: i64) -> (i64, i64, i64) {
    (id / 1_000_000, (id / 1000) % 1000, id % 1000)
}

/// Book names in the document language: (full name, abbreviation).
struct Books {
    names: HashMap<i64, (String, String)>,
    testament: HashMap<i64, String>,
    lang: Lang,
}

impl Books {
    fn load(c: &Connection, lang: Lang) -> Result<Books> {
        let mut stmt = c.prepare(
            "SELECT b.id, b.testament, b.name_de, b.abbr_de, b.name_en, b.abbr_en,
                    (SELECT n.name FROM book_name n WHERE n.book_id = b.id AND n.lang = 'pl'),
                    (SELECT n.abbr FROM book_name n WHERE n.book_id = b.id AND n.lang = 'pl')
               FROM book b ORDER BY b.id",
        )?;
        let mut names = HashMap::new();
        let mut testament = HashMap::new();
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                [r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?],
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })?;
        for row in rows {
            let (id, t, [nd, ad, ne, ae], np, ap) = row?;
            let (ad, ae) = crate::modules::canon::display_abbr(id).map_or((ad, ae), |(d, e)| (d.to_string(), e.to_string()));
            let pair = match lang {
                Lang::De => (nd, ad),
                Lang::En => (ne, ae),
                Lang::Pl => (np.unwrap_or(ne), ap.unwrap_or(ae)),
            };
            names.insert(id, pair);
            testament.insert(id, t);
        }
        Ok(Books { names, testament, lang })
    }

    fn name(&self, book: i64, long: bool) -> String {
        self.names.get(&book).map(|(n, a)| if long { n.clone() } else { a.clone() }).unwrap_or_else(|| book.to_string())
    }

    /// "Johannes 3,16–21", "Joh 3", "Joh 3,16–4,2", "Joh 21,25 – Apg 1,3".
    fn label(&self, from: i64, to: i64, long: bool) -> String {
        let sep = self.lang.cv_sep();
        let (b1, c1, v1) = split(from);
        let (b2, c2, v2) = split(to.max(from));
        let whole = |v_from: i64, v_to: i64| v_from <= 1 && v_to >= 999;
        let name = self.name(b1, long);
        if b1 != b2 {
            return format!("{name} {c1}{sep}{v1} – {} {c2}{sep}{v2}", self.name(b2, long));
        }
        if c1 == c2 {
            if whole(v1, v2) {
                format!("{name} {c1}")
            } else if v1 == v2 {
                format!("{name} {c1}{sep}{v1}")
            } else {
                format!("{name} {c1}{sep}{v1}–{v2}")
            }
        } else if whole(v1, v2) {
            format!("{name} {c1}–{c2}")
        } else {
            format!("{name} {c1}{sep}{v1}–{c2}{sep}{v2}")
        }
    }
}

// ------------------------------------------------------------------ verses

#[derive(Debug, Clone)]
struct Verse {
    chapter: i64,
    verse: i64,
    canon_id: i64,
    text: String,
    tokens_json: String,
}

#[derive(Debug, Clone)]
struct VersionMeta {
    code: String,
    title: String,
    license: String,
    attribution: String,
    lang: String,
}

/// Code, title (in the document language `ui`, `content::titles`), licence and language of an edition.
fn version_meta(store: &ContentStore, code: &str, ui: Lang) -> Result<VersionMeta> {
    let mut meta = store.with(locate_version(code), |c| {
        Ok(c.query_row("SELECT code, title, license_text, attribution, lang FROM version WHERE code = ?1", [code], |r| {
            Ok(VersionMeta { code: r.get(0)?, title: r.get(1)?, license: r.get(2)?, attribution: r.get(3)?, lang: r.get(4)? })
        })
        .optional()?
        .ok_or_else(|| ContentError::Other(format!("Ausgabe {code} unbekannt")))?)
    })?;
    meta.title = crate::content::titles::edition_title(&meta.code, &meta.title, ui.code());
    Ok(meta)
}

fn fetch_range(store: &ContentStore, code: &str, from: i64, to: i64, limit: usize) -> Result<Vec<Verse>> {
    store.with(locate_version(code), |c| {
        let vid = version_id(c, code)?;
        let mut stmt = c.prepare_cached(
            "SELECT local_chapter, local_verse, canon_id, text, tokens_json FROM verse
              WHERE version_id = ?1 AND canon_id BETWEEN ?2 AND ?3
              ORDER BY local_book, local_chapter, local_verse LIMIT ?4",
        )?;
        let rows = stmt.query_map(params![vid, from, to, limit as i64], |r| {
            Ok(Verse { chapter: r.get(0)?, verse: r.get(1)?, canon_id: r.get(2)?, text: r.get(3)?, tokens_json: r.get(4)? })
        })?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })
}

/// One decoded token of `verse.tokens_json` (ADR 0004 of the app; port of `src/core/tokens.ts`).
/// `start`/`end` are UTF-16 offsets like in JavaScript.
struct Token {
    start: usize,
    end: usize,
    words: Vec<i64>,
}

fn decode_tokens(json: &str) -> Vec<Token> {
    let rows: Vec<Vec<i64>> = serde_json::from_str(json).unwrap_or_default();
    let mut out = Vec::with_capacity(rows.len());
    let (mut cursor, mut last) = (0usize, 0i64);
    for row in rows {
        if row.len() < 2 {
            return Vec::new();
        }
        let start = cursor + row[0].max(0) as usize;
        let end = start + row[1].unsigned_abs() as usize;
        let mut words = Vec::new();
        for &v in &row[2..] {
            if v == 0 {
                break;
            }
            last += if v > 0 { v - 1 } else { v };
            words.push(last);
        }
        out.push(Token { start, end, words });
        cursor = end;
    }
    out
}

/// Splits a verse into runs `[text, highlighted]` marking tokens aligned to `word_ids`.
fn highlight_runs(text: &str, tokens_json: &str, word_ids: &HashSet<i64>) -> Vec<Value> {
    let utf16: Vec<u16> = text.encode_utf16().collect();
    let slice = |a: usize, b: usize| String::from_utf16_lossy(&utf16[a.min(utf16.len())..b.min(utf16.len())]);
    let mut runs = Vec::new();
    let mut pos = 0usize;
    for t in decode_tokens(tokens_json) {
        if t.words.iter().any(|w| word_ids.contains(w)) && t.start >= pos && t.end <= utf16.len() {
            if t.start > pos {
                runs.push(json!([slice(pos, t.start), false]));
            }
            runs.push(json!([slice(t.start, t.end), true]));
            pos = t.end;
        }
    }
    if pos < utf16.len() || runs.is_empty() {
        runs.push(json!([slice(pos, utf16.len()), false]));
    }
    runs
}

// ------------------------------------------------------------------ export guard

/// Collects every text that will be set, asks the guard once and filters to the grant.
#[derive(Default)]
struct Gate {
    bible: BTreeMap<String, Vec<i64>>,
    works: BTreeMap<i64, Vec<(i64, Option<(u32, u32)>)>>,
    granted_bible: HashMap<String, HashSet<i64>>,
    /// Per work block every granted range (two quotes of one block keep both).
    granted_works: HashMap<(i64, i64), Vec<Option<(u32, u32)>>>,
    truncated: bool,
    /// Export units granted but not counted yet (counted when the file is written).
    pending: PendingExport,
}

impl Gate {
    fn bible(&mut self, code: &str, verses: &[Verse]) {
        self.bible.entry(code.to_string()).or_default().extend(verses.iter().map(|v| v.canon_id));
    }

    fn work(&mut self, work_id: i64, block_id: i64, range: (u32, u32)) {
        self.works.entry(work_id).or_default().push((block_id, Some(range)));
    }

    fn decide(&mut self, mode: Mode) -> Result<()> {
        let mut sources = Vec::new();
        for (code, ids) in &self.bible {
            let mut ids = ids.clone();
            ids.sort_unstable();
            ids.dedup();
            sources.push(ExportSource::Bible { version: code.clone(), canon_ids: ids });
        }
        for (work_id, blocks) in &self.works {
            sources.push(ExportSource::Work { work_id: *work_id, blocks: blocks.clone() });
        }
        if sources.is_empty() {
            return Ok(());
        }
        let granted = match mode {
            // On screen only: protected work text counts as reading (reading brake), not as export.
            // A preview is rendered again after every edit, so each excerpt is charged once per
            // `guard::PREVIEW_RECHARGE` however often the same document is typeset.
            Mode::Preview => {
                let keys = self.excerpt_keys();
                if !keys.is_empty() {
                    guard::check_read_seen(ReadKind::Excerpt, &keys)?;
                }
                sources
            }
            Mode::Export => {
                let (grant, pending) = guard::evaluate_export(&ExportRequest { kind: ExportKind::Pdf, sources })?;
                self.pending = pending;
                self.truncated |= grant.truncated;
                grant.sources
            }
        };
        for s in granted {
            match s {
                ExportSource::Bible { version, canon_ids } => self.granted_bible.entry(version).or_default().extend(canon_ids),
                ExportSource::Work { work_id, blocks } => {
                    for (block, range) in blocks {
                        self.granted_works.entry((work_id, block)).or_default().push(range);
                    }
                }
            }
        }
        Ok(())
    }

    /// One key per protected work excerpt (`<work>:<block>:<start>-<end>`) for the preview charge.
    fn excerpt_keys(&self) -> Vec<String> {
        self.works
            .iter()
            .flat_map(|(work_id, blocks)| {
                blocks.iter().map(move |(block_id, range)| match range {
                    Some((s, e)) => format!("{work_id}:{block_id}:{s}-{e}"),
                    None => format!("{work_id}:{block_id}:all"),
                })
            })
            .collect()
    }

    /// Keeps only granted verses; notes a cut.
    fn filter(&mut self, code: &str, verses: Vec<Verse>) -> Vec<Verse> {
        let allowed = self.granted_bible.get(code);
        let before = verses.len();
        let kept: Vec<Verse> = verses.into_iter().filter(|v| allowed.is_some_and(|a| a.contains(&v.canon_id))).collect();
        self.truncated |= kept.len() < before;
        kept
    }

    /// Granted character range of a work quote (`None`: not granted).
    fn work_range(&mut self, work_id: i64, block_id: i64, asked: (u32, u32)) -> Option<(u32, u32)> {
        // The granted range that overlaps the asked one most (a block may be quoted twice).
        let best = self.granted_works.get(&(work_id, block_id)).and_then(|ranges| {
            ranges
                .iter()
                .map(|r| match r {
                    Some((s, e)) => ((*s).max(asked.0), (*e).min(asked.1)),
                    None => asked,
                })
                .max_by_key(|(s, e)| e.saturating_sub(*s))
        });
        match best {
            Some((s, e)) => {
                self.truncated |= (s, e) != asked;
                (s < e).then_some((s, e))
            }
            None => {
                self.truncated = true;
                None
            }
        }
    }
}

// ------------------------------------------------------------------ work quotes

struct Quote {
    work_id: i64,
    block_id: i64,
    range: (u32, u32),
    /// The excerpt begins or ends inside a sentence of the block.
    cut_before: bool,
    cut_after: bool,
    text: String,
    work: String,
    author: Option<String>,
    year: Option<i64>,
    section: Option<String>,
}

fn char_slice(text: &str, start: usize, end: usize) -> String {
    text.chars().skip(start).take(end.saturating_sub(start)).collect()
}

/// Sentence around `[start, end)` within at most `MAX_QUOTE_CHARS` characters.
pub(crate) fn sentence_range(chars: &[char], start: usize, end: usize) -> (usize, usize) {
    let n = chars.len();
    let is_stop = |i: usize| matches!(chars[i], '.' | '?' | '!' | ';') && chars.get(i + 1).is_none_or(|c| c.is_whitespace());
    let window = MAX_QUOTE_CHARS / 2;
    let mut s = start.min(n);
    let floor = start.saturating_sub(window);
    while s > floor && !(s >= 2 && is_stop(s - 2) && chars[s - 1].is_whitespace()) {
        s -= 1;
    }
    let mut e = end.min(n);
    let ceil = (end + window).min(n);
    while e < ceil && !is_stop(e) {
        e += 1;
    }
    if e < n {
        e += 1;
    }
    (s, e.min(s + MAX_QUOTE_CHARS))
}

fn load_quote(c: &Connection, work_id: i64, block_id: i64, range: Option<(u32, u32)>, around: bool) -> Result<Option<Quote>> {
    let row = c
        .query_row(
            "SELECT b.type, json_extract(b.json, '$.text'), s.title, w.title, w.author, w.year_orig
               FROM block b JOIN section s ON s.id = b.section_id JOIN work w ON w.id = s.work_id
              WHERE b.id = ?1 AND s.work_id = ?2",
            params![block_id, work_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                ))
            },
        )
        .optional()?;
    let Some((kind, Some(text), section, work, author, year)) = row else { return Ok(None) };
    if matches!(kind.as_str(), "h" | "hr" | "image" | "table") {
        return Ok(None);
    }
    let chars: Vec<char> = text.chars().collect();
    let (s, e) = match range {
        Some((s, e)) if around => sentence_range(&chars, s as usize, e as usize),
        Some((s, e)) => ((s as usize).min(chars.len()), (e as usize).min(chars.len()).min(s as usize + MAX_QUOTE_CHARS)),
        None => (0, chars.len().min(MAX_QUOTE_CHARS)),
    };
    if s >= e {
        return Ok(None);
    }
    let ends_sentence = chars[..e].iter().rev().find(|c| !c.is_whitespace()).is_some_and(|c| matches!(c, '.' | '?' | '!' | ';' | ':' | '“' | '"' | '»' | ')'));
    Ok(Some(Quote {
        work_id,
        block_id,
        range: (s as u32, e as u32),
        // An explicit range may start anywhere; a sentence window starts at a sentence.
        cut_before: !around && s > 0,
        cut_after: e < chars.len() && !ends_sentence,
        text: chars[s..e].iter().collect::<String>(),
        work,
        author,
        year,
        section,
    }))
}

/// Citations of a verse range in works. The unary `+` on `r.host_kind` keeps SQLite from driving
/// the join through `ref_host_idx` (every block citation, tens of thousands of rows, each followed
/// by a `canon_id` range search): without `sqlite_stat1` it rates that equality as more selective
/// than the `ref_verse` key range, which made a whole book take seconds instead of a millisecond.
const PASSAGE_QUOTES_SQL: &str = "SELECT r.work_id, r.host_id, r.char_start, r.char_end
       FROM ref_verse rv JOIN ref r ON r.id = rv.ref_id JOIN work w ON w.id = r.work_id
      WHERE rv.canon_id BETWEEN ?1 AND ?2 AND rv.lang = ?3 AND rv.source = 'work'
        AND +r.host_kind = 'block' AND w.status = 'fertig'
      ORDER BY rv.exact DESC, r.confidence DESC, r.id LIMIT 80";

/// Works citing a passage (index `ref_verse`), best matches first, one quote per work.
fn quotes_for_passage(store: &ContentStore, p: PassageRef, lang: Lang) -> Result<Vec<Quote>> {
    let ref_lang = if lang == Lang::De { "de" } else { "en" };
    store.with(Db::Library, |c| {
        let mut stmt = c.prepare_cached(PASSAGE_QUOTES_SQL)?;
        let hits = stmt
            .query_map(params![p.from, p.to, ref_lang], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for (work_id, block_id, cs, ce) in hits {
            if out.len() >= QUOTES_PER_PASSAGE {
                break;
            }
            if seen.contains(&work_id) {
                continue;
            }
            if let Some(q) = load_quote(c, work_id, block_id, Some((cs.max(0) as u32, ce.max(0) as u32)), true)? {
                // Quotes that are hardly more than the reference itself say nothing.
                if q.text.chars().count() >= 60 {
                    seen.insert(work_id);
                    out.push(q);
                }
            }
        }
        Ok(out)
    })
}

/// A quote as set in the document, limited to the granted range `[s, e)` of the block; cut
/// edges are marked with an ellipsis.
fn quote_json(q: &Quote, (s, e): (u32, u32)) -> Value {
    let mut text = char_slice(&q.text, (s - q.range.0) as usize, (e - q.range.0) as usize).trim().to_string();
    let starts_lower = text.chars().next().is_some_and(char::is_lowercase);
    if (s > 0 && (q.cut_before || starts_lower)) || s > q.range.0 {
        text = format!("… {text}");
    }
    if q.cut_after || e < q.range.1 {
        text.push_str(" …");
    }
    let mut source = q.work.clone();
    if let Some(a) = &q.author {
        source = format!("{a}, {source}");
    }
    if let Some(y) = q.year {
        source = format!("{source} ({y})");
    }
    json!({ "text": text, "source": source, "section": q.section })
}

// ------------------------------------------------------------------ builder

struct Ctx<'a> {
    store: &'a ContentStore,
    lang: Lang,
    books: Books,
    gate: Gate,
    limited: bool,
    versions_used: Vec<String>,
    works_used: bool,
    extra_sources: Vec<&'static str>,
}

impl Ctx<'_> {
    fn use_version(&mut self, code: &str) {
        if !self.versions_used.iter().any(|v| v == code) {
            self.versions_used.push(code.to_string());
        }
    }

    fn verse_label(&self, v: &Verse) -> String {
        format!("{}{}{}", v.chapter, self.lang.cv_sep(), v.verse)
    }

    fn sources(&self) -> Result<Value> {
        let mut out = Vec::new();
        for code in &self.versions_used {
            let m = version_meta(self.store, code, self.lang)?;
            out.push(json!({ "title": format!("{} ({})", m.title, m.code), "text": format!("{} {}", m.attribution, m.license) }));
        }
        Ok(json!({ "versions": out, "extra": self.extra_sources, "works": self.works_used }))
    }
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect::<String>() + "…"
    }
}

fn versions_of(data: &PdfData, lang: Lang, min: usize) -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    for code in &data.versions {
        if !v.contains(code) && v.len() < MAX_VERSIONS {
            v.push(code.clone());
        }
    }
    if v.len() < min {
        for code in [lang.default_version(), "KJV", "LUT1912", "BSB"] {
            if v.len() < min && !v.iter().any(|c| c == code) {
                v.push(code.to_string());
            }
        }
    }
    v
}

fn check_passages(data: &PdfData) -> Result<()> {
    if data.passages.len() > MAX_PASSAGES {
        return Err(ContentError::Other(format!("höchstens {MAX_PASSAGES} Stellen je Dokument")));
    }
    if data.passages.iter().any(|p| p.from <= 0 || p.to < p.from) {
        return Err(ContentError::Other("ungültige Stelle".into()));
    }
    Ok(())
}

/// Verses of several (passage, version) pairs within the document-wide row limit.
fn fetch_limited(cx: &mut Ctx, items: &[(PassageRef, String)], budget: &mut usize) -> Result<Vec<Vec<Verse>>> {
    let mut out = Vec::with_capacity(items.len());
    for (p, code) in items {
        let rows = if *budget == 0 { Vec::new() } else { fetch_range(cx.store, code, p.from, p.to, *budget + 1)? };
        let mut rows = rows;
        if rows.len() > *budget {
            rows.truncate(*budget);
            cx.limited = true;
        }
        *budget -= rows.len();
        cx.gate.bible(code, &rows);
        cx.use_version(code);
        out.push(rows);
    }
    Ok(out)
}

/// Builds the complete data document for `template`.
pub fn build(store: &ContentStore, template: Template, data: &PdfData, options: &PdfOptions, mode: Mode) -> Result<Value> {
    let (doc, pending) = build_pending(store, template, data, options, mode)?;
    pending.commit()?;
    Ok(doc)
}

/// [`build`] without counting the export: the caller typesets the document and commits the
/// returned charge right before writing the file, so a failed typesetting costs no budget.
pub fn build_pending(
    store: &ContentStore,
    template: Template,
    data: &PdfData,
    options: &PdfOptions,
    mode: Mode,
) -> Result<(Value, PendingExport)> {
    check_passages(data)?;
    let lang = options.lang;
    let books = store.with(Db::Bible, |c| Books::load(c, lang))?;
    let mut cx = Ctx {
        store,
        lang,
        books,
        gate: Gate::default(),
        limited: false,
        versions_used: Vec::new(),
        works_used: false,
        extra_sources: Vec::new(),
    };
    let body = match template {
        Template::StudyFolder => study_folder(&mut cx, data, mode)?,
        Template::Comparison => comparison(&mut cx, data, mode)?,
        Template::Interlinear => interlinear(&mut cx, data, mode)?,
        Template::WordStudy => word_study(&mut cx, data, mode)?,
        Template::Handout => handout(&mut cx, data, mode, false)?,
        Template::Sermon => handout(&mut cx, data, mode, true)?,
        Template::Document => document(&mut cx, data, mode)?,
        Template::ReaderEdition => reader::reader_edition(&mut cx, data, mode)?,
        Template::Book => book::book(&mut cx, data, mode)?,
    };
    let labels = labels::labels(lang);
    let kind = labels[template.label_key()].as_str().unwrap_or_default().to_string();
    let default_title = match (&data.title, body.get("defaultTitle").and_then(Value::as_str)) {
        (Some(t), _) if !t.trim().is_empty() => clip(t.trim(), 200),
        (_, Some(t)) => t.to_string(),
        // Without a title the passages name the document ("Johannes 3,16–21; Römer 3,21–28").
        _ if !data.passages.is_empty() => {
            let mut t = data.passages.iter().take(3).map(|p| passage_heading(&cx, *p)).collect::<Vec<_>>().join("; ");
            if data.passages.len() > 3 {
                t.push_str("; …");
            }
            t
        }
        _ => kind.clone(),
    };
    let doc = json!({
        "template": template.label_key(),
        "lang": lang.code(),
        "labels": labels,
        "options": options.sanitized(),
        "kind": kind,
        "title": default_title,
        "subtitle": data.subtitle.as_deref().map(|s| clip(s.trim(), 300)).filter(|s| !s.is_empty()),
        "date": labels::today(lang),
        "truncated": cx.gate.truncated,
        "limited": cx.limited,
        "sources": cx.sources()?,
        "body": body,
    });
    Ok((doc, cx.gate.pending))
}

fn verses_json(cx: &Ctx, verses: &[Verse]) -> Value {
    let mut last_chapter = None;
    Value::Array(
        verses
            .iter()
            .map(|v| {
                // Show the chapter with the first verse and wherever it changes.
                let chapter = (last_chapter != Some(v.chapter)).then_some(v.chapter);
                last_chapter = Some(v.chapter);
                json!({ "n": v.verse, "chapter": chapter, "label": cx.verse_label(v), "text": v.text })
            })
            .collect(),
    )
}

fn passage_heading(cx: &Ctx, p: PassageRef) -> String {
    cx.books.label(p.from, p.to, true)
}

// ------------------------------------------------------------------ study folder

fn study_folder(cx: &mut Ctx, data: &PdfData, mode: Mode) -> Result<Value> {
    let versions = versions_of(data, cx.lang, 1);
    let items: Vec<(PassageRef, String)> = data.passages.iter().flat_map(|p| versions.iter().map(move |v| (*p, v.clone()))).collect();
    let mut budget = MAX_VERSE_ROWS;
    let mut fetched = fetch_limited(cx, &items, &mut budget)?.into_iter();

    let mut quotes: Vec<Vec<Quote>> = Vec::new();
    for p in &data.passages {
        let q = if data.work_quotes { quotes_for_passage(cx.store, *p, cx.lang)? } else { Vec::new() };
        for x in &q {
            cx.gate.work(x.work_id, x.block_id, x.range);
        }
        quotes.push(q);
    }
    let explicit = explicit_quotes(cx, data)?;
    cx.gate.decide(mode)?;

    let mut sections = Vec::new();
    for (i, p) in data.passages.iter().enumerate() {
        let mut texts = Vec::new();
        for code in &versions {
            let rows = fetched.next().unwrap_or_default();
            let rows = cx.gate.filter(code, rows);
            let meta = version_meta(cx.store, code, cx.lang)?;
            texts.push(json!({ "code": meta.code, "title": meta.title, "lang": meta.lang, "verses": verses_json(cx, &rows) }));
        }
        let notes: Vec<String> =
            data.notes.iter().filter(|n| n.passage == i && !n.text.trim().is_empty()).map(|n| clip(n.text.trim(), MAX_NOTE_CHARS)).collect();
        let xrefs = if data.cross_refs { cross_refs(cx, *p)? } else { Vec::new() };
        let mut qs = Vec::new();
        for q in &quotes[i] {
            if let Some(granted) = cx.gate.work_range(q.work_id, q.block_id, q.range) {
                qs.push(quote_json(q, granted));
            }
        }
        cx.works_used |= !qs.is_empty();
        sections.push(json!({
            "heading": passage_heading(cx, *p),
            "texts": texts,
            "notes": notes,
            "xrefs": xrefs,
            "quotes": qs,
        }));
    }
    if data.cross_refs && !data.passages.is_empty() {
        cx.extra_sources.push("tsk");
    }
    let explicit = explicit_json(cx, &explicit);
    Ok(json!({ "sections": sections, "quotes": explicit }))
}

fn explicit_quotes(cx: &mut Ctx, data: &PdfData) -> Result<Vec<Quote>> {
    if data.quotes.len() > MAX_EXPLICIT_QUOTES {
        return Err(ContentError::Other(format!("höchstens {MAX_EXPLICIT_QUOTES} Werkzitate je Dokument")));
    }
    let mut out = Vec::new();
    for r in &data.quotes {
        let range = match (r.start, r.end) {
            (Some(s), Some(e)) if s < e => Some((s, e)),
            _ => None,
        };
        if let Some(q) = cx.store.with(Db::Library, |c| load_quote(c, r.work_id, r.block_id, range, false))? {
            cx.gate.work(q.work_id, q.block_id, q.range);
            out.push(q);
        }
    }
    Ok(out)
}

fn explicit_json(cx: &mut Ctx, quotes: &[Quote]) -> Vec<Value> {
    let mut out = Vec::new();
    for q in quotes {
        if let Some(granted) = cx.gate.work_range(q.work_id, q.block_id, q.range) {
            out.push(quote_json(q, granted));
        }
    }
    cx.works_used |= !out.is_empty();
    out
}

/// Cross references (TSK) of a passage, grouped per verse.
fn cross_refs(cx: &Ctx, p: PassageRef) -> Result<Vec<Value>> {
    let rows: Vec<(i64, i64, i64)> = cx.store.with(Db::Bible, |c| {
        let mut stmt = c.prepare_cached(
            "SELECT canon_id, target_from, target_to FROM xref WHERE canon_id BETWEEN ?1 AND ?2
              ORDER BY canon_id, anchor_ordinal, ordinal LIMIT 2000",
        )?;
        let rows = stmt.query_map(params![p.from, p.to], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    })?;
    let mut grouped: BTreeMap<i64, Vec<(i64, i64)>> = BTreeMap::new();
    for (id, f, t) in rows {
        let list = grouped.entry(id).or_default();
        if list.len() < XREFS_PER_VERSE && !list.contains(&(f, t)) {
            list.push((f, t));
        }
    }
    Ok(grouped
        .into_iter()
        .map(|(id, targets)| {
            let (_, c, v) = split(id);
            json!({
                "verse": format!("{c}{}{v}", cx.lang.cv_sep()),
                "targets": targets.iter().map(|(f, t)| cx.books.label(*f, *t, false)).collect::<Vec<_>>(),
            })
        })
        .collect())
}

// ------------------------------------------------------------------ comparison

fn comparison(cx: &mut Ctx, data: &PdfData, mode: Mode) -> Result<Value> {
    let versions = versions_of(data, cx.lang, 2);
    let items: Vec<(PassageRef, String)> = data.passages.iter().flat_map(|p| versions.iter().map(move |v| (*p, v.clone()))).collect();
    let mut budget = MAX_VERSE_ROWS;
    let fetched = fetch_limited(cx, &items, &mut budget)?;
    cx.gate.decide(mode)?;
    let mut fetched = fetched.into_iter();
    let mut groups = Vec::new();
    for p in &data.passages {
        // Rows by canon ID so that differently numbered versions line up.
        let mut rows: BTreeMap<i64, Vec<Option<String>>> = BTreeMap::new();
        for (col, code) in versions.iter().enumerate() {
            let verses = cx.gate.filter(code, fetched.next().unwrap_or_default());
            for v in verses {
                let cells = rows.entry(v.canon_id).or_insert_with(|| vec![None; versions.len()]);
                let cell = &mut cells[col];
                let numbered = format!("{} {}", v.verse, v.text);
                *cell = Some(match cell.take() {
                    Some(prev) => format!("{prev} {numbered}"),
                    None => v.text.clone(),
                });
            }
        }
        let rows: Vec<Value> = rows
            .into_iter()
            .map(|(id, cells)| {
                let (_, c, v) = split(id);
                json!({ "label": format!("{c}{}{v}", cx.lang.cv_sep()), "cells": cells })
            })
            .collect();
        groups.push(json!({ "heading": passage_heading(cx, *p), "rows": rows }));
    }
    let mut cols = Vec::new();
    for code in &versions {
        let m = version_meta(cx.store, code, cx.lang)?;
        cols.push(json!({ "code": m.code, "title": m.title, "lang": m.lang }));
    }
    Ok(json!({ "versions": cols, "groups": groups }))
}

// ------------------------------------------------------------------ interlinear

/// A source word form without punctuation, paragraph marks and morpheme separators; letters,
/// accents, Hebrew points and cantillation stay.
fn form_key(surface: &str) -> String {
    surface
        .chars()
        .filter(|&c| {
            c.is_alphabetic()
                || ('\u{0300}'..='\u{036F}').contains(&c)
                || (('\u{0591}'..='\u{05C7}').contains(&c) && !matches!(c, '\u{05BE}' | '\u{05C0}' | '\u{05C3}' | '\u{05C6}'))
        })
        .collect()
}

/// Short grammar text from a `morph_code` label: values only, explanations dropped.
fn compact_morph(label: &str) -> String {
    // Drop parenthesised explanations first; they may contain `;` themselves.
    let mut plain = String::with_capacity(label.len());
    let mut depth = 0u32;
    for ch in label.chars() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth == 0 => plain.push(ch),
            _ => {}
        }
    }
    let mut parts = Vec::new();
    for item in plain.split(';') {
        let value = item.split_once('=').map(|(_, v)| v).unwrap_or(item).trim();
        if !value.is_empty() {
            parts.push(value.to_string());
        }
    }
    parts.join(" · ")
}

struct Grammar<'c> {
    conn: &'c Connection,
    lang: Lang,
    cache: HashMap<String, String>,
}

impl Grammar<'_> {
    fn label(&mut self, code: &str, ot: bool) -> Result<String> {
        if let Some(s) = self.cache.get(code) {
            return Ok(s.clone());
        }
        // `morph_code` has no Polish labels: Polish comes from the rule-based labels of the core.
        if self.lang == Lang::Pl {
            let parse = morph::parse(code, if ot { "OT" } else { "NT" });
            if morph_labels::fully_known(&parse) {
                let s = morph_labels::summary(&parse, Lang::Pl, " · ");
                self.cache.insert(code.to_string(), s.clone());
                return Ok(s);
            }
        }
        let column = if self.lang == Lang::De { "label_de" } else { "label_en" };
        let sql = format!("SELECT {column} FROM morph_code WHERE scheme = ?1 AND code = ?2");
        let lookup = |scheme: &str, c: &str| -> Result<Option<String>> {
            Ok(self.conn.query_row(&sql, params![scheme, c], |r| r.get::<_, Option<String>>(0)).optional()?.flatten())
        };
        let mut parts = Vec::new();
        if ot {
            // "HR/Ncfsa": language letter of the first segment applies to all segments.
            let lang_letter: String = code.chars().take(1).collect();
            for (i, seg) in code.split('/').enumerate() {
                let full = if i == 0 { seg.to_string() } else { format!("{lang_letter}{seg}") };
                if let Some(l) = lookup("tahot", &full)? {
                    parts.push(compact_morph(&l));
                }
            }
        } else if let Some(l) = lookup("tagnt", code)?.or(lookup("robinson", code)?) {
            parts.push(compact_morph(&l));
        }
        let s = parts.join(" + ");
        self.cache.insert(code.to_string(), s.clone());
        Ok(s)
    }
}


fn interlinear(cx: &mut Ctx, data: &PdfData, mode: Mode) -> Result<Value> {
    let translation = data.versions.first().cloned();
    let mut budget = MAX_INTERLINEAR_VERSES;
    let mut groups_raw = Vec::new();
    for p in &data.passages {
        if budget == 0 {
            cx.limited = true;
            break;
        }
        // (canon_id, testament, surface, strong, morph, gloss_en)
        type Row = (i64, String, String, Option<i64>, Option<String>, Option<String>);
        let rows: Vec<Row> = cx.store.with(Db::Bible, |c| {
            let mut stmt = c.prepare_cached(
                "SELECT canon_id, testament, surface, strong, morph, gloss_en FROM src_word
                  WHERE canon_id BETWEEN ?1 AND ?2 ORDER BY canon_id, ordinal",
            )?;
            let rows = stmt.query_map(params![p.from, p.to], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })?;
        let mut verses: BTreeMap<i64, Vec<Row>> = BTreeMap::new();
        for r in rows {
            if !verses.contains_key(&r.0) && verses.len() >= budget {
                cx.limited = true;
                break;
            }
            verses.entry(r.0).or_default().push(r);
        }
        budget -= verses.len();
        let trans = match &translation {
            Some(code) if !verses.is_empty() => {
                let (first, last) = (*verses.keys().next().unwrap_or(&p.from), *verses.keys().last().unwrap_or(&p.to));
                let rows = fetch_range(cx.store, code, first, last, MAX_INTERLINEAR_VERSES * 2)?;
                cx.gate.bible(code, &rows);
                cx.use_version(code);
                rows
            }
            _ => Vec::new(),
        };
        groups_raw.push((*p, verses, trans));
    }
    cx.gate.decide(mode)?;
    cx.extra_sources.push("step");

    let lang = cx.lang;
    let mut groups = Vec::new();
    for (p, verses, trans) in groups_raw {
        let trans = match &translation {
            Some(code) => cx.gate.filter(code, trans),
            None => trans,
        };
        let mut by_canon: HashMap<i64, Vec<&Verse>> = HashMap::new();
        for v in &trans {
            by_canon.entry(v.canon_id).or_default().push(v);
        }
        let out: Vec<Value> = cx.store.with(Db::Bible, |c| {
            let mut grammar = Grammar { conn: c, lang, cache: HashMap::new() };
            let mut glosses = WordText::new(c, lang);
            let mut out = Vec::new();
            for (id, words) in &verses {
                let ot = words.first().map(|w| w.1 == "OT").unwrap_or(false);
                let mut ws = Vec::new();
                for (_, testament, surface, strong, morph, gloss_en) in words {
                    let morph_label = match morph {
                        Some(m) => grammar.label(m, ot)?,
                        None => String::new(),
                    };
                    ws.push(json!({
                        "surface": surface.replace(['/', '\\'], ""),
                        "translit": translit::transliterate(surface, ot),
                        "strong": strong.map(|n| format!("{}{n}", if ot { "H" } else { "G" })),
                        "morph": morph,
                        "morphLabel": morph_label,
                        "gloss": glosses.word_gloss(testament, *strong, gloss_en.as_deref(), morph.as_deref())?.map(|g| g.text),
                    }));
                }
                let (_, ch, v) = split(*id);
                let translation = by_canon.get(id).map(|vs| vs.iter().map(|v| v.text.as_str()).collect::<Vec<_>>().join(" "));
                out.push(json!({
                    "label": format!("{ch}{}{v}", lang.cv_sep()),
                    "rtl": ot,
                    "words": ws,
                    "translation": translation,
                }));
            }
            Ok(out)
        })?;
        groups.push(json!({ "heading": passage_heading(cx, p), "verses": out }));
    }
    let translation_lang = match &translation {
        Some(code) => Some(version_meta(cx.store, code, cx.lang)?.lang),
        None => None,
    };
    Ok(json!({ "groups": groups, "translation": translation, "translationLang": translation_lang }))
}

// ------------------------------------------------------------------ word study

/// Lexicon text with `<b>`/`<i>` into lines of runs `{t, b, i}`; other tags are dropped.
fn rich_lines(text: &str) -> Vec<Value> {
    let mut lines = Vec::new();
    let (mut bold, mut italic) = (false, false);
    for line in text.lines() {
        let mut runs = Vec::new();
        let mut rest = line;
        let mut buf = String::new();
        while !rest.is_empty() {
            if let Some(stripped) = rest.strip_prefix('<') {
                if let Some(end) = stripped.find('>') {
                    let tag = &stripped[..end];
                    let known = matches!(tag, "b" | "/b" | "i" | "/i" | "br" | "br/");
                    if known || tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '/' || c == ' ' || c == '=' || c == '"') {
                        if !buf.is_empty() {
                            runs.push(json!({ "t": std::mem::take(&mut buf), "b": bold, "i": italic }));
                        }
                        match tag {
                            "b" => bold = true,
                            "/b" => bold = false,
                            "i" => italic = true,
                            "/i" => italic = false,
                            _ => {}
                        }
                        rest = &stripped[end + 1..];
                        continue;
                    }
                }
            }
            let ch = rest.chars().next().unwrap_or(' ');
            buf.push(ch);
            rest = &rest[ch.len_utf8()..];
        }
        if !buf.is_empty() {
            runs.push(json!({ "t": buf, "b": bold, "i": italic }));
        }
        lines.push(Value::Array(runs));
    }
    // Collapse runs of empty lines.
    let mut out: Vec<Value> = Vec::new();
    for l in lines {
        let empty = l.as_array().is_none_or(|a| a.is_empty());
        if empty && out.last().is_none_or(|p| p.as_array().is_none_or(|a| a.is_empty())) {
            continue;
        }
        out.push(l);
    }
    out
}

fn word_study(cx: &mut Ctx, data: &PdfData, mode: Mode) -> Result<Value> {
    let s = data.strong.clone().ok_or_else(|| ContentError::Other("Wortstudie ohne Strong-Nummer".into()))?;
    if s.testament != "OT" && s.testament != "NT" {
        return Err(ContentError::Other("Testament muss OT oder NT sein".into()));
    }
    let ot = s.is_ot();
    let lang = cx.lang;
    let label = format!("{}{}", if ot { "H" } else { "G" }, s.number);
    struct Entry {
        lemma: Option<String>,
        translit: Option<String>,
        pron: Option<String>,
        gloss: Option<String>,
        def: Option<String>,
        stats: Option<String>,
    }
    let (entry, counts, dist, forms, concordance_ids) = cx.store.with(Db::Bible, |c| {
        let entry = c
            .query_row(
                "SELECT s.lemma, s.translit, s.pronunciation, s.gloss_de, s.def_de, s.gloss_en, s.def_en, s.stats_json,
                        p.gloss_pl, p.def_pl
                   FROM strong s LEFT JOIN strong_pl p ON p.testament = s.testament AND p.number = s.number
                  WHERE s.testament = ?1 AND s.number = ?2",
                params![s.testament, s.number],
                |r| {
                    let (gde, dde, gen, den): (Option<String>, Option<String>, Option<String>, Option<String>) =
                        (r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?);
                    let (gpl, dpl): (Option<String>, Option<String>) = (r.get(8)?, r.get(9)?);
                    let (gloss, def) = match lang {
                        Lang::De => (gde.or(gen.clone()), dde.or(den.clone())),
                        Lang::Pl => (gpl.or(gen.clone()), dpl.or(den.clone())),
                        Lang::En => (gen, den),
                    };
                    Ok(Entry { lemma: r.get(0)?, translit: r.get(1)?, pron: r.get(2)?, gloss, def, stats: r.get(7)? })
                },
            )
            .optional()?
            .ok_or_else(|| ContentError::Other(format!("{label} nicht im Lexikon")))?;
        let counts: (i64, i64, i64) = c.query_row(
            "SELECT count(*), count(DISTINCT canon_id), count(DISTINCT src_book) FROM src_word WHERE testament = ?1 AND strong = ?2",
            params![s.testament, s.number],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let mut stmt = c.prepare("SELECT src_book, count(*) FROM src_word WHERE testament = ?1 AND strong = ?2 GROUP BY src_book")?;
        let dist: HashMap<i64, i64> =
            stmt.query_map(params![s.testament, s.number], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
        // Forms without punctuation and paragraph marks ("ἀγάπη," and "ἀγάπη.¶" are one form).
        let mut stmt = c.prepare("SELECT surface, morph FROM src_word WHERE testament = ?1 AND strong = ?2")?;
        let mut counted: HashMap<(String, Option<String>), i64> = HashMap::new();
        for row in stmt.query_map(params![s.testament, s.number], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))? {
            let (surface, morph) = row?;
            *counted.entry((form_key(&surface), morph)).or_default() += 1;
        }
        let distinct_forms = counted.keys().map(|(s, _)| s.as_str()).collect::<HashSet<_>>().len();
        let mut forms: Vec<(String, Option<String>, i64)> = counted.into_iter().map(|((s, m), n)| (s, m, n)).collect();
        forms.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
        forms.truncate(12);
        let mut stmt = c.prepare(
            "SELECT DISTINCT canon_id FROM src_word WHERE testament = ?1 AND strong = ?2 ORDER BY canon_id LIMIT ?3",
        )?;
        let ids: Vec<i64> = stmt
            .query_map(params![s.testament, s.number, MAX_CONCORDANCE as i64], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        Ok((entry, counts, dist, (forms, distinct_forms), ids))
    })?;
    let (forms, distinct_forms) = forms;

    // Concordance in one version, with the word highlighted.
    let code = data.versions.first().cloned().unwrap_or_else(|| lang.default_version().to_string());
    let mut conc_raw = Vec::new();
    for id in &concordance_ids {
        let rows = fetch_range(cx.store, &code, *id, *id, 4)?;
        let word_ids: HashSet<i64> = cx.store.with(Db::Bible, |c| {
            let mut stmt = c.prepare_cached("SELECT id FROM src_word WHERE canon_id = ?1 AND testament = ?2 AND strong = ?3")?;
            let ids = stmt.query_map(params![id, s.testament, s.number], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
            Ok(ids)
        })?;
        cx.gate.bible(&code, &rows);
        conc_raw.push((*id, rows, word_ids));
    }
    if !conc_raw.is_empty() {
        cx.use_version(&code);
    }
    // "Among the Socinians": the work index of the verses with this word, references only; with
    // `workQuotes` the first section of each of the first works adds one excerpt (D3: at most 3 of
    // at most 300 characters), granted by the export guard like every work quote.
    let works_lang = if lang == Lang::En { "en" } else { "de" };
    let works = crate::commands::wordstudy::word_works_in(cx.store, &s.testament, s.number, works_lang)?;
    let mut excerpts: Vec<Quote> = Vec::new();
    if data.work_quotes {
        for w in works.works.iter().take(WORD_STUDY_EXCERPTS) {
            let Some(sec) = w.sections.first() else { continue };
            if let Some(q) = cx.store.with(Db::Library, |c| load_quote(c, w.work_id, sec.block_id, Some((0, WORD_STUDY_EXCERPT_CHARS)), false))? {
                cx.gate.work(q.work_id, q.block_id, q.range);
                excerpts.push(q);
            }
        }
    }
    if let Err(e) = cx.gate.decide(mode) {
        // The excerpts are optional: when the guard refuses them (an export pause, the reading
        // brake), the work index prints with references only and the document says it was cut.
        if excerpts.is_empty() {
            return Err(e);
        }
        excerpts.clear();
        cx.gate.works.clear();
        cx.gate.truncated = true;
        cx.gate.decide(mode)?;
    }
    let mut concordance = Vec::new();
    for (id, rows, word_ids) in conc_raw {
        let rows = cx.gate.filter(&code, rows);
        if rows.is_empty() {
            continue;
        }
        let mut runs = Vec::new();
        for v in &rows {
            if !runs.is_empty() {
                runs.push(json!([" ", false]));
            }
            runs.extend(highlight_runs(&v.text, &v.tokens_json, &word_ids));
        }
        concordance.push(json!({ "ref": cx.books.label(id, id, false), "runs": runs }));
    }

    // Distribution over all books of the testament.
    let mut book_ids: Vec<i64> = cx.books.testament.iter().filter(|(_, t)| t.as_str() == s.testament).map(|(b, _)| *b).collect();
    book_ids.sort_unstable();
    let distribution: Vec<Value> =
        book_ids.iter().map(|b| json!({ "book": cx.books.name(*b, false), "count": dist.get(b).copied().unwrap_or(0) })).collect();

    // Renderings per version from the aggregated statistics.
    let mut renderings = Vec::new();
    if let Some(stats) = entry.stats.as_deref().and_then(|j| serde_json::from_str::<Value>(j).ok()) {
        let mut codes: Vec<String> = data.versions.iter().filter(|c| stats.get(c.as_str()).is_some()).cloned().collect();
        for c in ["LUT1912", "ELB1905", "KJV", "BSB", "PLBG"] {
            if stats.get(c).is_some() && !codes.iter().any(|x| x == c) {
                codes.push(c.to_string());
            }
        }
        for c in codes {
            let items: Vec<Value> = stats[c.as_str()]
                .as_array()
                .map(|a| a.iter().take(8).filter_map(|p| Some(json!({ "word": p.get(0)?.as_str()?, "count": p.get(1)?.as_i64()? }))).collect())
                .unwrap_or_default();
            renderings.push(json!({ "code": c, "total": stats["total"][c.as_str()].as_i64().unwrap_or(0), "items": items }));
        }
    }

    let mut grammar_forms = Vec::new();
    cx.store.with(Db::Bible, |c| {
        let mut grammar = Grammar { conn: c, lang, cache: HashMap::new() };
        for (surface, morph, n) in &forms {
            let morph_label = match morph {
                Some(m) => grammar.label(m, ot)?,
                None => String::new(),
            };
            grammar_forms.push(json!({
                "surface": surface.replace(['/', '\\'], ""),
                "translit": translit::transliterate(surface, ot),
                "morph": morph,
                "morphLabel": morph_label,
                "count": n,
            }));
        }
        Ok(())
    })?;

    let mut works_json = Vec::new();
    for w in works.works.iter().take(WORD_STUDY_WORKS) {
        let excerpt = excerpts.iter().find(|q| q.work_id == w.work_id).and_then(|q| {
            let granted = cx.gate.work_range(q.work_id, q.block_id, q.range)?;
            Some(quote_json(q, granted))
        });
        cx.works_used |= excerpt.is_some();
        let sections: Vec<Value> = w
            .sections
            .iter()
            .take(WORD_STUDY_SECTIONS)
            .map(|sec| {
                let refs: Vec<String> = sec.canon_ids.iter().map(|id| cx.books.label(*id, *id, false)).collect();
                json!({ "title": sec.title, "refs": refs.join("; "), "count": sec.refs })
            })
            .collect();
        let hidden = w.sections.len().saturating_sub(WORD_STUDY_SECTIONS) as i64 + w.more_sections;
        works_json.push(json!({
            "title": w.title,
            "author": w.author,
            "year": w.year,
            "refs": w.refs,
            "sections": sections,
            "moreSections": hidden,
            "excerpt": excerpt,
        }));
    }
    let more_works = works.more_works + works.works.len().saturating_sub(WORD_STUDY_WORKS) as i64;

    cx.extra_sources.push("lexiconSource");
    cx.extra_sources.push("step");
    let def = entry.def.as_deref().map(|d| clip(d, 8000)).unwrap_or_default();
    Ok(json!({
        "defaultTitle": match &entry.gloss {
            Some(g) if !g.trim().is_empty() => format!("{} – {label}", g.trim()),
            _ => format!("{} – {label}", entry.lemma.clone().unwrap_or_default()),
        },
        "strong": label,
        "rtl": ot,
        "lemma": entry.lemma,
        "translit": entry.translit,
        "pronunciation": entry.pron,
        "gloss": entry.gloss,
        "definition": rich_lines(&def),
        "stats": { "occurrences": counts.0, "verses": counts.1, "books": counts.2, "forms": distinct_forms },
        "distribution": distribution,
        "renderings": renderings,
        "forms": grammar_forms,
        "concordance": { "code": code, "lang": version_meta(cx.store, &code, cx.lang)?.lang, "items": concordance, "total": counts.1 },
        "works": { "totalRefs": works.total_refs, "items": works_json, "more": more_works },
    }))
}

// ------------------------------------------------------------------ handout and sermon

fn handout(cx: &mut Ctx, data: &PdfData, mode: Mode, sermon: bool) -> Result<Value> {
    let code = versions_of(data, cx.lang, 1).remove(0);
    let items: Vec<(PassageRef, String)> = data.passages.iter().map(|p| (*p, code.clone())).collect();
    let mut budget = MAX_VERSE_ROWS;
    let texts = fetch_limited(cx, &items, &mut budget)?;
    // Outline references of a sermon are quoted with a few verses each.
    let mut outline_raw = Vec::new();
    for item in data.outline.iter().take(200) {
        let mut refs = Vec::new();
        for r in item.refs.iter().take(8) {
            if r.from <= 0 || r.to < r.from {
                continue;
            }
            let rows = if sermon && budget > 0 { fetch_range(cx.store, &code, r.from, r.to, SERMON_REF_VERSES + 1)? } else { Vec::new() };
            let more = rows.len() > SERMON_REF_VERSES;
            let mut rows = rows;
            rows.truncate(SERMON_REF_VERSES.min(budget));
            budget -= rows.len();
            cx.gate.bible(&code, &rows);
            refs.push((*r, rows, more));
        }
        outline_raw.push((item, refs));
    }
    // Work passages of a Bible study (catechism questions, Socinian quotes): by reference only.
    let study = data.study.as_ref();
    let mut study_quotes: Vec<Option<Quote>> = Vec::new();
    if let Some(st) = study {
        let anchors = st
            .sections
            .iter()
            .take(MAX_STUDY_SECTIONS)
            .flat_map(|s| s.questions.iter().take(MAX_STUDY_QUESTIONS).map(|q| q.anchor.as_ref()))
            .chain(st.quotes.iter().take(MAX_EXPLICIT_QUOTES).map(|q| Some(&q.anchor)));
        for a in anchors {
            let q = match a {
                Some(a) => anchor_quote(cx, a)?,
                None => None,
            };
            if let Some(q) = &q {
                cx.gate.work(q.work_id, q.block_id, q.range);
            }
            study_quotes.push(q);
        }
    }
    cx.gate.decide(mode)?;

    let mut passages = Vec::new();
    for (p, rows) in data.passages.iter().zip(texts) {
        let rows = cx.gate.filter(&code, rows);
        passages.push(json!({ "heading": passage_heading(cx, *p), "verses": verses_json(cx, &rows) }));
    }
    let mut outline = Vec::new();
    for (item, refs) in outline_raw {
        let mut rs = Vec::new();
        for (r, rows, more) in refs {
            let rows = cx.gate.filter(&code, rows);
            let mut text = rows.iter().map(|v| v.text.as_str()).collect::<Vec<_>>().join(" ");
            if more && !text.is_empty() {
                text.push_str(" …");
            }
            rs.push(json!({ "label": cx.books.label(r.from, r.to, false), "text": if sermon { Some(text) } else { None } }));
        }
        let kind = match item.kind.as_str() {
            "passage" | "illustration" | "note" => item.kind.as_str(),
            _ => "point",
        };
        let number = item.number.as_deref().map(|n| clip(n.trim(), 16));
        outline.push(json!({ "text": clip(item.text.trim(), MAX_NOTE_CHARS), "level": item.level.min(3), "refs": rs, "kind": kind, "number": number }));
    }
    let questions: Vec<String> =
        data.questions.iter().take(100).map(|q| clip(q.trim(), MAX_NOTE_CHARS)).filter(|q| !q.is_empty()).collect();
    let study_json = match study {
        Some(st) => Some(study_body(cx, st, study_quotes)),
        None => None,
    };
    let meta = version_meta(cx.store, &code, cx.lang)?;
    let default_title = data.passages.first().map(|p| passage_heading(cx, *p));
    Ok(json!({
        "defaultTitle": default_title,
        "version": { "code": meta.code, "title": meta.title, "lang": meta.lang },
        "passages": passages,
        "outline": outline,
        "questions": questions,
        "noteLines": data.note_lines.min(60),
        "study": study_json,
    }))
}

/// Sections and questions of a Bible study per version: own questions as typed; work passages
/// with their text where the export guard granted it, otherwise as a reference with citation.
/// Answers and leader notes only in the leader version.
fn study_body(cx: &mut Ctx, st: &StudyData, quotes: Vec<Option<Quote>>) -> Value {
    fn granted(cx: &mut Ctx, q: Option<Quote>) -> Option<Value> {
        let q = q?;
        let range = cx.gate.work_range(q.work_id, q.block_id, q.range)?;
        cx.works_used = true;
        Some(quote_json(&q, range))
    }
    let mut quotes = quotes.into_iter();
    let mut sections = Vec::new();
    for s in st.sections.iter().take(MAX_STUDY_SECTIONS) {
        let mut qs = Vec::new();
        for q in s.questions.iter().take(MAX_STUDY_QUESTIONS) {
            let quote = granted(cx, quotes.next().flatten());
            let text = if q.anchor.is_some() { String::new() } else { clip(q.text.trim(), MAX_NOTE_CHARS) };
            if text.is_empty() && q.anchor.is_none() {
                continue;
            }
            qs.push(json!({
                "text": text,
                "quote": quote,
                "label": clip(q.label.trim(), 300),
                "answer": if st.leader { clip(q.answer.trim(), MAX_NOTE_CHARS) } else { String::new() },
            }));
        }
        if !qs.is_empty() {
            sections.push(json!({ "title": clip(s.title.trim(), 300), "questions": qs }));
        }
    }
    let mut out_quotes = Vec::new();
    for q in st.quotes.iter().take(MAX_EXPLICIT_QUOTES) {
        let quote = granted(cx, quotes.next().flatten());
        out_quotes.push(json!({ "quote": quote, "label": clip(q.label.trim(), 300), "note": clip(q.note.trim(), MAX_NOTE_CHARS) }));
    }
    json!({
        "leader": st.leader,
        "intro": if st.leader { clip(st.intro.trim(), MAX_NOTE_CHARS) } else { String::new() },
        "sections": sections,
        "quotes": out_quotes,
    })
}

/// The quote of a work anchor (slug, language, block, character range), if it exists.
fn anchor_quote(cx: &Ctx, anchor: &Anchor) -> Result<Option<Quote>> {
    let Anchor::Work { work_slug, lang, block_id, char_start, char_end } = anchor else { return Ok(None) };
    let (s, e) = ((*char_start).max(0) as u32, (*char_end).max(0) as u32);
    cx.store.with(Db::Library, |c| {
        let work_id: Option<i64> =
            c.query_row("SELECT id FROM work WHERE slug = ?1 AND lang = ?2", params![work_slug, lang], |r| r.get(0)).optional()?;
        match work_id {
            Some(w) => load_quote(c, w, *block_id, Some((s, e)), false),
            None => Ok(None),
        }
    })
}

// ------------------------------------------------------------------ note document

/// Blocks of a note document set in order; embedded passages are fetched by anchor and pass the
/// export guard like every other template (not granted: reference with citation only).
fn document(cx: &mut Ctx, data: &PdfData, mode: Mode) -> Result<Value> {
    enum Pending {
        Text,
        Bible { code: String, from: i64, to: i64, rows: Vec<Verse> },
        Work(Option<Quote>),
    }
    let mut budget = MAX_VERSE_ROWS;
    let mut pending = Vec::new();
    for b in data.blocks.iter().take(MAX_DOC_BLOCKS) {
        let p = match (&b.kind[..], &b.anchor) {
            ("embed", Some(Anchor::Bible { version, canon_from, canon_to, .. })) => {
                let code = version.clone().unwrap_or_else(|| cx.lang.default_version().to_string());
                let rows = if budget > 0 { fetch_range(cx.store, &code, *canon_from, *canon_to, budget + 1)? } else { Vec::new() };
                let mut rows = rows;
                if rows.len() > budget {
                    rows.truncate(budget);
                    cx.limited = true;
                }
                budget -= rows.len();
                cx.gate.bible(&code, &rows);
                cx.use_version(&code);
                Pending::Bible { code, from: *canon_from, to: *canon_to, rows }
            }
            ("embed", Some(a @ Anchor::Work { .. })) => {
                let q = anchor_quote(cx, a)?;
                if let Some(q) = &q {
                    cx.gate.work(q.work_id, q.block_id, q.range);
                }
                Pending::Work(q)
            }
            _ => Pending::Text,
        };
        pending.push(p);
    }
    cx.gate.decide(mode)?;
    let mut blocks = Vec::new();
    for (b, p) in data.blocks.iter().zip(pending) {
        let level = b.level.min(6);
        let text = clip(b.text.trim_end(), MAX_NOTE_CHARS);
        let out = match p {
            Pending::Text => match b.kind.as_str() {
                "heading" | "paragraph" | "bullet" | "ordered" | "quote" => json!({ "kind": b.kind, "level": level, "text": text }),
                _ => continue,
            },
            Pending::Bible { code, from, to, rows } => {
                let asked = rows.len();
                let rows = cx.gate.filter(&code, rows);
                let label = cx.books.label(from, to, true);
                let verses = (asked > 0 && !rows.is_empty()).then(|| verses_json(cx, &rows));
                json!({ "kind": "verses", "level": 0, "label": label, "version": code, "verses": verses })
            }
            Pending::Work(q) => {
                let quote = q.as_ref().and_then(|q| cx.gate.work_range(q.work_id, q.block_id, q.range).map(|r| quote_json(q, r)));
                cx.works_used |= quote.is_some();
                let label = q.map(|q| match &q.section {
                    Some(s) => format!("{} – {s}", q.work),
                    None => q.work.clone(),
                });
                json!({ "kind": "work", "level": 0, "label": label.unwrap_or_else(|| text.clone()), "quote": quote })
            }
        };
        blocks.push(out);
    }
    Ok(json!({ "blocks": blocks }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passage_quotes_start_from_the_verse_index() {
        // Schema and indexes as in library.szdb, without `sqlite_stat1` (as packed before ANALYZE).
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, title TEXT, status TEXT NOT NULL);
             CREATE TABLE ref (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, host_kind TEXT NOT NULL,
                               host_id INTEGER NOT NULL, char_start INTEGER NOT NULL, char_end INTEGER NOT NULL,
                               canon_from INTEGER NOT NULL, canon_to INTEGER NOT NULL, confidence REAL NOT NULL);
             CREATE INDEX ref_canon_idx ON ref (canon_from, canon_to);
             CREATE INDEX ref_host_idx ON ref (host_kind, host_id, char_start);
             CREATE INDEX ref_work_idx ON ref (work_id, canon_from, canon_to);
             CREATE TABLE ref_verse (canon_id INTEGER NOT NULL, lang TEXT NOT NULL, source TEXT NOT NULL,
                                     ref_id INTEGER NOT NULL, exact INTEGER NOT NULL,
                                     PRIMARY KEY (canon_id, lang, source, ref_id)) WITHOUT ROWID;",
        )
        .unwrap();
        let plan: Vec<String> = c
            .prepare(&format!("EXPLAIN QUERY PLAN {PASSAGE_QUOTES_SQL}"))
            .unwrap()
            .query_map(params![45001001, 45016027, "de"], |r| r.get::<_, String>(3))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert!(plan[0].starts_with("SEARCH rv USING PRIMARY KEY (canon_id>? AND canon_id<?)"), "{plan:?}");
        assert!(!plan.iter().any(|p| p.contains("ref_host_idx")), "{plan:?}");
    }

    #[test]
    fn tokens_and_highlight() {
        // "Also hat Gott": token 2 ("Gott") linked to word 357683.
        let json = "[[0,4],[1,3],[1,4,357684,0,100]]";
        let ids: HashSet<i64> = [357683].into_iter().collect();
        let runs = highlight_runs("Also hat Gott die Welt", json, &ids);
        assert_eq!(runs, vec![json!(["Also hat ", false]), json!(["Gott", true]), json!([" die Welt", false])]);
    }

    #[test]
    fn compact_morph_labels() {
        assert_eq!(
            compact_morph("Wortart=Verb; Tempus=Aorist; Genus verbi=Aktiv; Modus=Indikativ; Person=3.; Numerus=Singular"),
            "Verb · Aorist · Aktiv · Indikativ · 3. · Singular"
        );
        assert_eq!(compact_morph("Wortart=Verb ; Stamm=Qal (daher Handlung=einfach; Genus verbi=Aktiv)"), "Verb · Qal");
    }

    #[test]
    fn form_keys_drop_punctuation() {
        assert_eq!(form_key("ἀγάπη.¶"), "ἀγάπη");
        assert_eq!(form_key("ἀγάπην·"), "ἀγάπην");
        assert_eq!(form_key("אֽוֹר\\׃"), "אֽוֹר");
        assert_eq!(form_key("בְּ/רֵאשִׁ֖ית"), "בְּרֵאשִׁ֖ית");
    }

    #[test]
    fn rich_text_runs() {
        let lines = rich_lines("<b>love</b>, goodwill\n\n\n2. <i>x</i>");
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0][0], json!({ "t": "love", "b": true, "i": false }));
    }

    /// The PDF panel renders its preview again after every edit: the same excerpts are charged
    /// once, not on every render, so editing a large study folder never pauses reading app-wide.
    #[test]
    fn preview_charges_each_excerpt_once() {
        let render = |blocks: std::ops::Range<i64>| {
            let mut gate = Gate::default();
            for b in blocks {
                gate.work(7, b, (0, 300));
            }
            gate.decide(Mode::Preview).unwrap();
            gate
        };
        for _ in 0..200 {
            let mut gate = render(0..140);
            assert_eq!(gate.work_range(7, 3, (0, 300)), Some((0, 300)), "the preview shows the excerpt");
        }
        assert_eq!(guard::read_units_recorded(ReadKind::Excerpt), 140);
        render(0..141);
        assert_eq!(guard::read_units_recorded(ReadKind::Excerpt), 141, "only the new excerpt is charged");
    }

    #[test]
    fn sentence_window() {
        let text: Vec<char> = "Erster Satz. Wie Joh. 3,16 sagt, liebt Gott die Welt. Dritter Satz.".chars().collect();
        let (s, e) = sentence_range(&text, 17, 26);
        let got: String = text[s..e].iter().collect();
        assert_eq!(got, "Wie Joh. 3,16 sagt, liebt Gott die Welt.");
    }
}
