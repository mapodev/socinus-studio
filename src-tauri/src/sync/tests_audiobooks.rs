//! Audiobooks between the phone and Studio through a real folder (format 1.3, §7.11): the phone's
//! records as `sync/mapping.ts` writes them (complete M4B, `catalog:<id>`), Studio holding the MP3
//! set; places, bookmarks and listening statistics both ways, no echo, a delete here that leaves
//! the other devices alone, and the first cycle after the update (§12.2).

use rusqlite::params;
use serde_json::json;

use super::db;
use super::file::{decode_file, KeySource};
use super::ids::derived_id;
use super::merge::State;
use super::record::{Del, Record};
use super::store::{FsFile, SyncFile};
use super::tests_db::{count, create, dev, join, sync, Folder, T0};
use super::tests_xref::{phone_writes, record, PHONE};
use crate::audiobooks::listening::{BookInfo, Slice};
use crate::audiobooks::sync::tests::{add, chapters_of, id, mp3_set, KIRCHE};
use crate::audiobooks::sync::{self as ab};
use crate::user::audiobooks as abdb;

fn file_state(f: &FsFile) -> State {
    decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap().state
}

const EN: &str = "ueber-die-kirche:en";

fn key() -> String {
    format!("catalog:{KIRCHE}")
}

fn state_id(key: &str) -> String {
    derived_id("audiobookState", &[json!(key)]).unwrap()
}

fn day_id(day: &str, key: &str, chapter: u32) -> String {
    derived_id("listeningDay", &[json!(day), json!(key), json!(chapter)]).unwrap()
}

fn start_of(d: &[u64], chapter: usize) -> u64 {
    d[..chapter].iter().sum()
}

/// The phone's `audiobookState` record (`sync/mapping.ts`: every field of its rows).
fn phone_state(key: &str, position_ms: u64, rate_pct: u32, at: i64) -> Record {
    record(
        &state_id(key),
        json!({"bookKey": key, "catalogId": KIRCHE, "title": "Über die Kirche", "author": "Fausto Sozzini", "lang": "de", "workSlug": "ueber-die-kirche",
               "totalMs": 20_700_403, "positionMs": position_ms, "ratePct": rate_pct, "finishedAt": null, "updatedAt": at}),
        at,
        PHONE,
    )
}

fn tombstone(id: &str, at: i64) -> Record {
    let mut t = record(id, json!({}), at, PHONE);
    t.del = Del { v: true, h: format!("{at:013}.0000.{PHONE}") };
    t
}

fn listen(c: &mut rusqlite::Connection, day: &str, chapter: u32, ms: i64, at: i64) {
    let tx = c.transaction().unwrap();
    let s = Slice { day: day.into(), book_key: key(), chapter_idx: chapter, listened_ms: ms, content_ms: ms };
    abdb::add_listening(&tx, &[s], &[BookInfo { book_key: key(), title: "Über die Kirche".into(), author: Some("Fausto Sozzini".into()), total_ms: 20_700_403 }], at).unwrap();
    tx.commit().unwrap();
}

