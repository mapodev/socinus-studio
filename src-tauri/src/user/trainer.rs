//! Vocabulary and parsing trainer (FEATURES N13): decks, the spaced-repetition state of every
//! word, the daily tally, parsing results per category, the words the user looked up and the
//! daily goal.
//!
//! - A **deck** is a name and a source spec ([`DeckSpec`]: a frequency band of a testament, a
//!   canon range such as a chapter or book, a verse list, or the looked-up words). Its words are
//!   computed from the free lexicon data when the deck is opened (`commands::trainer`), so a deck
//!   stores no word list and no text.
//! - A **card** is one lemma (`testament` + Strong number), shared by every deck that contains it.
//!   The schedule (SM-2, documented in `src/panels/trainer/scheduler.ts`) is computed in the UI;
//!   this module checks the bounds and stores the state, like the objection trainer (`drill`).
//! - Days are calendar days since 1970-01-01 (like reading plans).
//!
//! Local only: no sync entity (the sync spec has none for the trainer yet); travels in backups
//! (`.szbackup` field `trainer`). Practice saves are undoable (one entry per day).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE trainer_deck (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
       spec       TEXT NOT NULL CHECK (length(spec) BETWEEN 2 AND 16000),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE TABLE trainer_card (
       testament     TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
       strong        INTEGER NOT NULL CHECK (strong BETWEEN 1 AND 99999),
       ease          REAL NOT NULL CHECK (ease BETWEEN 1.3 AND 5.0),
       interval_days INTEGER NOT NULL CHECK (interval_days >= 0),
       reps          INTEGER NOT NULL CHECK (reps >= 0),
       lapses        INTEGER NOT NULL CHECK (lapses >= 0),
       due_day       INTEGER NOT NULL,
       last_day      INTEGER NOT NULL,
       last_grade    INTEGER NOT NULL CHECK (last_grade BETWEEN 0 AND 3),
       updated_at    INTEGER NOT NULL,
       PRIMARY KEY (testament, strong))",
    "CREATE INDEX trainer_card_due_idx ON trainer_card (due_day)",
    "CREATE TABLE trainer_day (
       day        INTEGER NOT NULL CHECK (day BETWEEN 0 AND 200000),
       kind       TEXT NOT NULL CHECK (kind IN ('vocab', 'parse')),
       reviews    INTEGER NOT NULL CHECK (reviews >= 0),
       correct    INTEGER NOT NULL CHECK (correct >= 0),
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (day, kind))",
    "CREATE TABLE trainer_parse_stat (
       testament  TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
       category   TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 20),
       attempts   INTEGER NOT NULL CHECK (attempts >= 0),
       correct    INTEGER NOT NULL CHECK (correct >= 0),
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (testament, category))",
    "CREATE TABLE trainer_lookup (
       testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
       strong    INTEGER NOT NULL CHECK (strong BETWEEN 1 AND 99999),
       looked_at INTEGER NOT NULL,
       PRIMARY KEY (testament, strong))",
    "CREATE TABLE trainer_setting (
       key        TEXT PRIMARY KEY CHECK (key IN ('daily_goal')),
       value      INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
];

/// Most decks.
pub const MAX_DECKS: usize = 100;
/// Most cards (every NT and OT lemma fits).
pub const MAX_CARDS: usize = 20_000;
/// Most ranges of a verse-list deck.
pub const MAX_SPEC_RANGES: usize = 200;
/// Looked-up words kept (newest first).
pub const MAX_LOOKUPS: usize = 500;
/// Days of the tally returned for the statistics.
pub const STAT_DAYS: i64 = 60;
/// Longest interval (about 100 years).
pub const MAX_INTERVAL: i64 = 36_500;
pub const DEFAULT_GOAL: i64 = 20;
pub const MAX_GOAL: i64 = 500;
/// Parsing categories (`commands::trainer::category_of`).
pub const CATEGORIES: &[&str] = &["verb", "participle", "infinitive", "noun", "adjective", "pronoun"];
const MIN_CANON: i64 = 1_000_000;
const MAX_CANON: i64 = 66_999_999;
const MAX_DAY: i64 = 200_000;

