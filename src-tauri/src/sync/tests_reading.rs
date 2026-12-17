//! Format 1.2 through a real folder: reading progress both ways (§7.8) between two Studios and a
//! phone, with per-device readings, a phone of minor 1 without them, unmarking everywhere and the
//! one-time step for newly projected entities (§12.2).

use serde_json::{json, Value};

use super::db;
use super::file::{decode_file, KeySource};
use super::merge::State;
use super::store::{FsFile, SyncFile};
use super::tests_db::{count, create, dev, join, sync, Dev, Folder, T0};
use super::record::{Counter, Record};
use super::tests_xref::{phone_writes, PHONE};
use crate::user::reading::{self, ChapterRef, Entry, Query, Source};

const JOHN3: ChapterRef = ChapterRef { book: 43, chapter: 3 };
const A: &str = "aaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbb";

/// A reading progress record as a phone writes it: `readAt` and `lastReadAt` are counters (§5.2).
fn record(id: &str, fields: Value, ms: i64, author: &str) -> Record {
    let mut r = super::tests_xref::record(id, fields, ms, author);
    for (name, m) in [("readAt", Counter::Min), ("lastReadAt", Counter::Max)] {
        if let Some(fs) = r.f.get_mut(name) {
            fs.m = Some(m);
        }
    }
    r
}

fn file_state(f: &FsFile) -> State {
    decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap().state
}

/// How often `ch` counts as read on this device (all sources).
fn reads(d: &Dev, ch: ChapterRef) -> i64 {
    reading::coverage(&d.c, &Query::default(), T0 + 1_000_000).unwrap().chapters.iter().find(|s| s.book == ch.book && s.chapter == ch.chapter).map_or(0, |s| s.count)
}

fn field(s: &State, entity: &str, id: &str, name: &str) -> Value {
    s[entity][id].f.get(name).map_or(Value::Null, |x| x.v.clone())
}

#[test]
fn readings_travel_between_two_studios_with_their_counts_and_editions() {
    let dir = Folder::new("reading");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    reading::mark(&a.c, &[JOHN3], Some("KJV"), T0 + 100).unwrap();
    reading::mark(&a.c, &[JOHN3], None, T0 + 200).unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let s = file_state(&f);
    let id = "readChapter:43003000";
    assert_eq!(field(&s, "readChapter", id, "readAt"), json!(T0 + 100));
    assert_eq!(field(&s, "readChapter", id, "lastReadAt"), json!(T0 + 200));
    assert_eq!(field(&s, "readChapter", id, &format!("d{A}")), json!([[T0 + 100, "KJV"], [T0 + 200]]));
    assert_eq!(reads(&b, JOHN3), 2, "both readings of the other computer count here");
    assert_eq!(count(&b.c, &format!("SELECT count(*) FROM reading_log WHERE source = 'sync' AND ref = '{A}' AND version = 'KJV'")), 1, "with the edition");
    assert!(!sync(&mut b, &f, T0 + 3000).wrote, "the projection is no change of b");

    // b reads it once more: a counts three, b sends only its own reading
    reading::mark(&b.c, &[JOHN3], Some("ELB1905"), T0 + 4000).unwrap();
    assert!(sync(&mut b, &f, T0 + 5000).wrote);
    let s = file_state(&f);
    assert_eq!(field(&s, "readChapter", id, &format!("d{B}")), json!([[T0 + 4000, "ELB1905"]]));
    assert_eq!(field(&s, "readChapter", id, &format!("d{A}")), json!([[T0 + 100, "KJV"], [T0 + 200]]), "b never writes a's field");
    assert_eq!(field(&s, "readChapter", id, "lastReadAt"), json!(T0 + 4000));
    sync(&mut a, &f, T0 + 6000);
    assert_eq!(reads(&a, JOHN3), 3);
    assert_eq!(reads(&b, JOHN3), 3);
    assert!(!sync(&mut a, &f, T0 + 7000).wrote, "no echo");

    // a work section too
    reading::mark_section(&a.c, "rakower-katechismus", "de", "k01", Source::Manual, T0 + 8000).unwrap();
    sync(&mut a, &f, T0 + 9000);
    sync(&mut b, &f, T0 + 10_000);
    assert_eq!(reading::section_status(&b.c, "rakower-katechismus", "de", "k01").unwrap().0, 1);

    // unmarking on b removes the readings of every device everywhere (a tombstone)
    reading::unmark(&b.c, &[JOHN3]).unwrap();
    assert!(sync(&mut b, &f, T0 + 11_000).wrote);
    assert!(file_state(&f)["readChapter"][id].del.v);
    sync(&mut a, &f, T0 + 12_000);
    assert_eq!(reads(&a, JOHN3), 0);
    assert_eq!(count(&a.c, "SELECT count(*) FROM reading_log WHERE kind = 'chapter'"), 0);
    // and reading it again later brings the record back with only the new reading
    reading::mark(&a.c, &[JOHN3], None, T0 + 13_000).unwrap();
    sync(&mut a, &f, T0 + 14_000);
    sync(&mut b, &f, T0 + 15_000);
    assert_eq!(reads(&b, JOHN3), 1);
}