#[test]
fn places_bookmarks_and_listening_days_travel_between_the_phone_and_studio() {
    let dir = Folder::new("audiobooks");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    add(&mut a.c, &mp3_set(&id(1), KIRCHE));
    let cat = chapters_of(KIRCHE);
    let mp3: Vec<u64> = cat.iter().map(|d| d + crate::audiobooks::sync::tests::PAD_MS).collect();
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);

    // The phone listened to chapter 12, 3:10 at 1.5x, set a bookmark and has statistics.
    phone_writes(&mut p, &f, "audiobookState", vec![phone_state(&key(), start_of(&cat, 11) + 190_000, 150, T0 + 3000)], T0 + 3000);
    let mark = record(&id(9), json!({"bookKey": key(), "positionMs": start_of(&cat, 5) + 1_000, "note": "Wichtig", "createdAt": T0 + 3000}), T0 + 3000, PHONE);
    phone_writes(&mut p, &f, "audiobookBookmark", vec![mark], T0 + 3100);
    let day = record(&day_id("2026-12-21", &key(), 11), json!({"day": "2026-12-21", "bookKey": key(), "chapter": 11, "listenedMs": 600_000, "contentMs": 900_000}), T0 + 3200, PHONE);
    let book = record(
        &derived_id("listeningBook", &[json!(key())]).unwrap(),
        json!({"bookKey": key(), "title": "Über die Kirche", "author": "Fausto Sozzini", "totalMs": 20_700_403, "finishedAt": null}),
        T0 + 3200,
        PHONE,
    );
    phone_writes(&mut p, &f, "listeningDay", vec![day], T0 + 3200);
    phone_writes(&mut p, &f, "listeningBook", vec![book], T0 + 3300);

    sync(&mut a, &f, T0 + 4000);
    let offers = ab::offers(&a.c).unwrap();
    assert_eq!(offers.len(), 1);
    assert_eq!((offers[0].chapter_index, offers[0].chapter_offset_ms, offers[0].rate), (11, 190_000, 1.5), "continue at chapter 12, 3:10");
    assert_eq!(offers[0].position_ms, start_of(&mp3, 11) + 190_000);
    assert_eq!(offers[0].device.as_deref(), Some("Mac d"), "the name of the device that wrote it");
    let marks = abdb::bookmarks(&a.c, &id(1)).unwrap();
    assert_eq!((marks.len(), marks[0].position_ms, marks[0].note.as_deref()), (1, start_of(&mp3, 5) + 1_000, Some("Wichtig")));
    assert_eq!(count(&a.c, "SELECT listened_ms FROM listening_day WHERE day = '2026-12-21' AND chapter_idx = 11"), 600_000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM listening_book"), 1);
    assert_eq!(count(&a.c, "SELECT count(*) FROM sync_capture"), 0, "applying captures nothing");
    assert!(!sync(&mut a, &f, T0 + 5000).wrote, "no echo");

    // Studio goes on at 2.5x to chapter 13, 0:42, sets a bookmark and listens ten minutes more.
    abdb::save_state(&a.c, &id(1), start_of(&mp3, 12) + 42_000, 2.5, Some(T0 + 6000), Some(T0 + 6000), T0 + 6000).unwrap();
    ab::publish(&a.c, &id(1)).unwrap();
    let own = abdb::add_bookmark(&a.c, &id(1), start_of(&mp3, 20), Some("Studio")).unwrap();
    listen(&mut a.c, "2026-12-21", 11, 60_000, T0 + 6000);
    assert!(sync(&mut a, &f, T0 + 7000).wrote);
    let s = file_state(&f);
    let r = &s["audiobookState"][&state_id(&key())];
    assert_eq!((r.f["positionMs"].v.clone(), r.f["ratePct"].v.clone(), r.f["updatedAt"].v.clone()), (json!(start_of(&cat, 12) + 42_000), json!(250), json!(T0 + 6000)));
    assert_eq!(r.f["title"].v, json!("Über die Kirche"), "the phone's fields stay");
    let b = &s["audiobookBookmark"][&own.id];
    assert_eq!((b.f["bookKey"].v.clone(), b.f["positionMs"].v.clone()), (json!(key()), json!(start_of(&cat, 20))), "on the catalogue cut");
    assert_eq!(s["listeningDay"][&day_id("2026-12-21", &key(), 11)].f["listenedMs"].v, json!(660_000));
    assert!(!sync(&mut a, &f, T0 + 7500).wrote);

    // The phone removes its bookmark: it goes here too.
    phone_writes(&mut p, &f, "audiobookBookmark", vec![tombstone(&id(9), T0 + 8000)], T0 + 8000);
    sync(&mut a, &f, T0 + 9000);
    assert_eq!(abdb::bookmarks(&a.c, &id(1)).unwrap().iter().map(|m| m.id.clone()).collect::<Vec<_>>(), vec![own.id.clone()]);

    // Studio deletes the book: the other devices keep the bookmark and the place.
    a.c.execute("BEGIN", []).unwrap();
    db::set_applying(&a.c, true).unwrap();
    let tx_parts = a.c.query_row("SELECT count(*) FROM audiobook_part WHERE audiobook_id = ?1", params![id(1)], |r| r.get::<_, i64>(0)).unwrap();
    assert!(tx_parts > 0);
    a.c.execute("DELETE FROM audiobook WHERE id = ?1", params![id(1)]).unwrap();
    db::set_applying(&a.c, false).unwrap();
    a.c.execute("COMMIT", []).unwrap();
    assert!(!sync(&mut a, &f, T0 + 10_000).wrote, "nothing to send");
    let s = file_state(&f);
    assert!(!s["audiobookBookmark"][&own.id].del.v);
    assert!(ab::get(&a.c, &key()).unwrap().is_some(), "the record stays for a later import");

    // Imported again: the place resumes, the bookmark comes back.
    add(&mut a.c, &mp3_set(&id(2), KIRCHE));
    assert_eq!(ab::reattach(&a.c, &id(2)).unwrap(), 1);
    let book = abdb::get(&a.c, &id(2)).unwrap();
    assert_eq!(ab::newer(&a.c, &book, 0).unwrap().unwrap().position_ms, start_of(&mp3, 12) + 42_000);
    assert!(!sync(&mut a, &f, T0 + 11_000).wrote, "the bookmark is the synced one");
}

