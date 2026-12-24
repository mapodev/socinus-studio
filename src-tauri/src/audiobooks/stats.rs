//! Listening statistics (plan 1.0.0 AB4; ADR 0011 point 9 after the app's ADR 0098 and its
//! `listening/stats.ts`): the same figures from the same rows as the Socinus Bible app.
//!
//! - The rows are `listening_day` (listened and content time per local day, book and chapter, the
//!   player's rule: listened = min(wall clock, content / speed), split at midnight and at chapter
//!   starts, `listening`) and `listening_book` (title, author, length, first end).
//! - A **listening day** has at least a second listened. The current streak runs up to today or
//!   yesterday; the longest is the longest run of consecutive listening days.
//! - The average of a period is its listened time over its calendar days begun up to today.
//! - Milestones are 1, 5, 10, 25, 50, 100, 250, 500 and 1000 hours.
//! - Per book: listened time in the period, most first; progress in whole percent (100 only when
//!   finished). Two cuts of one catalogue edition (`catalog:<id>` and `catalog:<id>@<s>`) are one
//!   book here: Studio holds one book per edition.

use std::collections::{BTreeMap, HashMap};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::sync::edition_of;
use crate::user::Result;

/// From a full second on, a day is a listening day.
pub const LISTENING_DAY_MIN_MS: i64 = 1_000;
/// Milestones in hours.
pub const MILESTONE_HOURS: [u32; 9] = [1, 5, 10, 25, 50, 100, 250, 500, 1000];
/// Most books a statistics answer lists.
pub const MAX_BOOKS: usize = 500;
/// Most listening rows read (a lifetime of daily listening to many books).
const MAX_ROWS: i64 = 500_000;
/// A row counts at most a local day (25 hours with the clock change) listened, and that at the
/// fastest speed of the format (`ratePct` 400) as content time (limited where used, §7.2 rule 5).
const MAX_ROW_LISTENED_MS: i64 = 25 * 3_600_000;
const MAX_ROW_CONTENT_MS: i64 = 4 * MAX_ROW_LISTENED_MS;

/// One row of `listening_day`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayRow {
    pub day: String,
    pub book_key: String,
    pub chapter: u32,
    pub listened_ms: i64,
    pub content_ms: i64,
}

/// A book of the statistics (`listening_book`, joined with the library).
#[derive(Debug, Clone, PartialEq)]
pub struct BookInfo {
    pub book_key: String,
    pub title: String,
    pub author: Option<String>,
    pub total_ms: u64,
    pub finished_at: Option<i64>,
    /// The library's book (id and position) when it holds the book.
    pub held: Option<(String, u64)>,
}

