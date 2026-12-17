//! Feature 21 (sync completion): what a cycle sent and received per entity, resuming after an
//! interrupted cycle without duplicates, a moved sync file (§9.6), and bounds against hostile
//! data in the counts. Two Studios through a real folder, as in `tests_db`.

use std::cell::RefCell;
use std::collections::BTreeMap;

use serde_json::Value;

use super::anchor::tests::Fake;
use super::catalogue::global;
use super::db;
use super::engine::{changed_by_entity, count_bucket};
use super::file::{decode_file, read_header, KeySource};
use super::locate::find_moved;
use super::merge::State;
use super::record::{Del, FieldState, Record};
use super::service;
use super::store::{FsFile, SyncFile};
use super::tests_db::{count, create, dev, join, opts, sync, Folder, BIBLE, T0};

fn add_bookmark(c: &rusqlite::Connection, verse: i64, label: &str) {
    c.execute(
        &format!("INSERT INTO bookmark ({BIBLE}, label, created_at) VALUES ('bible', 'LUT1912', ?1, ?1, NULL, NULL, ?2, {T0})"),
        rusqlite::params![verse, label],
    )
    .unwrap();
}

fn file_count(f: &FsFile, entity: &str) -> usize {
    let dec = decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap();
    dec.state.get(entity).map_or(0, |m| m.values().filter(|r| !r.del.v).count())
}

#[test]
fn a_cycle_reports_what_it_sent_and_received_per_entity() {
    let dir = Folder::new("counts");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    sync(&mut a, &f, T0 + 3000);
    a.e.sent.clear();
    // A: two bookmarks and a note
    add_bookmark(&a.c, 43003016, "eins");
    add_bookmark(&a.c, 43003017, "zwei");
    a.c.execute(&format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'LUT1912', 43003018, 43003018, NULL, NULL, 'Text', {T0}, {T0})"), []).unwrap();
    let r = sync(&mut a, &f, T0 + 4000);
    assert!(r.wrote && r.confirmed);
    assert_eq!(a.e.sent.get("bookmark"), Some(&2), "{:?}", a.e.sent);
    assert_eq!(a.e.sent.get("note"), Some(&1));
    assert!(a.e.unsent.is_empty(), "a confirmed write empties what waits");
    // B: receives them
    let r = sync(&mut b, &f, T0 + 5000);
    assert_eq!(r.received.get("bookmark"), Some(&2), "{:?}", r.received);
    assert_eq!(r.received.get("note"), Some(&1));
    assert!(!r.received.contains_key("highlight"));
    // nothing new: nothing received, nothing written
    let r = sync(&mut b, &f, T0 + 6000);
    assert!(r.received.is_empty(), "{:?}", r.received);
    assert!(!r.wrote);
}

#[test]
fn folded_changes_wait_as_unsent_until_a_write_is_confirmed() {
    let dir = Folder::new("unsent");
    let f = dir.file();
    let mut a = dev("a", None);
    create(&mut a, &f, T0 + 1000);
    add_bookmark(&a.c, 43003016, "eins");
    // the folder is gone: the change is folded at most, never counted as sent
    let gone = FsFile::new(dir.0.join("missing").join("Socinus Sync.sscloud"));
    let r = sync(&mut a, &gone, T0 + 2000);
    assert_eq!(r.error, Some("E_MISSING"));
    assert!(a.e.sent.is_empty() || !a.e.sent.contains_key("bookmark"));
    let r = sync(&mut a, &f, T0 + 3000);
    assert!(r.confirmed);
    assert_eq!(a.e.sent.get("bookmark"), Some(&1));
}

