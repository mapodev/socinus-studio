//! The app's statistics rules (`listening/stats.ts`, ADR 0098) on rows as both apps write them.

use super::*;
use crate::audiobooks::listening::{split, Anchor, Calendar};

fn row(day: &str, key: &str, chapter: u32, listened_ms: i64, content_ms: i64) -> DayRow {
    DayRow { day: day.into(), book_key: key.into(), chapter, listened_ms, content_ms }
}

fn info(key: &str, title: &str, total_ms: u64, finished_at: Option<i64>, held: Option<(&str, u64)>) -> BookInfo {
    BookInfo { book_key: key.into(), title: title.into(), author: Some("Crell".into()), total_ms, finished_at, held: held.map(|(i, p)| (i.to_string(), p)) }
}

/// A calendar in UTC (days of 24 hours).
struct Utc;

impl Calendar for Utc {
    fn day_key(&self, wall_ms: i64) -> String {
        let d = wall_ms.div_euclid(86_400_000);
        day_key(d)
    }
    fn next_day_start(&self, wall_ms: i64) -> i64 {
        (wall_ms.div_euclid(86_400_000) + 1) * 86_400_000
    }
}

const MIN: i64 = 60_000;

#[test]
fn ten_minutes_at_double_speed_count_ten_minutes_listened_and_twenty_of_content() {
    // 2026-12-21 08:00 UTC, the player runs at 2x from 1:00:00 for ten minutes of wall clock
    let start = day_number(2026, 12, 21) * 86_400_000 + 8 * 3_600_000;
    let anchor = Anchor { wall_ms: start, position_ms: 3_600_000.0, rate: 2.0 };
    let slices = split("catalog:w:de", &anchor, start + 10 * MIN, 3_600_000.0 + 20.0 * MIN as f64, &[], &Utc);
    let rows: Vec<DayRow> = slices.iter().map(|s| row(&s.day, &s.book_key, s.chapter_idx, s.listened_ms, s.content_ms)).collect();
    let s = compute(&rows, &[], View::Days { count: 7 }, "2026-12-21");
    assert_eq!((s.today_ms, s.summary.listened_ms, s.summary.content_ms), (10 * MIN, 10 * MIN, 20 * MIN));
}

#[test]
fn a_segment_over_midnight_counts_on_both_days() {
    let midnight = day_number(2026, 12, 21) * 86_400_000;
    let anchor = Anchor { wall_ms: midnight - 5 * MIN, position_ms: 0.0, rate: 1.0 };
    let slices = split("k", &anchor, midnight + 3 * MIN, 8.0 * MIN as f64, &[], &Utc);
    let rows: Vec<DayRow> = slices.iter().map(|s| row(&s.day, &s.book_key, s.chapter_idx, s.listened_ms, s.content_ms)).collect();
    let totals = totals_by_day(&rows);
    assert_eq!(totals.get("2026-12-20").map(|t| t.0), Some(5 * MIN));
    assert_eq!(totals.get("2026-12-21").map(|t| t.0), Some(3 * MIN));
}

#[test]
fn calendar_arithmetic_matches_the_civil_calendar() {
    assert_eq!(day_number(1970, 1, 1), 0);
    assert_eq!(day_key(day_number(2024, 2, 29)), "2024-02-29");
    assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
    assert_eq!(add_days("2024-03-01", -1), "2024-02-29");
    assert_eq!(add_days("kaputt", 1), "kaputt");
    assert_eq!(days_between("2026-12-01", "2026-12-31"), 31);
    assert_eq!(days_between("2026-12-02", "2026-12-01"), 0);
    assert_eq!(days_in_month(2100, 2), 28);
    assert_eq!(days_in_month(2000, 2), 29);
    assert_eq!(parse_day("2026-02-30"), None);
}

