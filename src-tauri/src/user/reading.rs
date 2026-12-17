//! Reading progress and coverage (FEATURES A2): which Bible chapters and which work sections the
//! user has read, and when. Every reading is one row of `reading_log`; a chapter read three times
//! has three rows. Sources:
//!
//! - `auto`: the reader marked it (the chapter was open long enough and scrolled to its end; the
//!   UI decides, see `src/panels/progress/useReadTracker.ts`). At most one automatic reading per
//!   chapter or section within [`AUTO_GAP_MS`]. Never journaled for undo (like history visits).
//! - `manual`: marked by the user (a chapter, a range, a whole book; undoable).
//! - `plan`: a ticked reading plan day (`ref` = `<planId>:<day>`, `read_at` = the day's
//!   `completed_at`); unticking the day removes them again, in the same undo step as the plan day.
//! - `mobile`: imported from Socinus Bible (its backup file, `readChapters`/`readSections`).
//! - `sync` (schema V25): a reading of another device of the sync set (`ref` = its deviceId, empty
//!   for a device that lists no readings of its own), written only by the sync projection.
//!
//! Chapters are KJV chapters (book 1–66, chapter within the KJV count), as in Socinus Bible and the
//! sync catalogue (`readChapter:<canonId>`); `version` is the edition read in (`None` = unknown or
//! every edition). Sections are `(work slug, language, section slug)` like the catalogue's
//! `readSection`; no text is ever stored.
//!
//! Sync (format 1.2, SPEC §7.8): one `readChapter`/`readSection` record per chapter or section sums
//! up its rows (`crate::sync::studio`): the first and last reading and this device's own readings
//! as its per-device field; readings of other devices arrive as `sync` rows. Unmarking deletes the
//! record and with it the readings of every device.
//!
//! Bounds: at most [`MAX_ROWS`] rows, [`MAX_MARK`] chapters per action, [`MAX_IMPORT`] entries per
//! import; every aggregation returns at most 1,189 chapters, [`MAX_WORKS`] works and scans at most
//! [`MAX_STREAK_DAYS`] distinct days.

use std::collections::BTreeSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Result, UserError};
use crate::modules::books::KJV_VERSE_COUNTS;

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position, V24).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE reading_log (
       id        INTEGER PRIMARY KEY AUTOINCREMENT,
       kind      TEXT NOT NULL CHECK (kind IN ('chapter', 'section')),
       book      INTEGER,
       chapter   INTEGER,
       work_slug TEXT,
       lang      TEXT,
       section   TEXT,
       version   TEXT CHECK (version IS NULL OR length(version) BETWEEN 2 AND 40),
       source    TEXT NOT NULL CHECK (source IN ('auto', 'manual', 'plan', 'mobile')),
       ref       TEXT NOT NULL DEFAULT '' CHECK (length(ref) <= 80),
       read_at   INTEGER NOT NULL,
       CHECK ((kind = 'chapter' AND book BETWEEN 1 AND 66 AND chapter BETWEEN 1 AND 150
               AND work_slug IS NULL AND lang IS NULL AND section IS NULL)
           OR (kind = 'section' AND book IS NULL AND chapter IS NULL AND length(work_slug) BETWEEN 1 AND 100
               AND length(lang) BETWEEN 2 AND 3 AND length(section) BETWEEN 1 AND 120)))",
    "CREATE INDEX reading_log_chapter_idx ON reading_log (book, chapter, read_at) WHERE kind = 'chapter'",
    "CREATE INDEX reading_log_section_idx ON reading_log (work_slug, lang, section, read_at) WHERE kind = 'section'",
    "CREATE INDEX reading_log_time_idx ON reading_log (read_at)",
    // The same reading is stored once (a second import of the same backup or plan day adds nothing).
    "CREATE UNIQUE INDEX reading_log_once ON reading_log
       (kind, ifnull(book, 0), ifnull(chapter, 0), ifnull(work_slug, ''), ifnull(lang, ''), ifnull(section, ''), source, ref, read_at)",
];

