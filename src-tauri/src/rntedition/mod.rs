//! Reading edition of the Racovian New Testament 1630 as PDF or EPUB 3 (FEATURES B31b, A10).
//!
//! The RNT is a free edition since 2026-12-14 (ADR 0010), but its transcription and notes stay
//! "all rights reserved" (`CONTENT-LICENSE.md`): the program may hand out what its export features
//! permit. Owner decision 2026-12-17 (FEATURES B31b): the reading edition may hold the **whole NT
//! in one file** ([`MAX_VERSES`], an explicit bound just above the edition's 7,986 verses) and
//! carries the edition's **own front matter** (`version_intro`: preface, title page of 1630, address
//! to the reader, notes on the signs and abbreviations; [`Layout::preface`]), released by the
//! guard ([`crate::guard::check_edition_matter`]) like the verses.
//!
//! Flow: the UI sends only book numbers and layout options ([`EditionRequest`]). [`load`] checks
//! them, asks the export guard for the verses ([`crate::guard::evaluate_export`]: free, so nothing
//! is counted, but the guard decides what leaves) and reads exactly the granted verses with their
//! headings, paragraphs, italics and the edition's own marginal notes. [`pdf`] typesets that with
//! the Typst template `rnt-edition.typ`, [`epub`] writes an EPUB 3. Both are deterministic: the
//! same request on the same content gives the same bytes.

pub mod epub;
pub mod pdf;

#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::content::{ContentError, ContentStore, Db, Result};
use crate::guard::{self, ExportKind, ExportRequest, ExportSource, PendingExport};
use crate::pdf::{Lang, Paper};

/// Edition code (`version.code`).
pub const VERSION: &str = "RNT1630";
/// Verses per export: the whole NT of the edition (7,986 verses in the package of 2026-12) with a
/// little room, and no more (owner decision 2026-12-17; before it 2,600, a few books).
pub const MAX_VERSES: usize = 8000;
/// Front matter: parts at most, characters per part (the longest, the address to the reader, has
/// about 26,000 in its JSON) and blocks per part. Longer parts are cut.
const MAX_FRONT_PARTS: usize = 12;
const MAX_FRONT_CHARS: usize = 60_000;
const MAX_FRONT_BLOCKS: usize = 600;
/// First and last NT book number.
pub const NT_FIRST: i64 = 40;
pub const NT_LAST: i64 = 66;
/// Characters of one note or heading (longer ones are cut; the data has none that long).
const MAX_NOTE_CHARS: usize = 4000;
/// Note mark letters as printed in 1630 (same as the reader).
const NOTE_LETTERS: &[u8] = b"abcdefghiklmnopqrstuxyz";

/// Output format.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    Pdf,
    Epub,
}

impl Format {
    /// File kind of the save ticket and extension.
    pub fn kind(self) -> &'static str {
        match self {
            Format::Pdf => "pdf",
            Format::Epub => "epub",
        }
    }
}

/// How verse numbers are shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum VerseNumbers {
    /// In the line, as small figures.
    Inline,
    /// Raised.
    #[default]
    Superscript,
    /// No verse numbers (chapter numbers stay).
    None,
}

/// Where the RNT's marginal notes go.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum NotePlacement {
    /// At the foot of the page (PDF) or after each chapter as pop-up notes (EPUB).
    #[default]
    Footnotes,
    /// After each book.
    Endnotes,
    /// Left out.
    None,
}

/// Layout options of the dialog.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Layout {
    /// Body size in points (clamped to 8–16).
    pub font_size: f64,
    /// One or two columns (PDF only).
    pub columns: u8,
    pub paper: Paper,
    pub verse_numbers: VerseNumbers,
    /// Follow the paragraphs of the edition; otherwise one verse per line.
    pub paragraphs: bool,
    pub notes: NotePlacement,
    /// The edition's section headings and chapter summaries.
    pub headings: bool,
    /// The edition's front matter (`version_intro`) before the books.
    pub preface: bool,
}