/// Which period the bars and the book list cover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(tag = "period", rename_all = "camelCase")]
pub enum View {
    /// The last `count` days up to today (7 or 30 in the UI).
    Days { count: u32 },
    Month { year: i32, month: u32 },
    Year { year: i32 },
    Total,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bar {
    /// `YYYY-MM-DD` (a day) or `YYYY-MM` (a month of the year view).
    pub key: String,
    pub listened_ms: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub listened_ms: i64,
    pub content_ms: i64,
    /// Calendar days of the period begun up to today (0 for a period in the future).
    pub elapsed_days: i64,
    pub average_ms: i64,
    pub listening_days: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Streaks {
    pub current: u32,
    pub longest: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Milestones {
    pub reached: Vec<u32>,
    pub next: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookTotal {
    pub book_key: String,
    pub title: String,
    pub author: Option<String>,
    pub listened_ms: i64,
    /// Progress in whole percent; `None` for a book no longer held and not finished.
    pub percent: Option<u32>,
    pub finished: bool,
    /// The library's book, when held (the UI opens it).
    pub audiobook_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Range {
    pub from: String,
    pub to: String,
}

/// Everything the statistics view shows for one period.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub today: String,
    pub today_ms: i64,
    /// First day with listened time.
    pub first_day: Option<String>,
    /// From the first listening day to today.
    pub overall: Summary,
    pub streaks: Streaks,
    pub milestones: Milestones,
    pub finished_books: u32,
    pub range: Range,
    pub bars: Vec<Bar>,
    pub summary: Summary,
    pub books: Vec<BookTotal>,
}

// ------------------------------------------------------------------------------------ calendar

/// Days since 1970-01-01 of a civil date (proleptic Gregorian).
fn day_number(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The civil date of a day number.
fn civil(n: i64) -> (i64, i64, i64) {
    let z = n + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// The day number of a calendar day `YYYY-MM-DD`; `None` for anything else.
pub fn parse_day(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, m, d) = (s[0..4].parse::<i64>().ok()?, s[5..7].parse::<i64>().ok()?, s[8..10].parse::<i64>().ok()?);
    ((1..=12).contains(&m) && (1..=days_in_month(y, m)).contains(&d)).then(|| day_number(y, m, d))
}

fn day_key(n: i64) -> String {
    let (y, m, d) = civil(n);
    format!("{y:04}-{m:02}-{d:02}")
}

/// `day` moved by `n` days (`day` itself when unreadable).
pub fn add_days(day: &str, n: i64) -> String {
    parse_day(day).map_or_else(|| day.to_string(), |x| day_key(x + n))
}

pub fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Calendar days from `from` to `to`, both included (0 when `to` is before `from`).
pub fn days_between(from: &str, to: &str) -> i64 {
    match (parse_day(from), parse_day(to)) {
        (Some(a), Some(b)) if b >= a => b - a + 1,
        _ => 0,
    }
}

// ------------------------------------------------------------------------------------- figures

/// Listened and content time per day.
pub fn totals_by_day(rows: &[DayRow]) -> BTreeMap<String, (i64, i64)> {
    let mut out: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    for r in rows {
        let t = out.entry(r.day.clone()).or_default();
        t.0 = t.0.saturating_add(r.listened_ms);
        t.1 = t.1.saturating_add(r.content_ms);
    }
    out
}

/// The days from `from` to `to`; the average over the days begun up to `today`.
pub fn summarize(totals: &BTreeMap<String, (i64, i64)>, from: &str, to: &str, today: &str) -> Summary {
    let mut s = Summary::default();
    for (_, &(listened, content)) in totals.range(from.to_string()..=to.to_string()) {
        s.listened_ms = s.listened_ms.saturating_add(listened);
        s.content_ms = s.content_ms.saturating_add(content);
        if listened >= LISTENING_DAY_MIN_MS {
            s.listening_days += 1;
        }
    }
    s.elapsed_days = days_between(from, if to < today { to } else { today });
    s.average_ms = if s.elapsed_days == 0 { 0 } else { s.listened_ms.div_euclid(s.elapsed_days) };
    s
}

pub fn first_listening_day(totals: &BTreeMap<String, (i64, i64)>) -> Option<String> {
    totals.iter().find(|(_, t)| t.0 > 0).map(|(d, _)| d.clone())
}

pub fn streaks(totals: &BTreeMap<String, (i64, i64)>, today: &str) -> Streaks {
    let days: Vec<i64> = totals.iter().filter(|(d, t)| t.0 >= LISTENING_DAY_MIN_MS && d.as_str() <= today).filter_map(|(d, _)| parse_day(d)).collect();
    let (mut longest, mut run, mut previous) = (0u32, 0u32, None::<i64>);
    for &d in &days {
        run = if previous.is_some_and(|p| p + 1 == d) { run + 1 } else { 1 };
        longest = longest.max(run);
        previous = Some(d);
    }
    let t = parse_day(today);
    let current = match (days.last(), t) {
        (Some(&last), Some(t)) if last == t || last + 1 == t => run,
        _ => 0,
    };
    Streaks { current, longest }
}

pub fn milestones(total_ms: i64) -> Milestones {
    let hours = total_ms as f64 / 3_600_000.0;
    Milestones { reached: MILESTONE_HOURS.iter().copied().filter(|&m| hours >= m as f64).collect(), next: MILESTONE_HOURS.iter().copied().find(|&m| hours < m as f64) }
}

pub fn last_days_bars(totals: &BTreeMap<String, (i64, i64)>, today: &str, count: u32) -> Vec<Bar> {
    let count = i64::from(count.clamp(1, 366));
    (0..count)
        .map(|i| {
            let key = add_days(today, i - count + 1);
            Bar { listened_ms: totals.get(&key).map_or(0, |t| t.0), key }
        })
        .collect()
}

pub fn month_bars(totals: &BTreeMap<String, (i64, i64)>, year: i32, month: u32) -> Vec<Bar> {
    (1..=days_in_month(year.into(), month.into()))
        .map(|d| {
            let key = format!("{year:04}-{month:02}-{d:02}");
            Bar { listened_ms: totals.get(&key).map_or(0, |t| t.0), key }
        })
        .collect()
}

pub fn year_bars(totals: &BTreeMap<String, (i64, i64)>, year: i32) -> Vec<Bar> {
    let mut sums = [0i64; 12];
    let prefix = format!("{year:04}-");
    for (day, t) in totals.range(format!("{year:04}-01-01")..=format!("{year:04}-12-31")) {
        if let Some(m) = day.strip_prefix(&prefix).and_then(|r| r.get(0..2)).and_then(|m| m.parse::<usize>().ok()).filter(|m| (1..=12).contains(m)) {
            sums[m - 1] = sums[m - 1].saturating_add(t.0);
        }
    }
    sums.iter().enumerate().map(|(i, &listened_ms)| Bar { key: format!("{year:04}-{:02}", i + 1), listened_ms }).collect()
}

/// Progress of a book in whole percent: rounded down, 100 only when finished.
pub fn progress_percent(position_ms: u64, total_ms: u64, finished: bool) -> u32 {
    if finished {
        return 100;
    }
    if total_ms == 0 {
        return 0;
    }
    ((position_ms.min(total_ms) as u128 * 100 / total_ms as u128) as u32).min(99)
}

/// The book a key counts for: a cut of a catalogue edition counts for the edition.
pub fn book_of(key: &str) -> String {
    edition_of(key).map_or_else(|| key.to_string(), |e| format!("catalog:{e}"))
}

/// Listened time per book in `range` (every day without one), most first, then by title.
pub fn book_totals(rows: &[DayRow], books: &[BookInfo], range: Option<(&str, &str)>) -> Vec<BookTotal> {
    let mut sums: HashMap<String, i64> = HashMap::new();
    for r in rows.iter().filter(|r| range.is_none_or(|(a, b)| r.day.as_str() >= a && r.day.as_str() <= b)) {
        let sum = sums.entry(book_of(&r.book_key)).or_default();
        *sum = sum.saturating_add(r.listened_ms);
    }
    // the record of the edition wins over the one of another cut; a held book over one not held
    let mut by_key: HashMap<String, &BookInfo> = HashMap::new();
    for b in books {
        let k = book_of(&b.book_key);
        let better = by_key.get(&k).is_none_or(|x| (b.held.is_some(), b.book_key == k) > (x.held.is_some(), x.book_key == k));
        if better {
            by_key.insert(k, b);
        }
    }
    // a cut heard to its end finishes the edition
    let ended: std::collections::HashSet<String> = books.iter().filter(|b| b.finished_at.is_some()).map(|b| book_of(&b.book_key)).collect();
    let mut out: Vec<BookTotal> = sums
        .into_iter()
        .filter(|(_, ms)| *ms > 0)
        .map(|(key, listened_ms)| {
            let b = by_key.get(&key);
            let finished = ended.contains(&key);
            let percent = match b {
                None => None,
                Some(b) => match &b.held {
                    Some((_, position)) => Some(progress_percent(*position, b.total_ms, finished)),
                    None => finished.then_some(100),
                },
            };
            BookTotal {
                title: b.map_or_else(|| key.clone(), |b| b.title.clone()),
                author: b.and_then(|b| b.author.clone()),
                audiobook_id: b.and_then(|b| b.held.as_ref().map(|h| h.0.clone())),
                book_key: key,
                listened_ms,
                percent,
                finished,
            }
        })
        .collect();
    out.sort_by(|a, b| b.listened_ms.cmp(&a.listened_ms).then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase())).then_with(|| a.book_key.cmp(&b.book_key)));
    out.truncate(MAX_BOOKS);
    out
}

/// The figures of `view` from the rows, as of `today`.
pub fn compute(rows: &[DayRow], books: &[BookInfo], view: View, today: &str) -> Stats {
    let totals = totals_by_day(rows);
    let first = first_listening_day(&totals);
    let overall = summarize(&totals, first.as_deref().unwrap_or(today), today, today);
    let (bars, from, to) = match view {
        View::Days { count } => {
            let count = count.clamp(1, 366);
            (last_days_bars(&totals, today, count), add_days(today, 1 - i64::from(count)), today.to_string())
        }
        View::Month { year, month } => {
            let month = month.clamp(1, 12);
            let last = days_in_month(year.into(), month.into());
            (month_bars(&totals, year, month), format!("{year:04}-{month:02}-01"), format!("{year:04}-{month:02}-{last:02}"))
        }
        View::Year { year } => (year_bars(&totals, year), format!("{year:04}-01-01"), format!("{year:04}-12-31")),
        View::Total => (Vec::new(), first.clone().unwrap_or_else(|| today.to_string()), today.to_string()),
    };
    let summary = summarize(&totals, &from, &to, today);
    let list = book_totals(rows, books, if view == View::Total { None } else { Some((&from, &to)) });
    let mut finished: Vec<String> = books.iter().filter(|b| b.finished_at.is_some()).map(|b| book_of(&b.book_key)).collect();
    finished.sort();
    finished.dedup();
    Stats {
        today: today.to_string(),
        today_ms: totals.get(today).map_or(0, |t| t.0),
        first_day: first,
        milestones: milestones(overall.listened_ms),
        overall,
        streaks: streaks(&totals, today),
        finished_books: finished.len() as u32,
        range: Range { from, to },
        bars,
        summary,
        books: list,
    }
}

// --------------------------------------------------------------------------------------- reads

/// Every listening row (bounded: the newest days when there are more).
pub fn day_rows(c: &Connection) -> Result<Vec<DayRow>> {
    let mut stmt = c.prepare(&format!("SELECT day, book_key, chapter_idx, listened_ms, content_ms FROM listening_day ORDER BY day DESC, book_key, chapter_idx LIMIT {MAX_ROWS}"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok(DayRow {
                day: r.get(0)?,
                book_key: r.get(1)?,
                chapter: r.get::<_, i64>(2)?.clamp(0, u32::MAX as i64) as u32,
                listened_ms: r.get::<_, i64>(3)?.clamp(0, MAX_ROW_LISTENED_MS),
                content_ms: r.get::<_, i64>(4)?.clamp(0, MAX_ROW_CONTENT_MS),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().filter(|r| parse_day(&r.day).is_some()).collect())
}

/// The books of the statistics with the library's books (held ones without a statistics row too:
/// a book listened to only on another device shows its progress here when held).
pub fn book_infos(c: &Connection) -> Result<Vec<BookInfo>> {
    let held: Vec<(String, String, String, u64, Option<i64>, u64, Option<String>)> = c
        .prepare(
            "SELECT a.book_key, a.id, a.title, a.total_ms, a.finished_at, coalesce(s.position_ms, 0), a.author
             FROM audiobook a LEFT JOIN audiobook_state s ON s.audiobook_id = a.id",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)?.max(0) as u64, r.get(4)?, r.get::<_, i64>(5)?.max(0) as u64, r.get(6)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut out: Vec<BookInfo> = c
        .prepare(&format!("SELECT book_key, title, author, total_ms, finished_at FROM listening_book ORDER BY book_key LIMIT {MAX_ROWS}"))?
        .query_map([], |r| Ok(BookInfo { book_key: r.get(0)?, title: r.get(1)?, author: r.get(2)?, total_ms: r.get::<_, i64>(3)?.max(0) as u64, finished_at: r.get(4)?, held: None }))?
        .collect::<rusqlite::Result<_>>()?;
    for (key, id, title, total, finished_at, position, author) in held {
        let k = book_of(&key);
        match out.iter_mut().find(|b| book_of(&b.book_key) == k) {
            Some(b) => {
                b.held = Some((id, position));
                b.book_key = k;
                b.total_ms = total;
                b.finished_at = b.finished_at.or(finished_at);
            }
            None => out.push(BookInfo { book_key: k, title, author, total_ms: total, finished_at, held: Some((id, position)) }),
        }
    }
    Ok(out)
}

/// The statistics of `view` as of the local `today`.
pub fn stats(c: &Connection, view: View, today: &str) -> Result<Stats> {
    Ok(compute(&day_rows(c)?, &book_infos(c)?, view, today))
}

#[cfg(test)]
#[path = "tests_stats.rs"]
mod tests;
