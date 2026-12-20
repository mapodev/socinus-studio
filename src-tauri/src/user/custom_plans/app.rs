//! Reading plans of Socinus Bible in Studio (sync format §7.10, entity `customPlan`).
//!
//! Both apps sync their own reading plans as `customPlan` records. A plan of the app (`origin`
//! `custom` or `import`, id `custom:…` / `import:…`) arrives only through sync and is kept here as
//! the app wrote it (table `app_plan`, V27). Studio shows it with its progress (the ordinary plan
//! progress of [`crate::user::plans`] under the app's plan id) but never edits it. A plan of Studio
//! (`origin` `studio`, id `u-…`, [`super`]) travels with its spec (`studioSpec`) and its days
//! written out as `readings` ([`readings_of`]), so the app can show it without Studio's generator.
//!
//! `readings`: one entry per plan day, `{"morning": [range, …], "evening": [range, …]}` with
//! `range` = `{"canonFrom": BBCCCVVV, "canonTo": BBCCCVVV}` (KJV canon ids; verse 000 and 999 stand
//! for the start and end of a chapter); `evening` may be absent or `null` (none). Studio shows a
//! day's morning and evening readings as one list ([`days_of`]).

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use super::{chapters_of, generate_days, verses_of, PlanDay, PlanSpec};
use crate::user::{Result, UserError};

/// Migration step V27 (1.0.0): the app's plans, as their records carry them.
pub const MIGRATION: &[&str] = &["CREATE TABLE app_plan (
       plan_id      TEXT PRIMARY KEY CHECK (length(plan_id) BETWEEN 1 AND 64 AND plan_id NOT LIKE 'u-%'),
       name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
       abbreviation TEXT NOT NULL DEFAULT '' CHECK (length(abbreviation) <= 16),
       origin       TEXT NOT NULL CHECK (origin IN ('custom', 'import')),
       readings     TEXT NOT NULL CHECK (length(readings) <= 262144),
       source_label TEXT CHECK (source_label IS NULL OR length(source_label) <= 200),
       created_at   INTEGER NOT NULL,
       updated_at   INTEGER NOT NULL,
       CHECK (substr(plan_id, 1, length(origin) + 1) = origin || ':'))"];

/// Most plans of the app kept (the app itself holds at most 50).
pub const MAX_APP_PLANS: i64 = 100;

/// Most readings of one day as Studio shows it (after splitting ranges at book ends). The app
/// writes at most 40 ranges a day; a plan beyond this is not shown (it stays in the sync mirror).
pub const MAX_DAY_READINGS: usize = 200;

/// Most readings of one plan as Studio shows it (all days): bounds what a single record can make
/// Studio hold and send to the panel.
pub const MAX_PLAN_READINGS: usize = 20_000;

/// A plan of the app as its record carries it (the fields Studio stores).
#[derive(Debug, Clone, PartialEq)]
pub struct StoredPlan {
    pub plan_id: String,
    pub name: String,
    pub abbreviation: String,
    /// `custom` or `import`.
    pub origin: String,
    /// The `readings` value as the app wrote it.
    pub readings: Value,
    pub source_label: Option<String>,
    pub created_at: i64,
}

/// A plan of the app with its days as Studio shows them (read-only).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPlan {
    pub id: String,
    pub name: String,
    pub abbreviation: String,
    pub origin: String,
    pub source_label: Option<String>,
    pub created_at: i64,
    pub days: Vec<PlanDay>,
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

/// A plan id of the app (`custom:…`, `import:…`; the prefix is checked against the origin in
/// [`put`]): the format's `planId` (§7.1) without `.` (a plan day's reading reference,
/// `user::reading`, cannot hold it), never Studio's own prefix `u-`.
pub fn is_app_plan_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|&c| c.is_ascii_alphanumeric() || matches!(c, b':' | b'_' | b'-'))
        && !id.to_ascii_lowercase().starts_with("u-")
}

