//! Audiobooks in backups (AB4): a phone backup in the app's shape (`FORMAT.md`, format 3) restored
//! into a Studio that holds another cut, Studio's own export, bookmarks waiting for their book and
//! the listening statistics.

use rusqlite::Connection;
use serde_json::{json, Value};

use super::*;
use crate::audiobooks::sync::tests::{add, chapters_of, complete, id, mp3_set, play, KIRCHE, PAD_MS, T};
use crate::user::backup::{self as ub, BackupData, ImportMode};
use crate::user::open_memory;

/// The start of chapter `n` (from 0) of a chapter table.
fn start_of(d: &[u64], n: usize) -> u64 {
    d[..n].iter().sum()
}

fn kirche_key() -> String {
    format!("catalog:{KIRCHE}")
}

/// A book of the phone's backup on the complete M4B (the catalogue cut).
fn phone_book(position_ms: u64, rate: f64, at: i64, bookmarks: Value) -> Value {
    json!({
        "bookKey": kirche_key(), "catalogId": KIRCHE, "lang": "de", "workSlug": "ueber-die-kirche",
        "title": "Über die Kirche", "author": "Fausto Sozzini", "totalMs": 20_700_403,
        "positionMs": position_ms, "rate": rate, "finishedAt": null, "updatedAt": at, "bookmarks": bookmarks,
    })
}

fn restore(c: &mut Connection, data: &BackupData, mode: ImportMode) -> ub::Counts {
    ub::restore(c, data, mode).unwrap()
}

fn data(audiobooks: Vec<Value>, listening: Option<Value>) -> BackupData {
    BackupData { audiobooks: Some(audiobooks), listening, ..BackupData::default() }
}

fn marks(c: &Connection, book: &str) -> Vec<(u64, Option<String>, i64)> {
    db::bookmarks(c, book).unwrap().into_iter().map(|b| (b.position_ms, b.note, b.created_at)).collect()
}

#[test]
fn a_phone_backup_brings_its_place_and_bookmarks_onto_the_mp3_set_once() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let cat = chapters_of(KIRCHE);
    // chapter 12 (index 11), 3:10
    let at = start_of(&cat, 11) + 190_000;
    let book = phone_book(at, 2.5, T + 5_000, json!([
        {"positionMs": start_of(&cat, 3) + 1_000, "note": "  Die Kirche  ", "createdAt": T + 1_000},
        {"positionMs": start_of(&cat, 40), "note": null, "createdAt": T + 2_000},
    ]));
    let n = restore(&mut c, &data(vec![book.clone()], None), ImportMode::Merge);
    assert_eq!((n.audiobooks, n.audiobook_bookmarks), (1, 2));
    // the place: chapter 12, 3:10 on the MP3 set (each earlier file 52 ms longer)
    let b = db::get(&c, &id(1)).unwrap();
    let newer = sync::newer(&c, &b, sync::local_time(&c, &b).unwrap()).unwrap().expect("the backup's place is newer");
    assert_eq!(newer.position_ms, at + 11 * PAD_MS);
    assert!((newer.rate - 2.5).abs() < 1e-9, "Studio plays 2.5 as it is");
    assert_eq!(sync::get(&c, &kirche_key()).unwrap().unwrap().rate_pct, 250);
    assert_eq!(
        marks(&c, &id(1)),
        vec![(start_of(&cat, 3) + 3 * PAD_MS + 1_000, Some("Die Kirche".into()), T + 1_000), (start_of(&cat, 40) + 40 * PAD_MS, None, T + 2_000)]
    );

    let again = restore(&mut c, &data(vec![book], None), ImportMode::Merge);
    assert_eq!((again.audiobooks, again.audiobook_bookmarks), (0, 0), "the same backup twice adds nothing");
    assert_eq!(marks(&c, &id(1)).len(), 2);
    let older = restore(&mut c, &data(vec![phone_book(5_000, 1.0, T + 1_000, json!([]))], None), ImportMode::Merge);
    assert_eq!(older.audiobooks, 0, "an older place does not win");
    assert_eq!(sync::get(&c, &kirche_key()).unwrap().unwrap().position_ms, at);
}