#[test]
fn periods_streaks_and_milestones_follow_the_app() {
    let rows = vec![
        row("2026-11-30", "catalog:a:de", 0, 50 * MIN, 50 * MIN),
        row("2026-12-01", "catalog:a:de", 1, 30 * MIN, 45 * MIN),
        row("2026-12-02", "catalog:a:de", 1, 999, 999), // under a second: no listening day
        row("2026-12-03", "catalog:a:de@100", 2, 20 * MIN, 20 * MIN),
        row("2026-12-19", "sha256:b", 0, 10 * MIN, 10 * MIN),
        row("2026-12-20", "sha256:b", 0, 10 * MIN, 10 * MIN),
        row("2026-12-21", "sha256:b", 0, 5 * MIN, 5 * MIN),
        row("2026-12-21", "sha256:b", 1, 5 * MIN, 5 * MIN),
    ];
    let books = vec![
        info("catalog:a:de", "Ethik", 1_000_000, None, Some(("1", 333_333))),
        info("catalog:a:de@100", "Ethik (Teile)", 900_000, Some(5), None),
        info("sha256:b", "Fremdes Buch", 600_000, None, Some(("2", 199_999))),
        info("sha256:c", "Gelöscht", 600_000, None, None),
    ];
    let today = "2026-12-21";

    let days = compute(&rows, &books, View::Days { count: 7 }, today);
    assert_eq!(days.today_ms, 10 * MIN);
    assert_eq!(days.bars.len(), 7);
    assert_eq!(days.bars[0].key, "2026-12-15");
    assert_eq!(days.bars.iter().map(|b| b.listened_ms).collect::<Vec<_>>(), vec![0, 0, 0, 0, 10 * MIN, 10 * MIN, 10 * MIN]);
    assert_eq!(days.range, Range { from: "2026-12-15".into(), to: today.into() });
    assert_eq!((days.summary.listened_ms, days.summary.elapsed_days, days.summary.average_ms, days.summary.listening_days), (30 * MIN, 7, 30 * MIN / 7, 3));
    assert_eq!(days.streaks, Streaks { current: 3, longest: 3 });

    let month = compute(&rows, &books, View::Month { year: 2026, month: 12 }, today);
    assert_eq!(month.bars.len(), 31);
    assert_eq!(month.summary.listened_ms, 80 * MIN + 999);
    assert_eq!(month.summary.elapsed_days, 21, "days begun up to today");
    assert_eq!(month.summary.listening_days, 5);
    // per book: the cuts of one edition are one book; most listened first
    assert_eq!(month.books.iter().map(|b| (b.book_key.as_str(), b.listened_ms)).collect::<Vec<_>>(), vec![("catalog:a:de", 50 * MIN + 999), ("sha256:b", 30 * MIN)]);
    assert_eq!((month.books[0].percent, month.books[0].finished), (Some(100), true), "the finished cut finishes the edition");
    assert_eq!(month.books[0].audiobook_id.as_deref(), Some("1"));
    assert_eq!(month.books[1].percent, Some(33), "rounded down, from the library's position");
    let gone = book_totals(&[row("2026-12-01", "sha256:c", 0, MIN, MIN)], &books, None);
    assert_eq!((gone[0].percent, gone[0].audiobook_id.clone()), (None, None), "not held, not finished");

    let year = compute(&rows, &books, View::Year { year: 2026 }, today);
    assert_eq!(year.bars.len(), 12);
    assert_eq!((year.bars[10].key.as_str(), year.bars[10].listened_ms), ("2026-11", 50 * MIN));
    assert_eq!(year.bars[11].listened_ms, 80 * MIN + 999);
    assert_eq!(year.summary.elapsed_days, days_between("2026-01-01", today));

    let total = compute(&rows, &books, View::Total, today);
    assert!(total.bars.is_empty());
    assert_eq!(total.first_day.as_deref(), Some("2026-11-30"));
    assert_eq!(total.overall.listened_ms, 130 * MIN + 999);
    assert_eq!(total.overall.elapsed_days, 22);
    assert_eq!(total.summary, total.overall);
    assert_eq!(total.streaks, Streaks { current: 3, longest: 3 }, "30.11.–1.12. are two, 19.–21.12. three");
    assert_eq!(total.milestones, Milestones { reached: vec![1], next: Some(5) });
    assert_eq!(total.finished_books, 1);
    assert_eq!(total.books.len(), 2);

    // yesterday still holds the streak; the day before yesterday ends it
    assert_eq!(streaks(&totals_by_day(&rows), "2026-12-22").current, 3);
    assert_eq!(streaks(&totals_by_day(&rows), "2026-12-23").current, 0);
    // a future period has no elapsed days
    assert_eq!(compute(&rows, &books, View::Month { year: 2027, month: 3 }, today).summary.elapsed_days, 0);
}