impl Default for Layout {
    fn default() -> Self {
        Layout {
            font_size: 10.5,
            columns: 1,
            paper: Paper::A4,
            verse_numbers: VerseNumbers::Superscript,
            paragraphs: true,
            notes: NotePlacement::Footnotes,
            headings: true,
            preface: true,
        }
    }
}

impl Layout {
    pub fn font_size(&self) -> f64 {
        if self.font_size.is_finite() {
            self.font_size.clamp(8.0, 16.0)
        } else {
            10.5
        }
    }

    pub fn columns(&self) -> u8 {
        if self.columns == 2 {
            2
        } else {
            1
        }
    }
}

/// What the UI asks for: books and options only, never text.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditionRequest {
    /// NT book numbers (40–66); exported in canonical order.
    pub books: Vec<i64>,
    pub format: Format,
    #[serde(default)]
    pub lang: Lang,
    #[serde(default)]
    pub layout: Layout,
}

/// The checked book list: unique, NT only, canonical order.
pub fn validate(request: &EditionRequest) -> Result<Vec<i64>> {
    if request.books.is_empty() {
        return Err(err("[rnt-edition-scope] choose at least one book"));
    }
    if request.books.len() > (NT_LAST - NT_FIRST + 1) as usize {
        return Err(err("[rnt-edition-scope] too many books"));
    }
    let mut books = request.books.clone();
    books.sort_unstable();
    books.dedup();
    if books.len() != request.books.len() {
        return Err(err("[rnt-edition-scope] a book is named twice"));
    }
    if books.iter().any(|b| !(NT_FIRST..=NT_LAST).contains(b)) {
        return Err(err("[rnt-edition-scope] only books of the New Testament"));
    }
    Ok(books)
}

fn err(msg: &str) -> ContentError {
    ContentError::Other(msg.to_string())
}

// ---------------------------------------------------------------------------------------------
// The loaded edition

/// A piece of verse text.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "k", rename_all = "camelCase")]
pub enum Piece {
    /// Text, italic where the edition sets it apart.
    Text { t: String, i: bool },
    /// The mark of note `n` (index into [`Book::notes`]).
    Note { n: usize },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verse {
    pub n: i64,
    pub canon_id: i64,
    /// A new paragraph starts with this verse.
    pub para: bool,
    /// Headings before the verse (`kind`, text).
    pub headings: Vec<(String, String)>,
    pub pieces: Vec<Piece>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub n: i64,
    pub verses: Vec<Verse>,
}

/// A note of the edition.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// Reference of the note ("3,16 a").
    pub label: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Book {
    pub id: i64,
    pub name: String,
    pub chapters: Vec<Chapter>,
    pub notes: Vec<Note>,
}

/// Title, licence and attribution of the edition (`version` row).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditionMeta {
    pub title: String,
    pub text_lang: String,
    pub license: String,
    pub attribution: String,
}

/// One block of the front matter: a heading or a paragraph (plain text, set as text).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FrontBlock {
    /// `"h"` (heading) or `"p"`.
    pub k: &'static str,
    pub t: String,
    /// Centred in the source (title page).
    pub center: bool,
}

/// One part of the front matter (`version_intro` row).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FrontPart {
    pub kind: String,
    pub title: String,
    pub blocks: Vec<FrontBlock>,
}

/// A loaded edition: only granted verses.
#[derive(Debug)]
pub struct Edition {
    pub meta: EditionMeta,
    /// The edition's front matter (empty when not asked for or not in the data).
    pub front: Vec<FrontPart>,
    pub lang: Lang,
    pub layout: Layout,
    pub books: Vec<Book>,
    pub verse_count: usize,
    /// Export grant of the guard, counted when the file is written.
    pub charge: PendingExport,
}

/// Progress: `(phase, done, total)`; returns `false` to cancel.
pub type Progress<'a> = dyn FnMut(&'static str, u64, u64) -> bool + 'a;

