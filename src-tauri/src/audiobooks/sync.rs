//! Audiobook positions across devices (sync format minor 3, SPEC §7.11; plan 1.0.0 AB4; ADR 0011
//! point 5): which record names which cut, how a position moves between cuts, what Studio tells
//! the other devices and when it offers to continue where another device stopped.
//!
//! - **Records.** `audiobookState` records are kept as they are in `audiobook_sync` (schema V28),
//!   one row per `bookKey`, also for books this device does not hold: a later import resumes there.
//!   `positionMs` is on the timeline of the delivery the `bookKey` names.
//! - **Cuts.** Studio holds one delivery per edition (`audiobook.delivery_key`, the app's key of
//!   exactly these files) under the canonical key `catalog:<edition>`. It knows the chapters of the
//!   delivery it holds, of the catalogue cut (`chapterMs` of the bundled catalogue), of every cut it
//!   imported before (`audiobook_cut`) and of a cut that is the catalogue cut without a few chapters
//!   at its start and end (announcement, credits) when exactly one such trim has the cut's duration.
//!   A position moves between two known cuts as (chapter, offset in the chapter) (`canon::convert`);
//!   a record of a cut Studio does not know is neither followed nor written.
//! - **Writing.** When its own state changes, Studio writes the record of reference (`catalog:<id>`
//!   on the catalogue cut when it can convert to it, else the key of its delivery) and every other
//!   record of the edition another device created whose cut it knows, each only when its own state
//!   is newer. The speed is written as the record has it while the record's speed, limited to
//!   Studio's range, is the one playing (§7.2 rule 5: a limit is never written back).
//! - **Resuming.** A book resumes from the newest `updatedAt` among its own state and the records it
//!   can convert; a newer record of another device is offered ("continue at chapter 12, 3:10").
//!   A book never played here has no state of its own.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use super::canon::{self, Span};
use super::catalog::Catalog;
use super::player::engine::clamp_rate;
use crate::user::audiobooks::{self as db, BookRow};
use crate::user::{Result, UserError};

/// Schema step V28 (appended to `user::schema::MIGRATIONS`): the `audiobookState` records, and,
/// local only, the chapter tables of the catalogue cuts imported here, the bookmarks of a backup
/// waiting for their book and the offers the user declined.
pub const MIGRATION: &[&str] = &["CREATE TABLE audiobook_sync (
       book_key    TEXT PRIMARY KEY CHECK (length(book_key) BETWEEN 1 AND 300),
       catalog_id  TEXT,
       title       TEXT NOT NULL,
       author      TEXT,
       lang        TEXT,
       work_slug   TEXT,
       total_ms    INTEGER NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
       position_ms INTEGER NOT NULL DEFAULT 0 CHECK (position_ms >= 0),
       rate_pct    INTEGER NOT NULL DEFAULT 100 CHECK (rate_pct BETWEEN 25 AND 400),
       finished_at INTEGER,
       updated_at  INTEGER NOT NULL DEFAULT 0,
       -- 1 while the record holds this device's own place (`publish`): never offered back
       from_here   INTEGER NOT NULL DEFAULT 0 CHECK (from_here IN (0, 1)))",
    "CREATE TABLE audiobook_cut (
       cut_key  TEXT PRIMARY KEY CHECK (length(cut_key) BETWEEN 1 AND 300),
       chapters TEXT NOT NULL,
       seen_at  INTEGER NOT NULL)",
    // Bookmarks of a restored backup whose book is not here yet (`audiobooks::backup`).
    "CREATE TABLE audiobook_pending (
       book_key    TEXT NOT NULL CHECK (length(book_key) BETWEEN 1 AND 300),
       position_ms INTEGER NOT NULL CHECK (position_ms >= 0),
       created_at  INTEGER NOT NULL,
       title       TEXT NOT NULL,
       note        TEXT CHECK (note IS NULL OR length(note) <= 2000),
       PRIMARY KEY (book_key, position_ms, created_at))",
    // The newest place of another device the user chose not to take ("stay here"; local only).
    "CREATE TABLE audiobook_offer_seen (
       audiobook_id TEXT PRIMARY KEY,
       updated_at   INTEGER NOT NULL)",
    "CREATE TRIGGER audiobook_delete_offer_seen AFTER DELETE ON audiobook
     BEGIN
       DELETE FROM audiobook_offer_seen WHERE audiobook_id = OLD.id;
     END"];