#[test]
fn the_first_cycle_after_the_update_keeps_the_newer_place_of_the_phone() {
    let dir = Folder::new("audiobooks-up");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    add(&mut a.c, &mp3_set(&id(1), KIRCHE));
    let cat = chapters_of(KIRCHE);
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    add(&mut a.c, &mp3_set(&id(2), EN));
    phone_writes(&mut p, &f, "audiobookState", vec![phone_state(&key(), start_of(&cat, 30), 100, T0 + 3000)], T0 + 3000);
    let mut en = phone_state(&format!("catalog:{EN}"), 7_000, 100, T0 + 2200);
    en.id = state_id(&format!("catalog:{EN}"));
    en.f.get_mut("bookKey").unwrap().v = json!(format!("catalog:{EN}"));
    en.f.get_mut("catalogId").unwrap().v = json!(EN);
    phone_writes(&mut p, &f, "audiobookState", vec![en], T0 + 3050);
    sync(&mut a, &f, T0 + 4000);

    // What a link of format 1.2 left: the phone's record only in the mirror; Studio played earlier.
    let four = ["audiobookState", "audiobookBookmark", "listeningDay", "listeningBook"];
    a.c.execute("DELETE FROM audiobook_sync", []).unwrap();
    for e in four {
        a.c.execute("DELETE FROM sync_map WHERE entity = ?1", [e]).unwrap();
        a.c.execute("DELETE FROM sync_snap WHERE entity = ?1", [e]).unwrap();
    }
    let before: Vec<&str> = super::studio::SPECS.iter().map(|s| s.entity).filter(|e| !four.contains(e)).collect();
    db::set_meta(&a.c, "projected", &json!(before)).unwrap();
    // Studio played the German book before the phone, the English one after it.
    abdb::save_state(&a.c, &id(1), 5_000, 1.0, None, Some(T0 + 2500), T0 + 2500).unwrap();
    abdb::save_state(&a.c, &id(2), 9_000, 1.0, None, Some(T0 + 2600), T0 + 2600).unwrap();
    assert_eq!(ab::publish_missing(&a.c).unwrap(), 1, "the start writes the own newer place only, uncaptured");
    a.c.execute("DELETE FROM sync_capture", []).unwrap();

    sync(&mut a, &f, T0 + 5000);
    assert_eq!(ab::get(&a.c, &key()).unwrap().unwrap().position_ms, start_of(&cat, 30), "the newer place of the phone wins");
    let s = file_state(&f);
    assert_eq!(s["audiobookState"][&state_id(&key())].f["positionMs"].v, json!(start_of(&cat, 30)));
    assert_eq!(s["audiobookState"][&state_id(&format!("catalog:{EN}"))].f["positionMs"].v, json!(9_000), "Studio's newer place wins");
    assert!(!sync(&mut a, &f, T0 + 6000).wrote, "once only");
}

#[test]
fn a_phone_clock_a_year_ahead_does_not_hold_studios_place_back() {
    let dir = Folder::new("audiobooks-ahead");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    add(&mut a.c, &mp3_set(&id(1), KIRCHE));
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    let now = crate::user::now_ms();
    let ahead = now + 365 * 86_400_000;
    phone_writes(&mut p, &f, "audiobookState", vec![phone_state(&key(), 7_000, 100, ahead)], T0 + 3000);
    sync(&mut a, &f, T0 + 4000);

    // Studio keeps the place as of its own clock; the record in the file keeps the phone's value.
    let kept = ab::get(&a.c, &key()).unwrap().unwrap();
    assert_eq!(kept.position_ms, 7_000);
    assert!(kept.updated_at <= crate::user::now_ms() + 60_000, "{}", kept.updated_at);
    assert_eq!(file_state(&f)["audiobookState"][&state_id(&key())].f["updatedAt"].v, json!(ahead), "not written back");
    // nor on the next cycle: the projection's snapshot holds the kept value, so it is no local change
    assert!(!sync(&mut a, &f, T0 + 4500).wrote, "nothing to write");
    assert_eq!(file_state(&f)["audiobookState"][&state_id(&key())].f["updatedAt"].v, json!(ahead));
    let mirrored: String = a.c.query_row("SELECT rec FROM sync_record WHERE entity = 'audiobookState' AND id = ?1", [state_id(&key())], |r| r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&mirrored).unwrap()["f"]["updatedAt"]["v"], json!(ahead), "the mirror keeps the phone's value");

    // Studio listens on after that: its place is newer and reaches the file.
    let later = now + 120_000;
    abdb::save_state(&a.c, &id(1), 60_000, 1.0, None, Some(later), later).unwrap();
    assert_eq!(ab::publish(&a.c, &id(1)).unwrap(), 1);
    sync(&mut a, &f, T0 + 5000);
    let s = file_state(&f);
    assert_eq!(s["audiobookState"][&state_id(&key())].f["updatedAt"].v, json!(later));
}
