//! Positions between cuts and devices (AB4): the phone's records modelled after the app's rules
//! (`fingerprint.ts` keys, `sync/mapping.ts` fields), the catalogue's real chapter tables, and the
//! deliveries Studio holds (an MP3 set with encoder padding, part files).

use rusqlite::{params, Connection};
use serde_json::json;

use super::*;
use crate::audiobooks::catalog::Catalog;
use crate::audiobooks::recognize::{catalog_delivery_key, total_seconds};
use crate::audiobooks::Chapter;
use crate::user::audiobooks::{self as db, NewBook, NewPart};
use crate::user::open_memory;

/// *Über die Kirche* (German): announcement, 60 chapters, credits.
pub(crate) const KIRCHE: &str = "ueber-die-kirche:de";
/// *Über die heilige Dreieinigkeit* (German), sold as one M4B and as seven parts.
pub(crate) const TRINITY: &str = "schlichting-gegen-meisner:de";
/// Encoder padding of an MP3 file.
pub(crate) const PAD_MS: u64 = 52;
pub(crate) const T: i64 = 1_796_774_400_000;

pub(crate) fn chapters_of(edition: &str) -> Vec<u64> {
    Catalog::get().edition(edition).unwrap().edition.chapter_ms.clone()
}

pub(crate) fn id(n: u8) -> String {
    format!("{n:0>32}")
}

fn book(id: &str, edition: &str, delivery: &str, parts: Vec<NewPart>) -> NewBook {
    let e = Catalog::get().edition(edition).unwrap();
    let total: u64 = parts.iter().map(|p| p.duration_ms).sum();
    NewBook {
        id: id.into(),
        book_key: format!("catalog:{edition}"),
        delivery_key: catalog_delivery_key(edition, e.edition, total),
        match_key: None,
        catalog_id: Some(edition.into()),
        work_slug: e.work.work_slug.clone(),
        lang: Some(e.edition.lang.clone()),
        title: e.edition.title.clone(),
        author: Some(e.edition.album_artist.clone()),
        delivery: delivery.into(),
        chapter_source: if parts.iter().any(|p| !p.chapters.is_empty()) { "mp4" } else { "none" }.into(),
        cover: None,
        parts,
    }
}

fn part(i: usize, duration_ms: u64, chapters: Vec<Chapter>) -> NewPart {
    NewPart {
        file_fp: format!("v1:{i}:{duration_ms}"),
        duration_ms,
        size_bytes: 1000,
        file_name: format!("{:02} Kapitel.mp3", i + 1),
        location: format!("{:03}.mp3", i + 1),
        stored: true,
        container: "mp3".into(),
        codec: "mp3".into(),
        chapters,
    }
}

/// The MP3 ZIP delivery: one file per catalogue chapter, each with encoder padding, no marks.
pub(crate) fn mp3_set(id: &str, edition: &str) -> NewBook {
    let parts = chapters_of(edition).iter().enumerate().map(|(i, &d)| part(i, d + PAD_MS, Vec::new())).collect();
    book(id, edition, "parts", parts)
}

/// The complete M4B: one file with the catalogue's chapter marks.
pub(crate) fn complete(id: &str, edition: &str) -> NewBook {
    let d = chapters_of(edition);
    let spans = canon::spans_from_durations(&d);
    let marks = spans.iter().enumerate().map(|(i, s)| Chapter { start_ms: s.start_ms, end_ms: s.end_ms, title: format!("Kapitel {i}") }).collect();
    book(id, edition, "complete", vec![part(0, spans.last().unwrap().end_ms, marks)])
}

/// The chapter durations of the seven part files: each part starts with a short announcement of its
/// own, the chapters run 80 ms longer (another encode), the book's announcement and credits are not
/// in them.
pub(crate) fn part_tables(edition: &str) -> Vec<Vec<u64>> {
    let all = chapters_of(edition);
    let inner = &all[1..all.len() - 1];
    let per = inner.len().div_ceil(7);
    inner.chunks(per).map(|c| std::iter::once(4_200).chain(c.iter().map(|d| d + 80)).collect()).collect()
}