/// Most records of books kept (the sync file's and phone backups' books together).
pub const MAX_ROWS: i64 = 10_000;
/// Most chapter tables of imported cuts kept (the oldest go first).
const MAX_CUTS: i64 = 2_000;
/// Positions closer than this are the same place: no offer.
pub const SAME_PLACE_MS: u64 = 1_500;
/// Most chapters trimmed from either end of the catalogue cut to find another cut.
const TRIM_MAX: usize = 2;
/// A trimmed cut matches the duration of a `@<seconds>` key within this (the key's rounding and the
/// app's ±2 s).
const TRIM_TOLERANCE_MS: u64 = 2_500;
/// A received `updatedAt` counts as at most this far past the wall clock (a device's clock ahead
/// would otherwise win every comparison until that time; cf. SPEC §8.2).
const CLOCK_SKEW_MS: i64 = 60_000;

/// One `audiobookState` record as stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub book_key: String,
    pub catalog_id: Option<String>,
    pub title: String,
    pub author: Option<String>,
    pub lang: Option<String>,
    pub work_slug: Option<String>,
    pub total_ms: u64,
    pub position_ms: u64,
    pub rate_pct: u32,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

const COLUMNS: &str = "book_key, catalog_id, title, author, lang, work_slug, total_ms, position_ms, rate_pct, finished_at, updated_at";

fn record_row(r: &rusqlite::Row) -> rusqlite::Result<Record> {
    Ok(Record {
        book_key: r.get(0)?,
        catalog_id: r.get(1)?,
        title: r.get(2)?,
        author: r.get(3)?,
        lang: r.get(4)?,
        work_slug: r.get(5)?,
        total_ms: r.get::<_, i64>(6)?.max(0) as u64,
        position_ms: r.get::<_, i64>(7)?.max(0) as u64,
        rate_pct: r.get::<_, i64>(8)?.clamp(25, 400) as u32,
        finished_at: r.get(9)?,
        updated_at: r.get(10)?,
    })
}

/// The record of `key`, if kept.
pub fn get(c: &Connection, key: &str) -> Result<Option<Record>> {
    Ok(c.query_row(&format!("SELECT {COLUMNS} FROM audiobook_sync WHERE book_key = ?1"), [key], record_row).optional()?)
}