/// Marker of a cancelled export.
pub const CANCELLED: &str = "[rnt-edition-cancelled]";

fn cancelled() -> ContentError {
    err(CANCELLED)
}

// ---------------------------------------------------------------------------------------------
// Info for the dialog

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookInfo {
    pub id: i64,
    pub name: String,
    pub verses: usize,
    pub notes: usize,
}

/// What the dialog shows: the books with their sizes and which optional parts the data has.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditionInfo {
    pub meta: EditionMeta,
    pub books: Vec<BookInfo>,
    pub max_verses: usize,
    pub has_notes: bool,
    pub has_headings: bool,
    pub has_paragraphs: bool,
    /// Book introductions: the data has none per book (checked 2026-12-17, FEATURES L61).
    pub has_intros: bool,
    /// The edition's front matter (`version_intro`), exported before the books (owner decision
    /// 2026-12-17).
    pub has_preface: bool,
    /// The whole NT fits one file ([`MAX_VERSES`], owner decision 2026-12-17).
    pub whole_nt: bool,
}

fn has_table(c: &Connection, name: &str) -> bool {
    c.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [name], |_| Ok(())).optional().ok().flatten().is_some()
}

fn version_row(c: &Connection) -> Result<(i64, EditionMeta)> {
    c.query_row("SELECT id, title, lang, license_text, attribution FROM version WHERE code = ?1", [VERSION], |r| {
        Ok((r.get(0)?, EditionMeta { title: r.get(1)?, text_lang: r.get(2)?, license: r.get(3)?, attribution: r.get(4)? }))
    })
    .optional()?
    .ok_or_else(|| err("[rnt-edition-missing] the Racovian NT is not in the content package"))
}