/// Schema step V25: `source` may be `sync` (readings of other devices, sync format 1.2). SQLite
/// cannot change a CHECK, so the table is rebuilt with its rows and indexes.
pub const MIGRATION_SYNC: &[&str] = &[
    "CREATE TABLE reading_log_v25 (
       id        INTEGER PRIMARY KEY AUTOINCREMENT,
       kind      TEXT NOT NULL CHECK (kind IN ('chapter', 'section')),
       book      INTEGER,
       chapter   INTEGER,
       work_slug TEXT,
       lang      TEXT,
       section   TEXT,
       version   TEXT CHECK (version IS NULL OR length(version) BETWEEN 2 AND 40),
       source    TEXT NOT NULL CHECK (source IN ('auto', 'manual', 'plan', 'mobile', 'sync')),
       ref       TEXT NOT NULL DEFAULT '' CHECK (length(ref) <= 80),
       read_at   INTEGER NOT NULL,
       CHECK ((kind = 'chapter' AND book BETWEEN 1 AND 66 AND chapter BETWEEN 1 AND 150
               AND work_slug IS NULL AND lang IS NULL AND section IS NULL)
           OR (kind = 'section' AND book IS NULL AND chapter IS NULL AND length(work_slug) BETWEEN 1 AND 100
               AND length(lang) BETWEEN 2 AND 3 AND length(section) BETWEEN 1 AND 120)))",
    "INSERT INTO reading_log_v25 (id, kind, book, chapter, work_slug, lang, section, version, source, ref, read_at)
       SELECT id, kind, book, chapter, work_slug, lang, section, version, source, ref, read_at FROM reading_log ORDER BY id",
    "DROP TABLE reading_log",
    "ALTER TABLE reading_log_v25 RENAME TO reading_log",
    "CREATE INDEX reading_log_chapter_idx ON reading_log (book, chapter, read_at) WHERE kind = 'chapter'",
    "CREATE INDEX reading_log_section_idx ON reading_log (work_slug, lang, section, read_at) WHERE kind = 'section'",
    "CREATE INDEX reading_log_time_idx ON reading_log (read_at)",
    "CREATE UNIQUE INDEX reading_log_once ON reading_log
       (kind, ifnull(book, 0), ifnull(chapter, 0), ifnull(work_slug, ''), ifnull(lang, ''), ifnull(section, ''), source, ref, read_at)",
];

/// Most rows kept (about 170 readings of every chapter of the Bible).
pub const MAX_ROWS: i64 = 200_000;
/// Most chapters one mark/unmark action takes (the whole Bible).
pub const MAX_MARK: usize = 1_189;
/// An automatic mark within this time after another reading of the same chapter adds nothing.
pub const AUTO_GAP_MS: i64 = 12 * 3_600_000;
/// Most distinct reading days scanned for the streaks (about eleven years of daily reading).
pub const MAX_STREAK_DAYS: i64 = 4_000;
/// Most works listed in a coverage.
pub const MAX_WORKS: usize = 200;
/// Most entries one import takes (backup, Socinus Bible file, sync mirror, plan days).
pub const MAX_IMPORT: usize = 20_000;
/// Most plan days one "count reading plans" call takes.
pub const MAX_PLAN_DAYS: usize = 5_000;
/// Most chapters one plan day counts.
pub const MAX_PLAN_DAY_CHAPTERS: usize = 200;
/// Most editions listed for the filter.
pub const MAX_EDITIONS: usize = 100;
/// Latest accepted reading time (2100-01-01).
const MAX_TIME: i64 = 4_102_444_800_000;
const DAY_MS: i64 = 86_400_000;

/// Where a reading comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Auto,
    Manual,
    Plan,
    Mobile,
    /// Another device of the sync set (schema V25).
    Sync,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Auto => "auto",
            Source::Manual => "manual",
            Source::Plan => "plan",
            Source::Mobile => "mobile",
            Source::Sync => "sync",
        }
    }

    fn parse(s: &str) -> Option<Source> {
        Some(match s {
            "auto" => Source::Auto,
            "manual" => Source::Manual,
            "plan" => Source::Plan,
            "mobile" => Source::Mobile,
            "sync" => Source::Sync,
            _ => return None,
        })
    }
}