#[test]
fn bookmarks_of_a_book_not_held_wait_for_its_import_and_travel_with_every_backup() {
    let mut c = open_memory().unwrap();
    let cat = chapters_of(KIRCHE);
    let book = phone_book(start_of(&cat, 5), 1.0, T + 5_000, json!([{"positionMs": start_of(&cat, 20) + 500, "note": "Später", "createdAt": T}]));
    let n = restore(&mut c, &data(vec![book], None), ImportMode::Merge);
    assert_eq!((n.audiobooks, n.audiobook_bookmarks), (1, 1));
    let out = export(&c).unwrap();
    assert_eq!(out.len(), 1);
    assert_eq!(out[0]["bookmarks"], json!([{"positionMs": start_of(&cat, 20) + 500, "note": "Später", "createdAt": T}]), "a waiting bookmark is exported");

    add(&mut c, &mp3_set(&id(1), KIRCHE));
    assert_eq!(place_pending(&c, &id(1)).unwrap(), 1);
    assert_eq!(marks(&c, &id(1)), vec![(start_of(&cat, 20) + 20 * PAD_MS + 500, Some("Später".into()), T)]);
    assert_eq!(c.query_row("SELECT count(*) FROM audiobook_pending", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    let out = export(&c).unwrap();
    assert_eq!(out[0]["bookmarks"][0]["positionMs"], json!(start_of(&cat, 20) + 500), "exported on the cut of its key again");
}

#[test]
fn studio_exports_its_place_on_the_catalogue_cut_and_a_second_studio_reads_it() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let cat = chapters_of(KIRCHE);
    let held = start_of(&cat, 11) + 11 * PAD_MS + 190_000;
    play(&c, &id(1), held, 1.5, T + 9_000);
    db::add_bookmark(&c, &id(1), start_of(&cat, 7) + 7 * PAD_MS + 3_000, Some("Sieben")).unwrap();
    let out = export(&c).unwrap();
    let e = out.iter().find(|e| e["bookKey"] == json!(kirche_key())).unwrap();
    assert_eq!((e["positionMs"].clone(), e["rate"].clone(), e["updatedAt"].clone()), (json!(start_of(&cat, 11) + 190_000), json!(1.5), json!(T + 9_000)));
    assert_eq!(e["totalMs"], json!(cat.iter().sum::<u64>()));
    assert_eq!(e["bookmarks"][0]["positionMs"], json!(start_of(&cat, 7) + 3_000));

    // another Studio with the complete M4B
    let mut d = open_memory().unwrap();
    add(&mut d, &complete(&id(2), KIRCHE));
    let full = ub::collect(&c).unwrap();
    let n = restore(&mut d, &full, ImportMode::Merge);
    assert_eq!((n.audiobooks, n.audiobook_bookmarks), (1, 1));
    let b = db::get(&d, &id(2)).unwrap();
    assert_eq!(sync::newer(&d, &b, 0).unwrap().unwrap().position_ms, start_of(&cat, 11) + 190_000);
    assert_eq!(marks(&d, &id(2))[0].0, start_of(&cat, 7) + 3_000);
}

#[test]
fn a_book_never_played_here_never_wins_with_its_start() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let out = export(&c).unwrap();
    assert_eq!((out[0]["positionMs"].clone(), out[0]["updatedAt"].clone()), (json!(0), json!(0)));
}

#[test]
fn unreadable_entries_are_kept_and_broken_bookmarks_skipped() {
    let mut found = crate::user::unread::Found::default();
    let c = open_memory().unwrap();
    let bad = [json!({"title": "ohne Schlüssel"}), json!({"bookKey": "sha256:ab", "title": ""}), json!({"bookKey": "sha256:ab", "title": "X", "positionMs": -1})];
    let good = json!({"bookKey": "sha256:ab", "title": "X", "bookmarks": [{"positionMs": 5}, {"positionMs": 7, "createdAt": 3}]});
    let mut all = bad.to_vec();
    all.push(good);
    let n = super::restore(&c, &all, &mut found).unwrap();
    assert_eq!(found.count(), 3, "unreadable entries are kept");
    assert_eq!((n.places, n.bookmarks), (1, 1), "a bookmark without its time is skipped");
    let r = sync::get(&c, "sha256:ab").unwrap().unwrap();
    assert_eq!((r.rate_pct, r.position_ms, r.updated_at), (100, 0, 0), "defaults of the app's format");
}

