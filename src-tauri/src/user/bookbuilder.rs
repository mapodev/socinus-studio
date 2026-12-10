//! Book builder (V030-PLAN F17): the user composes an own book from ordered blocks — headings, own
//! text (a small Markdown subset: `**bold**`, `*italic*`, `- ` and `1. ` lists), Bible blocks
//! (passages in one or more editions, side by side or one after the other), work quotes and page
//! breaks — and prints it through the Typst pipeline (`pdf::data::book`).
//!
//! Content protection: a Bible block stores canon ID ranges and edition codes, a quote block a work
//! [`Anchor`]; never any Bible or work text. Texts are fetched and passed through the export guard
//! only when the book is typeset. Included in `.szbackup` (`backup.rs`, field `books`).

use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{now_ms, Anchor, Result, UserError};

/// Schema step, appended at the end of `schema::MIGRATIONS` (always the last step, V13 after F2 V11 and F10 V12; the lead renumbers it when merging).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE book_project (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       subtitle   TEXT NOT NULL DEFAULT '' CHECK (length(subtitle) <= 300),
       author     TEXT NOT NULL DEFAULT '' CHECK (length(author) <= 200),
       lang       TEXT NOT NULL DEFAULT 'de' CHECK (lang IN ('de', 'en', 'pl')),
       page_size  TEXT NOT NULL DEFAULT 'a5' CHECK (page_size IN ('a4', 'a5', '6x9', '5x8')),
       font       TEXT NOT NULL DEFAULT 'atkinson' CHECK (font IN ('sans', 'atkinson', 'serif')),
       toc        INTEGER NOT NULL DEFAULT 1 CHECK (toc IN (0, 1)),
       cover      INTEGER NOT NULL DEFAULT 1 CHECK (cover IN (0, 1)),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE TABLE book_block (
       id         INTEGER PRIMARY KEY,
       project_id INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       kind       TEXT NOT NULL CHECK (kind IN ('heading', 'text', 'bible', 'quote', 'pageBreak')),
       data       TEXT NOT NULL CHECK (json_valid(data) AND length(data) <= 65536),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE INDEX book_block_project_idx ON book_block (project_id, position)",
    "CREATE TRIGGER book_project_delete_blocks AFTER DELETE ON book_project
     BEGIN DELETE FROM book_block WHERE project_id = OLD.id; END",
];

/// Most books kept.
pub const MAX_PROJECTS: i64 = 200;
/// Most blocks of one book.
pub const MAX_BLOCKS: i64 = 1000;
/// Most passages of one Bible block.
pub const MAX_PASSAGES: usize = 20;
/// Most editions of one Bible block (side by side: [`MAX_PARALLEL`]).
pub const MAX_VERSIONS: usize = 6;
pub const MAX_PARALLEL: usize = 4;
const MAX_TITLE: usize = 200;
const MAX_SUBTITLE: usize = 300;
const MAX_AUTHOR: usize = 200;
const MAX_HEADING: usize = 300;
/// Characters of one text block or quote note.
pub const MAX_TEXT: usize = 20_000;
const MAX_CANON: i64 = 99_999_999;

// ---- types ------------------------------------------------------------------------------------

/// A Bible passage as canon ID range (`BBCCCVVV`, inclusive; whole chapter `…999`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passage {
    pub from: i64,
    pub to: i64,
}

/// How the editions of a Bible block are set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Layout {
    /// One edition after the other.
    #[default]
    Sequential,
    /// Side by side, verses aligned.
    Parallel,
}

fn yes() -> bool {
    true
}

fn one() -> u8 {
    1
}

/// Content of a block. References only: no Bible or work text is ever stored.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BlockData {
    Heading {
        text: String,
        #[serde(default = "one")]
        level: u8,
    },
    /// Own text, Markdown subset (see module docs).
    Text { text: String },
    Bible {
        passages: Vec<Passage>,
        versions: Vec<String>,
        #[serde(default)]
        layout: Layout,
        #[serde(default = "yes")]
        verse_numbers: bool,
    },
    /// A work passage (anchor only) with an optional own comment.
    Quote {
        anchor: Anchor,
        #[serde(default)]
        note: String,
    },
    PageBreak,
}