/// A KJV chapter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChapterRef {
    pub book: i64,
    pub chapter: i64,
}

/// Chapters of a book in KJV numbering (0 outside 1–66).
pub fn chapters_of(book: i64) -> i64 {
    usize::try_from(book - 1).ok().and_then(|b| KJV_VERSE_COUNTS.get(b)).map_or(0, |c| c.len() as i64)
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

pub fn check_chapter(c: ChapterRef) -> Result<()> {
    if c.chapter >= 1 && c.chapter <= chapters_of(c.book) {
        Ok(())
    } else {
        Err(invalid("invalid chapter"))
    }
}

/// Edition code as in the sync catalogue (`editionRe`): `KJV`, `M_ABCD`, `U_own`.
pub fn check_version(v: &str) -> Result<()> {
    let b = v.as_bytes();
    let ok = if let Some(rest) = v.strip_prefix("M_") {
        (4..=12).contains(&rest.len()) && rest.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    } else if let Some(rest) = v.strip_prefix("U_") {
        (1..=38).contains(&rest.len()) && rest.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
    } else {
        (2..=16).contains(&b.len()) && b[0].is_ascii_uppercase() && b.iter().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    };
    if ok {
        Ok(())
    } else {
        Err(invalid("invalid edition"))
    }
}

/// Work slug, language and section slug as in the sync catalogue (`slug`, `lang`, `sec`).
pub fn check_section(work: &str, lang: &str, section: &str) -> Result<()> {
    let w = work.as_bytes();
    let work_ok = (1..=100).contains(&w.len())
        && (w[0].is_ascii_lowercase() || w[0].is_ascii_digit())
        && w.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-');
    let lang_ok = (2..=3).contains(&lang.len()) && lang.bytes().all(|c| c.is_ascii_lowercase());
    let s = section.as_bytes();
    let sec_ok = (1..=120).contains(&s.len()) && s[0].is_ascii_alphanumeric() && s.iter().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(c));
    if work_ok && lang_ok && sec_ok {
        Ok(())
    } else {
        Err(invalid("invalid work section"))
    }
}

fn check_time(at: i64) -> Result<()> {
    if (1..=MAX_TIME).contains(&at) {
        Ok(())
    } else {
        Err(invalid("invalid reading time"))
    }
}

fn check_ref(r: &str) -> Result<()> {
    if r.len() <= 80 && r.bytes().all(|c| c.is_ascii_alphanumeric() || b":_-".contains(&c)) {
        Ok(())
    } else {
        Err(invalid("invalid reading reference"))
    }
}

/// One stored reading (backup form; also what imports produce).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chapter: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub source: Source,
    #[serde(default, rename = "ref", skip_serializing_if = "String::is_empty")]
    pub reference: String,
    pub read_at: i64,
}

impl Entry {
    pub fn chapter(c: ChapterRef, version: Option<&str>, source: Source, read_at: i64) -> Entry {
        Entry {
            book: Some(c.book),
            chapter: Some(c.chapter),
            work: None,
            lang: None,
            section: None,
            version: version.map(str::to_string),
            source,
            reference: String::new(),
            read_at,
        }
    }

    pub fn section(work: &str, lang: &str, section: &str, source: Source, read_at: i64) -> Entry {
        Entry {
            book: None,
            chapter: None,
            work: Some(work.into()),
            lang: Some(lang.into()),
            section: Some(section.into()),
            version: None,
            source,
            reference: String::new(),
            read_at,
        }
    }