/// Book names in the document language (book table of the package that holds the RNT).
fn book_names(c: &Connection, lang: Lang) -> Result<BTreeMap<i64, String>> {
    let pl = has_table(c, "book_name");
    let sql = if pl {
        "SELECT b.id, b.name_de, b.name_en, (SELECT n.name FROM book_name n WHERE n.book_id = b.id AND n.lang = 'pl') FROM book b WHERE b.id BETWEEN 40 AND 66"
    } else {
        "SELECT b.id, b.name_de, b.name_en, NULL FROM book b WHERE b.id BETWEEN 40 AND 66"
    };
    let mut stmt = c.prepare(sql)?;
    let rows = stmt.query_map([], |r| {
        let (de, en, pl): (String, String, Option<String>) = (r.get(1)?, r.get(2)?, r.get(3)?);
        let name = match lang {
            Lang::De => de,
            Lang::En => en,
            Lang::Pl => pl.unwrap_or(en),
        };
        Ok((r.get::<_, i64>(0)?, name))
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn count_by_book(c: &Connection, sql: &str, vid: i64) -> Result<BTreeMap<i64, usize>> {
    let mut stmt = c.prepare(sql)?;
    let rows = stmt.query_map([vid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)? as usize)))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn table_has_rows(c: &Connection, table: &str, vid: i64) -> Result<bool> {
    if !has_table(c, table) {
        return Ok(false);
    }
    Ok(c.query_row(&format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE version_id = ?1)"), [vid], |r| r.get::<_, bool>(0))?)
}

/// Book names: from `bible.szdb` (which has the Polish names) when it is open, else from the
/// package that holds the RNT.
fn names_of(store: &ContentStore, lang: Lang) -> Result<BTreeMap<i64, String>> {
    if store.has(Db::Bible) {
        if let Ok(names) = store.with(Db::Bible, |c| book_names(c, lang)) {
            if !names.is_empty() {
                return Ok(names);
            }
        }
    }
    store.with(Db::Library, |c| book_names(c, lang))
}

/// Books and parts of the edition for the dialog.
pub fn info(store: &ContentStore, lang: Lang) -> Result<EditionInfo> {
    let names = names_of(store, lang)?;
    store.with(Db::Library, |c| {
        let (vid, meta) = version_row(c)?;
        let verses = count_by_book(c, "SELECT local_book, count(*) FROM verse WHERE version_id = ?1 AND local_book BETWEEN 40 AND 66 GROUP BY local_book", vid)?;
        let notes = if has_table(c, "verse_note") {
            count_by_book(c, "SELECT local_book, count(*) FROM verse_note WHERE version_id = ?1 GROUP BY local_book", vid)?
        } else {
            BTreeMap::new()
        };
        let total: usize = verses.values().sum();
        let books = verses
            .iter()
            .map(|(&id, &n)| BookInfo { id, name: names.get(&id).cloned().unwrap_or_else(|| id.to_string()), verses: n, notes: notes.get(&id).copied().unwrap_or(0) })
            .collect();
        Ok(EditionInfo {
            meta,
            books,
            max_verses: MAX_VERSES,
            has_notes: !notes.is_empty(),
            has_headings: table_has_rows(c, "verse_heading", vid)?,
            has_paragraphs: table_has_rows(c, "verse_layout", vid)?,
            has_intros: false,
            has_preface: table_has_rows(c, "version_intro", vid)?,
            whole_nt: total <= MAX_VERSES,
        })
    })
}

// ---------------------------------------------------------------------------------------------
// Loading

struct RawNote {
    verse: i64,
    anchor: Option<i64>,
    text: String,
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max).collect();
        out.push('…');
        out
    }
}

/// UTF-16 offset (the data's offsets, as the reader uses them) → byte index in `s`, clamped.
fn byte_at(s: &str, utf16: i64) -> usize {
    if utf16 <= 0 {
        return 0;
    }
    let mut units = 0i64;
    for (i, ch) in s.char_indices() {
        if units >= utf16 {
            return i;
        }
        units += ch.len_utf16() as i64;
    }
    s.len()
}

/// Splits a verse into text pieces (italic spans) with note marks at their offsets; notes without
/// an offset (and offsets past the end) stand after the text.
fn pieces(text: &str, italics: &[(i64, i64)], marks: &[(Option<i64>, usize)]) -> Vec<Piece> {
    let mut cuts: Vec<usize> = vec![0, text.len()];
    for &(s, e) in italics {
        cuts.push(byte_at(text, s));
        cuts.push(byte_at(text, e));
    }
    for (a, _) in marks {
        if let Some(a) = a {
            cuts.push(byte_at(text, *a));
        }
    }
    cuts.sort_unstable();
    cuts.dedup();
    let italic_at = |b: usize| italics.iter().any(|&(s, e)| byte_at(text, s) <= b && b < byte_at(text, e));
    let mut out = Vec::new();
    for w in cuts.windows(2) {
        let (a, b) = (w[0], w[1]);
        for (at, n) in marks {
            if at.is_some_and(|x| byte_at(text, x) == a) && a < text.len() {
                out.push(Piece::Note { n: *n });
            }
        }
        if b > a {
            let t = &text[a..b];
            let i = italic_at(a);
            match out.last_mut() {
                Some(Piece::Text { t: prev, i: pi }) if *pi == i => prev.push_str(t),
                _ => out.push(Piece::Text { t: t.to_string(), i }),
            }
        }
    }
    for (at, n) in marks {
        if at.is_none_or(|x| byte_at(text, x) >= text.len()) {
            out.push(Piece::Note { n: *n });
        }
    }
    out
}

/// Canon IDs of the selected books (what the guard is asked for).
fn canon_ids(c: &Connection, vid: i64, books: &[i64]) -> Result<Vec<i64>> {
    let mut stmt = c.prepare_cached("SELECT canon_id FROM verse WHERE version_id = ?1 AND local_book = ?2 ORDER BY local_chapter, local_verse")?;
    let mut out = Vec::new();
    for b in books {
        let rows = stmt.query_map(params![vid, b], |r| r.get::<_, i64>(0))?;
        for r in rows {
            out.push(r?);
        }
    }
    Ok(out)
}

/// Asks the export guard for the verses; returns the granted IDs and the pending charge.
fn grant(ids: Vec<i64>) -> Result<(HashSet<i64>, PendingExport)> {
    let request = ExportRequest { kind: ExportKind::Pdf, sources: vec![ExportSource::Bible { version: VERSION.into(), canon_ids: ids }] };
    let (grant, pending) = guard::evaluate_export(&request)?;
    let mut granted = HashSet::new();
    for s in grant.sources {
        if let ExportSource::Bible { version, canon_ids } = s {
            if version == VERSION {
                granted.extend(canon_ids);
            }
        }
    }
    Ok((granted, pending))
}

#[allow(clippy::too_many_arguments)]
/// Loads one chapter: verses (only granted ones), headings, paragraphs, italics and notes.
fn load_chapter(c: &Connection, vid: i64, book: i64, chapter: i64, layout: &Layout, granted: &HashSet<i64>, book_out: &mut Book, lang: Lang) -> Result<Chapter> {
    let p = params![vid, book, chapter];
    let mut stmt = c.prepare_cached(
        "SELECT local_verse, canon_id, text FROM verse WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 ORDER BY local_verse",
    )?;
    let raw: Vec<(i64, i64, String)> = stmt.query_map(p, |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<_, _>>()?;

    let mut headings: BTreeMap<i64, Vec<(String, String)>> = BTreeMap::new();
    if layout.headings && has_table(c, "verse_heading") {
        let mut stmt = c.prepare_cached(
            "SELECT local_verse, kind, text FROM verse_heading WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 ORDER BY local_verse, ordinal",
        )?;
        for row in stmt.query_map(p, |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))? {
            let (v, kind, text) = row?;
            headings.entry(v).or_default().push((kind, clip(text.trim(), MAX_NOTE_CHARS)));
        }
    }

    let mut paras: HashSet<i64> = HashSet::new();
    if has_table(c, "verse_layout") {
        let mut stmt = c.prepare_cached(
            "SELECT local_verse FROM verse_layout WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND starts = 1 AND char_offset = 0",
        )?;
        for row in stmt.query_map(p, |r| r.get::<_, i64>(0))? {
            paras.insert(row?);
        }
    }

    let mut italics: BTreeMap<i64, Vec<(i64, i64)>> = BTreeMap::new();
    if has_table(c, "verse_style") {
        let mut stmt = c.prepare_cached(
            "SELECT local_verse, char_start, char_end FROM verse_style WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 AND kind IN ('i', 'e') ORDER BY local_verse, ordinal",
        )?;
        for row in stmt.query_map(p, |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
            let (v, s, e) = row?;
            italics.entry(v).or_default().push((s, e));
        }
    }

    let mut notes: Vec<RawNote> = Vec::new();
    if layout.notes != NotePlacement::None && has_table(c, "verse_note") {
        let mut stmt = c.prepare_cached(
            "SELECT local_verse, char_offset, text FROM verse_note WHERE version_id = ?1 AND local_book = ?2 AND local_chapter = ?3 ORDER BY local_verse, ordinal",
        )?;
        for row in stmt.query_map(p, |r| Ok(RawNote { verse: r.get(0)?, anchor: r.get(1)?, text: r.get(2)? }))? {
            notes.push(row?);
        }
    }

    let sep = lang.cv_sep();
    let mut verses = Vec::with_capacity(raw.len());
    for (i, (n, canon_id, text)) in raw.into_iter().enumerate() {
        if !granted.contains(&canon_id) {
            continue;
        }
        let mut marks = Vec::new();
        let mut letter = 0usize;
        for note in notes.iter().filter(|x| x.verse == n) {
            let mark = if note.anchor.is_some() {
                let l = (NOTE_LETTERS[letter % NOTE_LETTERS.len()] as char).to_string();
                letter += 1;
                format!("{chapter}{sep}{n} {l}")
            } else {
                format!("{chapter}{sep}{n}")
            };
            marks.push((note.anchor, book_out.notes.len()));
            book_out.notes.push(Note { label: mark, text: clip(note.text.trim(), MAX_NOTE_CHARS) });
        }
        let text = text.trim_end().to_string();
        let ital = italics.get(&n).map(Vec::as_slice).unwrap_or(&[]);
        verses.push(Verse {
            n,
            canon_id,
            para: i == 0 || paras.contains(&n),
            headings: headings.remove(&n).unwrap_or_default(),
            pieces: pieces(&text, ital, &marks),
        });
    }
    Ok(Chapter { n: chapter, verses })
}

/// Blocks of one front-matter part (`{"blocks":[{"type","text","align"}]}`): headings
/// (`type` "h…"/"heading") and paragraphs, as plain text; bounded and cut ([`MAX_FRONT_CHARS`]).
fn front_blocks(json: &str) -> Vec<FrontBlock> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return Vec::new() };
    let mut left = MAX_FRONT_CHARS;
    let mut out = Vec::new();
    for b in v.get("blocks").and_then(|b| b.as_array()).into_iter().flatten().take(MAX_FRONT_BLOCKS) {
        let text = b.get("text").and_then(|t| t.as_str()).unwrap_or("").trim();
        if text.is_empty() {
            continue;
        }
        if left == 0 {
            break;
        }
        let t = clip(text, left);
        left = left.saturating_sub(t.chars().count());
        let ty = b.get("type").and_then(|t| t.as_str()).unwrap_or("p");
        let k = if ty.starts_with('h') { "h" } else { "p" };
        let center = b.get("align").and_then(|a| a.as_str()) == Some("center");
        out.push(FrontBlock { k, t, center });
    }
    out
}