#[test]
fn listening_statistics_merge_by_the_larger_value_and_replace_as_a_whole() {
    let mut c = open_memory().unwrap();
    let file = json!({
        "days": [
            {"day": "2026-12-06", "bookKey": "catalog:x:de", "chapter": 3, "listenedMs": 1_805_000, "contentMs": 2_707_500},
            {"day": "2026-12-07", "bookKey": "catalog:x:de", "chapter": 4, "listenedMs": 600_000, "contentMs": 1_200_000},
            {"day": "06.12.2026", "bookKey": "catalog:x:de", "chapter": 3, "listenedMs": 1},
            {"day": "2026-12-08", "bookKey": "", "chapter": 3, "listenedMs": 1},
        ],
        "books": [{"bookKey": "catalog:x:de", "title": "X", "author": "A", "totalMs": 36_000_000, "finishedAt": T + 50}],
    });
    c.execute(
        "INSERT INTO listening_day (day, book_key, chapter_idx, listened_ms, content_ms) VALUES ('2026-12-06', 'catalog:x:de', 3, 2000000, 2000000)",
        [],
    )
    .unwrap();
    c.execute("INSERT INTO listening_book (book_key, title, total_ms, finished_at, updated_at) VALUES ('catalog:x:de', 'Eigen', 1, ?1, 0)", [T + 100]).unwrap();
    let n = restore(&mut c, &BackupData { listening: Some(file.clone()), ..BackupData::default() }, ImportMode::Merge);
    assert_eq!(n.listening, 2, "one row grew, one came new, broken rows are skipped");
    let row: (i64, i64) = c.query_row("SELECT listened_ms, content_ms FROM listening_day WHERE day = '2026-12-06'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(row, (2_000_000, 2_707_500), "the larger value per column, not the sum");
    let book: (String, i64) = c.query_row("SELECT title, finished_at FROM listening_book", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(book, ("Eigen".into(), T + 50), "the first end of a book");
    assert_eq!(restore(&mut c, &BackupData { listening: Some(file.clone()), ..BackupData::default() }, ImportMode::Merge).listening, 0, "twice adds nothing");

    c.execute("INSERT INTO listening_day (day, book_key, chapter_idx, listened_ms, content_ms) VALUES ('2025-01-01', 'sha256:z', 0, 5, 5)", []).unwrap();
    restore(&mut c, &BackupData { listening: Some(file), ..BackupData::default() }, ImportMode::Replace);
    let days: i64 = c.query_row("SELECT count(*) FROM listening_day", [], |r| r.get(0)).unwrap();
    assert_eq!(days, 2, "replace takes the statistics of the file");
    let exported = export_listening(&c).unwrap();
    assert_eq!(exported["days"][0], json!({"day": "2026-12-06", "bookKey": "catalog:x:de", "chapter": 3, "listenedMs": 1_805_000, "contentMs": 2_707_500}));
    assert_eq!(exported["books"][0]["finishedAt"], json!(T + 50));
}

#[test]
fn a_replacing_restore_puts_held_books_back_to_their_start_before_the_file_applies() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    play(&c, &id(1), 900_000, 1.0, T + 9_000);
    db::add_bookmark(&c, &id(1), 1_000, None).unwrap();
    let cat = chapters_of(KIRCHE);
    let n = restore(&mut c, &data(vec![phone_book(start_of(&cat, 2), 1.25, T + 1_000, json!([]))], None), ImportMode::Replace);
    assert_eq!(n.audiobooks, 1);
    assert!(db::bookmarks(&c, &id(1)).unwrap().is_empty(), "the bookmarks are the file's");
    assert!(db::state_of(&c, &id(1)).unwrap().is_none());
    let b = db::get(&c, &id(1)).unwrap();
    assert_eq!(sync::newer(&c, &b, sync::local_time(&c, &b).unwrap()).unwrap().unwrap().position_ms, start_of(&cat, 2) + 2 * PAD_MS);
    assert_eq!(db::list(&c).unwrap().len(), 1, "the book itself stays");
}

#[test]
fn a_mobile_backup_imports_audiobooks_and_listening() {
    let cat = chapters_of(KIRCHE);
    let file = json!({
        "formatVersion": 3, "exportedAt": 1_766_000_000, "bookmarks": [],
        "audiobooks": [phone_book(start_of(&cat, 1), 1.0, T, json!([])), {"bookKey": "", "title": "kaputt"}],
        "listening": {"days": [{"day": "2026-12-06", "bookKey": kirche_key(), "chapter": 1, "listenedMs": 600_000, "contentMs": 1_200_000}], "books": []},
    });
    struct NoContent;
    impl crate::user::mobile::Resolver for NoContent {
        fn work(&self, _: &str, _: &str, _: &str, _: i64, _: Option<(i64, i64)>) -> Option<(i64, i64, i64)> {
            None
        }
        fn verse_words(&self, _: &str, _: i64, _: i64, _: i64) -> Option<(i64, i64)> {
            None
        }
        fn has_version(&self, _: &str) -> bool {
            true
        }
    }
    let (d, report) = crate::user::mobile::convert(file.to_string().as_bytes(), &NoContent).unwrap();
    assert_eq!(report.skipped.get("invalidEntry"), Some(&1));
    assert!(report.ignored.get("audiobooks").is_none() && report.ignored.get("listening").is_none(), "no longer ignored");
    let mut c = open_memory().unwrap();
    let n = restore(&mut c, &d, ImportMode::Merge);
    assert_eq!((n.audiobooks, n.listening), (1, 1));
    let s = crate::audiobooks::stats::stats(&c, crate::audiobooks::stats::View::Total, "2026-12-06").unwrap();
    assert_eq!((s.overall.listened_ms, s.overall.content_ms), (600_000, 1_200_000), "10 min at 2x: 10 min listened, 20 min content");
}

/// Fills book `id`'s bookmarks up to the limit.
fn fill(c: &Connection, book: &str) {
    c.execute(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?2)
         INSERT INTO audiobook_bookmark (id, audiobook_id, position_ms, note, created_at) SELECT printf('%032x', i), ?1, i, NULL, i FROM n",
        rusqlite::params![book, db::MAX_BOOKMARKS],
    )
    .unwrap();
}