/// The seven part M4Bs with chapter marks.
pub(crate) fn parts(id: &str, edition: &str) -> NewBook {
    let files = part_tables(edition)
        .into_iter()
        .enumerate()
        .map(|(i, table)| {
            let spans = canon::spans_from_durations(&table);
            let marks = spans.iter().map(|s| Chapter { start_ms: s.start_ms, end_ms: s.end_ms, title: String::new() }).collect();
            part(i, spans.last().unwrap().end_ms, marks)
        })
        .collect();
    book(id, edition, "parts", files)
}

pub(crate) fn add(c: &mut Connection, b: &NewBook) {
    let tx = c.transaction().unwrap();
    db::insert_book(&tx, b).unwrap();
    tx.commit().unwrap();
}

/// Studio plays book `id` and saves at `at` (the player's save, then its publish).
pub(crate) fn play(c: &Connection, id: &str, position_ms: u64, rate: f64, at: i64) {
    db::save_state(c, id, position_ms, rate, Some(at), Some(at), at).unwrap();
    publish(c, id).unwrap();
}

/// A record as the phone writes it (`sync/mapping.ts`: the fields of its `audiobook` and
/// `audiobook_state` rows).
pub(crate) fn phone_record(key: &str, edition: &str, position_ms: u64, rate_pct: u32, at: i64) -> Record {
    let e = Catalog::get().edition(edition).unwrap();
    Record {
        book_key: key.into(),
        catalog_id: Some(edition.into()),
        title: e.edition.title.clone(),
        author: Some(e.edition.album_artist.clone()),
        lang: Some(e.edition.lang.clone()),
        work_slug: e.work.work_slug.clone(),
        total_ms: 0,
        position_ms,
        rate_pct,
        finished_at: None,
        updated_at: at,
    }
}

fn start_of(durations: &[u64], chapter: usize) -> u64 {
    durations[..chapter].iter().sum()
}

fn held(c: &Connection, b: &str) -> Vec<u64> {
    durations(&held_spans(c, &db::get(c, b).unwrap()).unwrap())
}

#[test]
fn keys_name_editions_and_cuts() {
    assert_eq!(edition_of("catalog:ueber-die-kirche:de"), Some("ueber-die-kirche:de"));
    assert_eq!(edition_of("catalog:ueber-die-kirche:de@20651"), Some("ueber-die-kirche:de"));
    assert_eq!(edition_of("catalog:w:de@x1"), Some("w:de@x1"), "only digits after @ name a cut");
    assert_eq!(edition_of("sha256:ab"), None);
    assert!(same_book("catalog:w:de", "catalog:w:de@12"));
    assert!(!same_book("catalog:w:de", "catalog:w:en"));
    assert!(same_book("sha256:ab", "sha256:ab"));
}

#[test]
fn a_cut_without_announcement_and_credits_is_found_in_the_catalogue() {
    let all = chapters_of(KIRCHE);
    let inner: Vec<u64> = all[1..all.len() - 1].to_vec();
    let s = total_seconds(inner.iter().sum());
    assert_eq!(trimmed(&all, s), Some(inner));
    // without the credits only
    let head: Vec<u64> = all[..all.len() - 1].to_vec();
    assert_eq!(trimmed(&all, total_seconds(head.iter().sum())), Some(head));
    // no trim of up to two chapters per end has 75 s less (the parts of a book are another cut)
    assert_eq!(trimmed(&all, total_seconds(all.iter().sum::<u64>()) - 75), None);
    assert_eq!(trimmed(&[], 10), None);
}

