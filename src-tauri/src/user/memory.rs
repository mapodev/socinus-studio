//! Memory verses (V030-PLAN F5, Logos "Memorization", Socinus Bible "Lernverse"): Bible passages the
//! user learns by heart, each in one edition and in an optional deck, with a spaced-repetition
//! state. The schedule itself (SM-2) is computed in the UI by `src/panels/drill/sm2.ts`, like for the
//! objection trainer; this module stores the states, checks their bounds and merges them on import.
//!
//! A verse is a Bible anchor of one chapter (at most [`MAX_RANGE`] verses) with a required edition.
//! Only the anchor is stored, never text: the panel loads the text through the reader's commands
//! for display (protected editions are displayed only, never exported).
//!
//! Days are calendar days since 1970-01-01 (like reading plans and the trainer). A verse that was
//! never practised has no `last_day` and counts as new.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::schema::{anchor_check, anchor_cols};
use super::{now_ms, Anchor, Result, UserError, ANCHOR_COLUMNS};

/// Schema step of this package (V9 in the 0.3.0 merge order): one table, Bible anchors only.
pub const MIGRATION: &[&str] = &[
    concat!(
        "CREATE TABLE memory_verse (id INTEGER PRIMARY KEY, ",
        anchor_cols!(),
        ", deck          TEXT NOT NULL DEFAULT '' CHECK (length(deck) <= 80),
           ease          REAL NOT NULL DEFAULT 2.5 CHECK (ease BETWEEN 1.3 AND 5.0),
           interval_days INTEGER NOT NULL DEFAULT 0 CHECK (interval_days >= 0),
           reps          INTEGER NOT NULL DEFAULT 0 CHECK (reps >= 0),
           lapses        INTEGER NOT NULL DEFAULT 0 CHECK (lapses >= 0),
           due_day       INTEGER NOT NULL,
           last_day      INTEGER,
           last_grade    INTEGER CHECK (last_grade BETWEEN 0 AND 3),
           created_at    INTEGER NOT NULL,
           updated_at    INTEGER NOT NULL, ",
        anchor_check!(),
        ", CHECK (anchor_type = 'bible' AND version IS NOT NULL AND word_from IS NULL))"
    ),
    "CREATE UNIQUE INDEX memory_verse_passage_idx ON memory_verse (deck, version, canon_from, canon_to)",
    "CREATE INDEX memory_verse_due_idx ON memory_verse (due_day)",
];

/// Most verses kept (Socinus Bible allows 1,000; room for several decks).
pub const MAX_VERSES: usize = 5_000;
/// Most verses in one entry (one chapter).
pub const MAX_RANGE: i64 = 30;
/// Longest deck name.
pub const MAX_DECK: usize = 80;
/// Longest interval (about 100 years).
pub const MAX_INTERVAL: i64 = 36_500;
/// Most ids per remove call.
pub const MAX_IDS: usize = 1_000;
/// Range of plausible calendar days (1970 … about 2517).
const DAYS: std::ops::RangeInclusive<i64> = 0..=200_000;

/// One memory verse with its learning state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryVerse {
    #[serde(default)]
    pub id: i64,
    /// Edition code.
    pub version: String,
    pub canon_from: i64,
    pub canon_to: i64,
    /// Deck name; empty = no deck.
    #[serde(default)]
    pub deck: String,
    /// SM-2 ease factor, 1.3–5.0.
    pub ease: f64,
    /// Current interval in days.
    pub interval: i64,
    /// Successful reviews in a row.
    pub reps: i64,
    /// Times forgotten.
    pub lapses: i64,
    /// Calendar day the verse is due.
    pub due_day: i64,
    /// Calendar day of the last review; `None` = never practised (new).
    pub last_day: Option<i64>,
    /// Last grade: 0 again, 1 hard, 2 good, 3 easy.
    pub last_grade: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// The state after a review, computed by `sm2.ts` (`review`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub ease: f64,
    pub interval: i64,
    pub reps: i64,
    pub lapses: i64,
    pub due_day: i64,
    pub last_day: i64,
    pub last_grade: i64,
}

