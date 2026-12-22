//! Audiobooks in backups (plan 1.0.0 AB4): the optional backup keys `audiobooks` and `listening` of
//! Socinus Bible (its `FORMAT.md`, format 3), which Studio writes and reads in the same shape, so a
//! phone backup restores here.
//!
//! - **`audiobooks`**: one entry per book, `{bookKey, catalogId, lang, workSlug, title, author,
//!   totalMs, positionMs, rate, finishedAt, updatedAt, bookmarks: [{positionMs, note, createdAt}]}`,
//!   times in milliseconds, positions on the timeline of the cut `bookKey` names (sync SPEC §7.11).
//!   Studio exports the records of every device (`audiobook_sync`) and each book it holds under its
//!   record of reference, the bookmarks converted to that cut.
//! - **Restoring** takes a record when its `updatedAt` is newer (the player resumes from it,
//!   `sync::newer`). A bookmark goes onto the book held here (once: the same time at the same place
//!   is the same bookmark) or waits in `audiobook_pending` until the book is imported.
//! - **`listening`**: `{days: [{day, bookKey, chapter, listenedMs, contentMs}], books: [{bookKey,
//!   title, author, totalMs, finishedAt}]}`. Merging keeps the larger value per row and the first
//!   end of a book; a replacing restore replaces the whole statistics. Broken rows are skipped.

use std::collections::BTreeMap;

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::sync::{self, Record};
use crate::user::audiobooks::{self as db, BookRow};
use crate::user::unread::Found;
use crate::user::{Result, UserError};

/// Most bookmarks waiting for their book.
const MAX_PENDING: i64 = 20_000;
/// Most statistics rows read from one backup.
const MAX_DAYS: usize = 500_000;
const MAX_STAT_BOOKS: usize = 10_000;
/// Most bookmarks read from one backup (all its books together).
const MAX_RESTORE_MARKS: usize = 100_000;
/// A restored bookmark is one already here when it has the same time and lies this close.
const SAME_BOOKMARK_MS: i64 = 1_000;

/// What a restore took.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Taken {
    /// Records taken (newer than the one here).
    pub places: usize,
    /// Bookmarks placed or waiting for their book.
    pub bookmarks: usize,
}

/// One bookmark of an entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mark {
    pub position_ms: u64,
    pub note: Option<String>,
    pub created_at: i64,
}

fn text(v: &Value, key: &str, max: usize) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && s.chars().count() <= max).map(str::to_string)
}

fn ms(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(Value::as_i64).filter(|t| *t >= 0)
}

/// A note as Studio keeps it: trimmed, empty is none, cut at 2,000 characters (as the app does).
fn note_of(v: &Value) -> Option<String> {
    let n = v.get("note").and_then(Value::as_str)?.trim();
    (!n.is_empty()).then(|| n.chars().take(db::MAX_NOTE).collect::<String>().trim_end().to_string())
}

/// An entry of `audiobooks` with its bookmarks; `None` when it cannot be read (no key or title, a
/// position or time that is not a number of milliseconds).
pub fn parse_entry(v: &Value) -> Option<(Record, Vec<Mark>)> {
    let book_key = v.get("bookKey").and_then(Value::as_str).filter(|k| !k.is_empty() && k.encode_utf16().count() <= 300)?.to_string();
    let title = text(v, "title", 300)?;
    let int = |key: &str| -> Option<u64> {
        match v.get(key) {
            None | Some(Value::Null) => Some(0),
            Some(x) => x.as_u64(),
        }
    };
    let rate = match v.get("rate") {
        None | Some(Value::Null) => 1.0,
        Some(x) => x.as_f64().filter(|r| r.is_finite() && *r > 0.0)?,
    };
    let finished_at = match v.get("finishedAt") {
        None | Some(Value::Null) => None,
        Some(x) => Some(x.as_i64().filter(|t| *t >= 0)?),
    };
    let record = Record {
        book_key,
        catalog_id: text(v, "catalogId", 300),
        title,
        author: text(v, "author", 300),
        lang: text(v, "lang", 8),
        work_slug: text(v, "workSlug", 100),
        total_ms: int("totalMs")?,
        position_ms: int("positionMs")?,
        rate_pct: sync::pct_of(rate),
        finished_at,
        updated_at: match v.get("updatedAt") {
            None | Some(Value::Null) => 0,
            Some(x) => x.as_i64().filter(|t| *t >= 0)?,
        },
    };
    let mut marks = Vec::new();
    for m in v.get("bookmarks").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter().take(db::MAX_BOOKMARKS as usize) {
        if let (Some(position_ms), Some(created_at)) = (m.get("positionMs").and_then(Value::as_u64), ms(m, "createdAt")) {
            marks.push(Mark { position_ms, note: note_of(m), created_at });
        }
    }
    Some((record, marks))
}

