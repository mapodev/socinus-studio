//! Audiobook library in `user.db` (ADR 0011, plan 1.0.0 AB1; schema V26): the tables of the
//! Socinus Bible app (`FORMAT.md` steps 8 and 11) as rowid tables (the undo journal needs them),
//! with Studio's additions: where each part lies (`location`, `stored` = copied into the audiobook
//! store or kept in place), its container and codec, the canonical `book_key` next to the key of
//! the delivery held (`delivery_key`, the app's key of exactly these files) and the comparison key
//! of the tags (`match_key`, for "replace files").
//!
//! Times are milliseconds. Chapters are local to their part; `audiobook_state.position_ms` is global
//! over the parts of the delivery held. The audio files are never read or written here
//! (`audiobooks::import` copies them, the commands delete them).

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};
use serde::Serialize;

use super::{now_ms, Result, UserError};
use crate::audiobooks::listening::{BookInfo, Slice};
use crate::audiobooks::Chapter;

/// Schema step V26 (appended to `schema::MIGRATIONS`).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE audiobook (
       id             TEXT PRIMARY KEY CHECK (length(id) = 32),
       book_key       TEXT NOT NULL UNIQUE,
       delivery_key   TEXT NOT NULL,
       match_key      TEXT,
       catalog_id     TEXT,
       work_slug      TEXT,
       lang           TEXT,
       title          TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
       author         TEXT CHECK (author IS NULL OR length(author) <= 2000),
       total_ms       INTEGER NOT NULL CHECK (total_ms > 0),
       delivery       TEXT NOT NULL CHECK (delivery IN ('complete', 'parts')),
       chapter_source TEXT NOT NULL,
       cover          TEXT CHECK (cover IS NULL OR cover IN ('catalog', 'file')),
       created_at     INTEGER NOT NULL,
       updated_at     INTEGER NOT NULL,
       finished_at    INTEGER)",
    "CREATE TABLE audiobook_part (
       audiobook_id TEXT NOT NULL,
       part_no      INTEGER NOT NULL CHECK (part_no >= 1),
       file_fp      TEXT NOT NULL,
       duration_ms  INTEGER NOT NULL CHECK (duration_ms > 0),
       size_bytes   INTEGER NOT NULL CHECK (size_bytes >= 0),
       file_name    TEXT NOT NULL,
       location     TEXT NOT NULL,
       stored       INTEGER NOT NULL CHECK (stored IN (0, 1)),
       container    TEXT NOT NULL,
       codec        TEXT NOT NULL,
       PRIMARY KEY (audiobook_id, part_no))",
    "CREATE TABLE audiobook_chapter (
       audiobook_id TEXT NOT NULL,
       part_no      INTEGER NOT NULL,
       idx          INTEGER NOT NULL CHECK (idx >= 0),
       start_ms     INTEGER NOT NULL CHECK (start_ms >= 0),
       end_ms       INTEGER NOT NULL,
       title        TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 500),
       PRIMARY KEY (audiobook_id, part_no, idx),
       CHECK (end_ms >= start_ms))",
    "CREATE TABLE audiobook_state (
       audiobook_id   TEXT PRIMARY KEY,
       position_ms    INTEGER NOT NULL DEFAULT 0 CHECK (position_ms >= 0),
       rate           REAL NOT NULL DEFAULT 1.0 CHECK (rate >= 0.25 AND rate <= 4.0),
       paused_at      INTEGER,
       last_played_at INTEGER,
       updated_at     INTEGER NOT NULL)",
    "CREATE TABLE audiobook_bookmark (
       id           TEXT PRIMARY KEY CHECK (length(id) = 32),
       audiobook_id TEXT NOT NULL,
       position_ms  INTEGER NOT NULL CHECK (position_ms >= 0),
       note         TEXT CHECK (note IS NULL OR length(note) <= 2000),
       created_at   INTEGER NOT NULL)",
    "CREATE INDEX audiobook_bookmark_book_idx ON audiobook_bookmark (audiobook_id, position_ms)",
    "CREATE TRIGGER audiobook_delete_children AFTER DELETE ON audiobook
     BEGIN
       DELETE FROM audiobook_part WHERE audiobook_id = OLD.id;
       DELETE FROM audiobook_chapter WHERE audiobook_id = OLD.id;
       DELETE FROM audiobook_state WHERE audiobook_id = OLD.id;
       DELETE FROM audiobook_bookmark WHERE audiobook_id = OLD.id;
     END",
    // Listening statistics (the app's step 11, ADR 0098): no foreign keys, they outlive a book.
    "CREATE TABLE listening_day (
       day         TEXT NOT NULL,
       book_key    TEXT NOT NULL,
       chapter_idx INTEGER NOT NULL,
       listened_ms INTEGER NOT NULL DEFAULT 0 CHECK (listened_ms >= 0),
       content_ms  INTEGER NOT NULL DEFAULT 0 CHECK (content_ms >= 0),
       PRIMARY KEY (day, book_key, chapter_idx))",
    "CREATE TABLE listening_book (
       book_key    TEXT PRIMARY KEY,
       title       TEXT NOT NULL,
       author      TEXT,
       total_ms    INTEGER NOT NULL,
       finished_at INTEGER,
       updated_at  INTEGER NOT NULL)",
];