fn invalid(what: &str) -> UserError {
    UserError::Invalid(format!("invalid memory verse: {what}"))
}

/// Edition, one chapter, at most [`MAX_RANGE`] verses.
fn check_passage(version: &str, canon_from: i64, canon_to: i64) -> Result<()> {
    Anchor::Bible { version: Some(version.to_string()), canon_from, canon_to, word_from: None, word_to: None }.validate()?;
    if canon_from / 1000 != canon_to / 1000 || canon_to - canon_from >= MAX_RANGE || canon_from % 1000 == 0 {
        return Err(invalid("passage"));
    }
    Ok(())
}

fn check_deck(deck: &str) -> Result<()> {
    if deck.len() > MAX_DECK || deck.trim() != deck || deck.chars().any(char::is_control) {
        return Err(invalid("deck"));
    }
    Ok(())
}

fn check_state(v: &MemoryVerse) -> Result<()> {
    let ok = (1.3..=5.0).contains(&v.ease)
        && (0..=MAX_INTERVAL).contains(&v.interval)
        && (0..=100_000).contains(&v.reps)
        && (0..=100_000).contains(&v.lapses)
        && DAYS.contains(&v.due_day)
        && v.last_day.is_none_or(|d| DAYS.contains(&d))
        && v.last_grade.is_none_or(|g| (0..=3).contains(&g));
    if ok {
        Ok(())
    } else {
        Err(invalid("state"))
    }
}

fn check(v: &MemoryVerse) -> Result<()> {
    check_passage(&v.version, v.canon_from, v.canon_to)?;
    check_deck(&v.deck)?;
    check_state(v)
}

const COLS: &str =
    "id, version, canon_from, canon_to, deck, ease, interval_days, reps, lapses, due_day, last_day, last_grade, created_at, updated_at";

fn row(r: &Row<'_>) -> rusqlite::Result<MemoryVerse> {
    Ok(MemoryVerse {
        id: r.get(0)?,
        version: r.get(1)?,
        canon_from: r.get(2)?,
        canon_to: r.get(3)?,
        deck: r.get(4)?,
        ease: r.get(5)?,
        interval: r.get(6)?,
        reps: r.get(7)?,
        lapses: r.get(8)?,
        due_day: r.get(9)?,
        last_day: r.get(10)?,
        last_grade: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
    })
}