fn entry_of(r: &Record) -> Value {
    json!({
        "bookKey": r.book_key, "catalogId": r.catalog_id, "lang": r.lang, "workSlug": r.work_slug,
        "title": r.title, "author": r.author, "totalMs": r.total_ms, "positionMs": r.position_ms,
        "rate": f64::from(r.rate_pct) / 100.0, "finishedAt": r.finished_at, "updatedAt": r.updated_at,
        "bookmarks": [],
    })
}

fn add_mark(entry: &mut Value, position_ms: u64, note: Option<String>, created_at: i64) {
    if let Some(list) = entry["bookmarks"].as_array_mut() {
        list.push(json!({ "positionMs": position_ms, "note": note, "createdAt": created_at }));
    }
}

/// The record of reference of a book held here, from its own state (a book never played here
/// stands at its start with time 0, so it never wins over another device's place).
fn own_entry(c: &Connection, b: &BookRow, key: &str, position_ms: u64) -> Result<Record> {
    let total_ms = sync::timeline(c, b, key)?.and_then(|t| t.last().map(|s| s.end_ms)).unwrap_or(b.total_ms);
    let played = db::state_of(c, &b.id)?.filter(|_| b.last_played_at.is_some());
    Ok(Record {
        book_key: key.to_string(),
        catalog_id: b.catalog_id.clone(),
        title: b.title.clone(),
        author: b.author.clone(),
        lang: b.lang.clone(),
        work_slug: b.work_slug.clone(),
        total_ms,
        position_ms: if played.is_some() { position_ms.min(total_ms) } else { 0 },
        rate_pct: sync::pct_of(b.rate),
        finished_at: b.finished_at,
        updated_at: played.map_or(0, |s| s.updated_at),
    })
}

/// The `audiobooks` list of a backup, sorted by `bookKey`.
pub fn export(c: &Connection) -> Result<Vec<Value>> {
    let mut entries: BTreeMap<String, Value> = sync::all(c)?.iter().map(|r| (r.book_key.clone(), entry_of(r))).collect();
    for b in db::list(c)? {
        let (key, position) = sync::to_reference(c, &b, b.position_ms)?;
        if !entries.contains_key(&key) {
            entries.insert(key.clone(), entry_of(&own_entry(c, &b, &key, position)?));
        }
        for m in db::bookmarks(c, &b.id)? {
            let (k, p) = sync::to_reference(c, &b, m.position_ms)?;
            if let Some(e) = entries.get_mut(&k) {
                add_mark(e, p, m.note, m.created_at);
            }
        }
    }
    let mut stmt = c.prepare(&format!("SELECT book_key, position_ms, created_at, title, note FROM audiobook_pending ORDER BY book_key, position_ms LIMIT {MAX_PENDING}"))?;
    let pending = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?)))?;
    for row in pending {
        let (key, position, created_at, title, note) = row?;
        let e = entries.entry(key.clone()).or_insert_with(|| {
            entry_of(&Record { book_key: key, catalog_id: None, title, author: None, lang: None, work_slug: None, total_ms: 0, position_ms: 0, rate_pct: 100, finished_at: None, updated_at: 0 })
        });
        add_mark(e, position.max(0) as u64, note, created_at);
    }
    Ok(entries.into_values().collect())
}