/// The edition's front matter, released by the guard ([`guard::check_edition_matter`]).
fn load_front(c: &Connection, vid: i64) -> Result<Vec<FrontPart>> {
    if !has_table(c, "version_intro") {
        return Ok(Vec::new());
    }
    guard::check_edition_matter(VERSION)?;
    let mut stmt = c.prepare("SELECT kind, title, json FROM version_intro WHERE version_id = ?1 ORDER BY ordinal LIMIT ?2")?;
    let rows = stmt.query_map(params![vid, MAX_FRONT_PARTS as i64], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    let mut out = Vec::new();
    for r in rows {
        let (kind, title, json) = r?;
        let blocks = front_blocks(&json);
        if !blocks.is_empty() {
            out.push(FrontPart { kind, title: clip(&title, 200), blocks });
        }
    }
    Ok(out)
}

/// Checks the request, asks the guard and loads the granted verses of the chosen books.
/// `progress` is called once per chapter (`load`); returning `false` cancels ([`CANCELLED`]).
pub fn load(store: &ContentStore, request: &EditionRequest, progress: &mut Progress<'_>) -> Result<Edition> {
    let books = validate(request)?;
    let lang = request.lang;
    let layout = request.layout.clone();
    let names = names_of(store, lang)?;
    store.with(Db::Library, |c| {
        let (vid, meta) = version_row(c)?;
        let counts = count_by_book(c, "SELECT local_book, count(*) FROM verse WHERE version_id = ?1 AND local_book BETWEEN 40 AND 66 GROUP BY local_book", vid)?;
        let mut total = 0usize;
        for b in &books {
            match counts.get(b) {
                Some(&n) if n > 0 => total += n,
                _ => return Err(err("[rnt-edition-scope] a chosen book is not in the edition")),
            }
        }
        if total > MAX_VERSES {
            return Err(err(&format!("[rnt-edition-too-large] {total} verses; at most {MAX_VERSES} per export")));
        }
        let (granted, charge) = grant(canon_ids(c, vid, &books)?)?;
        let front = if layout.preface { load_front(c, vid)? } else { Vec::new() };

        let mut chapters_of = Vec::new();
        let mut stmt = c.prepare_cached("SELECT DISTINCT local_chapter FROM verse WHERE version_id = ?1 AND local_book = ?2 ORDER BY local_chapter")?;
        for b in &books {
            let ch: Vec<i64> = stmt.query_map(params![vid, b], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
            chapters_of.push(ch);
        }
        let all: u64 = chapters_of.iter().map(|c| c.len() as u64).sum();
        let mut done = 0u64;
        if !progress("load", 0, all) {
            return Err(cancelled());
        }
        let mut out = Vec::with_capacity(books.len());
        let mut verse_count = 0;
        for (b, chapters) in books.iter().zip(chapters_of) {
            let mut book = Book { id: *b, name: names.get(b).cloned().unwrap_or_else(|| b.to_string()), chapters: Vec::new(), notes: Vec::new() };
            for ch in chapters {
                let chapter = load_chapter(c, vid, *b, ch, &layout, &granted, &mut book, lang)?;
                verse_count += chapter.verses.len();
                if !chapter.verses.is_empty() {
                    book.chapters.push(chapter);
                }
                done += 1;
                if !progress("load", done, all) {
                    return Err(cancelled());
                }
            }
            out.push(book);
        }
        Ok(Edition { meta, front, lang, layout, books: out, verse_count, charge })
    })
}

// ---------------------------------------------------------------------------------------------
// Fixed texts (title page, contents, notes)

/// Localised fixed texts of both formats.
pub fn labels(lang: Lang) -> BTreeMap<&'static str, &'static str> {
    let pick = |t: [&'static str; 3]| match lang {
        Lang::De => t[0],
        Lang::En => t[1],
        Lang::Pl => t[2],
    };
    BTreeMap::from([
        ("kind", pick(["Leseausgabe", "Reading edition", "Wydanie do czytania"])),
        ("subtitle", pick(["Das Neue Testament, Raków 1630", "The New Testament, Raków 1630", "Nowy Testament, Raków 1630"])),
        ("contents", pick(["Inhalt", "Contents", "Spis treści"])),
        ("notes", pick(["Anmerkungen", "Notes", "Przypisy"])),
        ("chapter", pick(["Kapitel", "Chapter", "Rozdział"])),
        ("source", pick(["Quelle", "Source", "Źródło"])),
        ("license", pick(["Lizenz", "Licence", "Licencja"])),
        (
            "rights",
            pick([
                "Transkription und Anmerkungen: alle Rechte vorbehalten (CONTENT-LICENSE). Erstellt mit Socinus Studio zum persönlichen Lesen und Studium.",
                "Transcription and notes: all rights reserved (CONTENT-LICENSE). Made with Socinus Studio for personal reading and study.",
                "Transkrypcja i przypisy: wszelkie prawa zastrzeżone (CONTENT-LICENSE). Utworzono w Socinus Studio do osobistej lektury i studium.",
            ]),
        ),
        (
            "free",
            pick([
                "Der Rakówer NT 1630 ist in Socinus Studio seit dem 14. Dezember 2026 eine freie Ausgabe (ADR 0010).",
                "The Racovian NT 1630 is a free edition in Socinus Studio since 14 December 2026 (ADR 0010).",
                "Rakowski NT 1630 jest w Socinus Studio wolnym wydaniem od 14 grudnia 2026 (ADR 0010).",
            ]),
        ),
    ])
}

/// Title of the exported file and document: the books it holds ("Johannes; Römer").
pub fn scope_title(edition: &Edition) -> String {
    let names: Vec<&str> = edition.books.iter().map(|b| b.name.as_str()).collect();
    if names.len() <= 4 {
        names.join("; ")
    } else {
        format!("{} – {} ({})", names[0], names[names.len() - 1], names.len())
    }
}