fn waiting(c: &Connection) -> i64 {
    c.query_row("SELECT count(*) FROM audiobook_pending", [], |r| r.get(0)).unwrap()
}

#[test]
fn a_waiting_bookmark_the_full_book_refuses_keeps_waiting() {
    let mut c = open_memory().unwrap();
    let cat = chapters_of(KIRCHE);
    restore(&mut c, &data(vec![phone_book(0, 1.0, T, json!([{"positionMs": start_of(&cat, 2), "note": "Zwei", "createdAt": T}]))], None), ImportMode::Merge);
    assert_eq!(waiting(&c), 1);
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    fill(&c, &id(1));
    assert_eq!(place_pending(&c, &id(1)).unwrap(), 0);
    assert_eq!(waiting(&c), 1, "not lost");
    c.execute("DELETE FROM audiobook_bookmark WHERE id = ?1", [format!("{:032x}", 0)]).unwrap();
    assert_eq!(place_pending(&c, &id(1)).unwrap(), 1);
    assert_eq!(waiting(&c), 0);
}

#[test]
fn a_restore_stops_at_a_full_book_and_at_the_waiting_limit() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    fill(&c, &id(1));
    let marks = json!([{"positionMs": 1_000, "createdAt": T + 1}, {"positionMs": 2_000, "createdAt": T + 2}]);
    let n = restore(&mut c, &data(vec![phone_book(0, 1.0, T, marks.clone())], None), ImportMode::Merge);
    assert_eq!(n.audiobook_bookmarks, 0);
    assert_eq!((db::bookmarks(&c, &id(1)).unwrap().len() as i64, waiting(&c)), (db::MAX_BOOKMARKS, 0));

    // a book not held: the bookmarks wait up to the limit of waiting bookmarks
    c.execute(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?1)
         INSERT INTO audiobook_pending (book_key, position_ms, created_at, title, note) SELECT 'sha256:00', i, 0, 'X', NULL FROM n",
        [MAX_PENDING - 1],
    )
    .unwrap();
    let other = json!({"bookKey": "sha256:ab", "title": "Y", "bookmarks": marks});
    let mut found = crate::user::unread::Found::default();
    assert_eq!(super::restore(&c, &[other], &mut found).unwrap().bookmarks, 1);
    assert_eq!(waiting(&c), MAX_PENDING);
}

#[test]
fn a_restored_place_from_a_clock_ahead_counts_as_now() {
    let mut c = open_memory().unwrap();
    let ahead = crate::user::now_ms() + 365 * 86_400_000;
    let file = data(vec![phone_book(5_000, 1.0, ahead, json!([]))], None);
    assert_eq!(restore(&mut c, &file, ImportMode::Merge).audiobooks, 1);
    let kept = sync::get(&c, &kirche_key()).unwrap().unwrap().updated_at;
    assert!(kept <= crate::user::now_ms() + 60_000, "{kept}");
    // Studio's own later place wins over it
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    play(&c, &id(1), 9_000, 1.0, kept + 1);
    assert_eq!(sync::get(&c, &kirche_key()).unwrap().unwrap().updated_at, kept + 1);
}