    pub fn validate(&self) -> Result<()> {
        match (self.book, self.chapter, &self.work, &self.lang, &self.section) {
            (Some(book), Some(chapter), None, None, None) => check_chapter(ChapterRef { book, chapter })?,
            (None, None, Some(w), Some(l), Some(s)) => {
                check_section(w, l, s)?;
                if self.version.is_some() {
                    return Err(invalid("a work section has no edition"));
                }
            }
            _ => return Err(invalid("a reading is a chapter or a work section")),
        }
        if let Some(v) = &self.version {
            check_version(v)?;
        }
        check_ref(&self.reference)?;
        // plan readings name their day; readings of another device may name it
        let needs = self.source == Source::Plan;
        if (needs && self.reference.is_empty()) || (!needs && self.source != Source::Sync && !self.reference.is_empty()) {
            return Err(invalid("only plan and synced readings carry a reference"));
        }
        check_time(self.read_at)
    }
}

fn rows(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT count(*) FROM reading_log", [], |r| r.get(0))?)
}

/// Stores one reading (validated); `false` if the same reading is already stored or the log is
/// full.
pub fn insert(c: &Connection, e: &Entry) -> Result<bool> {
    if rows(c)? >= MAX_ROWS {
        e.validate()?;
        return Ok(false);
    }
    put(c, e)
}

/// [`insert`] without the size check (the caller checked it for a batch).
fn put(c: &Connection, e: &Entry) -> Result<bool> {
    e.validate()?;
    let kind = if e.book.is_some() { "chapter" } else { "section" };
    // Cached: an import or a restore puts up to MAX_ROWS readings, each would prepare it anew.
    Ok(c.prepare_cached(
        "INSERT OR IGNORE INTO reading_log (kind, book, chapter, work_slug, lang, section, version, source, ref, read_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )?
    .execute(params![kind, e.book, e.chapter, e.work, e.lang, e.section, e.version, e.source.as_str(), e.reference, e.read_at])?
        > 0)
}

/// Checks and dedupes a list of chapters (at most [`MAX_MARK`]).
pub fn chapter_set(chapters: &[ChapterRef]) -> Result<BTreeSet<ChapterRef>> {
    if chapters.is_empty() || chapters.len() > MAX_MARK {
        return Err(invalid("too many or no chapters"));
    }
    chapters.iter().map(|&ch| check_chapter(ch).map(|()| ch)).collect()
}

/// Marks chapters as read now (one reading each). Fails as a whole when the log is full.
pub fn mark(c: &Connection, chapters: &[ChapterRef], version: Option<&str>, now: i64) -> Result<usize> {
    let set = chapter_set(chapters)?;
    if let Some(v) = version {
        check_version(v)?;
    }
    if rows(c)? + set.len() as i64 > MAX_ROWS {
        return Err(invalid("reading log full"));
    }
    let mut n = 0;
    for ch in set {
        n += usize::from(put(c, &Entry::chapter(ch, version, Source::Manual, now))?);
    }
    Ok(n)
}

/// Removes every reading of these chapters (all sources). Returns the rows removed.
pub fn unmark(c: &Connection, chapters: &[ChapterRef]) -> Result<usize> {
    let set = chapter_set(chapters)?;
    let mut stmt = c.prepare("DELETE FROM reading_log WHERE kind = 'chapter' AND book = ?1 AND chapter = ?2")?;
    let mut n = 0;
    for ch in set {
        n += stmt.execute(params![ch.book, ch.chapter])?;
    }
    Ok(n)
}

/// Automatic mark from the reader: one reading unless the chapter was read within [`AUTO_GAP_MS`].
pub fn auto(c: &Connection, ch: ChapterRef, version: Option<&str>, now: i64) -> Result<bool> {
    check_chapter(ch)?;
    let recent: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM reading_log WHERE kind = 'chapter' AND book = ?1 AND chapter = ?2 AND read_at > ?3)",
        params![ch.book, ch.chapter, now - AUTO_GAP_MS],
        |r| r.get(0),
    )?;
    if recent {
        return Ok(false);
    }
    insert(c, &Entry::chapter(ch, version, Source::Auto, now))
}