/// Verses of one deck (all if `None`), due first, then in Bible order.
pub fn list(c: &Connection, deck: Option<&str>) -> Result<Vec<MemoryVerse>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {COLS} FROM memory_verse WHERE ?1 IS NULL OR deck = ?1 ORDER BY due_day, canon_from, id LIMIT {MAX_VERSES}"
    ))?;
    let rows = stmt.query_map([deck], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Verses to practise on `day` (due or new) in one deck (all if `None`): reviewed ones most overdue
/// first, then new ones in the order they were added.
pub fn due(c: &Connection, day: i64, deck: Option<&str>) -> Result<Vec<MemoryVerse>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {COLS} FROM memory_verse WHERE due_day <= ?1 AND (?2 IS NULL OR deck = ?2)
          ORDER BY last_day IS NULL, due_day, created_at, id LIMIT {MAX_VERSES}"
    ))?;
    let rows = stmt.query_map(params![day, deck], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get(c: &Connection, id: i64) -> Result<MemoryVerse> {
    c.query_row(&format!("SELECT {COLS} FROM memory_verse WHERE id = ?1"), [id], row).optional()?.ok_or(UserError::NotFound)
}

fn find(c: &Connection, deck: &str, version: &str, canon_from: i64, canon_to: i64) -> Result<Option<MemoryVerse>> {
    Ok(c
        .query_row(
            &format!("SELECT {COLS} FROM memory_verse WHERE deck = ?1 AND version = ?2 AND canon_from = ?3 AND canon_to = ?4"),
            params![deck, version, canon_from, canon_to],
            row,
        )
        .optional()?)
}

fn count(c: &Connection) -> Result<usize> {
    Ok(c.query_row("SELECT count(*) FROM memory_verse", [], |r| r.get::<_, i64>(0))? as usize)
}

fn insert(c: &Connection, v: &MemoryVerse) -> Result<i64> {
    let anchor = Anchor::Bible { version: Some(v.version.clone()), canon_from: v.canon_from, canon_to: v.canon_to, word_from: None, word_to: None };
    let mut values: Vec<rusqlite::types::Value> = anchor.values().to_vec();
    values.extend([
        v.deck.clone().into(),
        v.ease.into(),
        v.interval.into(),
        v.reps.into(),
        v.lapses.into(),
        v.due_day.into(),
        v.last_day.into(),
        v.last_grade.into(),
        v.created_at.into(),
        v.updated_at.into(),
    ]);
    c.execute(
        &format!(
            "INSERT INTO memory_verse ({ANCHOR_COLUMNS}, deck, ease, interval_days, reps, lapses, due_day, last_day, last_grade, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ),
        rusqlite::params_from_iter(values),
    )?;
    Ok(c.last_insert_rowid())
}

/// A new verse as it is added on `day`.
pub fn fresh(version: &str, canon_from: i64, canon_to: i64, deck: &str, day: i64) -> MemoryVerse {
    MemoryVerse {
        id: 0,
        version: version.to_string(),
        canon_from,
        canon_to,
        deck: deck.to_string(),
        ease: 2.5,
        interval: 0,
        reps: 0,
        lapses: 0,
        due_day: day,
        last_day: None,
        last_grade: None,
        created_at: 0,
        updated_at: 0,
    }
}

/// Adds a passage of `anchor` (a Bible anchor; its own edition is ignored) in `version` to `deck`,
/// due on `day`. A passage already in that deck and edition is returned unchanged.
pub fn add(c: &Connection, anchor: &Anchor, version: &str, deck: &str, day: i64) -> Result<MemoryVerse> {
    let Anchor::Bible { canon_from, canon_to, .. } = anchor else {
        return Err(invalid("only Bible passages can be learnt"));
    };
    let mut v = fresh(version, *canon_from, *canon_to, deck.trim(), day);
    check(&v)?;
    if let Some(existing) = find(c, &v.deck, version, v.canon_from, v.canon_to)? {
        return Ok(existing);
    }
    if count(c)? >= MAX_VERSES {
        return Err(UserError::Invalid("too many memory verses".into()));
    }
    let now = now_ms();
    v.created_at = now;
    v.updated_at = now;
    v.id = insert(c, &v)?;
    Ok(v)
}

/// Removes verses; returns how many were removed.
pub fn remove(c: &Connection, ids: &[i64]) -> Result<usize> {
    if ids.len() > MAX_IDS {
        return Err(UserError::Invalid("too many ids".into()));
    }
    let mut n = 0;
    for id in ids {
        n += c.execute("DELETE FROM memory_verse WHERE id = ?1", [id])?;
    }
    Ok(n)
}

/// Stores the state of a verse after a review; returns the verse.
pub fn grade(c: &Connection, id: i64, r: &Review) -> Result<MemoryVerse> {
    let mut v = get(c, id)?;
    v.ease = r.ease;
    v.interval = r.interval;
    v.reps = r.reps;
    v.lapses = r.lapses;
    v.due_day = r.due_day;
    v.last_day = Some(r.last_day);
    v.last_grade = Some(r.last_grade);
    check_state(&v)?;
    v.updated_at = now_ms();
    c.execute(
        "UPDATE memory_verse SET ease = ?2, interval_days = ?3, reps = ?4, lapses = ?5, due_day = ?6, last_day = ?7, last_grade = ?8,
           updated_at = ?9 WHERE id = ?1",
        params![id, v.ease, v.interval, v.reps, v.lapses, v.due_day, v.last_day, v.last_grade, v.updated_at],
    )?;
    Ok(v)
}

/// Forgets the progress of one deck (all if `None`): its verses become new, due on `day`.
/// Returns how many verses changed.
pub fn reset(c: &Connection, deck: Option<&str>, day: i64) -> Result<usize> {
    Ok(c.execute(
        "UPDATE memory_verse SET ease = 2.5, interval_days = 0, reps = 0, lapses = 0, due_day = ?1, last_day = NULL, last_grade = NULL,
           updated_at = ?2
         WHERE (?3 IS NULL OR deck = ?3) AND (last_day IS NOT NULL OR due_day != ?1)",
        params![day, now_ms(), deck],
    )?)
}

/// Import (backup restore): a verse is the same with the same deck, edition and passage; the more
/// recently changed state wins. Returns whether something changed.
pub fn merge(c: &Connection, v: &MemoryVerse) -> Result<bool> {
    check(v)?;
    match find(c, &v.deck, &v.version, v.canon_from, v.canon_to)? {
        Some(mine) if mine.updated_at >= v.updated_at => Ok(false),
        Some(mine) => {
            c.execute(
                "UPDATE memory_verse SET ease = ?2, interval_days = ?3, reps = ?4, lapses = ?5, due_day = ?6, last_day = ?7, last_grade = ?8,
                   updated_at = ?9 WHERE id = ?1",
                params![mine.id, v.ease, v.interval, v.reps, v.lapses, v.due_day, v.last_day, v.last_grade, v.updated_at],
            )?;
            Ok(true)
        }
        None if count(c)? >= MAX_VERSES => Ok(false),
        None => {
            insert(c, v)?;
            Ok(true)
        }
    }
}

/// Deck of a Socinus Bible entry: its first tag (trimmed, without control characters, cut to
/// [`MAX_DECK`] bytes); no tags = no deck. Decks exist by name, so a new name makes a new deck.
fn deck_of_tags(e: &serde_json::Value) -> String {
    let first = e.get("tags").and_then(serde_json::Value::as_array).and_then(|t| t.first()).and_then(serde_json::Value::as_str).unwrap_or("");
    let clean: String = first.chars().filter(|c| !c.is_control()).collect();
    let mut deck = String::new();
    for c in clean.trim().chars() {
        if deck.len() + c.len_utf8() > MAX_DECK {
            break;
        }
        deck.push(c);
    }
    deck.trim_end().to_string()
}

/// A Socinus Bible "Lernvers" (format version 3, list `memorize`) as a memory verse, or the reason
/// it cannot be placed. The app keeps a Leitner box (1–5) instead of SM-2: box 1 counts as a lapse
/// state, higher boxes as that many successful reviews; the interval is the distance between the
/// last review and the due day. Times are seconds in the file; the app stores local midnight, so
/// days are rounded to the nearest calendar day (as for reading plans in `mobile.rs`).
pub fn from_mobile(e: &serde_json::Value) -> std::result::Result<MemoryVerse, &'static str> {
    let int = |v: &serde_json::Value, k: &str| v.get(k).and_then(serde_json::Value::as_i64);
    let anchor = e.get("anchor").ok_or("invalidEntry")?;
    if anchor.get("kind").and_then(serde_json::Value::as_str) != Some("verse") {
        return Err("invalidEntry");
    }
    let version = anchor.get("versionCode").and_then(serde_json::Value::as_str).ok_or("invalidEntry")?;
    let from = int(anchor, "canonId").ok_or("invalidEntry")?;
    let to = e.get("end").and_then(|end| int(end, "canonId")).unwrap_or(from);
    let day = |s: i64| (s + 43_200).div_euclid(86_400);
    let created = int(e, "createdAt").unwrap_or(0);
    let mut v = fresh(version, from, to, &deck_of_tags(e), day(int(e, "dueAt").unwrap_or(created)));
    v.created_at = created.saturating_mul(1000);
    v.updated_at = v.created_at;
    if let Some(last) = int(e, "lastReviewedAt") {
        let boxed = int(e, "box").unwrap_or(1).clamp(1, 5);
        v.last_day = Some(day(last));
        v.reps = boxed - 1;
        v.last_grade = Some(if boxed == 1 { 0 } else { 2 });
        v.interval = (v.due_day - day(last)).clamp(0, MAX_INTERVAL);
        v.updated_at = last.saturating_mul(1000);
    }
    check(&v).map_err(|_| "invalidEntry")?;
    Ok(v)
}

// ---- SM-2 (port of `src/panels/drill/sm2.ts`) ----------------------------------------------------
//
// The app grades in the UI (`toReview` in `src/panels/memory/practice.ts` → `review` of the
// trainer's SM-2). The MCP server records a review without the UI, so it needs the same schedule:
// the same `f64` steps in the same order, pinned by `review_matches_the_ui` (the same states as
// `practice.test.ts`, "the SM-2 schedule the MCP server ports").

const START_EASE: f64 = 2.5;

fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    hi.min(lo.max(v))
}