#[test]
fn removing_own_readings_keeps_those_of_other_devices() {
    let dir = Folder::new("reading-part");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    reading::mark(&a.c, &[JOHN3], None, T0 + 3000).unwrap();
    sync(&mut a, &f, T0 + 4000);
    // b ticks a plan day that reads John 3, then unticks it
    crate::user::plans::start(&b.c, "nt-90", 20_000).unwrap();
    crate::user::plans::set_day(&b.c, "nt-90", 1, true).unwrap();
    reading::plan_day(&b.c, "nt-90", 1, true, &[JOHN3]).unwrap();
    sync(&mut b, &f, T0 + 5000);
    sync(&mut a, &f, T0 + 6000);
    assert_eq!(reads(&a, JOHN3), 2);
    reading::plan_day(&b.c, "nt-90", 1, false, &[JOHN3]).unwrap();
    assert!(sync(&mut b, &f, T0 + 7000).wrote, "b's own list changed");
    let s = file_state(&f);
    let id = "readChapter:43003000";
    assert!(!s["readChapter"][id].del.v, "a's reading keeps the chapter read");
    assert_eq!(field(&s, "readChapter", id, &format!("d{B}")), json!([]));
    sync(&mut a, &f, T0 + 8000);
    assert_eq!(reads(&a, JOHN3), 1);
    assert_eq!(reads(&b, JOHN3), 1);
}