fn too_long(s: &str, max: usize) -> bool {
    s.chars().count() > max
}

impl BlockData {
    pub fn kind(&self) -> &'static str {
        match self {
            BlockData::Heading { .. } => "heading",
            BlockData::Text { .. } => "text",
            BlockData::Bible { .. } => "bible",
            BlockData::Quote { .. } => "quote",
            BlockData::PageBreak => "pageBreak",
        }
    }

    /// Checks limits and references; trims what the user typed around headings.
    pub fn validated(mut self) -> Result<BlockData> {
        let bad = |m: &str| Err(UserError::Invalid(m.into()));
        match &mut self {
            BlockData::Heading { text, level } => {
                *text = text.trim().to_string();
                if too_long(text, MAX_HEADING) || !(1..=2).contains(level) {
                    return bad("invalid heading");
                }
            }
            BlockData::Text { text } => {
                if too_long(text, MAX_TEXT) {
                    return bad("text too long");
                }
            }
            BlockData::Bible { passages, versions, layout, .. } => {
                if passages.is_empty() || passages.len() > MAX_PASSAGES {
                    return bad("a Bible block needs 1–20 passages");
                }
                if passages.iter().any(|p| p.from < 1_000_000 || p.to < p.from || p.to > MAX_CANON) {
                    return bad("invalid Bible passage");
                }
                versions.dedup();
                let max = if *layout == Layout::Parallel { MAX_PARALLEL } else { MAX_VERSIONS };
                if versions.is_empty() || versions.len() > max || versions.iter().any(|v| v.is_empty() || v.len() > 32) {
                    return bad("invalid editions");
                }
            }
            BlockData::Quote { anchor, note } => {
                if !matches!(anchor, Anchor::Work { .. }) {
                    return bad("a quote block needs a work passage");
                }
                anchor.validate()?;
                if too_long(note, MAX_TEXT) {
                    return bad("note too long");
                }
            }
            BlockData::PageBreak => {}
        }
        Ok(self)
    }
}

/// Settings of a book (what the user edits in the settings form).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectInput {
    pub title: String,
    pub subtitle: String,
    pub author: String,
    /// `de` | `en` | `pl`: labels, book names and hyphenation.
    pub lang: String,
    /// `a4` | `a5` | `6x9` | `5x8`.
    pub page_size: String,
    /// `sans` (Inter) | `atkinson` (Atkinson Hyperlegible Next) | `serif` (Libertinus Serif).
    pub font: String,
    pub toc: bool,
    pub cover: bool,
}

impl Default for ProjectInput {
    fn default() -> Self {
        ProjectInput {
            title: String::new(),
            subtitle: String::new(),
            author: String::new(),
            lang: "de".into(),
            page_size: "a5".into(),
            font: "atkinson".into(),
            toc: true,
            cover: true,
        }
    }
}