/// Every kept record (bounded).
pub fn all(c: &Connection) -> Result<Vec<Record>> {
    let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM audiobook_sync ORDER BY book_key LIMIT {MAX_ROWS}"))?;
    let rows = stmt.query_map([], record_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Writes a record as it is (a projection, an import). Refused beyond [`MAX_ROWS`] new books.
pub fn put(c: &Connection, r: &Record) -> Result<()> {
    if r.book_key.is_empty() || r.book_key.encode_utf16().count() > 300 || r.title.trim().is_empty() {
        return Err(UserError::Invalid("[audiobook:invalid] record without key or title".into()));
    }
    let known = get(c, &r.book_key)?.is_some();
    if !known && c.query_row("SELECT count(*) FROM audiobook_sync", [], |x| x.get::<_, i64>(0))? >= MAX_ROWS {
        return Err(UserError::Invalid("[audiobook:invalid] too many synced audiobooks".into()));
    }
    c.execute(
        &format!(
            "INSERT INTO audiobook_sync ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT (book_key) DO UPDATE SET catalog_id = excluded.catalog_id, title = excluded.title, author = excluded.author,
               lang = excluded.lang, work_slug = excluded.work_slug, total_ms = excluded.total_ms, position_ms = excluded.position_ms,
               rate_pct = excluded.rate_pct, finished_at = excluded.finished_at, updated_at = excluded.updated_at, from_here = 0"
        ),
        params![
            r.book_key,
            r.catalog_id,
            r.title,
            r.author,
            r.lang,
            r.work_slug,
            r.total_ms.min(i64::MAX as u64) as i64,
            r.position_ms.min(i64::MAX as u64) as i64,
            r.rate_pct.clamp(25, 400),
            r.finished_at,
            r.updated_at
        ],
    )?;
    Ok(())
}

/// The `updatedAt` of a received record (the sync, a backup) as Studio keeps it: at most
/// [`CLOCK_SKEW_MS`] past its wall clock.
pub fn received_time(updated_at: i64) -> i64 {
    updated_at.min(crate::user::now_ms().saturating_add(CLOCK_SKEW_MS))
}

/// Removes the record of `key` (a tombstone).
pub fn remove(c: &Connection, key: &str) -> Result<()> {
    c.execute("DELETE FROM audiobook_sync WHERE book_key = ?1", [key])?;
    Ok(())
}

// ------------------------------------------------------------------------------------------ cuts

/// `<edition>` of `catalog:<edition>` and `catalog:<edition>@<seconds>`; `None` for other keys.
pub fn edition_of(key: &str) -> Option<&str> {
    let rest = key.strip_prefix("catalog:")?;
    let base = rest.rsplit_once('@').map_or(rest, |(b, s)| if !s.is_empty() && s.bytes().all(|x| x.is_ascii_digit()) { b } else { rest });
    (!base.is_empty()).then_some(base)
}

/// The seconds of a `catalog:<edition>@<seconds>` key.
fn cut_seconds(key: &str) -> Option<u64> {
    let (_, s) = key.strip_prefix("catalog:")?.rsplit_once('@')?;
    s.parse().ok()
}

/// Whether two keys name deliveries of one book: the same key, or two cuts of one edition.
pub fn same_book(a: &str, b: &str) -> bool {
    a == b || matches!((edition_of(a), edition_of(b)), (Some(x), Some(y)) if x == y)
}

fn durations(spans: &[Span]) -> Vec<u64> {
    spans.iter().map(Span::len).collect()
}

/// The catalogue chapters without at most [`TRIM_MAX`] chapters at either end whose total is
/// `seconds` (the one such trim; `None` when none or several match).
pub fn trimmed(catalogue: &[u64], seconds: u64) -> Option<Vec<u64>> {
    let target = seconds.checked_mul(1000)?;
    let n = catalogue.len();
    let mut found: Option<(usize, usize)> = None;
    for head in 0..=TRIM_MAX.min(n) {
        for tail in 0..=TRIM_MAX.min(n - head) {
            if head + tail == 0 || head + tail >= n {
                continue;
            }
            let sum: u64 = catalogue[head..n - tail].iter().sum();
            if sum.abs_diff(target) <= TRIM_TOLERANCE_MS {
                if found.is_some() {
                    return None;
                }
                found = Some((head, n - tail));
            }
        }
    }
    found.map(|(a, b)| catalogue[a..b].to_vec())
}

/// The chapters of the delivery held, as the player and the book page list them: spans on the
/// book's global timeline (the time before the first mark belongs to the first chapter; without
/// marks every file is a chapter) and titles.
pub fn held_chapters(c: &Connection, b: &BookRow) -> Result<Vec<(Span, String)>> {
    let mut marks: Vec<(u64, String)> = db::chapters_of(c, &b.id)?.into_iter().map(|ch| (ch.global_start_ms, ch.title)).collect();
    if marks.is_empty() {
        let mut at = 0;
        for p in db::parts_of(c, &b.id)? {
            marks.push((at, p.file_name));
            at += p.duration_ms;
        }
    }
    marks.sort_by_key(|m| m.0);
    if let Some(first) = marks.first_mut() {
        first.0 = 0;
    }
    let total = b.total_ms;
    let starts: Vec<u64> = marks.iter().map(|m| m.0.min(total)).collect();
    Ok(marks
        .into_iter()
        .enumerate()
        .map(|(i, (start, title))| (Span { start_ms: start.min(total), end_ms: starts.get(i + 1).copied().unwrap_or(total).max(start.min(total)) }, title))
        .collect())
}

pub(crate) fn held_spans(c: &Connection, b: &BookRow) -> Result<Vec<Span>> {
    let spans: Vec<Span> = held_chapters(c, b)?.into_iter().map(|(s, _)| s).collect();
    Ok(if spans.is_empty() { vec![Span { start_ms: 0, end_ms: b.total_ms }] } else { spans })
}

/// The chapter spans of the cut `key` names, as Studio knows them for book `b`; `None` when unknown
/// (no conversion then):
/// - `catalog:<id>`: the catalogue cut (`chapterMs`), else the delivery held when it has that key,
///   else a copy of that cut imported here before;
/// - `catalog:<id>@<s>`: the delivery held when it has that key, else a copy of that cut imported
///   here before, else the one trim of the catalogue cut with that duration;
/// - any other key: the delivery held when it is that book's key.
pub fn timeline(c: &Connection, b: &BookRow, key: &str) -> Result<Option<Vec<Span>>> {
    let Some(e) = edition_of(key) else { return Ok(if key == b.delivery_key || key == b.book_key { Some(held_spans(c, b)?) } else { None }) };
    if edition_of(&b.book_key) != Some(e) {
        return Ok(None);
    }
    let chapters = Catalog::get().edition(e).map(|x| x.edition.chapter_ms.as_slice()).unwrap_or(&[]);
    if key.strip_prefix("catalog:") == Some(e) && !chapters.is_empty() {
        return Ok(Some(canon::spans_from_durations(chapters)));
    }
    if key == b.delivery_key {
        return Ok(Some(held_spans(c, b)?));
    }
    if let Some(known) = remembered_cut(c, key)? {
        return Ok(Some(canon::spans_from_durations(&known)));
    }
    Ok(cut_seconds(key).and_then(|s| trimmed(chapters, s)).map(|d| canon::spans_from_durations(&d)))
}

/// The chapter durations of a cut imported here before.
fn remembered_cut(c: &Connection, key: &str) -> Result<Option<Vec<u64>>> {
    let text: Option<String> = c.query_row("SELECT chapters FROM audiobook_cut WHERE cut_key = ?1", [key], |r| r.get(0)).optional()?;
    Ok(text.and_then(|t| serde_json::from_str::<Vec<u64>>(&t).ok()).filter(|d| !d.is_empty() && d.len() <= super::limits::CHAPTERS))
}

/// Keeps the chapter table of the delivery book `id` holds when it is a cut of a catalogue edition
/// (after an import): positions of that cut still convert after it was replaced or deleted here.
pub fn remember_cut(c: &Connection, id: &str) -> Result<()> {
    let b = db::get(c, id)?;
    if edition_of(&b.delivery_key).is_none() {
        return Ok(());
    }
    let d = durations(&held_spans(c, &b)?);
    if d.is_empty() || d.len() > super::limits::CHAPTERS {
        return Ok(());
    }
    c.execute(
        "INSERT INTO audiobook_cut (cut_key, chapters, seen_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (cut_key) DO UPDATE SET chapters = excluded.chapters, seen_at = excluded.seen_at",
        params![b.delivery_key, serde_json::to_string(&d).unwrap_or_default(), crate::user::now_ms()],
    )?;
    c.execute(&format!("DELETE FROM audiobook_cut WHERE cut_key NOT IN (SELECT cut_key FROM audiobook_cut ORDER BY seen_at DESC LIMIT {MAX_CUTS})"), [])?;
    Ok(())
}

/// A position on the cut `from` carried to the cut `to` as (chapter, offset); `None` when no
/// chapter of the two matches.
pub fn convert(position_ms: u64, from: &[Span], to: &[Span]) -> Option<u64> {
    converter(from, to).map(|f| f(position_ms))
}

/// [`convert`] for many positions of one pair of cuts (the chapters aligned once).
pub fn converter<'a>(from: &'a [Span], to: &'a [Span]) -> Option<impl Fn(u64) -> u64 + 'a> {
    let end = to.last().map_or(0, |s| s.end_ms);
    let (a, b) = (durations(from), durations(to));
    let alignment = if a == b {
        None
    } else {
        let x = canon::align(&a, &b);
        if x.pairs.is_empty() {
            return None;
        }
        Some(x)
    };
    Some(move |position_ms: u64| match &alignment {
        None => position_ms.min(end),
        Some(x) => canon::convert(position_ms, from, to, x),
    })
}

/// The record of reference of a book: `catalog:<id>` on the catalogue cut when Studio can convert
/// to it, else the key of the delivery it holds (a book outside the catalogue: its own key).
pub fn reference_key(c: &Connection, b: &BookRow) -> Result<String> {
    if let Some(e) = edition_of(&b.book_key) {
        let key = format!("catalog:{e}");
        if timeline(c, b, &key)?.is_some() {
            return Ok(key);
        }
    }
    Ok(b.delivery_key.clone())
}

/// The kept records of book `b`'s edition (or of its own key), newest first.
fn records_of(c: &Connection, b: &BookRow) -> Result<Vec<Record>> {
    let mut out: Vec<Record> = Vec::new();
    match edition_of(&b.book_key) {
        Some(e) => {
            let base = format!("catalog:{e}");
            // `length` and `substr` both count characters (an edition id may hold non-ASCII letters)
            let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM audiobook_sync WHERE book_key = ?1 OR substr(book_key, 1, length(?2)) = ?2"))?;
            let rows = stmt.query_map(params![base, format!("{base}@")], record_row)?;
            for r in rows {
                let r = r?;
                if edition_of(&r.book_key) == Some(e) {
                    out.push(r);
                }
            }
        }
        None => {
            for key in [&b.book_key, &b.delivery_key] {
                if let Some(r) = get(c, key)? {
                    if !out.iter().any(|x| x.book_key == r.book_key) {
                        out.push(r);
                    }
                }
            }
        }
    }
    out.sort_by(|x, y| y.updated_at.cmp(&x.updated_at).then_with(|| x.book_key.cmp(&y.book_key)));
    Ok(out)
}

/// A speed as the records write it (per cent of normal, 25 … 400).
pub fn pct_of(rate: f64) -> u32 {
    if rate.is_finite() { (rate * 100.0).round().clamp(25.0, 400.0) as u32 } else { 100 }
}

/// The speed Studio plays for a record's `ratePct` (the nearest it has: its range and step).
pub fn rate_of(rate_pct: u32) -> f64 {
    clamp_rate(rate_pct as f64 / 100.0)
}

/// Studio's own state of a book: `None` when it was never played here (the fresh state of an
/// import is no position of its own).
fn own_state(c: &Connection, b: &BookRow) -> Result<Option<db::StateRow>> {
    Ok(db::state_of(c, &b.id)?.filter(|s| s.last_played_at.is_some()))
}

/// Writes Studio's state of book `id` into the records it can convert to (the record of reference
/// and the other cuts' records another device created): over another device's place only where
/// Studio's state is newer, over its own earlier one always (its time may lie ahead of a clock that
/// was corrected since). Returns how many records changed.
pub fn publish(c: &Connection, id: &str) -> Result<usize> {
    let b = match db::get(c, id) {
        Ok(b) => b,
        Err(UserError::NotFound) => return Ok(0),
        Err(e) => return Err(e),
    };
    let Some(state) = own_state(c, &b)? else { return Ok(0) };
    let held = held_spans(c, &b)?;
    let mut keys = vec![reference_key(c, &b)?];
    for r in records_of(c, &b)? {
        if !keys.contains(&r.book_key) {
            keys.push(r.book_key);
        }
    }
    let mut changed = 0;
    for key in keys {
        let row = get(c, &key)?;
        // another device's newer record stays; one of the same time only takes the end of the book
        // heard here
        let own = published_here(c, &key)?;
        if row.as_ref().is_some_and(|r| (r.updated_at > state.updated_at && !own) || (r.updated_at == state.updated_at && r.finished_at == b.finished_at)) {
            continue;
        }
        // a record of the sync not projected yet (the first cycle with format 1.3) is no older
        if row.is_none() && mirror_time(c, &key)?.is_some_and(|t| t >= state.updated_at) {
            continue;
        }
        let Some(to) = timeline(c, &b, &key)? else { continue };
        let Some(position_ms) = convert(state.position_ms, &held, &to) else { continue };
        // the record's speed stays while it is what plays here (a limit is never written back)
        let rate_pct = match &row {
            Some(r) if (rate_of(r.rate_pct) - state.rate).abs() < 0.005 => r.rate_pct,
            _ => pct_of(state.rate),
        };
        let total_ms = to.last().map_or(b.total_ms, |s| s.end_ms);
        let next = match row {
            Some(r) => Record { total_ms: if r.total_ms == 0 { total_ms } else { r.total_ms }, position_ms, rate_pct, finished_at: b.finished_at, updated_at: state.updated_at, ..r },
            None => Record {
                book_key: key.clone(),
                catalog_id: b.catalog_id.clone(),
                title: b.title.clone(),
                author: b.author.clone(),
                lang: b.lang.clone(),
                work_slug: b.work_slug.clone(),
                total_ms,
                position_ms,
                rate_pct,
                finished_at: b.finished_at,
                updated_at: state.updated_at,
            },
        };
        match put(c, &next).and_then(|()| Ok(c.execute("UPDATE audiobook_sync SET from_here = 1 WHERE book_key = ?1", [&next.book_key]).map(|_| ())?)) {
            Ok(()) => changed += 1,
            Err(UserError::Invalid(why)) => log::debug!("audiobook record {key} not written: {why}"),
            Err(e) => return Err(e),
        }
    }
    Ok(changed)
}

/// The time of the sync mirror's record of `key`: its `updatedAt`, a tombstone's stamp.
fn mirror_time(c: &Connection, key: &str) -> Result<Option<i64>> {
    let Ok(id) = crate::sync::ids::derived_id("audiobookState", &[Value::from(key)]) else { return Ok(None) };
    let text: Option<String> = c.query_row("SELECT rec FROM sync_record WHERE entity = 'audiobookState' AND id = ?1", [&id], |r| r.get(0)).optional()?;
    let Some(v) = text.and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return Ok(None) };
    if v["del"]["v"].as_bool() == Some(true) {
        return Ok(v["del"]["h"].as_str().and_then(|h| h.get(..13)).and_then(|t| t.parse().ok()));
    }
    Ok(v["f"]["updatedAt"]["v"].as_i64())
}

/// Publishes every book played here whose records lag behind (after an update or an interrupted
/// save), without capturing it as a change now: a newly synced entity seeds these rows with their
/// own times (§12.2), so an older place never beats a newer one by the time of this pass.
pub fn publish_missing(c: &Connection) -> Result<usize> {
    let ids: Vec<String> =
        c.prepare("SELECT audiobook_id FROM audiobook_state WHERE last_played_at IS NOT NULL ORDER BY audiobook_id")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    if ids.is_empty() {
        return Ok(0);
    }
    crate::sync::db::set_applying(c, true)?;
    let mut n = 0;
    let result = ids.iter().try_for_each(|id| publish(c, id).map(|k| n += k));
    crate::sync::db::set_applying(c, false)?;
    result.map(|_| n)
}

/// A newer place of another device for book `b`, on the timeline of the delivery held.
#[derive(Debug, Clone, PartialEq)]
pub struct Newer {
    pub key: String,
    pub position_ms: u64,
    pub rate: f64,
    pub updated_at: i64,
    pub finished_at: Option<i64>,
}

/// The newest record of book `b` that is newer than Studio's own state (`local_updated`: the time of
/// that state, 0 when it was never played here) and that Studio can convert. A record Studio
/// published itself counts only while the book has no state here (deleted and imported again):
/// otherwise it is an earlier save, dated later by a clock that ran ahead then.
pub fn newer(c: &Connection, b: &BookRow, local_updated: i64) -> Result<Option<Newer>> {
    let held = held_spans(c, b)?;
    let played = own_state(c, b)?.is_some();
    for r in records_of(c, b)? {
        if r.updated_at <= local_updated {
            break;
        }
        if played && written_here(c, &r.book_key)? {
            continue;
        }
        let Some(from) = timeline(c, b, &r.book_key)? else { continue };
        let Some(position_ms) = convert(r.position_ms, &from, &held) else { continue };
        return Ok(Some(Newer { key: r.book_key, position_ms, rate: rate_of(r.rate_pct), updated_at: r.updated_at, finished_at: r.finished_at }));
    }
    Ok(None)
}

/// The time of Studio's own state of a book (0: never played here), or of the newest place of
/// another device the user declined, whichever is later: records up to it are not taken.
pub fn local_time(c: &Connection, b: &BookRow) -> Result<i64> {
    let seen: i64 = c.query_row("SELECT updated_at FROM audiobook_offer_seen WHERE audiobook_id = ?1", [&b.id], |r| r.get(0)).optional()?.unwrap_or(0);
    Ok(own_state(c, b)?.map_or(0, |s| s.updated_at).max(seen))
}

/// "Stay here": the places of other devices up to `updated_at` (the offer's) are neither offered
/// nor resumed from; Studio's own place stays, and nothing is written for the other devices.
pub fn decline(c: &Connection, id: &str, updated_at: i64) -> Result<()> {
    c.execute(
        "INSERT INTO audiobook_offer_seen (audiobook_id, updated_at) SELECT id, ?2 FROM audiobook WHERE id = ?1
         ON CONFLICT (audiobook_id) DO UPDATE SET updated_at = max(audiobook_offer_seen.updated_at, excluded.updated_at)",
        params![id, updated_at],
    )?;
    Ok(())
}

/// "Continue at chapter 12, 3:10 (from iPhone)": a newer place of another device.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub audiobook_id: String,
    /// On the timeline of the delivery held (what `audiobook_play` takes as `at`).
    pub position_ms: u64,
    /// Index of the chapter in the book's chapter list (0-based).
    pub chapter_index: u32,
    pub chapter_title: String,
    pub chapter_offset_ms: u64,
    pub rate: f64,
    pub updated_at: i64,
    /// Name of the device whose record it is, when the sync knows it.
    pub device: Option<String>,
}