fn range(v: &Value) -> Option<[i64; 2]> {
    let o = v.as_object()?;
    let (from, to) = (o.get("canonFrom")?.as_i64()?, o.get("canonTo")?.as_i64()?);
    let book_ok = |id: i64| (1..=66).contains(&(id / 1_000_000));
    (from >= 0 && from <= to && book_ok(from) && book_ok(to)).then_some([from, to])
}

fn half(v: &Value) -> Option<Vec<[i64; 2]>> {
    v.as_array()?.iter().map(range).collect()
}

/// The ranges of each day of a `readings` value (morning, then evening): 1 … 3660 days within the
/// format's size, `morning` an array, `evening` an array, absent or `null`, every range in books
/// 1 … 66 and not ending before it starts (the app's own checks, `customPlans.ts`, except its limit
/// of 20 ranges per half, which a reader does not need). `None` when the value is not one.
pub fn parse_readings(v: &Value) -> Option<Vec<Vec<[i64; 2]>>> {
    if crate::sync::schema::type_error("readings", v).is_some() {
        return None;
    }
    v.as_array()?
        .iter()
        .map(|day| {
            let o = day.as_object()?;
            let mut ranges = half(o.get("morning")?)?;
            match o.get("evening") {
                None | Some(Value::Null) => {}
                Some(e) => ranges.extend(half(e)?),
            }
            Some(ranges)
        })
        .collect()
}

/// One range within one book as Studio shows it: chapters beyond the book cut off (the end then
/// reads 999, the chapter's end), a start verse past its chapter moved to the next chapter, an end
/// verse past its chapter cut to its last verse; with its verse and chapter count. `None` when
/// nothing of it lies in the book.
fn clamp(book: i64, from: i64, to: i64) -> Option<([i64; 2], i64, usize)> {
    let last = chapters_of(book);
    let (mut cf, mut vf) = ((from / 1000) % 1000, from % 1000);
    let (mut ct, mut vt) = ((to / 1000) % 1000, to % 1000);
    if cf == 0 {
        (cf, vf) = (1, 0);
    }
    if ct > last {
        (ct, vt) = (last, 999);
    }
    if vt == 0 && ct > cf {
        (ct, vt) = (ct - 1, 999);
    }
    if vf > verses_of(book, cf).unwrap_or(0) {
        (cf, vf) = (cf + 1, 0);
    }
    if ct < 1 || cf > ct {
        return None;
    }
    let mut verses = 0;
    for c in cf..=ct {
        let count = verses_of(book, c)?;
        let lo = if c == cf { vf.max(1) } else { 1 };
        let hi = if c == ct { vt.min(count) } else { count };
        verses += (hi - lo + 1).max(0);
    }
    if verses == 0 {
        return None;
    }
    let count = verses_of(book, ct)?;
    if vt > count && vt != 999 {
        vt = count;
    }
    let id = |c: i64, v: i64| book * 1_000_000 + c * 1000 + v;
    Some(([id(cf, vf), id(ct, vt)], verses, (ct - cf + 1) as usize))
}

/// A day of an app plan as Studio shows it: its ranges split at book ends and limited to the KJV
/// chapters, with the verse count. A day whose ranges lie outside the books keeps its number with
/// no readings, so the progress of every other day stays on its day. `None` when the day has more
/// than [`MAX_DAY_READINGS`] readings or more chapters than a day can mark
/// ([`crate::user::reading::MAX_PLAN_DAY_CHAPTERS`]), or the plan's budget `left` runs out.
fn day_of(index: usize, ranges: &[[i64; 2]], left: &mut usize) -> Option<PlanDay> {
    let mut readings = Vec::new();
    let (mut verses, mut chapters) = (0, 0);
    for &[from, to] in ranges {
        let (first, last) = (from / 1_000_000, to / 1_000_000);
        for book in first..=last {
            let f = if book == first { from } else { book * 1_000_000 + 1000 };
            let t = if book == last { to } else { book * 1_000_000 + 999_999 };
            if let Some((r, v, n)) = clamp(book, f, t) {
                if readings.len() >= MAX_DAY_READINGS || *left == 0 {
                    return None;
                }
                *left -= 1;
                readings.push(r);
                verses += v;
                chapters += n;
            }
        }
    }
    (chapters <= crate::user::reading::MAX_PLAN_DAY_CHAPTERS).then_some(PlanDay { day: index as i64 + 1, readings, verses })
}