#[test]
fn a_phone_with_and_without_per_device_readings() {
    let dir = Folder::new("reading-phone");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    // a reading taken over from the phone's backup earlier
    reading::import(&a.c, &[Entry::chapter(ChapterRef { book: 1, chapter: 1 }, None, Source::Mobile, T0)]).unwrap();
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    let s = file_state(&f);
    assert_eq!(field(&s, "readChapter", "readChapter:1001000", &format!("d{A}")), json!([]), "a backup import is no own reading");

    // a phone of minor 1: only readAt; the same reading as the imported one adds nothing
    let gen = record("readChapter:1001000", json!({"canonId": 1_001_000, "readAt": T0}), T0 + 2500, PHONE);
    let ps = record("readChapter:19023000", json!({"canonId": 19_023_000, "readAt": T0 + 10}), T0 + 2500, PHONE);
    phone_writes(&mut p, &f, "readChapter", vec![gen, ps], T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    assert_eq!(reads(&a, ChapterRef { book: 1, chapter: 1 }), 1);
    assert_eq!(count(&a.c, "SELECT count(*) FROM reading_log WHERE book = 19 AND chapter = 23 AND source = 'sync' AND ref = ''"), 1, "one reading at readAt");

    // a phone that lists its readings: each counts, readAt is one of them
    let rom = record(
        "readChapter:45008000",
        json!({"canonId": 45_008_000, "readAt": T0 + 20, "lastReadAt": T0 + 30, format!("d{PHONE}"): [[T0 + 20], [T0 + 30, "KJV"]]}),
        T0 + 3500,
        PHONE,
    );
    // an invalid list (unsorted) is left out: the record counts as one reading of a minor-1 writer
    let bad = record("readChapter:46013000", json!({"canonId": 46_013_000, "readAt": T0 + 40, format!("d{PHONE}"): [[T0 + 50], [T0 + 40]]}), T0 + 3500, PHONE);
    // a chapter Studio cannot hold (no KJV chapter) waits in the mirror
    let odd = record("readChapter:67001000", json!({"canonId": 67_001_000, "readAt": T0}), T0 + 3500, PHONE);
    let sec = record(
        "readSection:x",
        json!({"work": "rakower-katechismus", "lang": "de", "sec": "k02", "readAt": T0 + 60, format!("d{PHONE}"): [[T0 + 60]]}),
        T0 + 3500,
        PHONE,
    );
    phone_writes(&mut p, &f, "readChapter", vec![rom, bad, odd], T0 + 4500);
    phone_writes(&mut p, &f, "readSection", vec![sec], T0 + 4600);
    sync(&mut a, &f, T0 + 5000);
    assert_eq!(reads(&a, ChapterRef { book: 45, chapter: 8 }), 2);
    assert_eq!(count(&a.c, &format!("SELECT count(*) FROM reading_log WHERE book = 45 AND version = 'KJV' AND ref = '{PHONE}'")), 1);
    assert_eq!(reads(&a, ChapterRef { book: 46, chapter: 13 }), 1);
    assert_eq!(count(&a.c, "SELECT count(*) FROM reading_log WHERE book = 67"), 0);
    assert_eq!(reading::section_status(&a.c, "rakower-katechismus", "de", "k02").unwrap().0, 1);
    assert!(!sync(&mut a, &f, T0 + 6000).wrote, "projections are no own change");
    let s = file_state(&f);
    assert!(s["readChapter"].contains_key("readChapter:67001000"), "kept for the phone");
    assert_eq!(field(&s, "readChapter", "readChapter:46013000", &format!("d{PHONE}")), json!([[T0 + 50], [T0 + 40]]), "the phone's value is kept as written");

    // Studio reads Romans 8 itself: its field joins the phone's, nothing of the phone's changes
    reading::mark(&a.c, &[ChapterRef { book: 45, chapter: 8 }], None, T0 + 7000).unwrap();
    assert!(sync(&mut a, &f, T0 + 8000).wrote);
    let s = file_state(&f);
    assert_eq!(field(&s, "readChapter", "readChapter:45008000", &format!("d{A}")), json!([[T0 + 7000]]));
    assert_eq!(field(&s, "readChapter", "readChapter:45008000", &format!("d{PHONE}")), json!([[T0 + 20], [T0 + 30, "KJV"]]));
    assert_eq!(field(&s, "readChapter", "readChapter:45008000", "readAt"), json!(T0 + 20));
    assert_eq!(reads(&a, ChapterRef { book: 45, chapter: 8 }), 3);
}

#[test]
fn the_first_cycle_after_the_update_takes_up_reading_progress_once() {
    let dir = Folder::new("reading-up");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    let rec = record("readChapter:43003000", json!({"canonId": 43_003_000, "readAt": T0 + 10}), T0 + 2500, PHONE);
    let rom = record("readChapter:45008000", json!({"canonId": 45_008_000, "readAt": T0 + 30, format!("d{PHONE}"): [[T0 + 30], [T0 + 40]]}), T0 + 2500, PHONE);
    phone_writes(&mut p, &f, "readChapter", vec![rec, rom], T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    // what a Studio of format 1.1 left: the phone's record only in the mirror, own readings uncaptured
    a.c.execute("DELETE FROM reading_log", []).unwrap();
    a.c.execute("DELETE FROM sync_map WHERE entity IN ('readChapter', 'readSection')", []).unwrap();
    a.c.execute("DELETE FROM sync_snap WHERE entity IN ('readChapter', 'readSection')", []).unwrap();
    db::set_enabled(&a.c, false).unwrap();
    reading::mark(&a.c, &[JOHN3, ChapterRef { book: 1, chapter: 1 }], None, T0 + 20).unwrap();
    db::set_enabled(&a.c, true).unwrap();
    let before: Vec<&str> = super::studio::SPECS.iter().map(|s| s.entity).filter(|e| !matches!(*e, "readChapter" | "readSection")).collect();
    db::set_meta(&a.c, "projected", &json!(before)).unwrap();
    a.c.execute("DELETE FROM sync_capture", []).unwrap();

    assert!(sync(&mut a, &f, T0 + 5000).wrote, "the own readings are sent");
    // the phone (minor 1) lists no readings: next to a listed one its readAt is not counted (§7.8)
    assert_eq!(reads(&a, JOHN3), 1, "the own reading");
    assert_eq!(reads(&a, ChapterRef { book: 45, chapter: 8 }), 2, "the phone's listed readings, projected in the first cycle");
    assert_eq!(reads(&a, ChapterRef { book: 1, chapter: 1 }), 1);
    let s = file_state(&f);
    assert_eq!(field(&s, "readChapter", "readChapter:43003000", &format!("d{A}")), json!([[T0 + 20]]));
    assert_eq!(field(&s, "readChapter", "readChapter:43003000", "readAt"), json!(T0 + 10), "the phone's first reading stays the first");
    assert!(s["readChapter"].contains_key("readChapter:1001000"));
    assert!(!sync(&mut a, &f, T0 + 6000).wrote, "once only");
    assert_eq!(reads(&a, ChapterRef { book: 45, chapter: 8 }), 2);
}

/// Joining a sync set reads every chapter's record and time by its key: each such query seeks the
/// reading log's index instead of scanning every reading (once per key, so a long reading history
/// made the join quadratic), and the key still selects exactly its own rows.
#[test]
fn reading_records_are_read_through_the_index() {
    use super::studio::{all_keys, row_time, spec, where_key};
    let c = crate::user::open_memory().unwrap();
    let mut entries = vec![Entry::section("rakower-katechismus", "de", "k01", Source::Manual, T0 + 7)];
    for i in 0..19_999i64 {
        let ch = ChapterRef { book: 1 + i % 66, chapter: 1 + (i / 66) % reading::chapters_of(1 + i % 66) };
        entries.push(Entry::chapter(ch, None, Source::Manual, T0 + i));
    }
    assert!(reading::import(&c, &entries).unwrap().added > 19_000);
    for (entity, kind) in [("readChapter", "chapter"), ("readSection", "section")] {
        let s = spec(entity).unwrap();
        let (w, p) = where_key(s, &all_keys(&c, s).unwrap()[0]);
        let plan: Vec<String> = c
            .prepare(&format!("EXPLAIN QUERY PLAN SELECT read_at FROM reading_log WHERE kind = '{kind}' AND {w}"))
            .unwrap()
            .query_map(rusqlite::params_from_iter(p.iter()), |r| r.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(plan.iter().all(|d| !d.starts_with("SCAN")) && plan.iter().any(|d| d.contains("INDEX reading_log_")), "{entity}: {plan:?}");
    }
    let s = spec("readChapter").unwrap();
    let keys = all_keys(&c, s).unwrap();
    let t = std::time::Instant::now();
    for k in &keys {
        row_time(&c, s, k).unwrap();
    }
    println!("row_time of {} chapter keys over {} readings: {:?}", keys.len(), entries.len(), t.elapsed());
    assert_eq!(row_time(&c, s, "43|3").unwrap() % 66, (T0 + 42) % 66, "John 3 is its own reading, no other chapter's");
    assert_eq!(row_time(&c, spec("readSection").unwrap(), "rakower-katechismus|de|k01").unwrap(), T0 + 7);
}