/// The offer for book `b`: a convertible record newer than Studio's own state, at another place.
pub fn offer_for(c: &Connection, b: &BookRow) -> Result<Option<Offer>> {
    let own = own_state(c, b)?;
    let Some(n) = newer(c, b, local_time(c, b)?)? else { return Ok(None) };
    // This device's own earlier place (a book deleted and imported again) opens without an offer.
    if written_here(c, &n.key)? {
        return Ok(None);
    }
    let here = own.as_ref().map_or(b.position_ms, |s| s.position_ms);
    if n.position_ms.abs_diff(here) <= SAME_PLACE_MS {
        return Ok(None);
    }
    let chapters = held_chapters(c, b)?;
    let index = chapters.iter().rposition(|(s, _)| s.start_ms <= n.position_ms).unwrap_or(0);
    let (span, title) = chapters.get(index).cloned().unwrap_or((Span { start_ms: 0, end_ms: b.total_ms }, String::new()));
    Ok(Some(Offer {
        audiobook_id: b.id.clone(),
        position_ms: n.position_ms,
        chapter_index: index as u32,
        chapter_title: title,
        chapter_offset_ms: n.position_ms.saturating_sub(span.start_ms),
        rate: n.rate,
        updated_at: n.updated_at,
        device: device_of(c, &n.key)?,
    }))
}