/// Longest bookmark note (characters).
pub const MAX_NOTE: usize = 2_000;
/// Most bookmarks of one book.
pub const MAX_BOOKMARKS: i64 = 5_000;
/// Most books one list returns.
pub const MAX_BOOKS: i64 = 10_000;

/// A new 32-hex-digit id.
pub fn new_id() -> String {
    hex::encode(rand::random::<[u8; 16]>())
}

/// Shape of an id (32 lower-case hex digits).
pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn invalid(what: &str) -> UserError {
    UserError::Invalid(format!("[audiobook:invalid] {what}"))
}

/// A part to write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPart {
    pub file_fp: String,
    pub duration_ms: u64,
    pub size_bytes: u64,
    /// Original file name (display only).
    pub file_name: String,
    /// Stored: the file name inside the book's folder; kept in place: the absolute path.
    pub location: String,
    pub stored: bool,
    pub container: String,
    pub codec: String,
    /// Chapters local to the part.
    pub chapters: Vec<Chapter>,
}

/// A book to write (insert, or the new delivery of a replace).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewBook {
    pub id: String,
    pub book_key: String,
    pub delivery_key: String,
    pub match_key: Option<String>,
    pub catalog_id: Option<String>,
    pub work_slug: Option<String>,
    pub lang: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub delivery: String,
    pub chapter_source: String,
    pub cover: Option<String>,
    pub parts: Vec<NewPart>,
}

impl NewBook {
    pub fn total_ms(&self) -> u64 {
        self.parts.iter().map(|p| p.duration_ms).sum()
    }
}