/// Marks a work section as read (`source` auto: not within [`AUTO_GAP_MS`] of another reading).
pub fn mark_section(c: &Connection, work: &str, lang: &str, section: &str, source: Source, now: i64) -> Result<bool> {
    check_section(work, lang, section)?;
    if source == Source::Auto {
        let recent: bool = c.query_row(
            "SELECT EXISTS (SELECT 1 FROM reading_log WHERE kind = 'section' AND work_slug = ?1 AND lang = ?2 AND section = ?3 AND read_at > ?4)",
            params![work, lang, section, now - AUTO_GAP_MS],
            |r| r.get(0),
        )?;
        if recent {
            return Ok(false);
        }
    }
    insert(c, &Entry::section(work, lang, section, source, now))
}

/// Removes every reading of a work section.
pub fn unmark_section(c: &Connection, work: &str, lang: &str, section: &str) -> Result<usize> {
    check_section(work, lang, section)?;
    Ok(c.execute("DELETE FROM reading_log WHERE kind = 'section' AND work_slug = ?1 AND lang = ?2 AND section = ?3", params![work, lang, section])?)
}

/// Removes the readings of every section of a work.
pub fn unmark_work(c: &Connection, work: &str, lang: &str) -> Result<usize> {
    check_section(work, lang, "x")?;
    Ok(c.execute("DELETE FROM reading_log WHERE kind = 'section' AND work_slug = ?1 AND lang = ?2", params![work, lang])?)
}