/// The days of a `readings` value as Studio shows them; `None` when it is not a valid value or
/// exceeds what Studio shows ([`MAX_DAY_READINGS`], [`MAX_PLAN_READINGS`]).
pub fn days_of(readings: &Value) -> Option<Vec<PlanDay>> {
    let mut left = MAX_PLAN_READINGS;
    parse_readings(readings)?.iter().enumerate().map(|(i, r)| day_of(i, r, &mut left)).collect()
}

/// `readings` of a Studio plan: its generated days, every reading in the morning. `None` when the
/// spec yields no days (a spec version this build does not know) or the value would exceed the
/// format's limits; the plan then stays on this device.
pub fn readings_of(spec: &PlanSpec) -> Option<Value> {
    let days = generate_days(spec);
    if days.is_empty() {
        return None;
    }
    let v = Value::Array(
        days.iter()
            .map(|d| json!({"morning": d.readings.iter().map(|r| json!({"canonFrom": r[0], "canonTo": r[1]})).collect::<Vec<_>>(), "evening": []}))
            .collect(),
    );
    crate::sync::schema::type_error("readings", &v).is_none().then_some(v)
}

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<(StoredPlan, String)> {
    let text: String = r.get(4)?;
    Ok((
        StoredPlan {
            plan_id: r.get(0)?,
            name: r.get(1)?,
            abbreviation: r.get(2)?,
            origin: r.get(3)?,
            readings: Value::Null,
            source_label: r.get(5)?,
            created_at: r.get(6)?,
        },
        text,
    ))
}

const COLUMNS: &str = "plan_id, name, abbreviation, origin, readings, source_label, created_at";

/// A stored plan of the app; `None` when there is none (or its readings no longer parse).
pub fn get(c: &Connection, plan_id: &str) -> rusqlite::Result<Option<StoredPlan>> {
    let found = c.query_row(&format!("SELECT {COLUMNS} FROM app_plan WHERE plan_id = ?1"), [plan_id], row).optional()?;
    Ok(found.and_then(|(mut p, text)| {
        p.readings = serde_json::from_str(&text).ok()?;
        Some(p)
    }))
}

/// The app's plans with their days, newest first. A row whose readings this version cannot read is
/// left out.
pub fn list(c: &Connection) -> Result<Vec<AppPlan>> {
    let mut stmt = c.prepare(&format!("SELECT {COLUMNS} FROM app_plan ORDER BY created_at DESC, plan_id"))?;
    let rows = stmt.query_map([], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(p, text)| {
            let days = days_of(&serde_json::from_str(&text).ok()?)?;
            Some(AppPlan { id: p.plan_id, name: p.name, abbreviation: p.abbreviation, origin: p.origin, source_label: p.source_label, created_at: p.created_at, days })
        })
        .collect())
}

/// The days of one app plan (the chapters of a ticked day, MCP); `None` when there is no such plan.
pub fn days(c: &Connection, plan_id: &str) -> Option<Vec<PlanDay>> {
    days_of(&get(c, plan_id).ok()??.readings)
}

