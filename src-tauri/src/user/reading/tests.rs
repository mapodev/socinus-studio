use std::time::Instant;

use rusqlite::{params, Connection};
use serde_json::json;

use super::*;
use crate::user::undo::{self, Act};
use crate::user::{open_memory, plans};

const NOW: i64 = 1_765_000_000_000; // 2025-12-06
const DAY: i64 = 86_400_000;

fn ch(book: i64, chapter: i64) -> ChapterRef {
    ChapterRef { book, chapter }
}

fn snapshot(c: &Connection) -> Vec<Entry> {
    export(c).unwrap()
}

#[test]
fn migration_is_v24_and_keeps_older_data() {
    use crate::user::schema::{current_version, MIGRATIONS};
    let at = MIGRATIONS.iter().position(|m| *m == MIGRATION).expect("registered");
    assert_eq!(at + 1, 24, "reading progress is schema V24");
    assert!(current_version() >= 25);
    // A database of V22 (before this feature) migrates and keeps its data.
    let mut c = Connection::open_in_memory().unwrap();
    {
        let tx = c.transaction().unwrap();
        for s in &MIGRATIONS[..22] {
            for ddl in *s {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (22)", []).unwrap();
        tx.execute("INSERT INTO tag (name, created_at) VALUES ('kept', 1)", []).unwrap();
        tx.commit().unwrap();
    }
    crate::user::migrate(&mut c).unwrap();
    assert_eq!(crate::user::schema_version(&c).unwrap(), current_version());
    let kept: i64 = c.query_row("SELECT count(*) FROM tag WHERE name = 'kept'", [], |r| r.get(0)).unwrap();
    assert_eq!(kept, 1);
    assert_eq!(mark(&c, &[ch(1, 1)], None, NOW).unwrap(), 1);
    // The table refuses rows outside its shape even past the model (defence in depth).
    let raw = |sql: &str| c.execute(sql, []).is_err();
    assert!(raw("INSERT INTO reading_log (kind, book, chapter, source, read_at) VALUES ('chapter', 67, 1, 'manual', 1)"));
    assert!(raw("INSERT INTO reading_log (kind, book, chapter, source, read_at) VALUES ('chapter', 1, 1, 'other', 1)"));
    assert!(raw("INSERT INTO reading_log (kind, work_slug, lang, section, book, source, read_at) VALUES ('section', 'w', 'de', 's', 1, 'manual', 1)"));
}

#[test]
fn migration_v25_lets_other_devices_readings_in_and_keeps_every_row() {
    use crate::user::schema::MIGRATIONS;
    let at = MIGRATIONS.iter().position(|m| *m == MIGRATION_SYNC).expect("registered");
    assert_eq!(at + 1, 25, "readings of other devices are schema V25");
    // A database of V24 with readings of every source migrates with its rows, ids and indexes.
    let mut c = Connection::open_in_memory().unwrap();
    {
        let tx = c.transaction().unwrap();
        for s in &MIGRATIONS[..24] {
            for ddl in *s {
                tx.execute_batch(ddl).unwrap();
            }
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (24)", []).unwrap();
        tx.execute_batch(
            "INSERT INTO reading_log (kind, book, chapter, version, source, ref, read_at) VALUES ('chapter', 43, 3, 'KJV', 'manual', '', 5);
             INSERT INTO reading_log (kind, book, chapter, source, ref, read_at) VALUES ('chapter', 43, 3, 'plan', 'nt-90:1', 6);
             INSERT INTO reading_log (kind, work_slug, lang, section, source, read_at) VALUES ('section', 'rakower-katechismus', 'de', 'k01', 'mobile', 7);
             DELETE FROM reading_log WHERE read_at = 6;",
        )
        .unwrap();
        assert!(tx.execute("INSERT INTO reading_log (kind, book, chapter, source, read_at) VALUES ('chapter', 1, 1, 'sync', 1)", []).is_err(), "no sync rows before V25");
        tx.commit().unwrap();
    }
    let before = snapshot(&c);
    crate::user::migrate(&mut c).unwrap();
    assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
    assert_eq!(snapshot(&c), before, "every reading kept");
    let ids: Vec<i64> = c.prepare("SELECT id FROM reading_log ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap();
    assert_eq!(ids, vec![1, 3], "ids kept");
    // AUTOINCREMENT goes on after the highest id ever used
    c.execute("INSERT INTO reading_log (kind, book, chapter, source, ref, read_at) VALUES ('chapter', 1, 1, 'sync', 'dddddddddddddddd', 9)", []).unwrap();
    assert!(c.last_insert_rowid() > 3);
    let idx: i64 = c.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'reading_log' AND name LIKE 'reading_log_%'", [], |r| r.get(0)).unwrap();
    assert_eq!(idx, 4, "the four indexes are back");
    assert!(c.execute("INSERT INTO reading_log (kind, book, chapter, source, ref, read_at) VALUES ('chapter', 1, 1, 'sync', 'dddddddddddddddd', 9)", []).is_err(), "the same reading once");
    assert!(c.execute("INSERT INTO reading_log (kind, book, chapter, source, read_at) VALUES ('chapter', 1, 1, 'other', 1)", []).is_err());
    // a synced reading round-trips through the backup entries
    let e = snapshot(&c).into_iter().find(|e| e.source == Source::Sync).unwrap();
    assert_eq!(e.reference, "dddddddddddddddd");
    assert!(e.validate().is_ok());
    assert!(Entry { reference: "x".into(), ..Entry::chapter(ch(1, 1), None, Source::Manual, NOW) }.validate().is_err(), "only plan and sync readings carry a reference");
}

#[test]
fn mark_unmark_and_automatic_marks() {
    let c = open_memory().unwrap();
    // A range with duplicates counts every chapter once per action.
    assert_eq!(mark(&c, &[ch(1, 1), ch(1, 2), ch(1, 1)], Some("KJV"), NOW).unwrap(), 2);
    assert_eq!(mark(&c, &[ch(1, 1)], None, NOW + 1).unwrap(), 1, "a second reading");
    let cov = coverage(&c, &Query::default(), NOW).unwrap();
    assert_eq!(cov.chapters, vec![ChapterStat { book: 1, chapter: 1, count: 2, last_at: NOW + 1 }, ChapterStat { book: 1, chapter: 2, count: 1, last_at: NOW }]);
    // Automatic marks: not within 12 hours of another reading of the chapter.
    assert!(!auto(&c, ch(1, 1), Some("KJV"), NOW + 3_600_000).unwrap());
    assert!(auto(&c, ch(1, 1), Some("KJV"), NOW + AUTO_GAP_MS + 2).unwrap());
    assert!(auto(&c, ch(43, 3), None, NOW).unwrap());
    assert!(!auto(&c, ch(43, 3), None, NOW + 10).unwrap());
    assert_eq!(snapshot(&c).iter().filter(|e| e.source == Source::Auto).count(), 2);
    // Unmark removes every reading of the chapters, of every source.
    assert_eq!(unmark(&c, &[ch(1, 1), ch(66, 22)]).unwrap(), 3);
    assert_eq!(coverage(&c, &Query::default(), NOW).unwrap().chapters.len(), 2);
    // Invalid chapters, editions and empty lists are refused; nothing is stored.
    for bad in [ch(0, 1), ch(67, 1), ch(1, 0), ch(1, 51), ch(19, 151), ch(-1, -1)] {
        assert!(mark(&c, &[bad], None, NOW).is_err(), "{bad:?}");
        assert!(auto(&c, bad, None, NOW).is_err(), "{bad:?}");
    }
    for v in ["", "kjv", "K", "KJV;DROP", "M_a", "U_", "ABCDEFGHIJKLMNOPQ", "M_TOOLONGMODULECODE"] {
        assert!(mark(&c, &[ch(2, 1)], Some(v), NOW).is_err(), "{v:?}");
    }
    for v in ["KJV", "LUT1912", "M_LXXG", "U_mine_1"] {
        assert!(check_version(v).is_ok(), "{v}");
    }
    assert!(mark(&c, &[], None, NOW).is_err());
    assert_eq!(coverage(&c, &Query::default(), NOW).unwrap().total, 2);
}

#[test]
fn ranges_are_bounded() {
    let c = open_memory().unwrap();
    let bible: Vec<ChapterRef> = (1..=66).flat_map(|b| (1..=chapters_of(b)).map(move |c| ch(b, c))).collect();
    assert_eq!(bible.len(), MAX_MARK, "the whole Bible is one action");
    assert_eq!(mark(&c, &bible, None, NOW).unwrap(), 1_189);
    let mut over = bible.clone();
    over.push(ch(1, 1));
    assert!(mark(&c, &over, None, NOW).is_err(), "more than the whole Bible in one action");
    assert!(unmark(&c, &over).is_err());
    assert_eq!(unmark(&c, &bible).unwrap(), 1_189);
    // A full log refuses manual marks as a whole and ignores automatic ones.
    fill(&c, MAX_ROWS);
    assert!(mark(&c, &[ch(1, 1)], None, NOW + 5).is_err());
    assert!(!auto(&c, ch(2, 1), None, NOW + 5).unwrap());
    assert_eq!(rows(&c).unwrap(), MAX_ROWS);
}

/// Fills the log with `n` readings spread over chapters and ~3 years (fast, one statement).
fn fill(c: &Connection, n: i64) {
    c.execute(
        "WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i + 1 < ?1)
         INSERT INTO reading_log (kind, book, chapter, version, source, ref, read_at)
         SELECT 'chapter', 1 + i % 66, 1, CASE i % 3 WHEN 0 THEN 'KJV' WHEN 1 THEN 'LUT1912' ELSE NULL END,
                'manual', '', ?2 - (i % 1000) * 86400000 - i FROM s",
        params![n, NOW],
    )
    .unwrap();
}

#[test]
fn aggregation_is_bounded_and_fast() {
    let c = open_memory().unwrap();
    let t = Instant::now();
    fill(&c, MAX_ROWS);
    let filled = t.elapsed();
    let started = Instant::now();
    let all = coverage(&c, &Query { tz_offset_min: 60, ..Query::default() }, NOW).unwrap();
    let year = coverage(&c, &Query { from: Some(NOW - 365 * DAY), to: Some(NOW + 1), version: Some("KJV".into()), tz_offset_min: 60 }, NOW).unwrap();
    let elapsed = started.elapsed();
    eprintln!("full log: written in {filled:?}, two coverages in {elapsed:?}");
    // Linear, not quadratic; not a budget (that is `budget_reading_import`). Two coverages of the
    // full log take about a third of the time it takes to write it with one statement (0.5 s
    // against 1.5 s on a desktop; both sort and index the 200,000 rows). Held to that write on the
    // same machine under the same load, not to a clock: a fixed 5 s failed on the slow Intel Mac
    // runner amid the parallel tests, while quadratic work would take thousands of times longer.
    assert!(elapsed < filled * 10, "two coverages of a full log took {elapsed:?}, writing it {filled:?}");
    assert_eq!(all.total, MAX_ROWS);
    assert_eq!(all.readings, MAX_ROWS);
    assert!(all.chapters.len() <= 1_189);
    assert_eq!(all.chapters.iter().map(|s| s.count).sum::<i64>(), MAX_ROWS);
    assert_eq!(all.editions, vec!["KJV".to_string(), "LUT1912".to_string()]);
    assert!(all.active_days <= 1_001 && all.active_days >= 999, "{}", all.active_days);
    assert_eq!(all.streak.longest, all.streak.current, "every day of the last ~1000 days has a reading");
    assert!(year.readings < all.readings / 3 + 1 && year.readings > 0);
    assert!(year.chapters.iter().all(|s| s.last_at >= NOW - 365 * DAY));
    // The chapter aggregation reads one of the log's indexes, never the whole table row by row.
    let plan: Vec<String> = c
        .prepare("EXPLAIN QUERY PLAN SELECT book, chapter, count(*), max(read_at) FROM reading_log WHERE kind = 'chapter' GROUP BY book, chapter")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert!(plan.iter().any(|p| p.contains("INDEX reading_log_")), "{plan:?}");
}

#[test]
fn periods_editions_works_and_streaks() {
    let c = open_memory().unwrap();
    mark(&c, &[ch(45, 8)], Some("KJV"), NOW - 400 * DAY).unwrap();
    mark(&c, &[ch(45, 8)], Some("LUT1912"), NOW - 20 * DAY).unwrap();
    mark(&c, &[ch(43, 3)], None, NOW - DAY).unwrap();
    mark_section(&c, "rakower-katechismus", "de", "k01", Source::Manual, NOW - 2 * DAY).unwrap();
    mark_section(&c, "rakower-katechismus", "de", "k02", Source::Manual, NOW).unwrap();
    assert!(!mark_section(&c, "rakower-katechismus", "de", "k02", Source::Auto, NOW + 10).unwrap(), "auto within 12 hours");
    let q = |from: Option<i64>, version: Option<&str>| Query { from, to: None, version: version.map(str::to_string), tz_offset_min: 0 };
    let all = coverage(&c, &q(None, None), NOW).unwrap();
    assert_eq!(all.readings, 5);
    assert_eq!(all.chapters.iter().map(|s| (s.book, s.chapter, s.count)).collect::<Vec<_>>(), vec![(43, 3, 1), (45, 8, 2)]);
    assert_eq!(all.works, vec![WorkStat { work: "rakower-katechismus".into(), lang: "de".into(), sections: 2, count: 2, last_at: NOW }]);
    let month = coverage(&c, &q(Some(NOW - 30 * DAY), None), NOW).unwrap();
    assert_eq!(month.chapters.iter().map(|s| s.count).sum::<i64>(), 2);
    let kjv = coverage(&c, &q(None, Some("KJV")), NOW).unwrap();
    assert_eq!((kjv.chapters.len(), kjv.works.len(), kjv.readings), (1, 0, 1), "an edition filter has no works");
    // Streak: today, yesterday and two days ago; longest also 3.
    assert_eq!(all.streak, Streak { current: 3, longest: 3 });
    assert_eq!(section_status(&c, "rakower-katechismus", "de", "k02").unwrap(), (1, Some(NOW)));
    assert_eq!(unmark_work(&c, "rakower-katechismus", "de").unwrap(), 2);
    assert!(coverage(&c, &q(None, Some("kjv")), NOW).is_err());
    assert!(coverage(&c, &Query { tz_offset_min: 15 * 60, ..Query::default() }, NOW).is_err());
}

#[test]
fn streak_rules() {
    assert_eq!(streaks(&[], 100), Streak { current: 0, longest: 0 });
    assert_eq!(streaks(&[100, 99, 98, 90, 89], 100), Streak { current: 3, longest: 3 });
    assert_eq!(streaks(&[99, 98, 90, 89, 88, 87], 100), Streak { current: 2, longest: 4 }, "yesterday keeps the streak");
    assert_eq!(streaks(&[97, 96], 100), Streak { current: 0, longest: 2 }, "a gap ends it");
    // Calendar days follow the time zone: 23:30 UTC is the next day in Warsaw.
    let c = open_memory().unwrap();
    let late = 20_000 * DAY + 23 * 3_600_000 + 1_800_000;
    mark(&c, &[ch(1, 1)], None, late).unwrap();
    let utc = coverage(&c, &Query::default(), 20_000 * DAY + 12 * 3_600_000).unwrap();
    assert_eq!(utc.streak.current, 1);
    let warsaw = coverage(&c, &Query { tz_offset_min: 60, ..Query::default() }, 20_002 * DAY + 3_600_000).unwrap();
    assert_eq!(warsaw.streak.current, 1, "the reading is on day 20,001 in Warsaw, yesterday of 20,002");
}

#[test]
fn plan_days_count_and_go_with_the_tick() {
    let mut c = open_memory().unwrap();
    plans::start(&c, "nt-90", 20_000).unwrap();
    let day1 = [ch(40, 1), ch(40, 2), ch(40, 2)];
    undo::action(&mut c, Act::new("undo.plan.mark"), |tx| {
        plans::set_day(tx, "nt-90", 1, true)?;
        plan_day(tx, "nt-90", 1, true, &day1)
    })
    .unwrap();
    let e = snapshot(&c);
    assert_eq!(e.len(), 2);
    assert!(e.iter().all(|e| e.source == Source::Plan && e.reference == "nt-90:1"));
    let completed = plans::get(&c, "nt-90").unwrap().completed[0].completed_at;
    assert!(e.iter().all(|e| e.read_at == completed), "read when the day was ticked");
    // Counting the plans again (backfill) adds nothing for that day, but counts another ticked day.
    plans::set_day(&c, "nt-90", 2, true).unwrap();
    let days = vec![
        PlanDayChapters { plan_id: "nt-90".into(), day: 1, chapters: day1.to_vec() },
        PlanDayChapters { plan_id: "nt-90".into(), day: 2, chapters: vec![ch(40, 3)] },
        PlanDayChapters { plan_id: "nt-90".into(), day: 3, chapters: vec![ch(40, 4)] },
    ];
    assert_eq!(count_plans(&c, &days).unwrap(), 1, "day 3 is not ticked");
    assert_eq!(count_plans(&c, &days).unwrap(), 0, "a second count adds nothing");
    // Unticking removes the readings of that day only, in the same undo step as the day.
    let before = snapshot(&c);
    undo::action(&mut c, Act::new("undo.plan.unmark"), |tx| {
        plans::set_day(tx, "nt-90", 1, false)?;
        plan_day(tx, "nt-90", 1, false, &[])
    })
    .unwrap();
    assert_eq!(snapshot(&c).len(), 1);
    undo::undo_step(&mut c, None).unwrap().unwrap();
    assert_eq!(snapshot(&c), before);
    assert!(plans::get(&c, "nt-90").unwrap().completed.iter().any(|d| d.day == 1));
    // Bounds and invalid input.
    assert!(plan_day(&c, "nt-90", 2, true, &vec![ch(40, 1); MAX_PLAN_DAY_CHAPTERS + 1]).is_err());
    assert!(plan_day(&c, "nt-90", 2, true, &[ch(40, 29)]).is_err());
    assert!(plan_day(&c, "bad id;--", 2, true, &[ch(40, 1)]).is_err());
    assert!(count_plans(&c, &vec![days[2].clone(); MAX_PLAN_DAYS + 1]).is_err());
}

#[test]
fn every_manual_change_is_one_undo_step_and_auto_marks_are_not_journaled() {
    let mut c = open_memory().unwrap();
    mark(&c, &[ch(1, 1)], None, NOW).unwrap();
    type Op = Box<dyn Fn(&Connection) -> Result<()>>;
    let ops: Vec<(&str, Op)> = vec![
        ("undo.reading.mark", Box::new(|c| mark(c, &[ch(1, 2), ch(1, 3)], Some("KJV"), NOW).map(drop))),
        ("undo.reading.unmark", Box::new(|c| unmark(c, &[ch(1, 1)]).map(drop))),
        ("undo.reading.reset", Box::new(|c| reset(c).map(drop))),
        ("undo.reading.import", Box::new(|c| import(c, &[Entry::chapter(ch(2, 2), None, Source::Mobile, NOW)]).map(drop))),
        ("undo.reading.unmarkWork", Box::new(|c| unmark_work(c, "w", "de").map(drop))),
    ];
    mark_section(&c, "w", "de", "s1", Source::Manual, NOW).unwrap();
    for (key, op) in ops {
        let before = snapshot(&c);
        undo::action(&mut c, Act::new(key), |tx| op(tx)).unwrap();
        let after = snapshot(&c);
        assert_ne!(before, after, "{key}");
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(snapshot(&c), before, "{key} undone");
        assert!(undo::redo_step(&mut c, None).unwrap().is_some());
        assert_eq!(snapshot(&c), after, "{key} redone");
        undo::undo_step(&mut c, None).unwrap();
    }
    // An automatic mark outside an action adds no undo entry.
    let entries = undo::list(&c, None, None, 200).unwrap().len();
    assert!(auto(&c, ch(5, 5), None, NOW).unwrap());
    assert_eq!(undo::list(&c, None, None, 200).unwrap().len(), entries);
}

#[test]
fn imports_validate_every_entry_and_refuse_malicious_input() {
    let c = open_memory().unwrap();
    // Unknown fields, a mix of chapter and section, wrong types: refused when parsed.
    for v in [
        json!({ "book": 1, "chapter": 1, "source": "manual", "readAt": 1, "text": "In the beginning" }),
        json!({ "book": "1", "chapter": 1, "source": "manual", "readAt": 1 }),
        json!({ "book": 1, "chapter": 1, "source": "hack", "readAt": 1 }),
    ] {
        assert!(serde_json::from_value::<Entry>(v.clone()).is_err(), "{v}");
    }
    let good = Entry::chapter(ch(1, 1), Some("KJV"), Source::Manual, NOW);
    let mut bad = Vec::new();
    let mut push = |f: &dyn Fn(&mut Entry)| {
        let mut e = good.clone();
        f(&mut e);
        bad.push(e);
    };
    push(&|e| e.book = Some(67));
    push(&|e| e.chapter = None);
    push(&|e| e.work = Some("rakower".into()));
    push(&|e| e.version = Some("KJV'); DROP TABLE reading_log; --".into()));
    push(&|e| e.read_at = 0);
    push(&|e| e.read_at = -5);
    push(&|e| e.read_at = i64::MAX);
    push(&|e| e.source = Source::Plan);
    push(&|e| e.reference = "x:1".into());
    push(&|e| {
        e.source = Source::Plan;
        e.reference = "a b".into();
    });
    push(&|e| {
        e.source = Source::Plan;
        e.reference = "p".repeat(81);
    });
    let section = |w: &str, l: &str, s: &str| Entry::section(w, l, s, Source::Mobile, NOW);
    bad.push(section("Rakower", "de", "k01"));
    bad.push(section("w", "deu1", "k01"));
    bad.push(section("w", "de", "../etc"));
    bad.push(section("w", "de", ""));
    bad.push(section(&"w".repeat(101), "de", "k"));
    bad.push(section("w", "de", &"s".repeat(121)));
    let mut with_version = section("w", "de", "k01");
    with_version.version = Some("KJV".into());
    bad.push(with_version);
    let n = import(&c, &bad).unwrap();
    assert_eq!(n, Imported { added: 0, known: 0, skipped: bad.len() });
    assert_eq!(rows(&c).unwrap(), 0, "nothing stored");
    let n = import(&c, &[good.clone(), good.clone(), section("w", "de", "k.1_a-b")]).unwrap();
    assert_eq!(n, Imported { added: 2, known: 1, skipped: 0 });
    // More than MAX_IMPORT entries: the rest is skipped, not read.
    let many: Vec<Entry> = (0..MAX_IMPORT as i64 + 5).map(|i| Entry::chapter(ch(1, 1), None, Source::Mobile, NOW - i)).collect();
    let n = import(&c, &many).unwrap();
    assert_eq!((n.added, n.skipped), (MAX_IMPORT, 5));
}

#[test]
fn socinus_bible_entries_and_the_sync_mirror() {
    // readChapters / readSections of a Socinus Bible backup.
    let e = from_mobile_chapter(&json!({ "canonId": 43003000, "readAt": 1_758_099_300 })).unwrap();
    assert_eq!((e.book, e.chapter, e.read_at, e.source), (Some(43), Some(3), 1_758_099_300_000, Source::Mobile));
    for bad in [
        json!({ "canonId": 67001000, "readAt": 1 }),
        json!({ "canonId": 1051000, "readAt": 1 }),
        json!({ "canonId": "43003000", "readAt": 1 }),
        json!({ "canonId": 43003000, "readAt": i64::MAX }),
        json!({ "canonId": 43003000 }),
        json!({ "canonId": -1, "readAt": 1 }),
    ] {
        assert!(from_mobile_chapter(&bad).is_none(), "{bad}");
    }
    let s = from_mobile_section(&json!({ "workSlug": "ueber-jesus-christus-den-retter", "lang": "de", "slug": "k01", "readAt": 1_758_099_400 })).unwrap();
    assert_eq!((s.work.as_deref(), s.section.as_deref(), s.read_at), (Some("ueber-jesus-christus-den-retter"), Some("k01"), 1_758_099_400_000));
    assert!(from_mobile_section(&json!({ "workSlug": "x y", "lang": "de", "slug": "k01", "readAt": 1 })).is_none());
}

#[test]
fn backup_round_trip_merge_and_replace() {
    use crate::user::backup::{collect, restore, BackupData, ImportMode};
    let src = open_memory().unwrap();
    mark(&src, &[ch(1, 1), ch(19, 23)], Some("KJV"), NOW).unwrap();
    auto(&src, ch(43, 3), None, NOW).unwrap();
    mark_section(&src, "rakower-katechismus", "de", "k01", Source::Manual, NOW).unwrap();
    plans::start(&src, "nt-90", 20_000).unwrap();
    plans::set_day(&src, "nt-90", 1, true).unwrap();
    plan_day(&src, "nt-90", 1, true, &[ch(40, 1)]).unwrap();
    let data = collect(&src).unwrap();
    assert_eq!(data.counts().reading, 5);
    let data: BackupData = serde_json::from_str(&serde_json::to_string(&data).unwrap()).unwrap();
    let mut dst = open_memory().unwrap();
    mark(&dst, &[ch(2, 2)], None, NOW).unwrap();
    assert_eq!(restore(&mut dst, &data, ImportMode::Merge).unwrap().reading, 5);
    assert_eq!(restore(&mut dst, &data, ImportMode::Merge).unwrap().reading, 0, "merged once");
    assert_eq!(snapshot(&dst).len(), 6);
    restore(&mut dst, &data, ImportMode::Replace).unwrap();
    assert_eq!(snapshot(&dst), snapshot(&src), "replace gives the same readings");
    // An older backup without the field leaves the readings alone on Replace.
    let mut old = data.clone();
    old.reading = None;
    mark(&dst, &[ch(3, 3)], None, NOW + 1).unwrap();
    restore(&mut dst, &old, ImportMode::Replace).unwrap();
    assert_eq!(snapshot(&dst).len(), 6);
    // Damaged entries are skipped, the rest is restored.
    let mut damaged = data.clone();
    damaged.reading = Some(vec![json!({ "book": 99 }), json!("text"), serde_json::to_value(Entry::chapter(ch(4, 4), None, Source::Manual, NOW)).unwrap()]);
    let mut fresh = open_memory().unwrap();
    assert_eq!(restore(&mut fresh, &damaged, ImportMode::Merge).unwrap().reading, 1);
}

/// A restore or Socinus Bible import of 20,000 readings stays quick: the insert statement is
/// prepared once per connection, not once per reading (3.5 s before on a Windows debug build,
/// 0.3 s since). Perf gate case (`budget::check`).
#[test]
fn budget_reading_import() {
    let entries: Vec<Entry> = (0..MAX_IMPORT as i64).map(|i| Entry::chapter(ch(1 + i % 66, 1), None, Source::Manual, NOW - i)).collect();
    crate::budget::check("reading progress import (20,000 readings)", 600.0, || {
        crate::budget::stats(
            (0..3)
                .map(|_| {
                    let c = open_memory().unwrap();
                    let tx = c.unchecked_transaction().unwrap();
                    let t = Instant::now();
                    assert_eq!(import(&tx, &entries).unwrap().added, MAX_IMPORT);
                    let elapsed = t.elapsed();
                    tx.commit().unwrap();
                    elapsed
                })
                .collect(),
        )
    });
}