/// The `listening` object of a backup.
pub fn export_listening(c: &Connection) -> Result<Value> {
    // the newest days when there are more
    let mut stmt = c.prepare(&format!(
        "SELECT * FROM (SELECT day, book_key, chapter_idx, listened_ms, content_ms FROM listening_day ORDER BY day DESC, book_key, chapter_idx LIMIT {MAX_DAYS})
         ORDER BY day, book_key, chapter_idx"
    ))?;
    let days = stmt
        .query_map([], |r| {
            Ok(json!({ "day": r.get::<_, String>(0)?, "bookKey": r.get::<_, String>(1)?, "chapter": r.get::<_, i64>(2)?, "listenedMs": r.get::<_, i64>(3)?, "contentMs": r.get::<_, i64>(4)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = c.prepare(&format!("SELECT book_key, title, author, total_ms, finished_at FROM listening_book ORDER BY book_key LIMIT {MAX_STAT_BOOKS}"))?;
    let books = stmt
        .query_map([], |r| {
            Ok(json!({ "bookKey": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?, "author": r.get::<_, Option<String>>(2)?, "totalMs": r.get::<_, i64>(3)?, "finishedAt": r.get::<_, Option<i64>>(4)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({ "days": days, "books": books }))
}

/// A replacing restore: what the backup brings replaces the audiobook places and bookmarks
/// (`audiobooks`; the books held here stay, back at their start) and the statistics (`listening`).
pub fn clear(c: &Connection, audiobooks: bool, listening: bool) -> Result<()> {
    if audiobooks {
        c.execute_batch(
            "DELETE FROM audiobook_sync; DELETE FROM audiobook_bookmark; DELETE FROM audiobook_pending; DELETE FROM audiobook_state; DELETE FROM audiobook_offer_seen;
             UPDATE audiobook SET finished_at = NULL;",
        )?;
    }
    if listening {
        c.execute_batch("DELETE FROM listening_day; DELETE FROM listening_book;")?;
    }
    Ok(())
}

/// Puts a bookmark onto book `b` (position on its delivery): `Some(true)` placed, `Some(false)` there
/// already, `None` refused (the book holds [`db::MAX_BOOKMARKS`]).
fn place(c: &Connection, b: &BookRow, position_ms: u64, note: Option<&str>, created_at: i64) -> Result<Option<bool>> {
    let position = position_ms.min(b.total_ms).min(i64::MAX as u64) as i64;
    let there: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM audiobook_bookmark WHERE audiobook_id = ?1 AND created_at = ?2 AND abs(position_ms - ?3) <= ?4)",
        params![b.id, created_at, position, SAME_BOOKMARK_MS],
        |r| r.get(0),
    )?;
    let count: i64 = c.query_row("SELECT count(*) FROM audiobook_bookmark WHERE audiobook_id = ?1", [&b.id], |r| r.get(0))?;
    if there {
        return Ok(Some(false));
    }
    if count >= db::MAX_BOOKMARKS {
        return Ok(None);
    }
    c.execute(
        "INSERT INTO audiobook_bookmark (id, audiobook_id, position_ms, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![db::new_id(), b.id, position, note, created_at],
    )?;
    Ok(Some(true))
}

/// Merges the `audiobooks` list of a backup. An entry this version cannot read is kept
/// (`user::unread`) and written into every later backup.
pub fn restore(c: &Connection, entries: &[Value], found: &mut Found) -> Result<Taken> {
    let mut n = Taken::default();
    let mut pending = c.prepare_cached("INSERT OR IGNORE INTO audiobook_pending (book_key, position_ms, created_at, title, note) VALUES (?1, ?2, ?3, ?4, ?5)")?;
    let mut waiting: i64 = c.query_row("SELECT count(*) FROM audiobook_pending", [], |r| r.get(0))?;
    let mut left = MAX_RESTORE_MARKS;
    for v in entries.iter().take(sync::MAX_ROWS as usize) {
        let Some((mut record, marks)) = parse_entry(v) else {
            found.push("audiobooks", v);
            continue;
        };
        record.updated_at = sync::received_time(record.updated_at);
        let newer = sync::get(c, &record.book_key)?.is_none_or(|r| r.updated_at < record.updated_at);
        if newer {
            match sync::put(c, &record) {
                Ok(()) => n.places += 1,
                Err(UserError::Invalid(_)) => {
                    found.push("audiobooks", v);
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
        let book = sync::book_for_key(c, &record.book_key)?;
        // the chapters of the entry's cut and of the delivery held, aligned once per entry
        let spans = match &book {
            Some(b) => match sync::timeline(c, b, &record.book_key)? {
                Some(from) => Some((b, from, sync::held_spans(c, b)?)),
                None => None,
            },
            None => None,
        };
        let held = spans.as_ref().and_then(|(b, from, to)| Some((*b, sync::converter(from, to)?)));
        let take = marks.len().min(left);
        left -= take;
        for m in marks.into_iter().take(take) {
            let added = match &held {
                Some((b, to_held)) => match place(c, b, to_held(m.position_ms), m.note.as_deref(), m.created_at)? {
                    Some(added) => added,
                    None => break,
                },
                None if waiting < MAX_PENDING => {
                    let k = pending.execute(params![record.book_key, m.position_ms.min(i64::MAX as u64) as i64, m.created_at, record.title, m.note])?;
                    waiting += k as i64;
                    k > 0
                }
                None => break,
            };
            n.bookmarks += usize::from(added);
        }
    }
    Ok(n)
}

/// Merges the `listening` object of a backup; returns the day rows that grew or came new.
pub fn restore_listening(c: &Connection, v: &Value) -> Result<usize> {
    let mut n = 0;
    let mut day = c.prepare_cached(
        "INSERT INTO listening_day (day, book_key, chapter_idx, listened_ms, content_ms) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (day, book_key, chapter_idx) DO UPDATE SET listened_ms = max(listening_day.listened_ms, excluded.listened_ms),
           content_ms = max(listening_day.content_ms, excluded.content_ms)
         WHERE excluded.listened_ms > listening_day.listened_ms OR excluded.content_ms > listening_day.content_ms",
    )?;
    for d in v.get("days").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter().take(MAX_DAYS) {
        let (Some(date), Some(key), Some(chapter)) = (
            d.get("day").and_then(Value::as_str).filter(|s| super::stats::parse_day(s).is_some()),
            d.get("bookKey").and_then(Value::as_str).filter(|k| !k.is_empty() && k.encode_utf16().count() <= 300),
            d.get("chapter").and_then(Value::as_i64).filter(|c| (0..=i64::from(i32::MAX)).contains(c)),
        ) else {
            continue;
        };
        let amount = |k: &str| d.get(k).and_then(Value::as_i64).unwrap_or(0).max(0);
        n += day.execute(params![date, key, chapter, amount("listenedMs"), amount("contentMs")])?;
    }
    let mut book = c.prepare_cached(
        "INSERT INTO listening_book (book_key, title, author, total_ms, finished_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (book_key) DO UPDATE SET finished_at = CASE
           WHEN listening_book.finished_at IS NULL THEN excluded.finished_at
           WHEN excluded.finished_at IS NULL THEN listening_book.finished_at
           ELSE min(listening_book.finished_at, excluded.finished_at) END",
    )?;
    let now = crate::user::now_ms();
    for b in v.get("books").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter().take(MAX_STAT_BOOKS) {
        let (Some(key), Some(title)) = (b.get("bookKey").and_then(Value::as_str).filter(|k| !k.is_empty() && k.encode_utf16().count() <= 300), text(b, "title", 500)) else {
            continue;
        };
        book.execute(params![key, title, text(b, "author", 2000), ms(b, "totalMs").unwrap_or(0), ms(b, "finishedAt"), now])?;
    }
    Ok(n)
}

/// Places the bookmarks of a restored backup that waited for book `id` (just imported); returns
/// how many came onto it. Those of a cut it cannot convert keep waiting.
pub fn place_pending(c: &Connection, id: &str) -> Result<usize> {
    let Ok(b) = db::get(c, id) else { return Ok(0) };
    let mut stmt = c.prepare(&format!("SELECT book_key, position_ms, created_at, note FROM audiobook_pending LIMIT {MAX_PENDING}"))?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, Option<String>>(3)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut n = 0;
    for (key, position, created_at, note) in rows {
        if !sync::same_book(&key, &b.book_key) && key != b.delivery_key {
            continue;
        }
        let Some(p) = sync::to_held(c, &b, &key, position.max(0) as u64)? else { continue };
        // the full book refuses: the bookmark keeps waiting
        let Some(added) = place(c, &b, p, note.as_deref(), created_at)? else { break };
        n += usize::from(added);
        c.execute("DELETE FROM audiobook_pending WHERE book_key = ?1 AND position_ms = ?2 AND created_at = ?3", params![key, position, created_at])?;
    }
    Ok(n)
}

#[cfg(test)]
#[path = "tests_backup.rs"]
mod tests;