#[test]
fn staying_here_declines_the_offer_until_a_newer_place_arrives() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let cat = chapters_of(KIRCHE);
    let key = format!("catalog:{KIRCHE}");
    put(&c, &phone_record(&key, KIRCHE, start_of(&cat, 3) + 5_000, 100, T + 60_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    let o = offer_for(&c, &book).unwrap().expect("an offer");

    // "Stay here": nothing is written for the other devices, the offer is gone, and opening the
    // book keeps this device's place.
    decline(&c, &id(1), o.updated_at).unwrap();
    assert!(offer_for(&c, &book).unwrap().is_none(), "declined");
    assert!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().is_none(), "the book opens at its own place");
    assert_eq!(get(&c, &key).unwrap().unwrap().updated_at, T + 60_000, "the phone's record is untouched");
    // an older stamp does not undo the decline
    decline(&c, &id(1), T).unwrap();
    assert!(offer_for(&c, &book).unwrap().is_none());

    // The phone listens on: the newer place is offered again.
    put(&c, &phone_record(&key, KIRCHE, start_of(&cat, 4) + 1_000, 100, T + 90_000)).unwrap();
    let again = offer_for(&c, &book).unwrap().expect("a newer offer");
    assert_eq!((again.chapter_index, again.updated_at), (4, T + 90_000));

    // Deleting the book forgets the decline.
    c.execute("DELETE FROM audiobook WHERE id = ?1", params![id(1)]).unwrap();
    let left: i64 = c.query_row("SELECT COUNT(*) FROM audiobook_offer_seen", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}

#[test]
fn a_book_imported_again_opens_at_its_own_place_without_an_offer() {
    let mut c = open_memory().unwrap();
    let b = mp3_set(&id(1), KIRCHE);
    add(&mut c, &b);
    let mp3 = held(&c, &id(1));
    play(&c, &id(1), start_of(&mp3, 5) + 9_000, 1.25, T + 60_000);
    c.execute("DELETE FROM audiobook WHERE id = ?1", params![id(1)]).unwrap();
    add(&mut c, &b);
    let book = db::get(&c, &id(1)).unwrap();
    let n = newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().expect("its own place");
    assert_eq!((n.position_ms, n.rate), (start_of(&mp3, 5) + 9_000, 1.25), "the book opens where it was");
    assert!(offer_for(&c, &book).unwrap().is_none(), "this device's own place is no offer from another device");

    // Another device's place over it is offered again.
    let cat = chapters_of(KIRCHE);
    put(&c, &phone_record(&format!("catalog:{KIRCHE}"), KIRCHE, start_of(&cat, 7), 100, T + 90_000)).unwrap();
    assert_eq!(offer_for(&c, &book).unwrap().expect("the phone's place").chapter_index, 7);
}

/// Audit C3: the clock ran a day ahead while the book played, then it was corrected. The place saved
/// last wins, here and in the record; the earlier one is no place of another device.
#[test]
fn an_own_record_dated_by_a_clock_that_ran_ahead_never_brings_its_old_place_back() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let (mp3, cat) = (held(&c, &id(1)), chapters_of(KIRCHE));
    let key = format!("catalog:{KIRCHE}");
    let ahead = T + 86_400_000;
    play(&c, &id(1), start_of(&mp3, 5) + 9_000, 1.0, ahead);

    // The clock is right again; the save is not published yet (a crash in between, a slow lane).
    db::save_state(&c, &id(1), start_of(&mp3, 8) + 4_000, 1.0, Some(T), Some(T), T).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    assert_eq!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap(), None, "the own record is no newer place");
    assert!(offer_for(&c, &book).unwrap().is_none());

    // The publish replaces it, whatever its time, and only once.
    assert_eq!(publish(&c, &id(1)).unwrap(), 1);
    let r = get(&c, &key).unwrap().unwrap();
    assert_eq!((r.position_ms, r.updated_at), (start_of(&cat, 8) + 4_000, T));
    assert_eq!(publish(&c, &id(1)).unwrap(), 0);
    assert_eq!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap(), None);

    // A place of the phone after that is followed and never replaced by an older one from here.
    put(&c, &phone_record(&key, KIRCHE, start_of(&cat, 20), 100, T + 60_000)).unwrap();
    assert_eq!(publish(&c, &id(1)).unwrap(), 0);
    assert_eq!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().unwrap().position_ms, start_of(&mp3, 20));
}