/// Every book's offer (bounded by the library).
pub fn offers(c: &Connection) -> Result<Vec<Offer>> {
    let mut out = Vec::new();
    for b in db::list(c)? {
        if let Some(o) = offer_for(c, &b)? {
            out.push(o);
        }
    }
    Ok(out)
}

/// A field of a record of the sync mirror (`{v, h}`).
fn mirror_field(c: &Connection, entity: &str, id: &str, name: &str) -> Result<Option<Value>> {
    let rec: Option<String> = c.query_row("SELECT rec FROM sync_record WHERE entity = ?1 AND id = ?2", params![entity, id], |r| r.get(0)).optional()?;
    Ok(rec.and_then(|t| serde_json::from_str::<Value>(&t).ok()).map(|v| v["f"][name].clone()).filter(|f| !f.is_null()))
}

/// The device that wrote the position of record `key` (its stamp's author, §4.1), when the sync
/// mirror holds the record.
fn author_of(c: &Connection, key: &str) -> Result<Option<String>> {
    let Ok(id) = crate::sync::ids::derived_id("audiobookState", &[Value::from(key)]) else { return Ok(None) };
    let Some(stamp) = mirror_field(c, "audiobookState", &id, "positionMs")?.and_then(|f| f["h"].as_str().map(str::to_string)) else { return Ok(None) };
    let author = crate::sync::hlc::author(&stamp).to_string();
    Ok(crate::sync::hlc::is_device_id(&author).then_some(author))
}

