//! Custom reading plans (V030-PLAN F7): the user builds a plan from books or ranges, a pace and
//! reading days. Only the **spec** is stored; the days are computed from it in the UI
//! (`src/panels/plans/builder/generate.ts`), balanced by verse count. Progress is the ordinary plan
//! progress of [`super::plans`] under the plan id `u-…`; deleting a custom plan deletes its progress
//! (trigger), so undoing the delete brings both back.
//!
//! Spec (JSON, camelCase; the stored form is the re-serialized, validated struct):
//! ```text
//! { "v": 1,
//!   "scope": { "kind": "bible" | "ot" | "nt" } | { "kind": "books", "books": [40, 41] }
//!          | { "kind": "ranges", "ranges": [[45001001, 45008039], …] },   // KJV canon ids, real verses
//!   "pace":  { "kind": "days", "days": 90 } | { "kind": "until", "endDay": 20_550 } | { "kind": "chapters", "perDay": 3 },
//!   "weekdays": 31,        // bit 0 = Monday … bit 6 = Sunday
//!   "startDay": 20_822,    // days since 1970-01-01 (as `plan_state.start_day`)
//!   "splitLong": false,    // long chapters may be split
//!   "keep": [88, 91, 85] }  // after an edit: verses of days 1–3 exactly as before (days read stay)
//! ```
//!
//! Spec `v: 1` is frozen: progress is stored as day numbers, so the generator's output for a v1 spec
//! must never change. A different algorithm needs `v: 2` here and in the generator.

use rand::RngCore;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::{now_ms, Result, UserError};

pub mod app;
mod generate;
pub use generate::{generate_days, PlanDay};
use crate::modules::books::KJV_VERSE_COUNTS;

/// Migration step of this package (V7, after the undo journal V6 in `schema::MIGRATIONS`).
pub const MIGRATION: &[&str] = &[
    "CREATE TABLE custom_plan (
       id         TEXT PRIMARY KEY CHECK (id LIKE 'u-%' AND length(id) <= 64),
       name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
       spec_json  TEXT NOT NULL CHECK (length(spec_json) <= 8192),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "CREATE TRIGGER custom_plan_delete_progress AFTER DELETE ON custom_plan
     BEGIN DELETE FROM plan_state WHERE plan_id = OLD.id; END",
];