/// The same record come back from the sync file or a backup (`from_here` 0): the stamp in the mirror
/// still says that this device wrote it.
#[test]
fn an_own_record_that_came_back_is_no_newer_place() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let (mp3, key) = (held(&c, &id(1)), format!("catalog:{KIRCHE}"));
    play(&c, &id(1), start_of(&mp3, 5), 1.0, T + 86_400_000);
    db::save_state(&c, &id(1), start_of(&mp3, 8), 1.0, Some(T), Some(T), T).unwrap();
    let own = get(&c, &key).unwrap().unwrap();
    c.execute("UPDATE audiobook_sync SET from_here = 0", []).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    let place = || newer(&c, &book, local_time(&c, &book).unwrap()).unwrap();
    assert!(place().is_some(), "without a stamp it counts as another device's");

    let stamp = "1796774400000.0000.dddddddddddddddd";
    let rec = json!({"f": {"positionMs": {"v": own.position_ms, "h": stamp}}});
    let mirror_id = crate::sync::ids::derived_id("audiobookState", &[serde_json::Value::from(key.as_str())]).unwrap();
    c.execute("INSERT INTO sync_record (entity, id, rec) VALUES ('audiobookState', ?1, ?2)", params![mirror_id, rec.to_string()]).unwrap();
    let device = |d: &str| {
        c.execute("INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('state', ?1)", [json!({ "deviceId": d }).to_string()]).unwrap();
    };
    device("eeeeeeeeeeeeeeee");
    assert!(place().is_some(), "written by another device");
    device("dddddddddddddddd");
    assert_eq!(place(), None, "written by this one");
}