/// `Math.round` of JS for the non-negative values used here.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Ease after a review (`nextEase`): grades 0 again, 1 hard, 2 good, 3 easy.
fn next_ease(ease: f64, grade: i64) -> f64 {
    if grade == 0 {
        return clamp(ease - 0.2, 1.3, 5.0);
    }
    let q = [1.0, 3.0, 4.0, 5.0][grade as usize];
    let e = ease + (0.1 - (5.0 - q) * (0.08 + (5.0 - q) * 0.02));
    clamp(js_round(e * 1000.0) / 1000.0, 1.3, 5.0)
}

/// Interval after a review (`nextInterval`); `None` = a verse never practised.
fn next_interval(state: Option<&MemoryVerse>, grade: i64) -> i64 {
    if grade == 0 {
        return 1;
    }
    let reps = state.map_or(0, |v| v.reps);
    let prev = state.map_or(0, |v| v.interval) as f64;
    let ease = state.map_or(START_EASE, |v| v.ease);
    let days = match (reps, grade) {
        (0, 3) => 4.0,
        (0, _) => 1.0,
        (1, 1) => 3.0,
        (1, 2) => 6.0,
        (1, _) => 8.0,
        (_, 1) => (prev + 1.0).max(js_round(prev * 1.2)),
        (_, 2) => (prev + 1.0).max(js_round(prev * ease)),
        _ => (prev + 2.0).max(js_round(prev * ease * 1.3)),
    };
    clamp(days, 1.0, MAX_INTERVAL as f64) as i64
}