/// Longest plan (ten years of daily reading).
pub const MAX_DAYS: i64 = 3650;
/// Most custom plans kept.
pub const MAX_CUSTOM_PLANS: usize = 50;
/// Most typed ranges in one plan.
pub const MAX_RANGES: usize = 200;
/// Largest stored spec (`custom_plan.spec_json`).
pub const MAX_SPEC_BYTES: usize = 8192;
/// Longest plan name in characters.
pub const MAX_NAME: usize = 80;
/// Most chapters per day for the pace "chapters per day".
pub const MAX_PER_DAY: i64 = 50;
/// Most verses a scope may cover (twice the Bible; typed ranges may repeat).
pub const MAX_SCOPE_VERSES: i64 = 2 * 31_102;
/// Latest calendar day accepted (year 2400).
const MAX_CALENDAR_DAY: i64 = 157_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PlanScope {
    Bible,
    Ot,
    Nt,
    Books { books: Vec<i64> },
    Ranges { ranges: Vec<[i64; 2]> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PlanPace {
    Days { days: i64 },
    Until { end_day: i64 },
    Chapters { per_day: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanSpec {
    pub v: u32,
    pub scope: PlanScope,
    pub pace: PlanPace,
    pub weekdays: i64,
    pub start_day: i64,
    #[serde(default)]
    pub split_long: bool,
    /// Verses of the days kept after an edit (days 1…k exactly as before).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep: Option<Vec<i64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPlan {
    pub id: String,
    pub name: String,
    pub spec: PlanSpec,
    pub created_at: i64,
    pub updated_at: i64,
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

fn verses_of(book: i64, chapter: i64) -> Option<i64> {
    let chapters = KJV_VERSE_COUNTS.get(usize::try_from(book - 1).ok()?)?;
    chapters.get(usize::try_from(chapter - 1).ok()?).map(|&v| v as i64)
}

fn chapters_of(book: i64) -> i64 {
    usize::try_from(book - 1).ok().and_then(|b| KJV_VERSE_COUNTS.get(b)).map_or(0, |c| c.len() as i64)
}

/// `(book, chapter, verse)` of a canon id with a real verse (1…count); `None` outside the canon.
fn split_id(id: i64) -> Option<(i64, i64, i64)> {
    let (book, chapter, verse) = (id / 1_000_000, (id / 1000) % 1000, id % 1000);
    let count = verses_of(book, chapter)?;
    (verse >= 1 && verse <= count).then_some((book, chapter, verse))
}

/// Chapters (pieces) and verses a scope covers, as the generator counts them.
fn scope_size(scope: &PlanScope) -> Result<(i64, i64)> {
    let whole = |books: &mut dyn Iterator<Item = i64>| {
        books.fold((0, 0), |(c, v), b| (c + chapters_of(b), v + (1..=chapters_of(b)).filter_map(|ch| verses_of(b, ch)).sum::<i64>()))
    };
    Ok(match scope {
        PlanScope::Bible => whole(&mut (1..=66)),
        PlanScope::Ot => whole(&mut (1..=39)),
        PlanScope::Nt => whole(&mut (40..=66)),
        PlanScope::Books { books } => {
            let mut seen = [false; 67];
            if books.is_empty() || books.len() > 66 {
                return Err(invalid("invalid plan books"));
            }
            for &b in books {
                if !(1..=66).contains(&b) || std::mem::replace(&mut seen[b as usize], true) {
                    return Err(invalid("invalid plan books"));
                }
            }
            whole(&mut books.iter().copied())
        }
        PlanScope::Ranges { ranges } => {
            if ranges.is_empty() || ranges.len() > MAX_RANGES {
                return Err(invalid("invalid plan ranges"));
            }
            let (mut chapters, mut verses) = (0, 0);
            for &[from, to] in ranges {
                let (fb, fc, fv) = split_id(from).ok_or_else(|| invalid("plan range outside the canon"))?;
                let (tb, tc, tv) = split_id(to).ok_or_else(|| invalid("plan range outside the canon"))?;
                if (tb, tc, tv) < (fb, fc, fv) {
                    return Err(invalid("invalid plan range"));
                }
                let (mut b, mut c) = (fb, fc);
                loop {
                    let first = if (b, c) == (fb, fc) { fv } else { 1 };
                    let last = if (b, c) == (tb, tc) { tv } else { verses_of(b, c).unwrap_or(0) };
                    chapters += 1;
                    verses += last - first + 1;
                    if (b, c) == (tb, tc) {
                        break;
                    }
                    if c < chapters_of(b) {
                        c += 1;
                    } else {
                        (b, c) = (b + 1, 1);
                    }
                }
            }
            (chapters, verses)
        }
    })
    .and_then(|(chapters, verses)| if verses > MAX_SCOPE_VERSES { Err(invalid("plan scope too large")) } else { Ok((chapters, verses)) })
}

/// Reading days in `[start, end]` with the weekday mask (bit 0 = Monday; 1970-01-01 was a Thursday).
pub fn reading_days(start: i64, end: i64, mask: i64) -> i64 {
    if end < start {
        return 0;
    }
    let per_week = (0..7).filter(|w| mask & (1 << w) != 0).count() as i64;
    let span = end - start + 1;
    let tail = (0..span % 7).filter(|i| mask & (1 << (start + span / 7 * 7 + i + 3).rem_euclid(7)) != 0).count() as i64;
    span / 7 * per_week + tail
}

impl PlanSpec {
    /// Checks the bounds (canon, ≤ [`MAX_DAYS`] days, weekday mask ≠ 0) and returns the plan length.
    pub fn validate(&self) -> Result<i64> {
        if self.v != 1 {
            return Err(invalid("unknown plan spec version"));
        }
        if !(1..=127).contains(&self.weekdays) {
            return Err(invalid("a plan needs at least one reading day"));
        }
        if !(0..=MAX_CALENDAR_DAY).contains(&self.start_day) {
            return Err(invalid("invalid plan start"));
        }
        let (chapters, verses) = scope_size(&self.scope)?;
        let days = match self.pace {
            PlanPace::Days { days } => days,
            PlanPace::Until { end_day } => {
                if !(self.start_day..=MAX_CALENDAR_DAY).contains(&end_day) || end_day - self.start_day > MAX_DAYS * 7 {
                    return Err(invalid("invalid plan end"));
                }
                reading_days(self.start_day, end_day, self.weekdays)
            }
            PlanPace::Chapters { per_day } => {
                if !(1..=MAX_PER_DAY).contains(&per_day) {
                    return Err(invalid("invalid chapters per day"));
                }
                (chapters + per_day - 1) / per_day
            }
        };
        if !(1..=MAX_DAYS).contains(&days) || days > verses {
            return Err(invalid("invalid plan length"));
        }
        if let Some(keep) = &self.keep {
            let (n, kept) = (keep.len() as i64, keep.iter().sum::<i64>());
            if n < 1 || n >= days || keep.iter().any(|&v| v < 1) || verses - kept < days - n {
                return Err(invalid("invalid plan keep"));
            }
        }
        Ok(days)
    }

    fn to_json(&self) -> Result<String> {
        let json = serde_json::to_string(self).map_err(|e| UserError::Format(e.to_string()))?;
        if json.len() > MAX_SPEC_BYTES {
            return Err(invalid("plan spec too large"));
        }
        Ok(json)
    }
}

/// A plan must fit the sync format as `readings` (§7.10): otherwise it could not travel and a
/// later change of it would be lost to the other devices. Studio's builder stays far below the limit
/// except for the longest plans over many separate passages.
fn check_syncable(spec: &PlanSpec) -> Result<()> {
    app::readings_of(spec).map(|_| ()).ok_or_else(|| invalid("plan too large: fewer days or fewer passages, please"))
}

fn check_name(name: &str) -> Result<String> {
    let name = name.trim();
    let n = name.chars().count();
    if n == 0 || n > MAX_NAME {
        return Err(invalid("invalid plan name"));
    }
    Ok(name.to_string())
}

fn check_id(id: &str) -> Result<()> {
    let ok = id.len() > 2
        && id.len() <= 64
        && id.starts_with("u-")
        && id[2..].bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if ok {
        Ok(())
    } else {
        Err(invalid("invalid custom plan id"))
    }
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<(String, String, String, i64, i64)> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
}

fn decode((id, name, spec, created_at, updated_at): (String, String, String, i64, i64)) -> Result<CustomPlan> {
    let spec = serde_json::from_str(&spec).map_err(|e| UserError::Format(e.to_string()))?;
    Ok(CustomPlan { id, name, spec, created_at, updated_at })
}

/// All custom plans, newest first. A row whose spec this version cannot read is skipped.
pub fn list(c: &Connection) -> Result<Vec<CustomPlan>> {
    let mut stmt = c.prepare("SELECT id, name, spec_json, created_at, updated_at FROM custom_plan ORDER BY created_at DESC, id")?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().filter_map(|r| decode(r).ok()).collect())
}

pub fn get(c: &Connection, id: &str) -> Result<CustomPlan> {
    let row = c
        .query_row("SELECT id, name, spec_json, created_at, updated_at FROM custom_plan WHERE id = ?1", [id], from_row)
        .optional()?
        .ok_or(UserError::NotFound)?;
    decode(row)
}

/// Creates a plan; with `start` its progress starts on the spec's start day in the same action.
pub fn create(c: &Connection, name: &str, spec: &PlanSpec, start: bool) -> Result<CustomPlan> {
    let name = check_name(name)?;
    spec.validate()?;
    if spec.keep.is_some() {
        return Err(invalid("a new plan keeps no days"));
    }
    let json = spec.to_json()?;
    check_syncable(spec)?;
    if c.query_row("SELECT count(*) FROM custom_plan", [], |r| r.get::<_, i64>(0))? as usize >= MAX_CUSTOM_PLANS {
        return Err(invalid("too many custom plans"));
    }
    let mut raw = [0u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    let id = format!("u-{}", hex::encode(raw));
    let now = now_ms();
    c.execute(
        "INSERT INTO custom_plan (id, name, spec_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, name, json, now],
    )?;
    if start {
        super::plans::start(c, &id, spec.start_day)?;
    }
    get(c, &id)
}

/// Edits a plan (name, pace, reading days; `keep` freezes the days already read). With
/// `start_day`, a running plan is moved so the re-spread days follow the kept ones from there.
pub fn update(c: &Connection, id: &str, name: &str, spec: &PlanSpec, start_day: Option<i64>) -> Result<CustomPlan> {
    check_id(id)?;
    let name = check_name(name)?;
    spec.validate()?;
    let json = spec.to_json()?;
    check_syncable(spec)?;
    let n = c.execute(
        "UPDATE custom_plan SET name = ?2, spec_json = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, name, json, now_ms()],
    )?;
    if n == 0 {
        return Err(UserError::NotFound);
    }
    if let Some(day) = start_day {
        if !(0..=MAX_CALENDAR_DAY).contains(&day) {
            return Err(invalid("invalid plan start"));
        }
        c.execute("UPDATE plan_state SET start_day = ?2, updated_at = ?3 WHERE plan_id = ?1", params![id, day, now_ms()])?;
    }
    get(c, id)
}

/// Name of a plan, read raw (also for a row whose spec this version cannot read).
pub fn name(c: &Connection, id: &str) -> Result<String> {
    c.query_row("SELECT name FROM custom_plan WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)
}

/// Deletes a plan; the trigger removes its progress (`plan_state`, then `plan_day`).
pub fn delete(c: &Connection, id: &str) -> Result<()> {
    if c.execute("DELETE FROM custom_plan WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// Sync projection of a Studio plan (format §7.10, `customPlan` with `origin` `studio`): stores the
/// plan as its record carries it (name, spec, creation time), checked as a local edit is. A new plan
/// beyond [`MAX_CUSTOM_PLANS`] is refused (it stays in the sync mirror).
pub fn put_synced(c: &Connection, id: &str, name: &str, spec: &PlanSpec, created_at: i64, now: i64) -> Result<()> {
    check_id(id)?;
    let name = check_name(name)?;
    spec.validate()?;
    let json = spec.to_json()?;
    check_syncable(spec)?;
    let exists = c.query_row("SELECT 1 FROM custom_plan WHERE id = ?1", [id], |_| Ok(())).optional()?.is_some();
    if !exists && c.query_row("SELECT count(*) FROM custom_plan", [], |r| r.get::<_, i64>(0))? as usize >= MAX_CUSTOM_PLANS {
        return Err(invalid("too many custom plans"));
    }
    c.execute(
        "INSERT INTO custom_plan (id, name, spec_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, spec_json = excluded.spec_json, created_at = excluded.created_at, updated_at = excluded.updated_at",
        params![id, name, json, created_at, now],
    )?;
    Ok(())
}

/// Import (backup restore): adds a plan that is not there yet (by id). Returns whether it was added.
pub fn merge(c: &Connection, p: &CustomPlan) -> Result<bool> {
    check_id(&p.id)?;
    let name = check_name(&p.name)?;
    p.spec.validate()?;
    let json = p.spec.to_json()?;
    Ok(c.execute(
        "INSERT OR IGNORE INTO custom_plan (id, name, spec_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![p.id, name, json, p.created_at, p.updated_at],
    )? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::{migrate, open_memory, plans, schema, undo};

    fn spec(scope: PlanScope, pace: PlanPace) -> PlanSpec {
        PlanSpec { v: 1, scope, pace, weekdays: 0b001_1111, start_day: 20_822, split_long: false, keep: None }
    }

    fn nt90() -> PlanSpec {
        spec(PlanScope::Nt, PlanPace::Days { days: 90 })
    }

    #[test]
    fn spec_json_shape_matches_the_ui() {
        let s: PlanSpec = serde_json::from_value(serde_json::json!({
            "v": 1, "scope": { "kind": "ranges", "ranges": [[45001001, 45008039]] },
            "pace": { "kind": "until", "endDay": 20_900 }, "weekdays": 127, "startDay": 20_822, "splitLong": true,
            "keep": [30, 40, 30]
        }))
        .unwrap();
        assert_eq!(s.pace, PlanPace::Until { end_day: 20_900 });
        assert_eq!(s.validate().unwrap(), 79);
        let back = serde_json::to_value(&s).unwrap();
        assert_eq!(back["scope"]["kind"], "ranges");
        assert_eq!(back["pace"]["endDay"], 20_900);
        assert!(serde_json::from_value::<PlanSpec>(serde_json::json!({
            "v": 1, "scope": { "kind": "nt" }, "pace": { "kind": "days", "days": 9 }, "weekdays": 1, "startDay": 1, "sql": "x"
        }))
        .is_err());
    }

    #[test]
    fn spec_bounds() {
        assert_eq!(nt90().validate().unwrap(), 90);
        assert_eq!(spec(PlanScope::Bible, PlanPace::Days { days: 3650 }).validate().unwrap(), 3650);
        assert!(spec(PlanScope::Bible, PlanPace::Days { days: 3651 }).validate().is_err(), "≤ 3,650 days");
        assert!(spec(PlanScope::Nt, PlanPace::Days { days: 0 }).validate().is_err());
        assert!(spec(PlanScope::Books { books: vec![31] }, PlanPace::Days { days: 22 }).validate().is_err(), "Obadiah has 21 verses");
        assert!(PlanSpec { weekdays: 0, ..nt90() }.validate().is_err(), "mask ≠ 0");
        assert!(PlanSpec { weekdays: 128, ..nt90() }.validate().is_err());
        assert!(spec(PlanScope::Books { books: vec![] }, PlanPace::Days { days: 1 }).validate().is_err());
        assert!(spec(PlanScope::Books { books: vec![67] }, PlanPace::Days { days: 1 }).validate().is_err(), "inside the canon");
        assert!(spec(PlanScope::Books { books: vec![40, 40] }, PlanPace::Days { days: 1 }).validate().is_err());
        let range = |a, b| spec(PlanScope::Ranges { ranges: vec![[a, b]] }, PlanPace::Days { days: 1 });
        assert!(range(45_008_001, 45_008_039).validate().is_ok());
        assert!(range(45_008_001, 45_008_040).validate().is_err(), "Romans 8 has 39 verses");
        assert!(range(45_008_000, 45_008_039).validate().is_err(), "verse 0");
        assert!(range(45_017_001, 45_017_002).validate().is_err(), "Romans has 16 chapters");
        assert!(range(45_008_039, 45_008_001).validate().is_err(), "reversed");
        assert!(range(1_050_001, 2_001_022).validate().is_ok(), "across books");
        // NT: 260 chapters; 3 per day = 87 days.
        assert_eq!(spec(PlanScope::Nt, PlanPace::Chapters { per_day: 3 }).validate().unwrap(), 87);
        assert!(spec(PlanScope::Nt, PlanPace::Chapters { per_day: 0 }).validate().is_err());
        // Mon–Fri from Monday 2027-01-04 (day 20_822) to Friday 2027-01-15: 10 reading days.
        assert_eq!(spec(PlanScope::Nt, PlanPace::Until { end_day: 20_833 }).validate().unwrap(), 10);
        assert!(spec(PlanScope::Nt, PlanPace::Until { end_day: 20_821 }).validate().is_err());
        let keep = |v: Vec<i64>| PlanSpec { keep: Some(v), ..nt90() };
        assert!(keep(vec![80; 10]).validate().is_ok());
        assert!(keep(vec![]).validate().is_err());
        assert!(keep(vec![80, 0, 80]).validate().is_err(), "every kept day has verses");
        assert!(keep(vec![1; 90]).validate().is_err(), "nothing left to spread");
        assert!(keep(vec![795; 10]).validate().is_err(), "fewer verses than days left");
        // At most twice the Bible.
        let all = [1_001_001, 66_022_021];
        let ranges = |n: usize| spec(PlanScope::Ranges { ranges: vec![all; n] }, PlanPace::Days { days: 365 });
        assert!(ranges(2).validate().is_ok());
        assert!(ranges(3).validate().is_err());
    }

    #[test]
    fn reading_days_follow_the_mask() {
        // 2027-01-04 is a Monday.
        assert_eq!(reading_days(20_822, 20_828, 0b001_1111), 5);
        assert_eq!(reading_days(20_822, 20_828, 0b110_0000), 2);
        assert_eq!(reading_days(20_822, 20_822 + 69, 127), 70);
        assert_eq!(reading_days(20_822, 20_822 + 69, 0b001_1111), 50);
        assert_eq!(reading_days(20_827, 20_828, 0b001_1111), 0, "a weekend");
        assert_eq!(reading_days(5, 4, 127), 0);
    }

    #[test]
    fn create_edit_delete() {
        let c = open_memory().unwrap();
        let p = create(&c, "  NT in 90 Tagen ", &nt90(), true).unwrap();
        assert!(p.id.starts_with("u-"));
        assert_eq!(p.name, "NT in 90 Tagen");
        assert_eq!(plans::get(&c, &p.id).unwrap().start_day, 20_822);
        assert_eq!(list(&c).unwrap(), vec![p.clone()]);
        assert!(create(&c, "", &nt90(), false).is_err());
        assert!(create(&c, &"x".repeat(81), &nt90(), false).is_err());
        assert!(create(&c, "kept", &PlanSpec { keep: Some(vec![10]), ..nt90() }, false).is_err());

        plans::set_day(&c, &p.id, 1, true).unwrap();
        let edited = PlanSpec { pace: PlanPace::Days { days: 120 }, keep: Some(vec![90]), ..nt90() };
        let u = update(&c, &p.id, "NT langsam", &edited, Some(20_900)).unwrap();
        assert_eq!((u.name.as_str(), &u.spec), ("NT langsam", &edited));
        let progress = plans::get(&c, &p.id).unwrap();
        assert_eq!((progress.start_day, progress.completed.len()), (20_900, 1), "progress is kept");
        assert!(update(&c, "u-missing", "x", &nt90(), None).is_err());
        assert!(update(&c, "nt-90", "x", &nt90(), None).is_err(), "built-in ids are not custom plans");

        // A row this version cannot read is not listed, but its name can be read and it can be deleted.
        c.execute("UPDATE custom_plan SET spec_json = '{\"v\":2}' WHERE id = ?1", [&p.id]).unwrap();
        assert!(list(&c).unwrap().is_empty());
        assert_eq!(name(&c, &p.id).unwrap(), "NT langsam");
        delete(&c, &p.id).unwrap();
        assert!(list(&c).unwrap().is_empty());
        assert!(plans::list(&c).unwrap().is_empty(), "progress goes with the plan");
        let days: i64 = c.query_row("SELECT count(*) FROM plan_day", [], |r| r.get(0)).unwrap();
        assert_eq!(days, 0);
        assert!(matches!(delete(&c, &p.id), Err(UserError::NotFound)));
    }

    #[test]
    fn schema_rejects_bad_rows() {
        let c = open_memory().unwrap();
        let ins = |id: &str, name: &str, spec: &str| {
            c.execute("INSERT INTO custom_plan (id, name, spec_json, created_at, updated_at) VALUES (?1, ?2, ?3, 1, 1)", params![id, name, spec])
        };
        assert!(ins("u-1", "ok", "{}").is_ok());
        assert!(ins("nt-90", "x", "{}").is_err(), "custom ids start with u-");
        assert!(ins("u-2", "", "{}").is_err());
        assert!(ins("u-3", "x", &"x".repeat(8193)).is_err());
    }

    /// Undo of a delete brings back the plan **and** its progress rows (the cascade runs inside
    /// the journaled action); redo deletes both again.
    #[test]
    fn delete_is_one_action_with_its_progress() {
        let mut c = open_memory().unwrap();
        let p = undo::action(&mut c, undo::Act::new("undo.plans.create").arg("name", "NT"), |tx| create(tx, "NT", &nt90(), true)).unwrap();
        plans::set_day(&c, &p.id, 1, true).unwrap();
        plans::set_day(&c, &p.id, 2, true).unwrap();
        let before = (list(&c).unwrap(), plans::list(&c).unwrap());
        undo::action(&mut c, undo::Act::new("undo.plans.delete").arg("name", "NT"), |tx| delete(tx, &p.id)).unwrap();
        assert!(list(&c).unwrap().is_empty() && plans::list(&c).unwrap().is_empty());
        let days = |c: &Connection| c.query_row("SELECT count(*) FROM plan_day", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(days(&c), 0);
        assert!(undo::state(&c, None).unwrap().can_undo);
        undo::undo_step(&mut c, None).unwrap().expect("the delete is undone");
        assert_eq!((list(&c).unwrap(), plans::list(&c).unwrap()), before, "plan and progress are back");
        assert_eq!(days(&c), 2);
        undo::redo_step(&mut c, None).unwrap().expect("the delete is redone");
        assert!(list(&c).unwrap().is_empty() && plans::list(&c).unwrap().is_empty());
        assert_eq!(days(&c), 0);
    }

    #[test]
    fn migration_keeps_existing_progress() {
        let mut conn = Connection::open_in_memory().unwrap();
        let idx = schema::MIGRATIONS.iter().position(|m| m.first() == MIGRATION.first()).expect("registered in schema.rs");
        let tx = conn.transaction().unwrap();
        for step in &schema::MIGRATIONS[..idx] {
            for ddl in *step {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [idx as i64]).unwrap();
        tx.execute("INSERT INTO plan_state (plan_id, start_day, active, updated_at) VALUES ('nt-90', 100, 1, 1)", []).unwrap();
        tx.execute("INSERT INTO plan_day (plan_id, day, completed_at) VALUES ('nt-90', 1, 1)", []).unwrap();
        tx.commit().unwrap();
        migrate(&mut conn).unwrap();
        let p = plans::get(&conn, "nt-90").unwrap();
        assert_eq!((p.start_day, p.completed.len()), (100, 1));
        assert!(list(&conn).unwrap().is_empty());
    }

    #[test]
    fn merge_adds_once() {
        let c = open_memory().unwrap();
        let p = create(&c, "Psalmen", &spec(PlanScope::Books { books: vec![19] }, PlanPace::Days { days: 30 }), false).unwrap();
        let other = open_memory().unwrap();
        assert!(merge(&other, &p).unwrap());
        assert!(!merge(&other, &p).unwrap());
        assert_eq!(list(&other).unwrap(), vec![p.clone()]);
        let bad = CustomPlan { spec: PlanSpec { weekdays: 0, ..p.spec.clone() }, id: "u-ff".into(), ..p };
        assert!(merge(&other, &bad).is_err());
    }
}