/// Audit C3: the phone's place is found behind an own record with a later time.
#[test]
fn an_own_record_dated_ahead_does_not_hide_the_phones_place() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let (mp3, cat) = (held(&c, &id(1)), chapters_of(KIRCHE));
    let inner = &cat[1..cat.len() - 1];
    play(&c, &id(1), start_of(&mp3, 5), 1.0, T + 86_400_000);
    db::save_state(&c, &id(1), start_of(&mp3, 8), 1.0, Some(T), Some(T), T).unwrap();
    let cut = format!("catalog:{KIRCHE}@{}", total_seconds(inner.iter().sum()));
    put(&c, &phone_record(&cut, KIRCHE, start_of(inner, 11), 100, T + 60_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    let n = newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().expect("the phone's place");
    assert_eq!((n.key, n.position_ms), (cut, start_of(&mp3, 12)));
    assert_eq!(offer_for(&c, &book).unwrap().expect("an offer").chapter_index, 12);
}

#[test]
fn the_phones_complete_m4b_and_the_mp3_set_meet_at_the_same_sentence() {
    let mut c = open_memory().unwrap();
    let b = mp3_set(&id(1), KIRCHE);
    assert!(b.delivery_key.contains('@'), "the padded MP3 set is another cut: {}", b.delivery_key);
    add(&mut c, &b);
    let cat = chapters_of(KIRCHE);
    let mp3 = held(&c, &id(1));

    // The phone listened to chapter 12 (index 11), 3:10.
    let at = start_of(&cat, 11) + 190_000;
    put(&c, &phone_record(&format!("catalog:{KIRCHE}"), KIRCHE, at, 150, T + 60_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    let n = newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().expect("a newer place");
    assert_eq!(n.position_ms, start_of(&mp3, 11) + 190_000, "chapter 12, 3:10 of the MP3 set");
    assert_eq!(n.rate, 1.5);
    let o = offer_for(&c, &book).unwrap().expect("an offer");
    assert_eq!((o.chapter_index, o.chapter_offset_ms, o.position_ms), (11, 190_000, n.position_ms));
    assert_eq!(o.device, None, "no device registry without a sync");

    // Studio goes on from there and stops at chapter 13, 0:42: the record moves on the M4B's timeline.
    play(&c, &id(1), start_of(&mp3, 12) + 42_000, 1.5, T + 120_000);
    let r = get(&c, &format!("catalog:{KIRCHE}")).unwrap().unwrap();
    assert_eq!((r.position_ms, r.rate_pct, r.updated_at), (start_of(&cat, 12) + 42_000, 150, T + 120_000));
    assert!(offer_for(&c, &db::get(&c, &id(1)).unwrap()).unwrap().is_none(), "its own place is no offer");
    assert_eq!(get(&c, &b.delivery_key).unwrap(), None, "the record of reference is the catalogue cut's");
}

#[test]
fn a_phone_cut_without_announcement_and_credits_is_followed_and_written_back() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let cat = chapters_of(KIRCHE);
    let inner = &cat[1..cat.len() - 1];
    let key = format!("catalog:{KIRCHE}@{}", total_seconds(inner.iter().sum()));
    let mp3 = held(&c, &id(1));

    // Studio listened first; the phone's test cut is newer: chapter 12 of that cut (the catalogue's 13th).
    play(&c, &id(1), start_of(&mp3, 3), 1.0, T + 1_000);
    put(&c, &phone_record(&key, KIRCHE, start_of(inner, 11) + 10_000, 100, T + 50_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    let n = newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().unwrap();
    assert_eq!((n.key.as_str(), n.position_ms), (key.as_str(), start_of(&mp3, 12) + 10_000));

    // Studio's next save goes to both records, each on its own cut's timeline.
    play(&c, &id(1), start_of(&mp3, 20) + 5_000, 1.0, T + 90_000);
    assert_eq!(get(&c, &key).unwrap().unwrap().position_ms, start_of(inner, 19) + 5_000);
    assert_eq!(get(&c, &format!("catalog:{KIRCHE}")).unwrap().unwrap().position_ms, start_of(&cat, 20) + 5_000);

    // In the announcement of the MP3 set: the start of the cut without it.
    play(&c, &id(1), 3_000, 1.0, T + 95_000);
    assert_eq!(get(&c, &key).unwrap().unwrap().position_ms, 0);
}

#[test]
fn parts_and_mp3_set_convert_through_the_remembered_cut() {
    let mut c = open_memory().unwrap();
    let p = parts(&id(1), TRINITY);
    let parts_key = p.delivery_key.clone();
    assert!(parts_key.contains('@'), "seven parts are another cut: {parts_key}");
    add(&mut c, &p);
    remember_cut(&c, &id(1)).unwrap();
    // The parts are replaced here by the MP3 set; the parts' chapter table stays known.
    let m = mp3_set(&id(1), TRINITY);
    let tx = c.transaction().unwrap();
    db::replace_delivery(&tx, &m, 0, &|x| x).unwrap();
    tx.commit().unwrap();
    let mp3 = held(&c, &id(1));
    let table: Vec<u64> = part_tables(TRINITY).concat();

    // The phone (parts) is at the catalogue's chapter 100 (index 99), 1:05: in the parts that is
    // index 99 - 1 (no announcement) + 1 + 14 (one part announcement per part before it).
    let per = (chapters_of(TRINITY).len() - 2).div_ceil(7);
    let in_parts = 98 + 1 + 98 / per;
    put(&c, &phone_record(&parts_key, TRINITY, start_of(&table, in_parts) + 65_000, 100, T + 70_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    let n = newer(&c, &book, 0).unwrap().unwrap();
    assert_eq!(n.position_ms, start_of(&mp3, 99) + 65_000, "the same chapter and offset");

    // And back: Studio at the catalogue's chapter 150, 0:12 writes the parts' record on its timeline.
    play(&c, &id(1), start_of(&mp3, 149) + 12_000, 1.0, T + 80_000);
    let back = 148 + 1 + 148 / per;
    assert_eq!(get(&c, &parts_key).unwrap().unwrap().position_ms, start_of(&table, back) + 12_000);

    // Without the remembered table the parts' record is neither followed nor written.
    c.execute("DELETE FROM audiobook_cut", []).unwrap();
    put(&c, &phone_record(&parts_key, TRINITY, 5_000, 100, T + 99_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    assert!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().is_none());
    play(&c, &id(1), 1_000, 1.0, T + 100_000);
    assert_eq!(get(&c, &parts_key).unwrap().unwrap().position_ms, 5_000, "untouched");
}

#[test]
fn the_speed_of_a_record_stays_while_it_is_what_plays_here() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let key = format!("catalog:{KIRCHE}");
    // Studio at 2.5x: the record keeps 250.
    play(&c, &id(1), 60_000, 2.5, T + 1_000);
    assert_eq!(get(&c, &key).unwrap().unwrap().rate_pct, 250);
    // A device wrote 400: Studio plays its nearest (3.0) and keeps 400 when it saves.
    let mut r = get(&c, &key).unwrap().unwrap();
    r.rate_pct = 400;
    r.updated_at = T + 2_000;
    put(&c, &r).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    assert_eq!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().unwrap().rate, 3.0);
    play(&c, &id(1), 70_000, 3.0, T + 3_000);
    assert_eq!(get(&c, &key).unwrap().unwrap().rate_pct, 400, "a limit is never written back");
    // The user picks 2.0 here: that is a change of the speed.
    play(&c, &id(1), 80_000, 2.0, T + 4_000);
    assert_eq!(get(&c, &key).unwrap().unwrap().rate_pct, 200);
    assert_eq!(rate_of(25), 0.5);
}

#[test]
fn a_book_outside_the_catalogue_keeps_its_own_key_and_timeline() {
    let mut c = open_memory().unwrap();
    let mut b = mp3_set(&id(1), KIRCHE);
    b.book_key = "sha256:".to_string() + &"a".repeat(64);
    b.delivery_key = b.book_key.clone();
    b.catalog_id = None;
    add(&mut c, &b);
    play(&c, &id(1), 123_456, 1.0, T + 1_000);
    assert_eq!(get(&c, &b.book_key).unwrap().unwrap().position_ms, 123_456);
    assert_eq!(all(&c).unwrap().len(), 1);
    put(&c, &Record { position_ms: 200_000, updated_at: T + 5_000, ..get(&c, &b.book_key).unwrap().unwrap() }).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    assert_eq!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().unwrap().position_ms, 200_000);
}

#[test]
fn other_editions_and_older_records_are_not_followed() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    play(&c, &id(1), 100_000, 1.0, T + 10_000);
    put(&c, &phone_record("catalog:ueber-die-kirche:en", "ueber-die-kirche:en", 5_000, 100, T + 20_000)).unwrap();
    put(&c, &phone_record(&format!("catalog:{KIRCHE}"), KIRCHE, 5_000, 100, T + 9_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    assert!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().is_none());
    assert!(offers(&c).unwrap().is_empty());
}

#[test]
fn a_book_never_played_here_publishes_nothing_and_follows_any_record() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    assert_eq!(publish(&c, &id(1)).unwrap(), 0);
    assert!(all(&c).unwrap().is_empty());
    put(&c, &phone_record(&format!("catalog:{KIRCHE}"), KIRCHE, 0, 100, 1)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    assert!(newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().is_some());
    assert!(offer_for(&c, &book).unwrap().is_none(), "the same place (the start) is no offer");
    assert_eq!(publish(&c, "missing").unwrap(), 0);
}

#[test]
fn the_end_of_a_book_reaches_its_record() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    play(&c, &id(1), 100_000, 1.0, T + 10_000);
    c.execute("UPDATE audiobook SET finished_at = ?1", [T + 10_000]).unwrap();
    assert_eq!(publish(&c, &id(1)).unwrap(), 1, "same time, the end is new");
    assert_eq!(get(&c, &format!("catalog:{KIRCHE}")).unwrap().unwrap().finished_at, Some(T + 10_000));
    assert_eq!(publish(&c, &id(1)).unwrap(), 0);
}

#[test]
fn records_are_bounded_and_need_a_title() {
    let c = open_memory().unwrap();
    let mut r = phone_record(&format!("catalog:{KIRCHE}"), KIRCHE, 0, 100, 1);
    r.title = " ".into();
    assert!(put(&c, &r).is_err());
    let r = phone_record(&"x".repeat(301), KIRCHE, 0, 100, 1);
    assert!(put(&c, &r).is_err());
    let r = phone_record("k", KIRCHE, 0, 999, 1);
    put(&c, &r).unwrap();
    assert_eq!(get(&c, "k").unwrap().unwrap().rate_pct, 400);
    remove(&c, "k").unwrap();
    assert_eq!(get(&c, "k").unwrap(), None);
}

#[test]
fn places_of_this_device_are_written_once_without_a_capture() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    db::save_state(&c, &id(1), 50_000, 1.0, None, Some(T), T).unwrap();
    crate::sync::db::set_enabled(&c, true).unwrap();
    assert_eq!(publish_missing(&c).unwrap(), 1);
    assert_eq!(get(&c, &format!("catalog:{KIRCHE}")).unwrap().unwrap().updated_at, T);
    let captured: i64 = c.query_row("SELECT count(*) FROM sync_capture", [], |r| r.get(0)).unwrap();
    assert_eq!(captured, 0);
    assert_eq!(publish_missing(&c).unwrap(), 0, "nothing lags any more");
    // a played book's save is captured as usual
    play(&c, &id(1), 60_000, 1.0, T + 1_000);
    let captured: i64 = c.query_row("SELECT count(*) FROM sync_capture WHERE tbl = 'audiobook_sync'", [], |r| r.get(0)).unwrap();
    assert!(captured > 0);
}

#[test]
fn bookmarks_of_the_mirror_come_back_with_their_book() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let cat = chapters_of(KIRCHE);
    let mp3 = held(&c, &id(1));
    let rec = |bid: &str, key: &str, pos: u64| {
        json!({"id": bid, "del": {"v": false, "h": "1796774400000.0000.dddddddddddddddd"}, "f": {
            "bookKey": {"v": key, "h": "1796774400000.0000.dddddddddddddddd"},
            "positionMs": {"v": pos, "h": "1796774400000.0000.dddddddddddddddd"},
            "note": {"v": "Wichtig", "h": "1796774400000.0000.dddddddddddddddd"},
            "createdAt": {"v": T, "h": "1796774400000.0000.dddddddddddddddd"}}})
    };
    let ins = |bid: &str, v: serde_json::Value| {
        c.execute("INSERT INTO sync_record (entity, id, rec) VALUES ('audiobookBookmark', ?1, ?2)", params![bid, v.to_string()]).unwrap();
    };
    ins(&id(7), rec(&id(7), &format!("catalog:{KIRCHE}"), start_of(&cat, 5) + 1_000));
    ins(&id(8), rec(&id(8), "catalog:ueber-die-kirche:en", 1_000));
    assert_eq!(reattach(&c, &id(1)).unwrap(), 1);
    let marks = db::bookmarks(&c, &id(1)).unwrap();
    assert_eq!(marks.len(), 1);
    assert_eq!((marks[0].id.as_str(), marks[0].position_ms, marks[0].note.as_deref()), (id(7).as_str(), start_of(&mp3, 5) + 1_000, Some("Wichtig")));
    assert_eq!(reattach(&c, &id(1)).unwrap(), 0, "once");
    // the bookmark reads back on the catalogue cut, under the record of reference
    assert_eq!(to_reference(&c, &db::get(&c, &id(1)).unwrap(), marks[0].position_ms).unwrap(), (format!("catalog:{KIRCHE}"), start_of(&cat, 5) + 1_000));
}

#[test]
fn a_delivery_with_the_catalogue_key_still_counts_on_the_catalogue_cut() {
    let mut c = open_memory().unwrap();
    let b = complete(&id(1), KIRCHE);
    assert_eq!(b.delivery_key, format!("catalog:{KIRCHE}"));
    add(&mut c, &b);
    let book = db::get(&c, &id(1)).unwrap();
    assert_eq!(reference_key(&c, &book).unwrap(), b.delivery_key);
    let cat = canon::spans_from_durations(&chapters_of(KIRCHE));
    assert_eq!(timeline(&c, &book, &b.delivery_key).unwrap().unwrap(), cat);
    assert_eq!(timeline(&c, &book, "catalog:ueber-die-kirche:en").unwrap(), None);
    assert_eq!(timeline(&c, &book, "sha256:00").unwrap(), None);
}

#[test]
fn a_record_speed_off_studios_step_stays_while_its_nearest_plays() {
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let key = format!("catalog:{KIRCHE}");
    // The phone plays 1.12: Studio plays its nearest step (1.10) and keeps 112 when it saves.
    put(&c, &phone_record(&key, KIRCHE, 60_000, 112, T + 1_000)).unwrap();
    let book = db::get(&c, &id(1)).unwrap();
    let n = newer(&c, &book, local_time(&c, &book).unwrap()).unwrap().unwrap();
    assert_eq!(n.rate, 1.1);
    play(&c, &id(1), 70_000, n.rate, T + 2_000);
    assert_eq!(get(&c, &key).unwrap().unwrap().rate_pct, 112, "a limit is never written back (§7.2 rule 5)");
}

#[test]
fn a_cut_key_with_too_many_seconds_names_no_cut() {
    assert_eq!(trimmed(&chapters_of(KIRCHE), 100_000_000_000_000_000), None, "no overflow");
    assert_eq!(trimmed(&chapters_of(KIRCHE), u64::MAX), None);
    let mut c = open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let book = db::get(&c, &id(1)).unwrap();
    // 17 digits parse and overflow in ms; 21 digits do not parse: neither is the catalogue cut
    for s in ["99999999999999999", "999999999999999999999"] {
        assert_eq!(timeline(&c, &book, &format!("catalog:{KIRCHE}@{s}")).unwrap(), None, "@{s}");
    }
}

#[test]
fn records_of_an_edition_with_non_ascii_letters_are_found() {
    let mut c = open_memory().unwrap();
    let mut b = mp3_set(&id(1), KIRCHE);
    b.book_key = "catalog:über-die-kirche:de".into();
    b.delivery_key = "catalog:über-die-kirche:de@20651".into();
    add(&mut c, &b);
    put(&c, &phone_record("catalog:über-die-kirche:de@123", KIRCHE, 5_000, 100, T)).unwrap();
    put(&c, &phone_record("catalog:über-die-kirche:en@123", KIRCHE, 5_000, 100, T)).unwrap();
    let keys: Vec<String> = records_of(&c, &db::get(&c, &id(1)).unwrap()).unwrap().into_iter().map(|r| r.book_key).collect();
    assert_eq!(keys, vec!["catalog:über-die-kirche:de@123".to_string()]);
}

#[test]
fn a_received_time_is_at_most_a_minute_past_the_wall_clock() {
    let now = crate::user::now_ms();
    assert_eq!(received_time(T), T);
    let far = received_time(now + 365 * 86_400_000);
    assert!(far >= now + CLOCK_SKEW_MS && far <= crate::user::now_ms() + CLOCK_SKEW_MS, "{far}");
    assert!(received_time(i64::MAX) < i64::MAX, "no overflow");
}