/// Whether record `key` was published here ([`publish`]) and not overwritten since.
fn published_here(c: &Connection, key: &str) -> Result<bool> {
    Ok(c.query_row("SELECT from_here FROM audiobook_sync WHERE book_key = ?1", [key], |r| r.get::<_, i64>(0)).optional()? == Some(1))
}

/// Whether record `key` holds this device's own place: published here and not overwritten since,
/// or stamped by this device in the sync mirror.
fn written_here(c: &Connection, key: &str) -> Result<bool> {
    if published_here(c, key)? {
        return Ok(true);
    }
    let own = crate::sync::db::meta(c, "state")?.and_then(|v| v["deviceId"].as_str().map(str::to_string));
    Ok(own.is_some() && author_of(c, key)? == own)
}

/// The name of the device that wrote the position of record `key`, from the device registry of the
/// sync mirror.
fn device_of(c: &Connection, key: &str) -> Result<Option<String>> {
    let Some(author) = author_of(c, key)? else { return Ok(None) };
    Ok(mirror_field(c, "device", &format!("device:{author}"), "name")?.and_then(|f| f["v"].as_str().map(str::to_string)).filter(|n| !n.trim().is_empty()))
}

// ------------------------------------------------------------------------------------- bookmarks

/// The book of this library a record key belongs to (its own key, its delivery or another cut of
/// its edition).
pub fn book_for_key(c: &Connection, key: &str) -> Result<Option<BookRow>> {
    let id: Option<String> = match edition_of(key) {
        Some(e) => c.query_row("SELECT id FROM audiobook WHERE book_key = ?1 ORDER BY id LIMIT 1", [format!("catalog:{e}")], |r| r.get(0)).optional()?,
        None => c.query_row("SELECT id FROM audiobook WHERE book_key = ?1 OR delivery_key = ?1 ORDER BY id LIMIT 1", [key], |r| r.get(0)).optional()?,
    };
    match id {
        Some(id) => Ok(Some(db::get(c, &id)?)),
        None => Ok(None),
    }
}