impl ProjectInput {
    fn validated(mut self) -> Result<ProjectInput> {
        self.title = self.title.trim().to_string();
        self.subtitle = self.subtitle.trim().to_string();
        self.author = self.author.trim().to_string();
        let ok = !self.title.is_empty()
            && !too_long(&self.title, MAX_TITLE)
            && !too_long(&self.subtitle, MAX_SUBTITLE)
            && !too_long(&self.author, MAX_AUTHOR)
            && matches!(self.lang.as_str(), "de" | "en" | "pl")
            && matches!(self.page_size.as_str(), "a4" | "a5" | "6x9" | "5x8")
            && matches!(self.font.as_str(), "sans" | "atkinson" | "serif");
        if ok {
            Ok(self)
        } else {
            Err(UserError::Invalid("invalid book settings".into()))
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookProject {
    pub id: i64,
    #[serde(flatten)]
    pub settings: ProjectInput,
    pub block_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookBlock {
    pub id: i64,
    pub project_id: i64,
    pub position: i64,
    pub data: BlockData,
    pub created_at: i64,
    pub updated_at: i64,
}

// ---- projects ---------------------------------------------------------------------------------

const PROJECT_SELECT: &str = "SELECT p.id, p.title, p.subtitle, p.author, p.lang, p.page_size, p.font, p.toc, p.cover,
       (SELECT count(*) FROM book_block b WHERE b.project_id = p.id), p.created_at, p.updated_at
     FROM book_project p";

fn project_row(r: &Row<'_>) -> rusqlite::Result<BookProject> {
    Ok(BookProject {
        id: r.get(0)?,
        settings: ProjectInput {
            title: r.get(1)?,
            subtitle: r.get(2)?,
            author: r.get(3)?,
            lang: r.get(4)?,
            page_size: r.get(5)?,
            font: r.get(6)?,
            toc: r.get(7)?,
            cover: r.get(8)?,
        },
        block_count: r.get(9)?,
        created_at: r.get(10)?,
        updated_at: r.get(11)?,
    })
}

/// All books, most recently changed first.
pub fn projects(c: &Connection) -> Result<Vec<BookProject>> {
    let mut stmt = c.prepare(&format!("{PROJECT_SELECT} ORDER BY p.updated_at DESC, p.id DESC"))?;
    let rows = stmt.query_map([], project_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn get_project(c: &Connection, id: i64) -> Result<BookProject> {
    c.query_row(&format!("{PROJECT_SELECT} WHERE p.id = ?1"), [id], project_row).optional()?.ok_or(UserError::NotFound)
}

pub fn create_project(c: &Connection, input: ProjectInput) -> Result<BookProject> {
    let p = input.validated()?;
    let n: i64 = c.query_row("SELECT count(*) FROM book_project", [], |r| r.get(0))?;
    if n >= MAX_PROJECTS {
        return Err(UserError::Invalid(format!("at most {MAX_PROJECTS} books")));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO book_project (title, subtitle, author, lang, page_size, font, toc, cover, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![p.title, p.subtitle, p.author, p.lang, p.page_size, p.font, p.toc, p.cover, now],
    )?;
    get_project(c, c.last_insert_rowid())
}

pub fn update_project(c: &Connection, id: i64, input: ProjectInput) -> Result<BookProject> {
    let p = input.validated()?;
    let n = c.execute(
        "UPDATE book_project SET title = ?2, subtitle = ?3, author = ?4, lang = ?5, page_size = ?6, font = ?7, toc = ?8,
                cover = ?9, updated_at = ?10 WHERE id = ?1",
        params![id, p.title, p.subtitle, p.author, p.lang, p.page_size, p.font, p.toc, p.cover, now_ms()],
    )?;
    if n == 0 {
        return Err(UserError::NotFound);
    }
    get_project(c, id)
}

/// Deletes a book with its blocks (trigger).
pub fn delete_project(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM book_project WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

fn touch(c: &Connection, project_id: i64) -> Result<()> {
    c.execute("UPDATE book_project SET updated_at = ?2 WHERE id = ?1", params![project_id, now_ms()])?;
    Ok(())
}

// ---- blocks -----------------------------------------------------------------------------------

const BLOCK_SELECT: &str = "SELECT id, project_id, position, data, created_at, updated_at FROM book_block";

fn block_row(r: &Row<'_>) -> rusqlite::Result<(i64, i64, i64, String, i64, i64)> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
}

fn to_block((id, project_id, position, data, created_at, updated_at): (i64, i64, i64, String, i64, i64)) -> Result<BookBlock> {
    let data = serde_json::from_str(&data).map_err(|e| UserError::Format(format!("book block {id}: {e}")))?;
    Ok(BookBlock { id, project_id, position, data, created_at, updated_at })
}

fn encode(data: &BlockData) -> Result<String> {
    serde_json::to_string(data).map_err(|e| UserError::Invalid(e.to_string()))
}

/// The blocks of a book in order.
pub fn blocks(c: &Connection, project_id: i64) -> Result<Vec<BookBlock>> {
    let mut stmt = c.prepare(&format!("{BLOCK_SELECT} WHERE project_id = ?1 ORDER BY position, id"))?;
    let rows = stmt.query_map([project_id], block_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter().map(to_block).collect()
}

pub fn get_block(c: &Connection, id: i64) -> Result<BookBlock> {
    let row = c.query_row(&format!("{BLOCK_SELECT} WHERE id = ?1"), [id], block_row).optional()?.ok_or(UserError::NotFound)?;
    to_block(row)
}

fn block_ids(c: &Connection, project_id: i64) -> Result<Vec<i64>> {
    let mut stmt = c.prepare("SELECT id FROM book_block WHERE project_id = ?1 ORDER BY position, id")?;
    let ids = stmt.query_map([project_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(ids)
}

/// Writes positions 0..n in the given order; rows already in place are not touched (small undo
/// journal).
fn renumber(c: &Connection, ids: &[i64]) -> Result<()> {
    for (pos, id) in ids.iter().enumerate() {
        c.execute("UPDATE book_block SET position = ?2 WHERE id = ?1 AND position <> ?2", params![id, pos as i64])?;
    }
    Ok(())
}

/// Inserts blocks at index `at` (end if `None` or beyond); returns the new blocks.
pub fn add_blocks(c: &Connection, project_id: i64, at: Option<usize>, data: Vec<BlockData>) -> Result<Vec<BookBlock>> {
    get_project(c, project_id)?;
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let data = data.into_iter().map(BlockData::validated).collect::<Result<Vec<_>>>()?;
    let mut ids = block_ids(c, project_id)?;
    if ids.len() as i64 + data.len() as i64 > MAX_BLOCKS {
        return Err(UserError::Invalid(format!("at most {MAX_BLOCKS} blocks per book")));
    }
    let at = at.unwrap_or(ids.len()).min(ids.len());
    let now = now_ms();
    let mut new_ids = Vec::with_capacity(data.len());
    for (i, d) in data.iter().enumerate() {
        c.execute(
            "INSERT INTO book_block (project_id, position, kind, data, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![project_id, (at + i) as i64, d.kind(), encode(d)?, now],
        )?;
        new_ids.push(c.last_insert_rowid());
    }
    ids.splice(at..at, new_ids.iter().copied());
    renumber(c, &ids)?;
    touch(c, project_id)?;
    new_ids.into_iter().map(|id| get_block(c, id)).collect()
}

/// Replaces the content of a block (its kind may change too).
pub fn update_block(c: &Connection, id: i64, data: BlockData) -> Result<BookBlock> {
    update_block_from(c, id, data, None)
}

/// `update_block` for an editor whose edit started from `base`: refused when the block holds
/// something else by now (sync, undo, another window), so that is never overwritten unseen.
pub fn update_block_from(c: &Connection, id: i64, data: BlockData, base: Option<BlockData>) -> Result<BookBlock> {
    let d = data.validated()?;
    let b = get_block(c, id)?;
    if b.data == d {
        return Ok(b);
    }
    if base.is_some_and(|x| x != b.data) {
        return Err(UserError::ChangedElsewhere);
    }
    c.execute("UPDATE book_block SET kind = ?2, data = ?3, updated_at = ?4 WHERE id = ?1", params![id, d.kind(), encode(&d)?, now_ms()])?;
    touch(c, b.project_id)?;
    get_block(c, id)
}

pub fn delete_block(c: &Connection, id: i64) -> Result<()> {
    let b = get_block(c, id)?;
    c.execute("DELETE FROM book_block WHERE id = ?1", [id])?;
    renumber(c, &block_ids(c, b.project_id)?)?;
    touch(c, b.project_id)
}

/// New order of all blocks of a book (`ids` must be exactly its blocks).
pub fn reorder_blocks(c: &Connection, project_id: i64, ids: &[i64]) -> Result<()> {
    let mut present = block_ids(c, project_id)?;
    let mut asked = ids.to_vec();
    present.sort_unstable();
    asked.sort_unstable();
    if present != asked {
        return Err(UserError::Invalid("the new order must list every block of the book once".into()));
    }
    renumber(c, ids)?;
    touch(c, project_id)
}

// ---- backup -----------------------------------------------------------------------------------

/// A book in `.szbackup` (ids are local and not exported). Blocks stay JSON values, so a block
/// kind a later version adds is skipped on import instead of failing the whole book.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupBook {
    #[serde(flatten)]
    pub settings: ProjectInput,
    pub created_at: i64,
    pub updated_at: i64,
    pub blocks: Vec<serde_json::Value>,
}

pub fn export(c: &Connection) -> Result<Vec<BackupBook>> {
    projects(c)?
        .into_iter()
        .map(|p| {
            let blocks = blocks(c, p.id)?
                .into_iter()
                .map(|b| serde_json::to_value(b.data).map_err(|e| UserError::Format(e.to_string())))
                .collect::<Result<_>>()?;
            Ok(BackupBook { settings: p.settings, created_at: p.created_at, updated_at: p.updated_at, blocks })
        })
        .collect()
}

/// What became of a book from a backup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Merged {
    Added,
    /// An identical book (settings and blocks) exists already.
    Duplicate,
    /// Invalid settings, or the book limit is reached.
    Skipped,
}

/// Merges books from a backup. The existing books are read once and kept as fingerprints, so a
/// large backup costs one pass over each side.
pub struct Merger {
    seen: HashSet<[u8; 32]>,
    count: i64,
}

/// Fingerprint of a book: SHA-256 of its settings and blocks.
fn fingerprint(settings: &ProjectInput, blocks: &[BlockData]) -> [u8; 32] {
    Sha256::digest(serde_json::to_string(&(settings, blocks)).unwrap_or_default().as_bytes()).into()
}

impl Merger {
    pub fn new(c: &Connection) -> Result<Merger> {
        let mut seen = HashSet::new();
        let list = projects(c)?;
        for p in &list {
            let data: Vec<BlockData> = blocks(c, p.id)?.into_iter().map(|b| b.data).collect();
            seen.insert(fingerprint(&p.settings, &data));
        }
        Ok(Merger { seen, count: list.len() as i64 })
    }

    /// Adds a book of a backup file: one that cannot be read counts as skipped.
    pub fn add_value(&mut self, c: &Connection, value: &serde_json::Value) -> Result<Merged> {
        match BackupBook::deserialize(value) {
            Ok(book) => self.add(c, &book),
            Err(_) => Ok(Merged::Skipped),
        }
    }

    /// Adds `book` unless it is invalid, a duplicate or the limit is reached (an identical book
    /// counts as a duplicate also at the limit). Blocks that are unknown or invalid are left out.
    pub fn add(&mut self, c: &Connection, book: &BackupBook) -> Result<Merged> {
        let Ok(settings) = book.settings.clone().validated() else { return Ok(Merged::Skipped) };
        let blocks: Vec<BlockData> = book
            .blocks
            .iter()
            .filter_map(|v| serde_json::from_value::<BlockData>(v.clone()).ok())
            .filter_map(|b| b.validated().ok())
            .take(MAX_BLOCKS as usize)
            .collect();
        let print = fingerprint(&settings, &blocks);
        if self.seen.contains(&print) {
            return Ok(Merged::Duplicate);
        }
        if self.count >= MAX_PROJECTS {
            return Ok(Merged::Skipped);
        }
        self.seen.insert(print);
        c.execute(
            "INSERT INTO book_project (title, subtitle, author, lang, page_size, font, toc, cover, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                settings.title,
                settings.subtitle,
                settings.author,
                settings.lang,
                settings.page_size,
                settings.font,
                settings.toc,
                settings.cover,
                book.created_at,
                book.updated_at
            ],
        )?;
        let id = c.last_insert_rowid();
        for (pos, d) in blocks.iter().enumerate() {
            c.execute(
                "INSERT INTO book_block (project_id, position, kind, data, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![id, pos as i64, d.kind(), encode(d)?, book.updated_at],
            )?;
        }
        self.count += 1;
        Ok(Merged::Added)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;
    use crate::user::undo::{self, Act};

    fn bible(from: i64, to: i64, versions: &[&str], layout: Layout) -> BlockData {
        BlockData::Bible {
            passages: vec![Passage { from, to }],
            versions: versions.iter().map(|v| v.to_string()).collect(),
            layout,
            verse_numbers: true,
        }
    }

    fn work() -> Anchor {
        Anchor::Work { work_slug: "de-uno-deo".into(), lang: "de".into(), block_id: 7, char_start: 0, char_end: 300 }
    }

    fn input(title: &str) -> ProjectInput {
        ProjectInput { title: title.into(), ..ProjectInput::default() }
    }

    fn kinds(c: &Connection, id: i64) -> Vec<&'static str> {
        blocks(c, id).unwrap().iter().map(|b| b.data.kind()).collect()
    }

    /// Everything a book consists of, for before/after comparisons.
    fn snapshot(c: &Connection) -> Vec<(BookProject, Vec<BookBlock>)> {
        projects(c).unwrap().into_iter().map(|p| (p.clone(), blocks(c, p.id).unwrap())).collect()
    }

    #[test]
    fn blocks_are_added_moved_edited_and_deleted() {
        let c = open_memory().unwrap();
        let p = create_project(&c, input("  Mein Buch ")).unwrap();
        assert_eq!(p.settings.title, "Mein Buch");
        assert_eq!((p.settings.page_size.as_str(), p.settings.font.as_str(), p.settings.toc, p.settings.cover), ("a5", "atkinson", true, true));
        let added = add_blocks(
            &c,
            p.id,
            None,
            vec![
                BlockData::Heading { text: " Anfang ".into(), level: 1 },
                BlockData::Text { text: "Eigener **Text**.".into() },
                bible(43_001_001, 43_001_005, &["LUT1912", "PLBG"], Layout::Parallel),
            ],
        )
        .unwrap();
        assert_eq!(added.len(), 3);
        assert_eq!(added[0].data, BlockData::Heading { text: "Anfang".into(), level: 1 });
        // Insert in the middle.
        add_blocks(&c, p.id, Some(1), vec![BlockData::PageBreak]).unwrap();
        assert_eq!(kinds(&c, p.id), ["heading", "pageBreak", "text", "bible"]);
        let positions: Vec<i64> = blocks(&c, p.id).unwrap().iter().map(|b| b.position).collect();
        assert_eq!(positions, [0, 1, 2, 3]);
        // Reorder: bible first.
        let ids: Vec<i64> = blocks(&c, p.id).unwrap().iter().map(|b| b.id).collect();
        reorder_blocks(&c, p.id, &[ids[3], ids[0], ids[1], ids[2]]).unwrap();
        assert_eq!(kinds(&c, p.id), ["bible", "heading", "pageBreak", "text"]);
        assert!(reorder_blocks(&c, p.id, &[ids[0], ids[1]]).is_err(), "incomplete order");
        // Edit and delete.
        let b = update_block(&c, ids[2], BlockData::Text { text: "Neu".into() }).unwrap();
        assert_eq!(b.data, BlockData::Text { text: "Neu".into() });
        delete_block(&c, ids[1]).unwrap();
        assert_eq!(kinds(&c, p.id), ["bible", "heading", "text"], "the page break is gone");
        assert_eq!(get_project(&c, p.id).unwrap().block_count, 3);
        delete_project(&c, p.id).unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM book_block", [], |r| r.get::<_, i64>(0)).unwrap(), 0, "blocks cascade");
    }

    #[test]
    fn blocks_store_references_only_and_are_validated() {
        let c = open_memory().unwrap();
        let p = create_project(&c, input("B")).unwrap();
        let bad = [
            BlockData::Heading { text: "x".into(), level: 3 },
            bible(43_001_005, 43_001_001, &["LUT1912"], Layout::Sequential),
            bible(43_001_001, 43_001_005, &[], Layout::Sequential),
            bible(43_001_001, 43_001_005, &["A", "B", "C", "D", "E"], Layout::Parallel),
            BlockData::Quote { anchor: Anchor::Bible { version: None, canon_from: 43_001_001, canon_to: 43_001_001, word_from: None, word_to: None }, note: String::new() },
            BlockData::Text { text: "x".repeat(MAX_TEXT + 1) },
        ];
        for b in bad {
            assert!(add_blocks(&c, p.id, None, vec![b.clone()]).is_err(), "{b:?}");
        }
        add_blocks(&c, p.id, None, vec![BlockData::Quote { anchor: work(), note: "Mein Kommentar".into() }]).unwrap();
        let stored: String = c.query_row("SELECT data FROM book_block", [], |r| r.get(0)).unwrap();
        assert!(stored.contains("\"workSlug\":\"de-uno-deo\"") && !stored.contains("\"text\""), "{stored}");
        // Unknown JSON from the UI is refused, not stored.
        assert!(serde_json::from_str::<BlockData>(r#"{"kind":"bible","passages":[],"versions":[],"text":"x"}"#).is_ok_and(|b| b.validated().is_err()));
        assert!(update_project(&c, p.id, ProjectInput { page_size: "a3".into(), ..input("B") }).is_err());
        assert!(update_project(&c, p.id, ProjectInput { title: "  ".into(), ..input("B") }).is_err());
    }

    #[test]
    fn backup_roundtrip_skips_identical_books() {
        let c = open_memory().unwrap();
        let p = create_project(&c, ProjectInput { author: "Ich".into(), page_size: "6x9".into(), font: "serif".into(), ..input("Psalmen") }).unwrap();
        add_blocks(&c, p.id, None, vec![bible(19_023_000, 19_023_999, &["LUT1912"], Layout::Sequential), BlockData::Quote { anchor: work(), note: String::new() }]).unwrap();
        let data = export(&c).unwrap();
        let other = open_memory().unwrap();
        let mut m = Merger::new(&other).unwrap();
        assert_eq!(m.add(&other, &data[0]).unwrap(), Merged::Added);
        assert_eq!(m.add(&other, &data[0]).unwrap(), Merged::Duplicate, "identical book not added twice");
        assert_eq!(Merger::new(&other).unwrap().add(&other, &data[0]).unwrap(), Merged::Duplicate, "also against stored books");
        assert_eq!(export(&other).unwrap(), data);
    }

    /// A book with invalid settings is skipped, a block kind of a later version is left out, and
    /// at the book limit an identical book is a duplicate, any other one skipped.
    #[test]
    fn backup_import_skips_invalid_books_and_unknown_blocks() {
        let c = open_memory().unwrap();
        let mut m = Merger::new(&c).unwrap();
        let book = |title: &str, blocks: Vec<serde_json::Value>| BackupBook { settings: input(title), created_at: 1, updated_at: 2, blocks };
        let bad = BackupBook { settings: ProjectInput { page_size: "a3".into(), ..input("Falsch") }, created_at: 1, updated_at: 2, blocks: vec![] };
        assert_eq!(m.add(&c, &bad).unwrap(), Merged::Skipped);
        let future = book(
            "Zukunft",
            vec![
                serde_json::json!({ "kind": "heading", "text": "A", "level": 1 }),
                serde_json::json!({ "kind": "video", "url": "x" }),
                serde_json::json!({ "kind": "bible", "passages": [], "versions": ["LUT1912"] }),
            ],
        );
        assert_eq!(m.add(&c, &future).unwrap(), Merged::Added);
        let id = projects(&c).unwrap()[0].id;
        assert_eq!(blocks(&c, id).unwrap().iter().map(|b| b.data.kind()).collect::<Vec<_>>(), ["heading"]);
        let mut full = Merger::new(&c).unwrap();
        full.count = MAX_PROJECTS;
        assert_eq!(full.add(&c, &future).unwrap(), Merged::Duplicate);
        assert_eq!(full.add(&c, &book("Voll", vec![])).unwrap(), Merged::Skipped);
        assert_eq!(full.add_value(&c, &serde_json::json!({ "title": 3 })).unwrap(), Merged::Skipped);
        assert_eq!(projects(&c).unwrap().len(), 1);
    }

    #[test]
    fn undo_and_redo_of_each_mutation() {
        let mut c = open_memory().unwrap();
        let p = undo::action(&mut c, Act::new("undo.book.create"), |tx| create_project(tx, input("Buch"))).unwrap();
        let added = undo::action(&mut c, Act::new("undo.book.add-blocks"), |tx| {
            add_blocks(tx, p.id, None, vec![BlockData::Heading { text: "A".into(), level: 1 }, BlockData::Text { text: "t".into() }, BlockData::PageBreak])
        })
        .unwrap();
        let ids: Vec<i64> = added.iter().map(|b| b.id).collect();
        type Op = Box<dyn Fn(&Connection) -> Result<()>>;
        let (pid, a, b, d) = (p.id, ids[0], ids[1], ids[2]);
        let ops: Vec<(&str, Op)> = vec![
            ("undo.book.edit", Box::new(move |c| update_project(c, pid, ProjectInput { cover: false, ..input("Neu") }).map(drop))),
            ("undo.book.edit-block", Box::new(move |c| update_block(c, b, BlockData::Text { text: "u".into() }).map(drop))),
            ("undo.book.move-block", Box::new(move |c| reorder_blocks(c, pid, &[d, a, b]))),
            ("undo.book.delete-block", Box::new(move |c| delete_block(c, a))),
            ("undo.book.delete", Box::new(move |c| delete_project(c, pid))),
        ];
        for (key, op) in ops {
            let before = snapshot(&c);
            undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
            let after = snapshot(&c);
            assert_ne!(before, after, "{key} changed nothing");
            undo::undo_step(&mut c, None).unwrap().unwrap_or_else(|| panic!("{key} has an undo step"));
            assert_eq!(snapshot(&c), before, "{key} undone");
            undo::redo_step(&mut c, None).unwrap().unwrap_or_else(|| panic!("{key} has a redo step"));
            assert_eq!(snapshot(&c), after, "{key} redone");
        }
    }

    /// Deleting a book removes its blocks through the schema trigger; the undo journal records
    /// the cascade, so undo brings back book and blocks in order, and redo removes both again.
    #[test]
    fn deleting_a_book_with_its_blocks_round_trips() {
        let mut c = open_memory().unwrap();
        let p = undo::action(&mut c, Act::new("undo.book.create"), |tx| create_project(tx, input("Kaskade"))).unwrap();
        undo::action(&mut c, Act::new("undo.book.add-blocks"), |tx| {
            add_blocks(tx, p.id, None, vec![BlockData::Heading { text: "A".into(), level: 1 }, bible(43_001_001, 43_001_005, &["LUT1912", "PLBG"], Layout::Parallel), BlockData::PageBreak])
        })
        .unwrap();
        let before = snapshot(&c);
        let count = |c: &Connection| c.query_row("SELECT count(*) FROM book_block", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count(&c), 3);
        undo::action(&mut c, Act::new("undo.book.delete"), |tx| delete_project(tx, p.id)).unwrap();
        assert_eq!((projects(&c).unwrap().len(), count(&c)), (0, 0), "blocks cascade");
        undo::undo_step(&mut c, None).unwrap().expect("the delete is undone");
        assert_eq!(snapshot(&c), before, "book and blocks are back in order");
        undo::redo_step(&mut c, None).unwrap().expect("the delete is redone");
        assert_eq!((projects(&c).unwrap().len(), count(&c)), (0, 0));
        // And the block delete alone, for real.
        undo::undo_step(&mut c, None).unwrap().expect("undo again");
        let id = blocks(&c, p.id).unwrap()[1].id;
        undo::action(&mut c, Act::new("undo.book.delete-block"), |tx| delete_block(tx, id)).unwrap();
        assert_eq!(count(&c), 2);
        undo::undo_step(&mut c, None).unwrap().expect("the block delete is undone");
        assert_eq!(snapshot(&c), before);
    }
}