fn insert_parts(tx: &Transaction, id: &str, parts: &[NewPart]) -> Result<()> {
    let mut part = tx.prepare("INSERT INTO audiobook_part (audiobook_id, part_no, file_fp, duration_ms, size_bytes, file_name, location, stored, container, codec) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)")?;
    let mut chapter = tx.prepare("INSERT INTO audiobook_chapter (audiobook_id, part_no, idx, start_ms, end_ms, title) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
    for (i, p) in parts.iter().enumerate() {
        let no = i as i64 + 1;
        part.execute(params![id, no, p.file_fp, p.duration_ms as i64, p.size_bytes as i64, p.file_name, p.location, p.stored, p.container, p.codec])?;
        for (idx, c) in p.chapters.iter().enumerate() {
            chapter.execute(params![id, no, idx as i64, c.start_ms as i64, c.end_ms as i64, c.title])?;
        }
    }
    Ok(())
}

fn check_book(b: &NewBook) -> Result<()> {
    if !valid_id(&b.id) || b.parts.is_empty() || b.total_ms() == 0 || b.title.trim().is_empty() {
        return Err(invalid("book without id, parts or title"));
    }
    Ok(())
}

/// Inserts a book with its parts, chapters and a fresh state (position 0).
pub fn insert_book(tx: &Transaction, b: &NewBook) -> Result<()> {
    check_book(b)?;
    let now = now_ms();
    tx.execute(
        "INSERT INTO audiobook (id, book_key, delivery_key, match_key, catalog_id, work_slug, lang, title, author, total_ms, delivery, chapter_source, cover, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
        params![b.id, b.book_key, b.delivery_key, b.match_key, b.catalog_id, b.work_slug, b.lang, b.title, b.author, b.total_ms() as i64, b.delivery, b.chapter_source, b.cover, now],
    )?;
    insert_parts(tx, &b.id, &b.parts)?;
    tx.execute("INSERT INTO audiobook_state (audiobook_id, position_ms, rate, updated_at) VALUES (?1, 0, 1.0, ?2)", params![b.id, now])?;
    Ok(())
}

/// Replaces the delivery of book `b.id` (its parts, chapters, keys and total) and sets the position
/// converted to the new delivery (the same place: its time stays, so it never beats a newer place of
/// another device, AB4); bookmarks are moved by `bookmark_map`. Returns the old parts (the
/// caller deletes their stored files after the commit).
pub fn replace_delivery(tx: &Transaction, b: &NewBook, position_ms: u64, bookmark_map: &dyn Fn(u64) -> u64) -> Result<Vec<PartRow>> {
    check_book(b)?;
    let old = parts_of(tx, &b.id)?;
    if old.is_empty() && !exists(tx, &b.id)? {
        return Err(UserError::Invalid("[audiobook:not-found] book".into()));
    }
    let now = now_ms();
    tx.execute("DELETE FROM audiobook_chapter WHERE audiobook_id = ?1", [&b.id])?;
    tx.execute("DELETE FROM audiobook_part WHERE audiobook_id = ?1", [&b.id])?;
    insert_parts(tx, &b.id, &b.parts)?;
    tx.execute(
        "UPDATE audiobook SET book_key = ?2, delivery_key = ?3, match_key = ?4, total_ms = ?5, delivery = ?6, chapter_source = ?7,
           cover = coalesce(?8, cover), updated_at = ?9 WHERE id = ?1",
        params![b.id, b.book_key, b.delivery_key, b.match_key, b.total_ms() as i64, b.delivery, b.chapter_source, b.cover, now],
    )?;
    let total = b.total_ms();
    tx.execute(
        "INSERT INTO audiobook_state (audiobook_id, position_ms, rate, updated_at) VALUES (?1, ?2, 1.0, ?3)
         ON CONFLICT (audiobook_id) DO UPDATE SET position_ms = excluded.position_ms",
        params![b.id, position_ms.min(total) as i64, now],
    )?;
    let marks: Vec<(String, i64)> = tx.prepare("SELECT id, position_ms FROM audiobook_bookmark WHERE audiobook_id = ?1")?.query_map([&b.id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    for (id, pos) in marks {
        tx.execute("UPDATE audiobook_bookmark SET position_ms = ?2 WHERE id = ?1", params![id, bookmark_map(pos.max(0) as u64).min(total) as i64])?;
    }
    Ok(old)
}

fn exists(c: &Connection, id: &str) -> Result<bool> {
    Ok(c.query_row("SELECT 1 FROM audiobook WHERE id = ?1", [id], |_| Ok(())).optional()?.is_some())
}

/// Deletes a book (parts, chapters, state and bookmarks with it; the statistics stay). Returns its
/// parts so the caller can delete the stored files.
pub fn delete_book(tx: &Transaction, id: &str) -> Result<Vec<PartRow>> {
    let parts = parts_of(tx, id)?;
    if tx.execute("DELETE FROM audiobook WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(parts)
}

/// A stored part.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartRow {
    pub part_no: u32,
    pub file_fp: String,
    pub duration_ms: u64,
    pub size_bytes: u64,
    pub file_name: String,
    #[serde(skip)]
    pub location: String,
    pub stored: bool,
    pub container: String,
    pub codec: String,
}

fn part_row(r: &Row) -> rusqlite::Result<PartRow> {
    Ok(PartRow {
        part_no: r.get::<_, i64>(0)? as u32,
        file_fp: r.get(1)?,
        duration_ms: r.get::<_, i64>(2)?.max(0) as u64,
        size_bytes: r.get::<_, i64>(3)?.max(0) as u64,
        file_name: r.get(4)?,
        location: r.get(5)?,
        stored: r.get(6)?,
        container: r.get(7)?,
        codec: r.get(8)?,
    })
}

/// The parts of a book in playback order.
pub fn parts_of(c: &Connection, id: &str) -> Result<Vec<PartRow>> {
    let mut stmt = c.prepare("SELECT part_no, file_fp, duration_ms, size_bytes, file_name, location, stored, container, codec FROM audiobook_part WHERE audiobook_id = ?1 ORDER BY part_no")?;
    let rows = stmt.query_map([id], part_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// A chapter with its part and its start on the book's global timeline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterRow {
    pub part_no: u32,
    pub idx: u32,
    pub start_ms: u64,
    pub end_ms: u64,
    /// Start on the global timeline (sum of the earlier parts + local start).
    pub global_start_ms: u64,
    pub title: String,
}

/// The chapters of a book in order, with global starts.
pub fn chapters_of(c: &Connection, id: &str) -> Result<Vec<ChapterRow>> {
    let parts = parts_of(c, id)?;
    let mut offsets = std::collections::HashMap::new();
    let mut at = 0u64;
    for p in &parts {
        offsets.insert(p.part_no, at);
        at += p.duration_ms;
    }
    let mut stmt = c.prepare("SELECT part_no, idx, start_ms, end_ms, title FROM audiobook_chapter WHERE audiobook_id = ?1 ORDER BY part_no, idx")?;
    let rows = stmt
        .query_map([id], |r| {
            let part_no = r.get::<_, i64>(0)? as u32;
            let start_ms = r.get::<_, i64>(2)?.max(0) as u64;
            Ok(ChapterRow { part_no, idx: r.get::<_, i64>(1)? as u32, start_ms, end_ms: r.get::<_, i64>(3)?.max(0) as u64, global_start_ms: 0, title: r.get(4)? })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().map(|mut ch| {
        ch.global_start_ms = offsets.get(&ch.part_no).copied().unwrap_or(0) + ch.start_ms;
        ch
    }).collect())
}

/// A book in the library list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookRow {
    pub id: String,
    pub book_key: String,
    pub delivery_key: String,
    #[serde(skip)]
    pub match_key: Option<String>,
    pub catalog_id: Option<String>,
    pub work_slug: Option<String>,
    pub lang: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub total_ms: u64,
    pub delivery: String,
    pub chapter_source: String,
    pub cover: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub finished_at: Option<i64>,
    pub position_ms: u64,
    pub rate: f64,
    pub last_played_at: Option<i64>,
    pub parts: u32,
    pub chapters: u32,
}

const BOOK_COLUMNS: &str = "a.id, a.book_key, a.delivery_key, a.match_key, a.catalog_id, a.work_slug, a.lang, a.title, a.author, a.total_ms, a.delivery, a.chapter_source, a.cover,
    a.created_at, a.updated_at, a.finished_at, coalesce(s.position_ms, 0), coalesce(s.rate, 1.0), s.last_played_at,
    (SELECT count(*) FROM audiobook_part p WHERE p.audiobook_id = a.id), (SELECT count(*) FROM audiobook_chapter c WHERE c.audiobook_id = a.id)";

fn book_row(r: &Row) -> rusqlite::Result<BookRow> {
    Ok(BookRow {
        id: r.get(0)?,
        book_key: r.get(1)?,
        delivery_key: r.get(2)?,
        match_key: r.get(3)?,
        catalog_id: r.get(4)?,
        work_slug: r.get(5)?,
        lang: r.get(6)?,
        title: r.get(7)?,
        author: r.get(8)?,
        total_ms: r.get::<_, i64>(9)?.max(0) as u64,
        delivery: r.get(10)?,
        chapter_source: r.get(11)?,
        cover: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
        finished_at: r.get(15)?,
        position_ms: r.get::<_, i64>(16)?.max(0) as u64,
        rate: r.get(17)?,
        last_played_at: r.get(18)?,
        parts: r.get::<_, i64>(19)? as u32,
        chapters: r.get::<_, i64>(20)? as u32,
    })
}

/// All books, the last played first, then the newest.
pub fn list(c: &Connection) -> Result<Vec<BookRow>> {
    let sql = format!("SELECT {BOOK_COLUMNS} FROM audiobook a LEFT JOIN audiobook_state s ON s.audiobook_id = a.id ORDER BY coalesce(s.last_played_at, 0) DESC, a.created_at DESC, a.id LIMIT {MAX_BOOKS}");
    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map([], book_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// One book.
pub fn get(c: &Connection, id: &str) -> Result<BookRow> {
    let sql = format!("SELECT {BOOK_COLUMNS} FROM audiobook a LEFT JOIN audiobook_state s ON s.audiobook_id = a.id WHERE a.id = ?1");
    c.query_row(&sql, [id], book_row).optional()?.ok_or(UserError::NotFound)
}

/// A book as the import compares it with new files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LibraryBook {
    pub id: String,
    pub title: String,
    pub book_key: String,
    pub match_key: Option<String>,
    pub total_ms: u64,
    pub fingerprints: Vec<String>,
}

/// Every book with its part fingerprints (for duplicate and replace detection).
pub fn library_index(c: &Connection) -> Result<Vec<LibraryBook>> {
    let mut stmt = c.prepare("SELECT id, title, book_key, match_key, total_ms FROM audiobook ORDER BY id")?;
    let books = stmt
        .query_map([], |r| Ok(LibraryBook { id: r.get(0)?, title: r.get(1)?, book_key: r.get(2)?, match_key: r.get(3)?, total_ms: r.get::<_, i64>(4)?.max(0) as u64, fingerprints: Vec::new() }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut fps = c.prepare("SELECT file_fp FROM audiobook_part WHERE audiobook_id = ?1 ORDER BY part_no")?;
    books
        .into_iter()
        .map(|mut b| {
            b.fingerprints = fps.query_map([&b.id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(b)
        })
        .collect()
}

// ------------------------------------------------------------------------------------- bookmarks

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub audiobook_id: String,
    pub position_ms: u64,
    pub note: Option<String>,
    pub created_at: i64,
}

fn clean_note(note: Option<&str>) -> Result<Option<String>> {
    let Some(note) = note else { return Ok(None) };
    let trimmed = note.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_NOTE {
        return Err(invalid("note longer than 2000 characters"));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn bookmarks(c: &Connection, audiobook_id: &str) -> Result<Vec<Bookmark>> {
    let mut stmt = c.prepare(&format!("SELECT id, audiobook_id, position_ms, note, created_at FROM audiobook_bookmark WHERE audiobook_id = ?1 ORDER BY position_ms, created_at, id LIMIT {MAX_BOOKMARKS}"))?;
    let rows = stmt
        .query_map([audiobook_id], |r| Ok(Bookmark { id: r.get(0)?, audiobook_id: r.get(1)?, position_ms: r.get::<_, i64>(2)?.max(0) as u64, note: r.get(3)?, created_at: r.get(4)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Adds a bookmark at `position_ms` (clamped to the book's length) with an optional note.
pub fn add_bookmark(c: &Connection, audiobook_id: &str, position_ms: u64, note: Option<&str>) -> Result<Bookmark> {
    let note = clean_note(note)?;
    let total: i64 = c.query_row("SELECT total_ms FROM audiobook WHERE id = ?1", [audiobook_id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)?;
    let count: i64 = c.query_row("SELECT count(*) FROM audiobook_bookmark WHERE audiobook_id = ?1", [audiobook_id], |r| r.get(0))?;
    if count >= MAX_BOOKMARKS {
        return Err(invalid("too many bookmarks"));
    }
    let b = Bookmark { id: new_id(), audiobook_id: audiobook_id.to_string(), position_ms: position_ms.min(total.max(0) as u64), note, created_at: now_ms() };
    c.execute("INSERT INTO audiobook_bookmark (id, audiobook_id, position_ms, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5)", params![b.id, b.audiobook_id, b.position_ms as i64, b.note, b.created_at])?;
    Ok(b)
}

pub fn set_bookmark_note(c: &Connection, id: &str, note: Option<&str>) -> Result<Bookmark> {
    let note = clean_note(note)?;
    if c.execute("UPDATE audiobook_bookmark SET note = ?2 WHERE id = ?1", params![id, note])? == 0 {
        return Err(UserError::NotFound);
    }
    c.query_row("SELECT id, audiobook_id, position_ms, note, created_at FROM audiobook_bookmark WHERE id = ?1", [id], |r| {
        Ok(Bookmark { id: r.get(0)?, audiobook_id: r.get(1)?, position_ms: r.get::<_, i64>(2)?.max(0) as u64, note: r.get(3)?, created_at: r.get(4)? })
    })
    .map_err(Into::into)
}

pub fn delete_bookmark(c: &Connection, id: &str) -> Result<()> {
    if c.execute("DELETE FROM audiobook_bookmark WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

// 1.0.0 features: playback state and listening statistics of the player (AB2)

/// The saved playback state of a book.
#[derive(Debug, Clone, PartialEq)]
pub struct StateRow {
    pub position_ms: u64,
    pub rate: f64,
    pub paused_at: Option<i64>,
    pub last_played_at: Option<i64>,
    pub updated_at: i64,
}

pub fn state_of(c: &Connection, id: &str) -> Result<Option<StateRow>> {
    Ok(c
        .query_row("SELECT position_ms, rate, paused_at, last_played_at, updated_at FROM audiobook_state WHERE audiobook_id = ?1", [id], |r| {
            Ok(StateRow { position_ms: r.get::<_, i64>(0)?.max(0) as u64, rate: r.get(1)?, paused_at: r.get(2)?, last_played_at: r.get(3)?, updated_at: r.get(4)? })
        })
        .optional()?)
}

/// Writes the player's state of book `id` (nothing when the book is gone): the speed within the
/// stored range, `last_played_at` kept when none is given.
pub fn save_state(c: &Connection, id: &str, position_ms: u64, rate: f64, paused_at: Option<i64>, last_played_at: Option<i64>, now: i64) -> Result<()> {
    let rate = if rate.is_finite() { rate.clamp(0.25, 4.0) } else { 1.0 };
    c.execute(
        "INSERT INTO audiobook_state (audiobook_id, position_ms, rate, paused_at, last_played_at, updated_at)
         SELECT ?1, min(?2, a.total_ms), ?3, ?4, ?5, ?6 FROM audiobook a WHERE a.id = ?1
         ON CONFLICT (audiobook_id) DO UPDATE SET position_ms = excluded.position_ms, rate = excluded.rate, paused_at = excluded.paused_at,
           last_played_at = coalesce(excluded.last_played_at, audiobook_state.last_played_at), updated_at = excluded.updated_at",
        params![id, position_ms.min(i64::MAX as u64) as i64, rate, paused_at, last_played_at, now],
    )?;
    Ok(())
}

/// The book was heard to its end (`at`), or is played again from the start (`None`). The
/// statistics keep the first end of a book (the app's `MARK_FINISHED`).
pub fn set_finished(c: &Connection, id: &str, book: &BookInfo, at: Option<i64>) -> Result<()> {
    c.execute("UPDATE audiobook SET finished_at = ?2 WHERE id = ?1", params![id, at])?;
    if let Some(at) = at {
        c.execute(
            "INSERT INTO listening_book (book_key, title, author, total_ms, finished_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT (book_key) DO UPDATE SET finished_at = coalesce(listening_book.finished_at, excluded.finished_at), updated_at = excluded.updated_at",
            params![book.book_key, book.title, book.author, book.total_ms.min(i64::MAX as u64) as i64, at],
        )?;
    }
    Ok(())
}

/// Adds listening time per day and chapter (the app's `ADD_DAY`) and records the books it belongs
/// to (`UPSERT_BOOK`): the statistics outlive a deleted book.
pub fn add_listening(tx: &Transaction, slices: &[Slice], books: &[BookInfo], now: i64) -> Result<()> {
    let mut day = tx.prepare_cached(
        "INSERT INTO listening_day (day, book_key, chapter_idx, listened_ms, content_ms) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (day, book_key, chapter_idx) DO UPDATE SET listened_ms = listening_day.listened_ms + excluded.listened_ms,
           content_ms = listening_day.content_ms + excluded.content_ms",
    )?;
    for s in slices.iter().filter(|s| s.listened_ms > 0 || s.content_ms > 0) {
        day.execute(params![s.day, s.book_key, s.chapter_idx, s.listened_ms.max(0), s.content_ms.max(0)])?;
    }
    let mut book = tx.prepare_cached(
        "INSERT INTO listening_book (book_key, title, author, total_ms, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (book_key) DO UPDATE SET title = excluded.title, author = excluded.author, total_ms = excluded.total_ms, updated_at = excluded.updated_at",
    )?;
    for b in books {
        book.execute(params![b.book_key, b.title, b.author, b.total_ms.min(i64::MAX as u64) as i64, now])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;

    pub(crate) fn book(id: &str, key: &str, parts: &[(u64, &[(u64, u64)])]) -> NewBook {
        NewBook {
            id: id.into(),
            book_key: key.into(),
            delivery_key: key.into(),
            match_key: Some("buch\u{0}autor".into()),
            catalog_id: None,
            work_slug: None,
            lang: None,
            title: "Buch".into(),
            author: Some("Autor".into()),
            delivery: if parts.len() == 1 { "complete" } else { "parts" }.into(),
            chapter_source: "none".into(),
            cover: None,
            parts: parts
                .iter()
                .enumerate()
                .map(|(i, (ms, chapters))| NewPart {
                    file_fp: format!("v1:{i}:{key}"),
                    duration_ms: *ms,
                    size_bytes: 10,
                    file_name: format!("teil{i}.m4b"),
                    location: format!("{:03}.m4b", i + 1),
                    stored: true,
                    container: "mp4".into(),
                    codec: "aac".into(),
                    chapters: chapters.iter().map(|&(s, e)| Chapter { start_ms: s, end_ms: e, title: format!("K{s}") }).collect(),
                })
                .collect(),
        }
    }

    fn id(n: u8) -> String {
        format!("{n:0>32}")
    }

    #[test]
    fn insert_list_get_and_delete() {
        let mut c = open_memory().unwrap();
        let tx = c.transaction().unwrap();
        insert_book(&tx, &book(&id(1), "sha256:a", &[(1000, &[(0, 400), (400, 1000)]), (2000, &[(0, 2000)])])).unwrap();
        tx.commit().unwrap();
        let rows = list(&c).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].total_ms, rows[0].parts, rows[0].chapters, rows[0].position_ms), (3000, 2, 3, 0));
        let chapters = chapters_of(&c, &id(1)).unwrap();
        assert_eq!(chapters.iter().map(|ch| ch.global_start_ms).collect::<Vec<_>>(), vec![0, 400, 1000]);
        assert_eq!(library_index(&c).unwrap()[0].fingerprints, vec!["v1:0:sha256:a", "v1:1:sha256:a"]);
        // The key is unique.
        let tx = c.transaction().unwrap();
        assert!(insert_book(&tx, &book(&id(2), "sha256:a", &[(5, &[])])).is_err());
        drop(tx);
        add_bookmark(&c, &id(1), 99_999, Some("  Notiz ")).unwrap();
        let tx = c.transaction().unwrap();
        let parts = delete_book(&tx, &id(1)).unwrap();
        tx.commit().unwrap();
        assert_eq!(parts.len(), 2);
        for table in ["audiobook", "audiobook_part", "audiobook_chapter", "audiobook_state", "audiobook_bookmark"] {
            let n: i64 = c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0, "{table}");
        }
        let tx = c.transaction().unwrap();
        assert!(matches!(delete_book(&tx, &id(1)), Err(UserError::NotFound)));
    }

    #[test]
    fn replace_keeps_the_book_and_moves_position_and_bookmarks() {
        let mut c = open_memory().unwrap();
        let tx = c.transaction().unwrap();
        insert_book(&tx, &book(&id(1), "catalog:w:de", &[(10_000, &[(0, 10_000)])])).unwrap();
        tx.commit().unwrap();
        let mark = add_bookmark(&c, &id(1), 8_000, None).unwrap();
        let mut next = book(&id(1), "catalog:w:de", &[(4_000, &[(0, 4_000)]), (5_000, &[(0, 5_000)])]);
        next.delivery_key = "catalog:w:de@9".into();
        let tx = c.transaction().unwrap();
        let old = replace_delivery(&tx, &next, 7_000, &|p| p - 1_000).unwrap();
        tx.commit().unwrap();
        assert_eq!(old.len(), 1);
        let row = get(&c, &id(1)).unwrap();
        assert_eq!((row.total_ms, row.parts, row.position_ms, row.delivery_key.as_str()), (9_000, 2, 7_000, "catalog:w:de@9"));
        assert_eq!(bookmarks(&c, &id(1)).unwrap()[0].position_ms, 7_000);
        assert_eq!(bookmarks(&c, &id(1)).unwrap()[0].id, mark.id);
    }

    #[test]
    fn bookmark_notes_are_bounded() {
        let mut c = open_memory().unwrap();
        let tx = c.transaction().unwrap();
        insert_book(&tx, &book(&id(1), "k", &[(1000, &[])])).unwrap();
        tx.commit().unwrap();
        let b = add_bookmark(&c, &id(1), 500, Some("x")).unwrap();
        assert!(set_bookmark_note(&c, &b.id, Some(&"ä".repeat(MAX_NOTE + 1))).is_err());
        assert_eq!(set_bookmark_note(&c, &b.id, Some(&"ä".repeat(MAX_NOTE))).unwrap().note.unwrap().chars().count(), MAX_NOTE);
        assert_eq!(set_bookmark_note(&c, &b.id, Some("   ")).unwrap().note, None);
        assert!(matches!(add_bookmark(&c, &id(9), 1, None), Err(UserError::NotFound)));
        delete_bookmark(&c, &b.id).unwrap();
        assert!(bookmarks(&c, &id(1)).unwrap().is_empty());
    }

    #[test]
    fn migration_is_v26_and_keeps_older_data() {
        use crate::user::schema::{current_version, MIGRATIONS};
        let at = MIGRATIONS.iter().position(|m| *m == MIGRATION).expect("registered");
        assert_eq!(at + 1, 26, "audiobooks are schema V26");
        assert!(current_version() >= 26);
        // A V25 database migrates: the audiobook tables appear, the data before stays.
        let mut c = Connection::open_in_memory().unwrap();
        {
            let tx = c.transaction().unwrap();
            for s in &MIGRATIONS[..25] {
                for ddl in *s {
                    tx.execute_batch(ddl).unwrap();
                }
            }
            tx.execute("INSERT INTO schema_version (version) VALUES (25)", []).unwrap();
            tx.execute("INSERT INTO bookmark (canon_id, label, created_at) VALUES (1001001, 'x', 1)", []).ok();
            tx.commit().unwrap();
        }
        crate::user::migrate(&mut c).unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), current_version());
        let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE name LIKE 'audiobook%' OR name LIKE 'listening%'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 9 + 5, "7 tables, the bookmark index and the delete trigger; V28: the sync records, the cut tables, the waiting bookmarks and the declined offers with their delete trigger");
    }

    #[test]
    fn the_player_state_is_saved_only_for_existing_books() {
        let mut c = open_memory().unwrap();
        let tx = c.transaction().unwrap();
        insert_book(&tx, &book(&id(1), "k", &[(10_000, &[])])).unwrap();
        tx.commit().unwrap();
        save_state(&c, &id(1), 4_000, 9.0, Some(50), Some(60), 70).unwrap();
        assert_eq!(state_of(&c, &id(1)).unwrap(), Some(StateRow { position_ms: 4_000, rate: 4.0, paused_at: Some(50), last_played_at: Some(60), updated_at: 70 }));
        // No `last_played_at`: the earlier one stays; the position never passes the end.
        save_state(&c, &id(1), 99_000, 1.5, None, None, 80).unwrap();
        assert_eq!(state_of(&c, &id(1)).unwrap(), Some(StateRow { position_ms: 10_000, rate: 1.5, paused_at: None, last_played_at: Some(60), updated_at: 80 }));
        assert_eq!(get(&c, &id(1)).unwrap().position_ms, 10_000);
        // A deleted book gets no state back.
        save_state(&c, &id(9), 1, 1.0, None, None, 90).unwrap();
        assert_eq!(state_of(&c, &id(9)).unwrap(), None);
    }

    #[test]
    fn listening_adds_up_and_keeps_the_first_end() {
        use crate::audiobooks::listening::{BookInfo, Slice};
        let mut c = open_memory().unwrap();
        let tx = c.transaction().unwrap();
        insert_book(&tx, &book(&id(1), "k", &[(10_000, &[])])).unwrap();
        tx.commit().unwrap();
        let info = BookInfo { book_key: "k".into(), title: "Buch".into(), author: None, total_ms: 10_000 };
        let slice = |chapter_idx, listened_ms, content_ms| Slice { day: "2027-01-15".into(), book_key: "k".into(), chapter_idx, listened_ms, content_ms };
        for _ in 0..2 {
            let tx = c.transaction().unwrap();
            add_listening(&tx, &[slice(0, 1_000, 1_500), slice(1, 200, 300), slice(2, 0, 0)], std::slice::from_ref(&info), 5).unwrap();
            tx.commit().unwrap();
        }
        let rows: Vec<(u32, i64, i64)> = c.prepare("SELECT chapter_idx, listened_ms, content_ms FROM listening_day ORDER BY chapter_idx").unwrap().query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(rows, [(0, 2_000, 3_000), (1, 400, 600)]);
        set_finished(&c, &id(1), &info, Some(100)).unwrap();
        set_finished(&c, &id(1), &info, None).unwrap();
        assert_eq!(get(&c, &id(1)).unwrap().finished_at, None, "played again");
        set_finished(&c, &id(1), &info, Some(200)).unwrap();
        assert_eq!(get(&c, &id(1)).unwrap().finished_at, Some(200));
        let first: Option<i64> = c.query_row("SELECT finished_at FROM listening_book WHERE book_key = 'k'", [], |r| r.get(0)).unwrap();
        assert_eq!(first, Some(100), "the statistics keep the first end");
        // The statistics outlive the book.
        let tx = c.transaction().unwrap();
        delete_book(&tx, &id(1)).unwrap();
        tx.commit().unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM listening_day", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
    }
}