#[test]
fn milestones_and_progress_are_the_apps() {
    assert_eq!(milestones(0), Milestones { reached: vec![], next: Some(1) });
    assert_eq!(milestones(3_600_000).reached, vec![1]);
    assert_eq!(milestones(1_000 * 3_600_000), Milestones { reached: MILESTONE_HOURS.to_vec(), next: None });
    assert_eq!(progress_percent(999, 1000, false), 99);
    assert_eq!(progress_percent(1000, 1000, false), 99, "100 only when finished");
    assert_eq!(progress_percent(0, 1000, true), 100);
    assert_eq!(progress_percent(5, 0, false), 0);
}

#[test]
fn the_empty_statistics_are_valid() {
    let s = compute(&[], &[], View::Days { count: 30 }, "2026-12-21");
    assert_eq!((s.today_ms, s.first_day.clone(), s.bars.len(), s.books.len()), (0, None, 30, 0));
    assert_eq!(s.overall.elapsed_days, 1);
    assert_eq!(s.streaks, Streaks::default());
}

#[test]
fn rows_of_the_library_and_the_statistics_tables_are_read() {
    use crate::audiobooks::sync::tests::{add, id, mp3_set, KIRCHE};
    let mut c = crate::user::open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    c.execute_batch(
        "INSERT INTO listening_day (day, book_key, chapter_idx, listened_ms, content_ms) VALUES
           ('2026-12-20', 'catalog:ueber-die-kirche:de@20651', 3, 600000, 900000),
           ('2026-12-21', 'catalog:ueber-die-kirche:de', 4, 300000, 300000),
           ('kein Tag', 'x', 0, 1, 1);
         INSERT INTO listening_book (book_key, title, author, total_ms, finished_at, updated_at) VALUES
           ('catalog:ueber-die-kirche:de@20651', 'Über die Kirche', 'Fausto Sozzini', 20650000, NULL, 1);",
    )
    .unwrap();
    let s = stats(&c, View::Total, "2026-12-21").unwrap();
    assert_eq!(s.overall.listened_ms, 900_000, "an unreadable day is left out");
    assert_eq!(s.books.len(), 1);
    assert_eq!((s.books[0].book_key.as_str(), s.books[0].audiobook_id.as_deref(), s.books[0].percent), ("catalog:ueber-die-kirche:de", Some(id(1).as_str()), Some(0)));
}

#[test]
fn foreign_amounts_never_overflow_the_sums() {
    let huge = [row("2026-12-06", "catalog:x:de", 0, i64::MAX, i64::MAX), row("2026-12-07", "catalog:x:de", 0, i64::MAX, i64::MAX)];
    let s = compute(&huge, &[], View::Total, "2026-12-07");
    assert_eq!((s.overall.listened_ms, s.summary.content_ms), (i64::MAX, i64::MAX), "saturated, not wrapped");
    assert_eq!(compute(&huge, &[], View::Year { year: 2026 }, "2026-12-07").bars[11].listened_ms, i64::MAX);

    // read from the table, a row counts at most a day listened and four days of content
    let c = crate::user::open_memory().unwrap();
    for day in ["2026-12-06", "2026-12-07"] {
        c.execute("INSERT INTO listening_day (day, book_key, chapter_idx, listened_ms, content_ms) VALUES (?1, 'catalog:x:de', 0, ?2, ?2)", rusqlite::params![day, i64::MAX]).unwrap();
    }
    let s = stats(&c, View::Total, "2026-12-07").unwrap();
    assert_eq!((s.overall.listened_ms, s.overall.content_ms), (2 * MAX_ROW_LISTENED_MS, 2 * MAX_ROW_CONTENT_MS));
}