/// Readings of a section: count and last time.
pub fn section_status(c: &Connection, work: &str, lang: &str, section: &str) -> Result<(i64, Option<i64>)> {
    check_section(work, lang, section)?;
    Ok(c.query_row(
        "SELECT count(*), max(read_at) FROM reading_log WHERE kind = 'section' AND work_slug = ?1 AND lang = ?2 AND section = ?3",
        params![work, lang, section],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

fn plan_ref(plan_id: &str, day: i64) -> String {
    format!("{plan_id}:{day}")
}

/// A plan day was ticked (`done`) or unticked: its chapters count as read at the day's
/// `completed_at`, or those readings go again. Call after `plans::set_day` in the same transaction.
pub fn plan_day(c: &Connection, plan_id: &str, day: i64, done: bool, chapters: &[ChapterRef]) -> Result<usize> {
    let reference = plan_ref(plan_id, day);
    check_ref(&reference)?;
    if !done {
        return Ok(c.execute("DELETE FROM reading_log WHERE source = 'plan' AND ref = ?1", [&reference])?);
    }
    if chapters.len() > MAX_PLAN_DAY_CHAPTERS {
        return Err(invalid("too many chapters for one plan day"));
    }
    let completed: Option<i64> =
        c.query_row("SELECT completed_at FROM plan_day WHERE plan_id = ?1 AND day = ?2", params![plan_id, day], |r| r.get(0)).optional()?;
    let Some(at) = completed else { return Ok(0) };
    let set = chapters.iter().copied().collect::<BTreeSet<_>>();
    if rows(c)? + set.len() as i64 > MAX_ROWS {
        return Err(invalid("reading log full"));
    }
    let mut n = 0;
    for ch in set {
        let mut e = Entry::chapter(ch, None, Source::Plan, at.max(1));
        e.reference = reference.clone();
        n += usize::from(put(c, &e)?);
    }
    Ok(n)
}

/// One ticked plan day with its chapters (computed by the UI from the plan definition).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanDayChapters {
    pub plan_id: String,
    pub day: i64,
    pub chapters: Vec<ChapterRef>,
}

/// Counts plan days ticked before this feature existed (or before an import): every listed day
/// that is ticked in `plan_day` adds its chapters once (a second call adds nothing).
pub fn count_plans(c: &Connection, days: &[PlanDayChapters]) -> Result<usize> {
    if days.len() > MAX_PLAN_DAYS {
        return Err(invalid("too many plan days"));
    }
    let mut n = 0;
    for d in days {
        n += plan_day(c, &d.plan_id, d.day, true, &d.chapters)?;
    }
    Ok(n)
}

/// Removes every reading. Returns the rows removed.
pub fn reset(c: &Connection) -> Result<usize> {
    Ok(c.execute("DELETE FROM reading_log", [])?)
}

/// What a coverage covers.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    /// Readings at or after this time (Unix ms); `None` = from the start.
    pub from: Option<i64>,
    /// Readings before this time; `None` = up to now.
    pub to: Option<i64>,
    /// Only readings in this edition; `None` = every edition (and readings without one).
    pub version: Option<String>,
    /// Minutes east of UTC of the user's time zone (calendar days of the streaks).
    pub tz_offset_min: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterStat {
    pub book: i64,
    pub chapter: i64,
    pub count: i64,
    pub last_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkStat {
    pub work: String,
    pub lang: String,
    /// Distinct sections read.
    pub sections: i64,
    pub count: i64,
    pub last_at: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Streak {
    /// Consecutive days with a reading up to today (or yesterday, when today has none yet).
    pub current: i64,
    pub longest: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    /// Chapters with at least one reading in the period (at most 1,189).
    pub chapters: Vec<ChapterStat>,
    /// Works with read sections in the period, most recent first (at most [`MAX_WORKS`]).
    pub works: Vec<WorkStat>,
    /// Readings in the period (chapters and sections).
    pub readings: i64,
    /// Calendar days with a reading in the period.
    pub active_days: i64,
    /// Streaks over all readings (independent of period and edition).
    pub streak: Streak,
    /// Editions that occur in the log (for the filter).
    pub editions: Vec<String>,
    /// Rows in the log (all periods).
    pub total: i64,
}

/// Calendar day (days since 1970-01-01 in the user's zone) of a time.
fn day_of(at: i64, offset_ms: i64) -> i64 {
    (at + offset_ms).div_euclid(DAY_MS)
}

/// Current and longest run of consecutive days; `days` distinct and sorted newest first.
pub fn streaks(days: &[i64], today: i64) -> Streak {
    let mut longest = 0;
    let mut run = 0;
    let mut prev: Option<i64> = None;
    for &d in days {
        run = if prev == Some(d + 1) { run + 1 } else { 1 };
        longest = longest.max(run);
        prev = Some(d);
    }
    // The run from the newest day backwards, if that day is today or yesterday.
    let mut current = 0;
    if days.first().is_some_and(|&first| first == today || first == today - 1) {
        current = 1 + days.windows(2).take_while(|w| w[1] == w[0] - 1).count() as i64;
    }
    Streak { current, longest }
}

/// Coverage of a period (bounded, see the module documentation).
pub fn coverage(c: &Connection, q: &Query, now: i64) -> Result<Coverage> {
    if let Some(v) = &q.version {
        check_version(v)?;
    }
    if q.tz_offset_min.abs() > 14 * 60 {
        return Err(invalid("invalid time zone"));
    }
    let from = q.from.unwrap_or(0);
    let to = q.to.unwrap_or(i64::MAX);
    let version = q.version.as_deref();
    let mut stmt = c.prepare(
        "SELECT book, chapter, count(*), max(read_at) FROM reading_log
          WHERE kind = 'chapter' AND read_at >= ?1 AND read_at < ?2 AND (?3 IS NULL OR version = ?3)
          GROUP BY book, chapter ORDER BY book, chapter LIMIT 1189",
    )?;
    let chapters = stmt
        .query_map(params![from, to, version], |r| Ok(ChapterStat { book: r.get(0)?, chapter: r.get(1)?, count: r.get(2)?, last_at: r.get(3)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = c.prepare(
        "SELECT work_slug, lang, count(DISTINCT section), count(*), max(read_at) FROM reading_log
          WHERE kind = 'section' AND read_at >= ?1 AND read_at < ?2 AND ?3 IS NULL
          GROUP BY work_slug, lang ORDER BY max(read_at) DESC, work_slug LIMIT ?4",
    )?;
    let works = stmt
        .query_map(params![from, to, version, MAX_WORKS as i64], |r| {
            Ok(WorkStat { work: r.get(0)?, lang: r.get(1)?, sections: r.get(2)?, count: r.get(3)?, last_at: r.get(4)? })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let offset = q.tz_offset_min * 60_000;
    let (readings, active_days): (i64, i64) = c.query_row(
        "SELECT count(*), count(DISTINCT (read_at + ?4) / 86400000) FROM reading_log
          WHERE read_at >= ?1 AND read_at < ?2 AND (?3 IS NULL OR version = ?3)",
        params![from, to, version, offset],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut stmt = c.prepare("SELECT DISTINCT (read_at + ?1) / 86400000 AS d FROM reading_log WHERE read_at > 0 ORDER BY d DESC LIMIT ?2")?;
    let days = stmt.query_map(params![offset, MAX_STREAK_DAYS], |r| r.get::<_, i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = c.prepare("SELECT DISTINCT version FROM reading_log WHERE version IS NOT NULL ORDER BY version LIMIT ?1")?;
    let editions = stmt.query_map([MAX_EDITIONS as i64], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Coverage { chapters, works, readings, active_days, streak: streaks(&days, day_of(now, offset)), editions, total: rows(c)? })
}

/// All readings, oldest first (backup; at most [`MAX_ROWS`]).
pub fn export(c: &Connection) -> Result<Vec<Entry>> {
    let mut stmt = c.prepare(
        "SELECT book, chapter, work_slug, lang, section, version, source, ref, read_at FROM reading_log ORDER BY id LIMIT ?1",
    )?;
    let out = stmt
        .query_map([MAX_ROWS], |r| {
            Ok(Entry {
                book: r.get(0)?,
                chapter: r.get(1)?,
                work: r.get(2)?,
                lang: r.get(3)?,
                section: r.get(4)?,
                version: r.get(5)?,
                source: Source::parse(&r.get::<_, String>(6)?).unwrap_or(Source::Manual),
                reference: r.get(7)?,
                read_at: r.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(out)
}

/// Result of an import.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub added: usize,
    /// Already stored (the same reading).
    pub known: usize,
    /// Invalid entries or entries over the bounds.
    pub skipped: usize,
}

/// Imports readings (validated one by one; at most [`MAX_IMPORT`], the rest is skipped).
pub fn import(c: &Connection, entries: &[Entry]) -> Result<Imported> {
    import_at_most(c, entries, MAX_IMPORT)
}

/// [`import`] of at most `limit` entries (a backup restores up to [`MAX_ROWS`]).
pub fn import_at_most(c: &Connection, entries: &[Entry], limit: usize) -> Result<Imported> {
    let mut n = Imported::default();
    let mut total = rows(c)?;
    for (i, e) in entries.iter().enumerate() {
        if i >= limit || total >= MAX_ROWS || e.validate().is_err() {
            n.skipped += 1;
            continue;
        }
        if put(c, e)? {
            n.added += 1;
            total += 1;
        } else {
            n.known += 1;
        }
    }
    Ok(n)
}

/// Chapter of a Socinus Bible / sync `canonId` (KJV chapter key `BBCCC000`, or the first verse of a
/// chapter without KJV counterpart): its book and chapter, if that is a KJV chapter.
pub fn chapter_of_canon(canon: i64) -> Option<ChapterRef> {
    let ch = ChapterRef { book: canon / 1_000_000, chapter: (canon / 1000) % 1000 };
    check_chapter(ch).ok().map(|()| ch)
}

/// A `readChapters` entry of a Socinus Bible backup (`{canonId, readAt}`, seconds).
pub fn from_mobile_chapter(v: &Value) -> Option<Entry> {
    let ch = chapter_of_canon(v.get("canonId")?.as_i64()?)?;
    let at = v.get("readAt")?.as_i64()?.checked_mul(1000)?;
    let e = Entry::chapter(ch, None, Source::Mobile, at);
    e.validate().ok().map(|()| e)
}

/// A `readSections` entry of a Socinus Bible backup (`{workSlug, lang, slug, readAt}`, seconds).
pub fn from_mobile_section(v: &Value) -> Option<Entry> {
    let s = |k: &str| v.get(k).and_then(Value::as_str);
    let at = v.get("readAt")?.as_i64()?.checked_mul(1000)?;
    let e = Entry::section(s("workSlug")?, s("lang")?, s("slug")?, Source::Mobile, at);
    e.validate().ok().map(|()| e)
}

#[cfg(test)]
mod tests;