/// Where the words of a deck come from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DeckSpec {
    /// Lemmas of a testament occurring at least `min_total` (and at most `max_total`) times.
    Frequency { testament: String, min_total: i64, #[serde(default)] max_total: Option<i64> },
    /// Lemmas of a canon range (a chapter or book the user reads).
    Range { canon_from: i64, canon_to: i64, #[serde(default)] min_total: Option<i64> },
    /// Lemmas of a verse list (canon ranges).
    Verses { ranges: Vec<[i64; 2]>, #[serde(default)] min_total: Option<i64> },
    /// The words the user looked up (newest first).
    Lookups,
}

fn testament_ok(t: &str) -> bool {
    matches!(t, "OT" | "NT")
}

fn range_ok(from: i64, to: i64) -> bool {
    (MIN_CANON..=MAX_CANON).contains(&from) && (from..=MAX_CANON).contains(&to)
}

fn min_ok(m: Option<i64>) -> bool {
    m.is_none_or(|m| (1..=100_000).contains(&m))
}

impl DeckSpec {
    pub fn validate(&self) -> Result<()> {
        let ok = match self {
            DeckSpec::Frequency { testament, min_total, max_total } => {
                testament_ok(testament) && min_ok(Some(*min_total)) && max_total.is_none_or(|m| m >= *min_total && m <= 100_000)
            }
            DeckSpec::Range { canon_from, canon_to, min_total } => range_ok(*canon_from, *canon_to) && min_ok(*min_total),
            DeckSpec::Verses { ranges, min_total } => {
                !ranges.is_empty() && ranges.len() <= MAX_SPEC_RANGES && ranges.iter().all(|[a, b]| range_ok(*a, *b)) && min_ok(*min_total)
            }
            DeckSpec::Lookups => true,
        };
        if ok {
            Ok(())
        } else {
            Err(UserError::Invalid("invalid deck source".into()))
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deck {
    #[serde(default)]
    pub id: i64,
    pub name: String,
    pub spec: DeckSpec,
    #[serde(default)]
    pub position: i64,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VocabCard {
    pub testament: String,
    pub strong: i64,
    /// SM-2 ease factor, 1.3–5.0.
    pub ease: f64,
    /// Current interval in days.
    pub interval: i64,
    /// Successful reviews in a row.
    pub reps: i64,
    /// Times forgotten.
    pub lapses: i64,
    pub due_day: i64,
    pub last_day: i64,
    /// 0 again, 1 hard, 2 good, 3 easy.
    pub last_grade: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayTally {
    pub day: i64,
    /// `vocab` or `parse`.
    pub kind: String,
    pub reviews: i64,
    pub correct: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseStat {
    pub testament: String,
    pub category: String,
    pub attempts: i64,
    pub correct: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    pub testament: String,
    pub strong: i64,
    pub looked_at: i64,
}

/// Everything the panel shows (bounded by the caps above).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainerState {
    pub decks: Vec<Deck>,
    pub cards: Vec<VocabCard>,
    /// The last [`STAT_DAYS`] days with any practice (all days in backups).
    pub days: Vec<DayTally>,
    pub parse: Vec<ParseStat>,
    pub goal: i64,
    pub lookups: usize,
}

/// The whole trainer for a backup.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrainerBackup {
    pub decks: Vec<Deck>,
    pub cards: Vec<VocabCard>,
    pub days: Vec<DayTally>,
    pub parse: Vec<ParseStat>,
    pub lookups: Vec<Lookup>,
    pub goal: Option<i64>,
    pub goal_updated_at: i64,
}

fn invalid(what: &str) -> UserError {
    UserError::Invalid(format!("invalid trainer {what}"))
}

fn check_card(c: &VocabCard) -> Result<()> {
    let ok = testament_ok(&c.testament)
        && (1..=99_999).contains(&c.strong)
        && (1.3..=5.0).contains(&c.ease)
        && (0..=MAX_INTERVAL).contains(&c.interval)
        && (0..=100_000).contains(&c.reps)
        && (0..=100_000).contains(&c.lapses)
        && (0..=MAX_DAY).contains(&c.due_day)
        && (0..=MAX_DAY).contains(&c.last_day)
        && (0..=3).contains(&c.last_grade);
    if ok { Ok(()) } else { Err(invalid("card")) }
}

fn check_name(name: &str) -> Result<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 120 {
        return Err(invalid("deck name"));
    }
    Ok(n.to_string())
}

fn spec_json(spec: &DeckSpec) -> Result<String> {
    spec.validate()?;
    serde_json::to_string(spec).map_err(|e| UserError::Format(e.to_string()))
}

fn deck_row(r: &rusqlite::Row) -> rusqlite::Result<(i64, String, String, i64, i64, i64)> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
}

/// Decks in their order; a deck whose spec this version cannot read is left out.
pub fn decks(c: &Connection) -> Result<Vec<Deck>> {
    let mut stmt = c.prepare("SELECT id, name, spec, position, created_at, updated_at FROM trainer_deck ORDER BY position, id")?;
    let rows = stmt.query_map([], deck_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, name, spec, position, created_at, updated_at)| {
            serde_json::from_str::<DeckSpec>(&spec).ok().map(|spec| Deck { id, name, spec, position, created_at, updated_at })
        })
        .collect())
}

pub fn deck(c: &Connection, id: i64) -> Result<Deck> {
    decks(c)?.into_iter().find(|d| d.id == id).ok_or(UserError::NotFound)
}

/// Creates a deck (`id` 0) or renames / changes one.
pub fn save_deck(c: &Connection, name: &str, spec: &DeckSpec, id: Option<i64>) -> Result<Deck> {
    let name = check_name(name)?;
    let json = spec_json(spec)?;
    let now = now_ms();
    let id = match id {
        Some(id) => {
            if c.execute("UPDATE trainer_deck SET name = ?2, spec = ?3, updated_at = ?4 WHERE id = ?1", params![id, name, json, now])? == 0 {
                return Err(UserError::NotFound);
            }
            id
        }
        None => {
            let n: i64 = c.query_row("SELECT count(*) FROM trainer_deck", [], |r| r.get(0))?;
            if n as usize >= MAX_DECKS {
                return Err(UserError::Invalid("too many trainer decks".into()));
            }
            c.execute(
                "INSERT INTO trainer_deck (name, spec, position, created_at, updated_at)
                 VALUES (?1, ?2, (SELECT coalesce(max(position), -1) + 1 FROM trainer_deck), ?3, ?3)",
                params![name, json, now],
            )?;
            c.last_insert_rowid()
        }
    };
    deck(c, id)
}

pub fn delete_deck(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM trainer_deck WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

const CARD_COLS: &str = "testament, strong, ease, interval_days, reps, lapses, due_day, last_day, last_grade, updated_at";

fn card_row(r: &rusqlite::Row) -> rusqlite::Result<VocabCard> {
    Ok(VocabCard {
        testament: r.get(0)?,
        strong: r.get(1)?,
        ease: r.get(2)?,
        interval: r.get(3)?,
        reps: r.get(4)?,
        lapses: r.get(5)?,
        due_day: r.get(6)?,
        last_day: r.get(7)?,
        last_grade: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

pub fn cards(c: &Connection) -> Result<Vec<VocabCard>> {
    let mut stmt = c.prepare(&format!("SELECT {CARD_COLS} FROM trainer_card ORDER BY due_day, testament, strong LIMIT {MAX_CARDS}"))?;
    let rows = stmt.query_map([], card_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn upsert_card(c: &Connection, card: &VocabCard, updated_at: i64) -> Result<()> {
    c.execute(
        &format!(
            "INSERT INTO trainer_card ({CARD_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT (testament, strong) DO UPDATE SET ease = excluded.ease, interval_days = excluded.interval_days,
               reps = excluded.reps, lapses = excluded.lapses, due_day = excluded.due_day, last_day = excluded.last_day,
               last_grade = excluded.last_grade, updated_at = excluded.updated_at"
        ),
        params![card.testament, card.strong, card.ease, card.interval, card.reps, card.lapses, card.due_day, card.last_day, card.last_grade, updated_at],
    )?;
    Ok(())
}

fn tally(c: &Connection, day: i64, kind: &str, correct: bool, now: i64) -> Result<()> {
    if !(0..=MAX_DAY).contains(&day) {
        return Err(invalid("day"));
    }
    c.execute(
        "INSERT INTO trainer_day (day, kind, reviews, correct, updated_at) VALUES (?1, ?2, 1, ?3, ?4)
         ON CONFLICT (day, kind) DO UPDATE SET reviews = reviews + 1, correct = correct + excluded.correct, updated_at = excluded.updated_at",
        params![day, kind, i64::from(correct), now],
    )?;
    Ok(())
}

/// Stores a card after a review on `card.last_day` and counts the review for that day (a grade of
/// "good" or "easy" counts as correct). Returns the card with its new `updated_at`.
pub fn review_card(c: &Connection, card: &VocabCard) -> Result<VocabCard> {
    check_card(card)?;
    let exists: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM trainer_card WHERE testament = ?1 AND strong = ?2)", params![card.testament, card.strong], |r| r.get(0))?;
    if !exists && c.query_row("SELECT count(*) FROM trainer_card", [], |r| r.get::<_, i64>(0))? as usize >= MAX_CARDS {
        return Err(UserError::Invalid("too many trainer cards".into()));
    }
    let now = now_ms();
    upsert_card(c, card, now)?;
    tally(c, card.last_day, "vocab", card.last_grade >= 2, now)?;
    Ok(VocabCard { updated_at: now, ..card.clone() })
}

/// Counts one answered parsing item of `category` on `day`.
pub fn record_parse(c: &Connection, testament: &str, category: &str, correct: bool, day: i64) -> Result<()> {
    if !testament_ok(testament) || !CATEGORIES.contains(&category) {
        return Err(invalid("parse result"));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO trainer_parse_stat (testament, category, attempts, correct, updated_at) VALUES (?1, ?2, 1, ?3, ?4)
         ON CONFLICT (testament, category) DO UPDATE SET attempts = attempts + 1, correct = correct + excluded.correct, updated_at = excluded.updated_at",
        params![testament, category, i64::from(correct), now],
    )?;
    tally(c, day, "parse", correct, now)
}

pub fn goal(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT value FROM trainer_setting WHERE key = 'daily_goal'", [], |r| r.get(0)).optional()?.unwrap_or(DEFAULT_GOAL))
}

pub fn set_goal(c: &Connection, goal: i64) -> Result<i64> {
    if !(1..=MAX_GOAL).contains(&goal) {
        return Err(invalid("daily goal"));
    }
    c.execute(
        "INSERT INTO trainer_setting (key, value, updated_at) VALUES ('daily_goal', ?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![goal, now_ms()],
    )?;
    Ok(goal)
}

/// Records a looked-up word (newest first, at most [`MAX_LOOKUPS`] kept).
pub fn add_lookup(c: &Connection, testament: &str, strong: i64) -> Result<()> {
    if !testament_ok(testament) || !(1..=99_999).contains(&strong) {
        return Err(invalid("word"));
    }
    c.execute(
        "INSERT INTO trainer_lookup (testament, strong, looked_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (testament, strong) DO UPDATE SET looked_at = max(looked_at, excluded.looked_at)",
        params![testament, strong, now_ms()],
    )?;
    prune_lookups(c)
}

fn prune_lookups(c: &Connection) -> Result<()> {
    c.execute(
        "DELETE FROM trainer_lookup WHERE rowid NOT IN (SELECT rowid FROM trainer_lookup ORDER BY looked_at DESC, rowid DESC LIMIT ?1)",
        [MAX_LOOKUPS as i64],
    )?;
    Ok(())
}

/// Looked-up words, newest first.
pub fn lookups(c: &Connection) -> Result<Vec<Lookup>> {
    let mut stmt = c.prepare(&format!("SELECT testament, strong, looked_at FROM trainer_lookup ORDER BY looked_at DESC, rowid DESC LIMIT {MAX_LOOKUPS}"))?;
    let rows = stmt.query_map([], |r| Ok(Lookup { testament: r.get(0)?, strong: r.get(1)?, looked_at: r.get(2)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn days_since(c: &Connection, from: i64) -> Result<Vec<DayTally>> {
    let mut stmt = c.prepare("SELECT day, kind, reviews, correct, updated_at FROM trainer_day WHERE day >= ?1 ORDER BY day, kind")?;
    let rows = stmt
        .query_map([from], |r| Ok(DayTally { day: r.get(0)?, kind: r.get(1)?, reviews: r.get(2)?, correct: r.get(3)?, updated_at: r.get(4)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn parse_stats(c: &Connection) -> Result<Vec<ParseStat>> {
    let mut stmt = c.prepare("SELECT testament, category, attempts, correct, updated_at FROM trainer_parse_stat ORDER BY testament, category")?;
    let rows = stmt
        .query_map([], |r| Ok(ParseStat { testament: r.get(0)?, category: r.get(1)?, attempts: r.get(2)?, correct: r.get(3)?, updated_at: r.get(4)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// The panel's state on calendar day `today`.
pub fn state(c: &Connection, today: i64) -> Result<TrainerState> {
    let lookups: i64 = c.query_row("SELECT count(*) FROM trainer_lookup", [], |r| r.get(0))?;
    Ok(TrainerState {
        decks: decks(c)?,
        cards: cards(c)?,
        days: days_since(c, today - STAT_DAYS + 1)?,
        parse: parse_stats(c)?,
        goal: goal(c)?,
        lookups: lookups as usize,
    })
}

/// What a reset forgets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResetScope {
    /// Card states and the vocabulary tally.
    Vocab,
    /// Parsing results and their tally.
    Parse,
    /// Both, and the looked-up words. Decks and the goal stay.
    All,
}

pub fn reset(c: &Connection, scope: ResetScope) -> Result<usize> {
    let mut n = 0;
    if matches!(scope, ResetScope::Vocab | ResetScope::All) {
        n += c.execute("DELETE FROM trainer_card", [])?;
        c.execute("DELETE FROM trainer_day WHERE kind = 'vocab'", [])?;
    }
    if matches!(scope, ResetScope::Parse | ResetScope::All) {
        n += c.execute("DELETE FROM trainer_parse_stat", [])?;
        c.execute("DELETE FROM trainer_day WHERE kind = 'parse'", [])?;
    }
    if scope == ResetScope::All {
        c.execute("DELETE FROM trainer_lookup", [])?;
    }
    Ok(n)
}

/// Everything for a backup.
pub fn export(c: &Connection) -> Result<TrainerBackup> {
    let (goal, goal_updated_at) = c
        .query_row("SELECT value, updated_at FROM trainer_setting WHERE key = 'daily_goal'", [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .optional()?
        .map_or((None, 0), |(v, t)| (Some(v), t));
    Ok(TrainerBackup { decks: decks(c)?, cards: cards(c)?, days: days_since(c, 0)?, parse: parse_stats(c)?, lookups: lookups(c)?, goal, goal_updated_at })
}

/// Removes everything (a replacing restore that brings a trainer).
pub fn clear(c: &Connection) -> Result<()> {
    c.execute_batch(
        "DELETE FROM trainer_deck; DELETE FROM trainer_card; DELETE FROM trainer_day; DELETE FROM trainer_parse_stat;
         DELETE FROM trainer_lookup; DELETE FROM trainer_setting;",
    )?;
    Ok(())
}

/// Merges a backup: decks by name and source (new ones are appended), cards, tallies, results and
/// the goal by the newer `updated_at`, looked-up words by the newer time. Invalid parts are
/// skipped. Returns the decks and cards taken over.
pub fn merge(c: &Connection, b: &TrainerBackup) -> Result<usize> {
    let mut n = 0;
    let mine = decks(c)?;
    for d in &b.decks {
        let (Ok(name), Ok(json)) = (check_name(&d.name), spec_json(&d.spec)) else { continue };
        if mine.iter().any(|m| m.name == name && m.spec == d.spec) || mine.len() + n >= MAX_DECKS {
            continue;
        }
        c.execute(
            "INSERT INTO trainer_deck (name, spec, position, created_at, updated_at)
             VALUES (?1, ?2, (SELECT coalesce(max(position), -1) + 1 FROM trainer_deck), ?3, ?4)",
            params![name, json, d.created_at, d.updated_at],
        )?;
        n += 1;
    }
    let mut count: i64 = c.query_row("SELECT count(*) FROM trainer_card", [], |r| r.get(0))?;
    for card in &b.cards {
        if check_card(card).is_err() {
            continue;
        }
        let have: Option<i64> =
            c.query_row("SELECT updated_at FROM trainer_card WHERE testament = ?1 AND strong = ?2", params![card.testament, card.strong], |r| r.get(0)).optional()?;
        if have.is_some_and(|t| t >= card.updated_at) || (have.is_none() && count as usize >= MAX_CARDS) {
            continue;
        }
        if have.is_none() {
            count += 1;
        }
        upsert_card(c, card, card.updated_at)?;
        n += 1;
    }
    for d in &b.days {
        if !(0..=MAX_DAY).contains(&d.day) || !matches!(d.kind.as_str(), "vocab" | "parse") || d.reviews < 0 || d.correct < 0 || d.correct > d.reviews {
            continue;
        }
        c.execute(
            "INSERT INTO trainer_day (day, kind, reviews, correct, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (day, kind) DO UPDATE SET reviews = excluded.reviews, correct = excluded.correct, updated_at = excluded.updated_at
             WHERE excluded.updated_at > trainer_day.updated_at",
            params![d.day, d.kind, d.reviews, d.correct, d.updated_at],
        )?;
    }
    for p in &b.parse {
        if !testament_ok(&p.testament) || !CATEGORIES.contains(&p.category.as_str()) || p.attempts < 0 || p.correct < 0 || p.correct > p.attempts {
            continue;
        }
        c.execute(
            "INSERT INTO trainer_parse_stat (testament, category, attempts, correct, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (testament, category) DO UPDATE SET attempts = excluded.attempts, correct = excluded.correct, updated_at = excluded.updated_at
             WHERE excluded.updated_at > trainer_parse_stat.updated_at",
            params![p.testament, p.category, p.attempts, p.correct, p.updated_at],
        )?;
    }
    for l in b.lookups.iter().take(MAX_LOOKUPS) {
        if testament_ok(&l.testament) && (1..=99_999).contains(&l.strong) {
            c.execute(
                "INSERT INTO trainer_lookup (testament, strong, looked_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT (testament, strong) DO UPDATE SET looked_at = max(looked_at, excluded.looked_at)",
                params![l.testament, l.strong, l.looked_at],
            )?;
        }
    }
    prune_lookups(c)?;
    if let Some(g) = b.goal.filter(|g| (1..=MAX_GOAL).contains(g)) {
        c.execute(
            "INSERT INTO trainer_setting (key, value, updated_at) VALUES ('daily_goal', ?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
             WHERE excluded.updated_at > trainer_setting.updated_at",
            params![g, b.goal_updated_at],
        )?;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::open_memory;

    fn card(t: &str, n: i64, due: i64) -> VocabCard {
        VocabCard { testament: t.into(), strong: n, ease: 2.5, interval: 3, reps: 1, lapses: 0, due_day: due, last_day: due - 3, last_grade: 2, updated_at: 0 }
    }

    fn freq() -> DeckSpec {
        DeckSpec::Frequency { testament: "NT".into(), min_total: 50, max_total: None }
    }

    #[test]
    fn migration_creates_the_tables_at_the_current_version() {
        let c = open_memory().unwrap();
        let v: i64 = c.query_row("SELECT max(version) FROM schema_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, crate::user::schema::current_version());
        let pos = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).expect("listed in MIGRATIONS");
        assert_eq!(pos + 1, 20, "trainer is schema step V20");
        for t in ["trainer_deck", "trainer_card", "trainer_day", "trainer_parse_stat", "trainer_lookup", "trainer_setting"] {
            let n: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get(0)).unwrap();
            assert_eq!(n, 1, "{t}");
        }
        // Bounds hold in the schema too, not only in the checks of this module.
        assert!(c.execute("INSERT INTO trainer_card VALUES ('XX', 1, 2.5, 1, 0, 0, 1, 0, 2, 0)", []).is_err());
        assert!(c.execute("INSERT INTO trainer_setting VALUES ('other', 1, 0)", []).is_err());
    }

    #[test]
    fn a_v17_database_migrates_and_keeps_its_data() {
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        let steps = crate::user::schema::MIGRATIONS.iter().position(|m| *m == MIGRATION).unwrap();
        let tx = c.transaction().unwrap();
        for step in &crate::user::schema::MIGRATIONS[..steps] {
            for ddl in *step {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [steps as i64]).unwrap();
        tx.execute(
            "INSERT INTO drill_card (card_id, ease, interval_days, reps, lapses, due_day, last_day, last_grade, updated_at) VALUES ('joh-1-1:f', 2.5, 1, 1, 0, 2, 1, 2, 1)",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
        crate::user::migrate(&mut c).unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        assert_eq!(crate::user::drill::list(&c).unwrap().len(), 1, "the objection trainer keeps its cards");
        crate::user::undo::install(&c).unwrap();
        assert_eq!(state(&c, 2).unwrap().goal, DEFAULT_GOAL);
        save_deck(&c, "NT", &freq(), None).unwrap();
    }

    #[test]
    fn decks_round_trip_and_validate_their_source() {
        let c = open_memory().unwrap();
        let a = save_deck(&c, "  NT ≥ 50× ", &freq(), None).unwrap();
        assert_eq!(a.name, "NT ≥ 50×");
        let b = save_deck(&c, "John 1", &DeckSpec::Range { canon_from: 43_001_001, canon_to: 43_001_999, min_total: None }, None).unwrap();
        save_deck(&c, "Lookups", &DeckSpec::Lookups, None).unwrap();
        assert_eq!(decks(&c).unwrap().iter().map(|d| d.position).collect::<Vec<_>>(), [0, 1, 2]);
        let renamed = save_deck(&c, "John 1–2", &DeckSpec::Range { canon_from: 43_001_001, canon_to: 43_002_999, min_total: Some(5) }, Some(b.id)).unwrap();
        assert_eq!((renamed.id, renamed.position), (b.id, 1));
        for bad in [
            DeckSpec::Frequency { testament: "AT".into(), min_total: 50, max_total: None },
            DeckSpec::Frequency { testament: "NT".into(), min_total: 0, max_total: None },
            DeckSpec::Frequency { testament: "NT".into(), min_total: 50, max_total: Some(10) },
            DeckSpec::Range { canon_from: 5, canon_to: 10, min_total: None },
            DeckSpec::Range { canon_from: 43_002_001, canon_to: 43_001_001, min_total: None },
            DeckSpec::Verses { ranges: vec![], min_total: None },
            DeckSpec::Verses { ranges: vec![[43_003_016, 43_003_016]; MAX_SPEC_RANGES + 1], min_total: None },
        ] {
            assert!(save_deck(&c, "x", &bad, None).is_err(), "{bad:?}");
        }
        assert!(save_deck(&c, " ", &freq(), None).is_err());
        assert!(save_deck(&c, &"x".repeat(121), &freq(), None).is_err());
        // Wire form of the spec (the UI sends it like this).
        let spec: DeckSpec = serde_json::from_str(r#"{"kind":"verses","ranges":[[43003016,43003018]],"minTotal":2}"#).unwrap();
        assert_eq!(spec, DeckSpec::Verses { ranges: vec![[43_003_016, 43_003_018]], min_total: Some(2) });
        // A spec this version cannot read (from a newer version) hides the deck instead of failing.
        c.execute("UPDATE trainer_deck SET spec = '{\"kind\":\"future\"}' WHERE id = ?1", [a.id]).unwrap();
        assert_eq!(decks(&c).unwrap().len(), 2);
        delete_deck(&c, b.id).unwrap();
        assert!(matches!(delete_deck(&c, b.id), Err(UserError::NotFound)));
    }

    #[test]
    fn deck_count_is_bounded() {
        let c = open_memory().unwrap();
        for i in 0..MAX_DECKS {
            save_deck(&c, &format!("d{i}"), &freq(), None).unwrap();
        }
        assert!(save_deck(&c, "one too many", &freq(), None).is_err());
    }

    #[test]
    fn scheduler_state_persists_and_counts_the_day() {
        let c = open_memory().unwrap();
        let saved = review_card(&c, &card("NT", 3056, 20_010)).unwrap();
        assert!(saved.updated_at > 0);
        review_card(&c, &card("OT", 430, 20_005)).unwrap();
        review_card(&c, &VocabCard { last_grade: 0, lapses: 1, reps: 0, interval: 1, ..card("NT", 3056, 20_008) }).unwrap();
        let all = cards(&c).unwrap();
        assert_eq!(all.len(), 2, "one card per lemma");
        assert_eq!((all[0].testament.as_str(), all[0].strong), ("OT", 430), "due first");
        let logos = all.iter().find(|x| x.strong == 3056).unwrap();
        assert_eq!((logos.lapses, logos.reps, logos.interval, logos.last_grade, logos.due_day), (1, 0, 1, 0, 20_008));
        // The tally of each review day: reviews and correct ("good" and "easy").
        record_parse(&c, "NT", "participle", true, 20_005).unwrap();
        record_parse(&c, "NT", "participle", false, 20_005).unwrap();
        let s = state(&c, 20_007).unwrap();
        let day = |d: i64, k: &str| s.days.iter().find(|x| x.day == d && x.kind == k).map(|x| (x.reviews, x.correct));
        assert_eq!(day(20_007, "vocab"), Some((1, 1)));
        assert_eq!(day(20_002, "vocab"), Some((1, 1)));
        assert_eq!(day(20_005, "vocab"), Some((1, 0)), "the lapse of 20 005");
        assert_eq!(day(20_005, "parse"), Some((2, 1)));
        assert_eq!(s.parse, vec![ParseStat { testament: "NT".into(), category: "participle".into(), attempts: 2, correct: 1, updated_at: s.parse[0].updated_at }]);
        assert_eq!(s.goal, DEFAULT_GOAL);
        assert_eq!(state(&c, 20_002 + STAT_DAYS + 3).unwrap().days.len(), 1, "only the last 60 days");
        // Reset by part.
        assert_eq!(reset(&c, ResetScope::Parse).unwrap(), 1);
        assert_eq!(cards(&c).unwrap().len(), 2);
        assert_eq!(reset(&c, ResetScope::Vocab).unwrap(), 2);
        assert!(state(&c, 20_007).unwrap().days.is_empty());
    }

    #[test]
    fn rejects_out_of_bounds_values() {
        let c = open_memory().unwrap();
        for bad in [
            VocabCard { ease: 1.0, ..card("NT", 1, 5) },
            VocabCard { interval: -1, ..card("NT", 1, 5) },
            VocabCard { last_grade: 4, ..card("NT", 1, 5) },
            VocabCard { due_day: MAX_DAY + 1, ..card("NT", 1, 5) },
            card("XT", 1, 5),
            card("NT", 0, 5),
        ] {
            assert!(review_card(&c, &bad).is_err(), "{bad:?}");
        }
        assert!(record_parse(&c, "NT", "drop table", true, 1).is_err());
        assert!(record_parse(&c, "NT", "verb", true, -1).is_err());
        assert!(set_goal(&c, 0).is_err() && set_goal(&c, MAX_GOAL + 1).is_err());
        assert_eq!(set_goal(&c, 35).unwrap(), 35);
        assert_eq!(goal(&c).unwrap(), 35);
        assert!(add_lookup(&c, "NT", 0).is_err());
    }

    #[test]
    fn lookups_keep_the_newest() {
        let c = open_memory().unwrap();
        for n in 1..=(MAX_LOOKUPS as i64 + 5) {
            c.execute("INSERT INTO trainer_lookup VALUES ('NT', ?1, ?1)", [n]).unwrap();
        }
        add_lookup(&c, "OT", 430).unwrap();
        let l = lookups(&c).unwrap();
        assert_eq!(l.len(), MAX_LOOKUPS);
        assert_eq!((l[0].testament.as_str(), l[0].strong), ("OT", 430));
        assert!(l.iter().all(|x| x.testament == "OT" || x.strong > 6), "the oldest went");
    }

    #[test]
    fn backup_merge_prefers_newer_states_and_skips_invalid_parts() {
        let c = open_memory().unwrap();
        save_deck(&c, "NT ≥ 50×", &freq(), None).unwrap();
        let mine = review_card(&c, &card("NT", 3056, 100)).unwrap();
        set_goal(&c, 10).unwrap();
        let mut b = export(&c).unwrap();
        assert_eq!((b.decks.len(), b.cards.len(), b.goal), (1, 1, Some(10)));
        b.decks.push(Deck { id: 99, name: "John".into(), spec: DeckSpec::Range { canon_from: 43_000_000, canon_to: 43_999_999, min_total: None }, position: 5, created_at: 1, updated_at: 1 });
        b.decks.push(Deck { name: " ".into(), ..b.decks[0].clone() });
        b.cards[0] = VocabCard { due_day: 500, updated_at: mine.updated_at + 1, ..mine.clone() };
        b.cards.push(VocabCard { ease: 9.0, ..card("NT", 2316, 1) });
        b.cards.push(card("OT", 430, 7));
        b.goal = Some(40);
        b.goal_updated_at = 1;
        assert_eq!(merge(&c, &b).unwrap(), 3, "John, the newer λόγος, the new OT card");
        assert_eq!(decks(&c).unwrap().len(), 2, "the same deck is not doubled");
        let all = cards(&c).unwrap();
        assert_eq!(all.iter().find(|x| x.strong == 3056).unwrap().due_day, 500);
        assert!(all.iter().all(|x| x.strong != 2316));
        assert_eq!(goal(&c).unwrap(), 10, "the older goal of the backup loses");
        // An older state does not win; a replacing restore starts from nothing.
        let older = TrainerBackup { cards: vec![VocabCard { due_day: 1, updated_at: 1, ..mine }], ..Default::default() };
        assert_eq!(merge(&c, &older).unwrap(), 0);
        clear(&c).unwrap();
        assert!(cards(&c).unwrap().is_empty() && decks(&c).unwrap().is_empty());
        // The JSON form travels in `.szbackup`.
        let json = serde_json::to_value(&b).unwrap();
        assert_eq!(serde_json::from_value::<TrainerBackup>(json).unwrap(), b);
    }
}