/// Stores a plan of the app (sync projection): checked as the format and the app check it, and
/// only when Studio can show it ([`days_of`]).
pub fn put(c: &Connection, p: &StoredPlan, now: i64) -> Result<()> {
    if !is_app_plan_id(&p.plan_id) || !p.plan_id.starts_with(&format!("{}:", p.origin)) {
        return Err(invalid("invalid app plan id"));
    }
    if !(1..=80).contains(&p.name.chars().count()) || p.abbreviation.chars().count() > 16 || p.source_label.as_ref().is_some_and(|s| s.chars().count() > 200) {
        return Err(invalid("invalid app plan text"));
    }
    if p.origin != "custom" && p.origin != "import" {
        return Err(invalid("invalid app plan origin"));
    }
    if days_of(&p.readings).is_none() {
        return Err(invalid("invalid app plan readings"));
    }
    let exists = c.query_row("SELECT 1 FROM app_plan WHERE plan_id = ?1", [&p.plan_id], |_| Ok(())).optional()?.is_some();
    if !exists && c.query_row("SELECT count(*) FROM app_plan", [], |r| r.get::<_, i64>(0))? >= MAX_APP_PLANS {
        return Err(invalid("too many app plans"));
    }
    let readings = serde_json::to_string(&p.readings).map_err(|e| UserError::Format(e.to_string()))?;
    c.execute(
        "INSERT INTO app_plan (plan_id, name, abbreviation, origin, readings, source_label, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (plan_id) DO UPDATE SET name = excluded.name, abbreviation = excluded.abbreviation, origin = excluded.origin,
           readings = excluded.readings, source_label = excluded.source_label, created_at = excluded.created_at, updated_at = excluded.updated_at",
        params![p.plan_id, p.name, p.abbreviation, p.origin, readings, p.source_label, p.created_at, now],
    )?;
    Ok(())
}