/// A position of record key `key` on the delivery held by book `b`.
pub fn to_held(c: &Connection, b: &BookRow, key: &str, position_ms: u64) -> Result<Option<u64>> {
    let Some(from) = timeline(c, b, key)? else { return Ok(None) };
    Ok(convert(position_ms, &from, &held_spans(c, b)?))
}

/// A position on the delivery held by book `b` as the record of reference has it: `(key, position)`.
pub fn to_reference(c: &Connection, b: &BookRow, position_ms: u64) -> Result<(String, u64)> {
    let key = reference_key(c, b)?;
    let held = held_spans(c, b)?;
    let position = timeline(c, b, &key)?.and_then(|to| convert(position_ms, &held, &to)).unwrap_or(position_ms);
    Ok((key, position))
}

/// Puts the bookmarks of the sync mirror that belong to book `id` and have no row (the book was
/// deleted here and is imported again) back, without capturing them: they never left the other
/// devices. Returns how many came back.
pub fn reattach(c: &Connection, id: &str) -> Result<usize> {
    let has_mirror: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_record')", [], |r| r.get(0))?;
    if !has_mirror {
        return Ok(0);
    }
    let Ok(b) = db::get(c, id) else { return Ok(0) };
    let cat = crate::sync::catalogue::global();
    let recs: Vec<(String, String)> = c
        .prepare("SELECT id, rec FROM sync_record WHERE entity = 'audiobookBookmark' AND id NOT IN (SELECT id FROM audiobook_bookmark) LIMIT 100000")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut back = Vec::new();
    for (rid, text) in recs {
        let Some(rec) = serde_json::from_str::<Value>(&text).ok().and_then(|v| crate::sync::record::from_expanded(&v).ok()) else { continue };
        let Some(crate::sync::schema::Projection::Fields(f)) = crate::sync::schema::project("audiobookBookmark", &rec, cat) else { continue };
        let Some(key) = f.get("bookKey").and_then(Value::as_str) else { continue };
        if !same_book(key, &b.book_key) && key != b.delivery_key {
            continue;
        }
        let Some(position) = to_held(c, &b, key, f.get("positionMs").and_then(Value::as_u64).unwrap_or(0))? else { continue };
        let note = f.get("note").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).map(str::to_string);
        back.push((rid, position.min(b.total_ms), note, f.get("createdAt").and_then(Value::as_i64).unwrap_or(0)));
    }
    if back.is_empty() {
        return Ok(0);
    }
    crate::sync::db::set_applying(c, true)?;
    let mut n = 0;
    let result = back.iter().take(db::MAX_BOOKMARKS as usize).try_for_each(|(rid, pos, note, at)| -> Result<()> {
        if db::valid_id(rid) {
            n += c.execute(
                "INSERT OR IGNORE INTO audiobook_bookmark (id, audiobook_id, position_ms, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![rid, b.id, *pos as i64, note, at],
            )?;
        }
        Ok(())
    });
    crate::sync::db::set_applying(c, false)?;
    result.map(|_| n)
}

#[cfg(test)]
#[path = "tests_sync.rs"]
pub(crate) mod tests;