/// A cycle cut off after its merge was committed but before its write (the app quit at the safe
/// point, or was killed): after a restart the next cycle writes, and the file and the other device
/// hold every record once.
#[test]
fn a_cycle_cut_off_before_its_write_resumes_without_duplicates() {
    let dir = Folder::new("resume-before");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    for i in 0..5 {
        add_bookmark(&a.c, 43003001 + i, &format!("b{i}"));
    }
    // the cycle up to its write decision, then nothing: the job is dropped
    {
        let inputs = service::read_inputs(&f, None, T0 + 3000).unwrap();
        a.e.predecode(&inputs);
        let (_, job) = service::apply_in(&RefCell::new(&mut a.c), &mut a.e, &Fake, &inputs, T0 + 3000, &opts()).unwrap();
        assert!(job.is_some(), "a write was due");
    }
    assert_eq!(file_count(&f, "bookmark"), 0, "nothing reached the file");
    // restart: a fresh engine from user.db
    let mut again = dev("a", None);
    again.c = std::mem::replace(&mut a.c, rusqlite::Connection::open_in_memory().unwrap());
    assert!(db::load_engine(&again.c, &mut again.e).unwrap());
    let r = sync(&mut again, &f, T0 + 4000);
    assert!(r.wrote && r.confirmed, "{r:?}");
    assert_eq!(file_count(&f, "bookmark"), 5);
    assert_eq!(count(&again.c, "SELECT count(*) FROM sync_dirty"), 0);
    sync(&mut b, &f, T0 + 5000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM bookmark"), 5, "every bookmark once");
    // a second resume changes nothing
    assert!(!sync(&mut again, &f, T0 + 6000).wrote);
    assert!(!sync(&mut b, &f, T0 + 7000).wrote);
    assert_eq!(count(&b.c, "SELECT count(*) FROM bookmark"), 5);
}

/// A cycle cut off between its write and the read-back (the journal flag is set): the next start
/// treats the write as unconfirmed, reads first and converges without duplicating anything.
#[test]
fn a_write_without_its_confirmation_resumes_without_duplicates() {
    let dir = Folder::new("resume-after");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    for i in 0..3 {
        add_bookmark(&a.c, 43003001 + i, &format!("b{i}"));
    }
    {
        let inputs = service::read_inputs(&f, None, T0 + 3000).unwrap();
        a.e.predecode(&inputs);
        let (_, job) = service::apply_in(&RefCell::new(&mut a.c), &mut a.e, &Fake, &inputs, T0 + 3000, &opts()).unwrap();
        let job = job.expect("a write was due");
        service::write_file(&f, &job).unwrap();
        // killed here: no confirmation
    }
    assert_eq!(file_count(&f, "bookmark"), 3, "the bytes reached the file");
    let mut again = dev("a", None);
    again.c = std::mem::replace(&mut a.c, rusqlite::Connection::open_in_memory().unwrap());
    db::load_engine(&again.c, &mut again.e).unwrap();
    // B writes meanwhile (its own change)
    add_bookmark(&b.c, 43003010, "von B");
    sync(&mut b, &f, T0 + 4000);
    let r = sync(&mut again, &f, T0 + 5000);
    assert!(r.error.is_none(), "{r:?}");
    sync(&mut b, &f, T0 + 6000);
    sync(&mut again, &f, T0 + 7000);
    assert_eq!(count(&again.c, "SELECT count(*) FROM bookmark"), 4);
    assert_eq!(count(&b.c, "SELECT count(*) FROM bookmark"), 4, "nothing doubled");
    assert_eq!(file_count(&f, "bookmark"), 4);
    assert_eq!(count(&again.c, "SELECT count(*) FROM sync_dirty"), 0);
    assert!(!sync(&mut again, &f, T0 + 8000).wrote, "quiescent");
}

/// §9.6: the sync file renamed in its folder is found by its set and followed; the other device
/// that still has the old name keeps reporting it missing until it follows too.
#[test]
fn a_renamed_sync_file_is_found_in_its_folder() {
    let dir = Folder::new("moved");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let moved = dir.0.join("Meine Daten.sscloud");
    std::fs::rename(dir.0.join("Socinus Sync.sscloud"), &moved).unwrap();
    assert_eq!(sync(&mut a, &f, T0 + 3000).error, Some("E_MISSING"));
    let sid = a.e.sync_id.clone().unwrap();
    let enc = a.e.enc_expected.clone().unwrap();
    let found = find_moved(&dir.0.join("Socinus Sync.sscloud"), &sid, &[], enc.as_ref()).expect("found");
    assert_eq!(found.path, moved);
    // following it is an ordinary cycle on the new path: nothing is lost or doubled
    add_bookmark(&a.c, 43003016, "nach dem Umbenennen");
    let nf = FsFile::new(&found.path);
    assert!(sync(&mut a, &nf, T0 + 4000).confirmed);
    sync(&mut b, &FsFile::new(&found.path), T0 + 5000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM bookmark"), 1);
    // a file of another set in the folder is never taken
    let mut c = dev("c", None);
    let other = dir.0.join("Fremd").join("Socinus Sync.sscloud");
    std::fs::create_dir_all(other.parent().unwrap()).unwrap();
    service::link(&mut c.c, &mut c.e, &Fake, &FsFile::new(&other), "77777777777777777777777777777777", None, T0 + 6000).unwrap();
    let foreign = std::fs::read(&other).unwrap();
    assert_eq!(read_header(&foreign).unwrap().sync_id, "77777777777777777777777777777777");
    std::fs::write(dir.0.join("Anderes.sscloud"), &foreign).unwrap();
    std::fs::remove_file(&found.path).unwrap();
    assert_eq!(find_moved(&dir.0.join("Socinus Sync.sscloud"), &sid, &[], enc.as_ref()), None);
}

fn tomb(id: &str) -> Record {
    Record { id: id.into(), del: Del { v: true, h: "1796774400000.0000.aaaaaaaaaaaaaaaa".into() }, dh: None, f: BTreeMap::new(), ak: None, bt: None }
}

/// Hostile or damaged data cannot blow up the per-entity counts: unknown entity names (as many
/// as a file can carry) collapse into one `other` bucket.
#[test]
fn counts_of_unknown_entities_are_bounded_by_the_catalogue() {
    let cat = global();
    let before: State = State::new();
    let mut after: State = State::new();
    for i in 0..5000 {
        let mut m = BTreeMap::new();
        m.insert("x".to_string(), tomb("x"));
        after.insert(format!("evil{i}"), m);
    }
    let mut m = BTreeMap::new();
    let mut r = tomb("b1");
    r.del.v = false;
    r.f.insert("label".into(), FieldState::plain(Value::from("x"), "1796774400000.0000.aaaaaaaaaaaaaaaa"));
    m.insert("b1".into(), r);
    after.insert("bookmark".into(), m);
    let c = changed_by_entity(cat, &before, &after);
    assert_eq!(c.get("other"), Some(&5000));
    assert_eq!(c.get("bookmark"), Some(&1));
    assert_eq!(c.len(), 2);
    assert_eq!(count_bucket(cat, "bookmark"), "bookmark");
    assert_eq!(count_bucket(cat, "<script>"), "other");
    // unchanged records count nothing
    assert!(changed_by_entity(cat, &after, &after).is_empty());
}