/// Removes a plan of the app (its tombstone). Its progress goes with the app's own tombstones of
/// `planState` / `planDay`.
pub fn delete(c: &Connection, plan_id: &str) -> rusqlite::Result<()> {
    c.execute("DELETE FROM app_plan WHERE plan_id = ?1", [plan_id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::custom_plans::{PlanPace, PlanScope};

    fn r(from: i64, to: i64) -> Value {
        json!({"canonFrom": from, "canonTo": to})
    }

    fn plan(id: &str, readings: Value) -> StoredPlan {
        let origin = if id.starts_with("import:") { "import" } else { "custom" };
        StoredPlan { plan_id: id.into(), name: "Psalmen".into(), abbreviation: "Ps".into(), origin: origin.into(), readings, source_label: None, created_at: 1 }
    }

    #[test]
    fn the_app_readings_shape_is_read_with_morning_and_evening_joined() {
        let v = json!([
            {"morning": [r(19_001_000, 19_002_999)], "evening": [r(20_001_000, 20_001_999)]},
            {"morning": [r(19_003_000, 19_003_999)]},
            {"morning": [], "evening": null},
        ]);
        let days = days_of(&v).unwrap();
        assert_eq!(days.len(), 3);
        assert_eq!(days[0].readings, vec![[19_001_000, 19_002_999], [20_001_000, 20_001_999]]);
        assert_eq!(days[0].verses, 6 + 12 + 33);
        assert_eq!(days[1], PlanDay { day: 2, readings: vec![[19_003_000, 19_003_999]], verses: 8 });
        assert_eq!(days[2], PlanDay { day: 3, readings: vec![], verses: 0 });
    }

    #[test]
    fn readings_the_app_would_refuse_are_refused() {
        for bad in [
            json!([]),
            json!({"morning": []}),
            json!([{"evening": []}]),
            json!([{"morning": {}}]),
            json!([{"morning": [], "evening": "x"}]),
            json!([{"morning": [[19_001_000, 19_001_999]]}]),
            json!([{"morning": [r(19_002_000, 19_001_000)]}]),
            json!([{"morning": [r(67_001_000, 67_001_999)]}]),
            json!([{"morning": [r(0, 1_001_999)]}]),
            json!([{"morning": [{"canonFrom": 19_001_000.5, "canonTo": 19_001_999}]}]),
            Value::Array(vec![json!({"morning": []}); 3661]),
        ] {
            assert!(parse_readings(&bad).is_none(), "{}", bad.to_string().chars().take(80).collect::<String>());
        }
        let big = Value::Array(vec![json!({"morning": vec![r(19_001_000, 19_150_999); 60]}); 120]);
        assert!(parse_readings(&big).is_none(), "over 262,144 bytes");
        let many = Value::Array(vec![json!({"morning": vec![r(19_001_000, 19_001_999); 25]})]);
        assert_eq!(parse_readings(&many).unwrap()[0].len(), 25, "more than 20 per half within the size");
    }

    #[test]
    fn ranges_across_books_or_beyond_the_chapters_are_shown_within_the_books() {
        // Malachi 4 – Matthew 1, the end of Jude past its last chapter, a start verse past its
        // chapter (Titus 1 has 16 verses), an end at verse 0 of the next chapter
        let v = json!([{"morning": [r(39_004_000, 40_001_999), r(65_001_020, 65_002_999), r(56_001_017, 56_002_005), r(43_001_000, 43_002_000)]}]);
        let day = &days_of(&v).unwrap()[0];
        assert_eq!(day.readings, vec![[39_004_000, 39_004_999], [40_001_000, 40_001_999], [65_001_020, 65_001_999], [56_002_000, 56_002_005], [43_001_000, 43_001_999]]);
        assert_eq!(day.verses, 6 + 25 + 6 + 5 + 51);
        // a range that only names chapters past the book's end shows nothing (the day stays)
        assert_eq!(days_of(&json!([{"morning": [r(57_009_000, 57_012_999)]}])).unwrap()[0].readings, Vec::<[i64; 2]>::new());
        // an end verse past its chapter (John 3 has 36) ends at its last verse
        assert_eq!(days_of(&json!([{"morning": [r(43_003_016, 43_003_040)]}])).unwrap()[0].readings, vec![[43_003_016, 43_003_036]]);
    }

    #[test]
    fn a_record_cannot_make_studio_hold_more_than_it_shows() {
        // 40 bytes that would be 66 readings and 1,189 chapters on one day: more than a day can mark
        assert!(days_of(&json!([{"morning": [r(1_001_000, 66_022_999)]}])).is_none());
        // a whole book a day is fine (Psalms: 150 chapters)
        assert_eq!(days_of(&json!([{"morning": [r(19_001_000, 19_150_999)]}])).unwrap()[0].readings.len(), 1);
        // more readings a day than shown
        let verse = |i: usize| 19_000_000 + (1 + i as i64 % 150) * 1000 + 1 + i as i64 / 150;
        let wide = |n: usize| json!([{"morning": (0..n).map(|i| r(verse(i), verse(i))).collect::<Vec<_>>()}]);
        assert_eq!(days_of(&wide(MAX_DAY_READINGS)).unwrap()[0].readings.len(), MAX_DAY_READINGS);
        assert!(days_of(&wide(MAX_DAY_READINGS + 1)).is_none());
        // a plan whose days each fit but add up beyond the plan's budget: Obadiah – Malachi twice a
        // day (18 readings, 82 chapters) for 1,200 days, about 130 kB
        let day = json!({"morning": [r(31_001_000, 39_004_999)], "evening": [r(31_001_000, 39_004_999)]});
        assert_eq!(days_of(&Value::Array(vec![day.clone()])).unwrap()[0].readings.len(), 18);
        let long = Value::Array(vec![day; 1200]);
        assert!(parse_readings(&long).is_some(), "within the format");
        assert!(days_of(&long).is_none(), "beyond {MAX_PLAN_READINGS} readings");
        let c = crate::user::open_memory().unwrap();
        assert!(put(&c, &plan("custom:big", long), 1).is_err());
    }

    #[test]
    fn studio_plans_write_their_generated_days_as_readings() {
        let spec = PlanSpec { v: 1, scope: PlanScope::Books { books: vec![57] }, pace: PlanPace::Days { days: 2 }, weekdays: 127, start_day: 20_800, split_long: false, keep: None };
        let v = readings_of(&spec).unwrap();
        let generated = generate_days(&spec);
        assert_eq!(v.as_array().unwrap().len(), generated.len());
        assert_eq!(v[0], json!({"morning": generated[0].readings.iter().map(|x| r(x[0], x[1])).collect::<Vec<_>>(), "evening": []}));
        // the app's shape, so Studio reads its own plan back as it wrote it
        assert_eq!(days_of(&v).unwrap().iter().map(|d| d.readings.clone()).collect::<Vec<_>>(), generated.iter().map(|d| d.readings.clone()).collect::<Vec<_>>());
        let mut newer = spec.clone();
        newer.v = 2;
        assert_eq!(readings_of(&newer), None, "a spec this build cannot generate stays local");
    }

    #[test]
    fn a_ten_year_plan_of_the_whole_bible_fits_the_format() {
        // the longest plan Studio makes, in pieces: one range a day, about 251 kB of readings
        let spec = PlanSpec { v: 1, scope: PlanScope::Bible, pace: PlanPace::Days { days: 3650 }, weekdays: 127, start_day: 20_800, split_long: true, keep: None };
        let v = readings_of(&spec).expect("within the format's 262,144 bytes");
        assert_eq!(v.as_array().unwrap().len(), 3650);
        assert!(serde_json::to_string(&v).unwrap().len() <= 262_144);
    }

    #[test]
    fn a_ten_year_plan_over_the_most_passages_fits_the_format_too() {
        // 200 separate chapters in ten books (the most passages a plan takes) read over ten years:
        // still about one reading a day (the builder never puts two passages on one day here)
        let ranges: Vec<[i64; 2]> = (0..200)
            .map(|i| {
                let (book, ch) = ([1, 2, 3, 4, 5, 6, 7, 9, 10, 11][i as usize / 20], 1 + i % 20);
                [book * 1_000_000 + ch * 1000 + 1, book * 1_000_000 + ch * 1000 + super::super::verses_of(book, ch).unwrap()]
            })
            .collect();
        let spec = PlanSpec { v: 1, scope: PlanScope::Ranges { ranges }, pace: PlanPace::Days { days: 3650 }, weekdays: 127, start_day: 20_800, split_long: true, keep: None };
        let v = readings_of(&spec).expect("within the format");
        assert!(serde_json::to_string(&v).unwrap().len() <= 262_144);
        // the builder checks it (a plan that would not fit could not travel)
        let c = crate::user::open_memory().unwrap();
        super::super::create(&c, "Many passages", &spec, false).unwrap();
    }

    #[test]
    fn plans_are_stored_listed_and_checked() {
        let c = crate::user::open_memory().unwrap();
        let readings = json!([{"morning": [r(19_001_000, 19_001_999)], "evening": [r(20_001_000, 20_001_999)]}, {"morning": [r(19_002_000, 19_002_999)]}]);
        put(&c, &plan("custom:0123456789abcdef", readings.clone()), 5).unwrap();
        let got = get(&c, "custom:0123456789abcdef").unwrap().unwrap();
        assert_eq!(got.readings, readings, "kept as the app wrote it");
        let all = list(&c).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].days.len(), 2);
        assert_eq!(days(&c, "custom:0123456789abcdef").unwrap()[1].readings, vec![[19_002_000, 19_002_999]]);
        // an update replaces it
        let mut renamed = plan("custom:0123456789abcdef", readings.clone());
        renamed.name = "Psalter".into();
        put(&c, &renamed, 6).unwrap();
        assert_eq!(list(&c).unwrap()[0].name, "Psalter");
        for bad in [
            plan("u-0123456789abcdef", readings.clone()),
            plan("U-x", readings.clone()),
            plan("custom:a.b", readings.clone()),
            plan(&"x".repeat(65), readings.clone()),
            StoredPlan { name: String::new(), ..plan("import:1", readings.clone()) },
            StoredPlan { name: "x".repeat(81), ..plan("import:1", readings.clone()) },
            StoredPlan { abbreviation: "x".repeat(17), ..plan("import:1", readings.clone()) },
            StoredPlan { origin: "studio".into(), ..plan("import:1", readings.clone()) },
            StoredPlan { origin: "custom".into(), ..plan("import:1", readings.clone()) },
            plan("nt-90", readings.clone()),
            plan("import:1", json!([{"evening": []}])),
        ] {
            assert!(put(&c, &bad, 7).is_err(), "{bad:?}");
        }
        for i in 1..MAX_APP_PLANS {
            put(&c, &plan(&format!("import:{i}"), readings.clone()), 8).unwrap();
        }
        assert!(put(&c, &plan("import:full", readings.clone()), 9).is_err(), "at most {MAX_APP_PLANS}");
        put(&c, &plan("import:1", readings.clone()), 9).expect("an update needs no room");
        delete(&c, "import:1").unwrap();
        assert!(get(&c, "import:1").unwrap().is_none());
    }
}