/// The state of `v` after a review with `grade` (0 again … 3 easy) on calendar day `today`, as the
/// memory panel computes it (`toReview`): a verse without `last_day` counts as new.
pub fn review(v: &MemoryVerse, grade: i64, today: i64) -> Result<Review> {
    if !(0..=3).contains(&grade) || !DAYS.contains(&today) {
        return Err(invalid("review"));
    }
    let state = v.last_day.is_some().then_some(v);
    let interval = next_interval(state, grade);
    Ok(Review {
        ease: next_ease(state.map_or(START_EASE, |s| s.ease), grade),
        interval,
        reps: if grade == 0 { 0 } else { state.map_or(0, |s| s.reps) + 1 },
        lapses: state.map_or(0, |s| s.lapses) + i64::from(grade == 0 && state.is_some()),
        due_day: today + interval,
        last_day: today,
        last_grade: grade,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;

    const ROM_8_28: i64 = 45_008_028;

    fn bible(from: i64, to: i64) -> Anchor {
        Anchor::Bible { version: None, canon_from: from, canon_to: to, word_from: None, word_to: None }
    }

    fn good(day: i64, interval: i64) -> Review {
        Review { ease: 2.5, interval, reps: 1, lapses: 0, due_day: day + interval, last_day: day, last_grade: 2 }
    }

    /// The states `practice.test.ts` checks for the same grades ("the SM-2 schedule the MCP server
    /// ports"): `review` is the UI's schedule, float for float.
    #[test]
    fn review_matches_the_ui() {
        let expected: [(i64, f64, i64, i64, i64, i64); 14] = [
            (2, 2.5, 1, 1, 0, 20431),
            (2, 2.5, 6, 2, 0, 20437),
            (3, 2.6, 20, 3, 0, 20457),
            (1, 2.46, 24, 4, 0, 20481),
            (0, 2.26, 1, 0, 1, 20482),
            (2, 2.26, 1, 1, 1, 20483),
            (3, 2.36, 8, 2, 1, 20491),
            (3, 2.46, 25, 3, 1, 20516),
            (1, 2.32, 30, 4, 1, 20546),
            (2, 2.32, 70, 5, 1, 20616),
            (0, 2.1199999999999997, 1, 0, 2, 20617),
            (0, 1.9199999999999997, 1, 0, 3, 20618),
            (3, 2.02, 4, 1, 3, 20622),
            (2, 2.02, 6, 2, 3, 20628),
        ];
        let mut v = fresh("KJV", 43_003_016, 43_003_016, "", 20_430);
        let mut day = 20_430;
        for (grade, ease, interval, reps, lapses, due) in expected {
            let r = review(&v, grade, day).unwrap();
            assert_eq!((r.ease, r.interval, r.reps, r.lapses, r.due_day, r.last_grade), (ease, interval, reps, lapses, due, grade), "grade {grade} on {day}");
            (v.ease, v.interval, v.reps, v.lapses, v.due_day, v.last_day, v.last_grade) = (r.ease, r.interval, r.reps, r.lapses, r.due_day, Some(r.last_day), Some(r.last_grade));
            day = r.due_day;
        }
        // A new verse answered "again" is no lapse; easy many times stops at the bounds.
        let new = fresh("KJV", 43_003_016, 43_003_016, "", 20_430);
        assert_eq!(review(&new, 0, 20_430).unwrap().lapses, 0);
        let mut v = new;
        for _ in 0..60 {
            let r = review(&v, 3, 20_430).unwrap();
            (v.ease, v.interval, v.reps, v.lapses, v.last_day) = (r.ease, r.interval, r.reps, r.lapses, Some(r.last_day));
        }
        assert_eq!((v.interval, v.ease), (MAX_INTERVAL, 5.0));
        assert!(review(&v, 4, 20_430).is_err() && review(&v, -1, 20_430).is_err() && review(&v, 2, -5).is_err());
    }

    #[test]
    fn add_list_due_remove() {
        let c = open_memory().unwrap();
        let a = add(&c, &bible(ROM_8_28, ROM_8_28), "LUT1912", "", 100).unwrap();
        assert!(a.id > 0 && a.last_day.is_none());
        let again = add(&c, &bible(ROM_8_28, ROM_8_28), "LUT1912", "", 101).unwrap();
        assert_eq!(again, a, "the same passage in a deck is added once");
        let b = add(&c, &bible(43_003_016, 43_003_017), "KJV", "John", 100).unwrap();
        add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", "", 100).unwrap();
        assert_eq!(list(&c, None).unwrap().len(), 3);
        assert_eq!(list(&c, Some("John")).unwrap(), vec![b.clone()]);
        grade(&c, a.id, &good(100, 1)).unwrap();
        let due_ids: Vec<i64> = due(&c, 100, None).unwrap().into_iter().map(|v| v.id).collect();
        assert!(!due_ids.contains(&a.id) && due_ids.len() == 2, "graded verse is due tomorrow");
        let tomorrow = due(&c, 101, None).unwrap();
        assert_eq!(tomorrow[0].id, a.id, "reviewed verses come before new ones");
        assert_eq!(remove(&c, &[a.id, b.id, 999]).unwrap(), 2);
        assert_eq!(list(&c, None).unwrap().len(), 1);
    }

    #[test]
    fn rejects_bad_passages_decks_and_states() {
        let c = open_memory().unwrap();
        assert!(add(&c, &bible(ROM_8_28, 45_009_001), "KJV", "", 1).is_err(), "two chapters");
        assert!(add(&c, &bible(45_008_001, 45_008_039), "KJV", "", 1).is_err(), "more than 30 verses");
        assert!(add(&c, &bible(45_008_000, 45_008_000), "KJV", "", 1).is_err(), "verse 0");
        assert!(add(&c, &bible(ROM_8_28, ROM_8_28), "", "", 1).is_err(), "edition required");
        assert!(add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", &"x".repeat(81), 1).is_err());
        assert!(add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", "a\nb", 1).is_err());
        let work = Anchor::Work { work_slug: "w".into(), lang: "de".into(), block_id: 1, char_start: 0, char_end: 5 };
        assert!(add(&c, &work, "KJV", "", 1).is_err());
        let v = add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", " Romans ", 1).unwrap();
        assert_eq!(v.deck, "Romans", "deck names are trimmed");
        for bad in [Review { ease: 1.0, ..good(1, 1) }, Review { interval: -1, ..good(1, 1) }, Review { last_grade: 4, ..good(1, 1) }] {
            assert!(grade(&c, v.id, &bad).is_err(), "{bad:?}");
        }
        assert!(matches!(grade(&c, 999, &good(1, 1)), Err(UserError::NotFound)));
    }

    #[test]
    fn reset_makes_verses_new_again() {
        let c = open_memory().unwrap();
        let a = add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", "A", 1).unwrap();
        let b = add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", "B", 1).unwrap();
        grade(&c, a.id, &good(1, 6)).unwrap();
        grade(&c, b.id, &good(1, 6)).unwrap();
        assert_eq!(reset(&c, Some("A"), 5).unwrap(), 1);
        let a2 = get(&c, a.id).unwrap();
        assert_eq!((a2.reps, a2.interval, a2.due_day, a2.last_day, a2.last_grade), (0, 0, 5, None, None));
        assert_eq!(get(&c, b.id).unwrap().reps, 1);
        assert_eq!(reset(&c, None, 5).unwrap(), 1, "only changed verses count");
    }

    #[test]
    fn merge_prefers_the_newer_state() {
        let c = open_memory().unwrap();
        let mine = add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", "", 1).unwrap();
        let older = MemoryVerse { updated_at: mine.updated_at - 1, due_day: 50, ..mine.clone() };
        assert!(!merge(&c, &older).unwrap());
        let newer = MemoryVerse { id: 77, updated_at: mine.updated_at + 1, due_day: 50, last_day: Some(40), last_grade: Some(3), ..mine.clone() };
        assert!(merge(&c, &newer).unwrap());
        let got = get(&c, mine.id).unwrap();
        assert_eq!((got.due_day, got.last_day), (50, Some(40)), "merged into the existing row");
        assert!(merge(&c, &fresh("LUT1912", 43_003_016, 43_003_016, "", 3)).unwrap(), "new verses are added");
        assert_eq!(list(&c, None).unwrap().len(), 2);
    }

    #[test]
    fn mobile_entries_map_to_sm2_states() {
        let reviewed = serde_json::json!({
            "anchor": {"kind": "verse", "versionCode": "LUT1912", "canonId": 43_003_016, "snippet": "Also hat Gott"},
            "end": {"versionCode": "LUT1912", "canonId": 43_003_017},
            "tags": ["Johannes"], "box": 3, "dueAt": 1_763_000_000 + 4 * 86_400, "lastReviewedAt": 1_763_000_000,
            "reviewCount": 5, "createdAt": 1_760_000_000, "unresolved": false
        });
        let v = from_mobile(&reviewed).unwrap();
        assert_eq!((v.version.as_str(), v.canon_from, v.canon_to), ("LUT1912", 43_003_016, 43_003_017));
        assert_eq!((v.reps, v.interval, v.last_grade, v.last_day), (2, 4, Some(2), Some(1_763_000_000 / 86_400)));
        assert_eq!(v.updated_at, 1_763_000_000_000);
        assert_eq!(v.deck, "Johannes", "the first tag becomes the deck");
        let new = serde_json::json!({"anchor": {"kind": "verse", "versionCode": "KJV", "canonId": ROM_8_28}, "box": 1, "dueAt": 1_760_000_000,
            "lastReviewedAt": null, "createdAt": 1_760_000_000});
        let n = from_mobile(&new).unwrap();
        assert_eq!((n.canon_to, n.last_day, n.reps), (ROM_8_28, None, 0));
        assert_eq!(n.deck, "", "no tags, no deck");
        let long = serde_json::json!({"anchor": {"kind": "verse", "versionCode": "KJV", "canonId": ROM_8_28}, "tags": [format!(" {} ", "ż".repeat(60)), "x"]});
        assert_eq!(from_mobile(&long).unwrap().deck, "ż".repeat(40), "trimmed and cut to 80 bytes on a character boundary");
        let section = serde_json::json!({"anchor": {"kind": "section", "workSlug": "x"}, "box": 1});
        assert_eq!(from_mobile(&section), Err("invalidEntry"));
        let across = serde_json::json!({"anchor": {"kind": "verse", "versionCode": "KJV", "canonId": ROM_8_28}, "end": {"canonId": 45_009_001}});
        assert_eq!(from_mobile(&across), Err("invalidEntry"));
        // Local midnight of 2026-12-09 in Central Europe is 23:00 UTC the day before.
        let cet = 1_796_770_800;
        let midnight = serde_json::json!({"anchor": {"kind": "verse", "versionCode": "KJV", "canonId": ROM_8_28}, "box": 2,
            "dueAt": cet, "lastReviewedAt": cet - 86_400, "createdAt": cet - 86_400});
        let m = from_mobile(&midnight).unwrap();
        assert_eq!((m.due_day, m.last_day, m.interval), (20_796, Some(20_795), 1), "calendar days of 2026-12-09 and 2026-12-08");
    }

    #[test]
    fn backups_carry_memory_verses() {
        use crate::user::backup::{collect, restore, ImportMode};
        let c = open_memory().unwrap();
        let v = add(&c, &bible(ROM_8_28, ROM_8_28), "KJV", "Romans", 1).unwrap();
        grade(&c, v.id, &good(1, 6)).unwrap();
        let data = collect(&c).unwrap();
        assert_eq!(data.counts().memory, 1);
        let json = serde_json::to_string(&data).unwrap();
        let back: crate::user::backup::BackupData = serde_json::from_str(&json).unwrap();
        let mut fresh = open_memory().unwrap();
        assert_eq!(restore(&mut fresh, &back, ImportMode::Merge).unwrap().memory, 1);
        let got = list(&fresh, None).unwrap();
        assert_eq!((got[0].deck.as_str(), got[0].interval, got[0].last_day), ("Romans", 6, Some(1)));
        assert_eq!(restore(&mut fresh, &back, ImportMode::Merge).unwrap().memory, 0, "no duplicates");
        // An older backup without the list leaves the verses alone, even on replace.
        let old: crate::user::backup::BackupData = serde_json::from_value(serde_json::json!({"createdAt": 1})).unwrap();
        restore(&mut fresh, &old, ImportMode::Replace).unwrap();
        assert_eq!(list(&fresh, None).unwrap().len(), 1);
    }

    /// A schema-5 database with data migrates to this step and keeps its data (V030-PLAN §5.1).
    #[test]
    fn schema_5_database_migrates_and_keeps_data() {
        let mut conn = Connection::open_in_memory().unwrap();
        for step in &crate::user::schema::MIGRATIONS[..5] {
            for ddl in *step {
                conn.execute_batch(ddl).unwrap();
            }
        }
        conn.execute("INSERT INTO schema_version (version) VALUES (5)", []).unwrap();
        conn.execute(
            "INSERT INTO drill_card (card_id, ease, interval_days, reps, lapses, due_day, last_day, last_grade, updated_at)
             VALUES ('joh-1-1:f', 2.5, 1, 1, 0, 10, 9, 2, 1)",
            [],
        )
        .unwrap();
        crate::user::migrate(&mut conn).unwrap();
        assert_eq!(crate::user::schema_version(&conn).unwrap(), crate::user::schema::current_version());
        assert_eq!(crate::user::drill::list(&conn).unwrap().len(), 1);
        add(&conn, &bible(ROM_8_28, ROM_8_28), "KJV", "", 1).unwrap();
    }
}
