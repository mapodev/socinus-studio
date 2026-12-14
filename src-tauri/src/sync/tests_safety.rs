//! Safety of the write path: a write that cannot be confirmed is never "synced", a file that
//! changed since the read is never overwritten, a reserved but empty file is still arriving, the
//! mass-delete guard scales with the set and counts a day's deletes, older versions can be
//! restored, and no damaged file makes the decoder panic.

use std::cell::RefCell;
use std::io;

use super::anchor::tests::Fake;
use super::file::{decode_file, read_header, KeySource};
use super::history;
use super::service;
use super::store::{code_of, coded, FileStat, FsFile, SyncFile};
use super::tests_db::{count, create, dev, join, sync, Folder, BIBLE, T0};

fn notes(c: &rusqlite::Connection, n: i64) {
    for i in 0..n {
        c.execute(
            &format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', ?1, ?1, NULL, NULL, ?2, {T0}, {T0})"),
            rusqlite::params![1_001_001 + i, format!("Notiz {i}")],
        )
        .unwrap();
    }
}

/// A provider that damages what it stores: one byte of the body flipped.
struct Flipping(FsFile);

impl SyncFile for Flipping {
    fn name(&self) -> String {
        self.0.name()
    }
    fn stat(&self) -> io::Result<Option<FileStat>> {
        self.0.stat()
    }
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        self.0.read()
    }
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        let mut b = bytes.to_vec();
        let i = b.len() - 12;
        b[i] ^= 0x55;
        self.0.write(&b)
    }
    fn siblings(&self) -> io::Result<Vec<String>> {
        self.0.siblings()
    }
    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>> {
        self.0.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        self.0.retire_sibling(from, to)
    }
    fn retired(&self) -> io::Result<Vec<String>> {
        self.0.retired()
    }
    fn remove_retired(&self, name: &str) -> io::Result<()> {
        self.0.remove_retired(name)
    }
}

#[test]
fn a_write_whose_read_back_fails_is_an_error_not_synced() {
    let dir = Folder::new("verify");
    let mut a = dev("a", None);
    create(&mut a, &dir.file(), T0);
    notes(&a.c, 3);
    let good = dir.file().read().unwrap().unwrap();
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &Flipping(dir.file()), T0 + 1000, &super::tests_db::opts()).unwrap();
    assert!(r.wrote);
    assert!(!r.confirmed, "a damaged read-back confirms nothing");
    assert_eq!(r.error, Some("E_VERIFY"));
    // the changes are not lost: once the provider holds a valid file again (here the previous
    // version), the next cycle writes them
    dir.file().write(&good).unwrap();
    let r = sync(&mut a, &dir.file(), T0 + 2000);
    assert!(r.wrote && r.confirmed && r.error.is_none(), "{:?}", r.error);
    let dec = a.e.decode(&dir.file().read().unwrap().unwrap()).unwrap();
    assert_eq!(dec.state.get("note").map_or(0, |m| m.values().filter(|r| !r.del.v).count()), 3);
}

#[test]
fn own_bytes_that_do_not_decode_are_never_written() {
    let dir = Folder::new("ownbad");
    let mut a = dev("a", None);
    create(&mut a, &dir.file(), T0);
    let before = dir.file().read().unwrap();
    let job = super::engine::WriteJob { bytes: b"SSCLOUD\x01garbage".to_vec(), rev: 9, siblings: vec![], base: None };
    let e = service::check_own(&a.e, &job).unwrap_err();
    assert_eq!(code_of(&e), Some("E_VERIFY"));
    let mut report = super::engine::Report::default();
    let ok = service::confirm_written(&RefCell::new(&mut a.c), &mut a.e, &Fake, &job, Err(coded("E_VERIFY")), &mut report).unwrap();
    assert!(!ok);
    assert_eq!(report.error, Some("E_VERIFY"));
    assert!(report.own_invalid, "writing pauses and the bytes are kept for a report");
    assert_eq!(dir.file().read().unwrap(), before, "the cloud file is untouched");
}

#[test]
fn a_file_that_changed_since_the_read_is_not_overwritten() {
    let dir = Folder::new("cas");
    let f = dir.file();
    f.write(b"version one").unwrap();
    let stat = f.stat().unwrap().unwrap();
    let base = super::engine::Base { len: stat.len, modified: stat.modified, sha: super::canon::sha256hex(b"version one") };
    let job = super::engine::WriteJob { bytes: b"mine".to_vec(), rev: 2, siblings: vec![], base: Some(base.clone()) };
    // another device writes in between
    f.write(b"theirs, written meanwhile").unwrap();
    let e = service::write_file(&f, &job).unwrap_err();
    assert_eq!(code_of(&e), Some("E_CHANGED"));
    assert_eq!(f.read().unwrap().as_deref(), Some(&b"theirs, written meanwhile"[..]), "nothing overwritten");
    // a file that appeared where none was read is not overwritten either
    let create = super::engine::WriteJob { base: None, ..job.clone() };
    assert_eq!(code_of(&service::write_file(&f, &create).unwrap_err()), Some("E_CHANGED"));
    // the same bytes under a new time still count as unchanged
    f.write(b"version one").unwrap();
    assert_eq!(service::write_file(&f, &job).unwrap().as_deref(), Some(&b"mine"[..]));
    // E_CHANGED is no failure: the report says so and nothing is confirmed
    let mut a = dev("a", None);
    let mut report = super::engine::Report::default();
    service::confirm_written(&RefCell::new(&mut a.c), &mut a.e, &Fake, &job, Err(coded("E_CHANGED")), &mut report).unwrap();
    assert_eq!(report.error, Some("E_CHANGED"));
    assert!(!report.own_invalid);
}

#[test]
fn a_reserved_file_of_zeros_is_still_arriving() {
    for n in [1usize, 5, 12, 4096] {
        let e = read_header(&vec![0u8; n]).unwrap_err();
        assert_eq!(e.code, "E_TRUNCATED", "{n} zero bytes");
        assert_eq!(super::error_class(e.code), Some("waiting"));
    }
    assert_eq!(read_header(b"NOTSYNC\x01\0\0\0\0").unwrap_err().code, "E_MAGIC");
}

#[test]
fn the_mass_delete_limit_scales_with_the_set_and_counts_a_day() {
    let e = dev("a", None).e;
    assert_eq!(e.mass_delete_threshold(0), 20);
    assert_eq!(e.mass_delete_threshold(500), 50);
    assert_eq!(e.mass_delete_threshold(5000), 100);
    let dir = Folder::new("massday");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    notes(&a.c, 60);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 60);
    // 25 at once in a set of 60: over the floor of 20
    a.c.execute("DELETE FROM note WHERE id <= 25", []).unwrap();
    sync(&mut a, &f, T0 + 3000);
    let r = sync(&mut b, &f, T0 + 4000);
    assert_eq!(b.e.held_deletes.len(), 25, "{:?}", r.warnings);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 60, "the rows stay until the user decides");
    let resolve = |d: &mut super::tests_db::Dev, at: i64| {
        let before = d.e.mirror.clone();
        let cat = d.e.cat.clone();
        let tx = d.c.transaction().unwrap();
        let mut l = super::db::DbLocal { c: &tx, content: &Fake, cat: &cat };
        super::db::resolve_deletes(&mut d.e, &mut l, true, at).unwrap();
        super::db::save_engine(&tx, &d.e, &before).unwrap();
        tx.commit().unwrap();
    };
    resolve(&mut b, T0 + 5000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 35);
    // small deletes over a day add up: 15 pass, 10 more within 24 h are held
    a.c.execute("DELETE FROM note WHERE id BETWEEN 26 AND 40", []).unwrap();
    sync(&mut a, &f, T0 + 6000);
    sync(&mut b, &f, T0 + 7000);
    assert!(b.e.held_deletes.is_empty());
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 20);
    a.c.execute("DELETE FROM note WHERE id BETWEEN 41 AND 50", []).unwrap();
    sync(&mut a, &f, T0 + 8000);
    sync(&mut b, &f, T0 + 9000);
    assert_eq!(b.e.held_deletes.len(), 10, "15 + 10 deletes in a day are over the limit");
    // the window is stored with the engine
    let mut again = dev("b", None);
    super::db::load_engine(&b.c, &mut again.e).unwrap();
    assert_eq!(again.e.recent_deletes, b.e.recent_deletes);
}

#[test]
fn an_older_version_is_restored_as_local_changes() {
    let dir = Folder::new("restore");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    notes(&a.c, 5);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let old = f.read().unwrap().unwrap();
    let kept = dir.0.join("history");
    assert!(history::save(&kept, &old, T0).unwrap().is_some());
    assert!(history::save(&kept, &old, T0).unwrap().is_none(), "equal bytes are kept once");
    // three deleted and one changed on another device, a new one added here
    b.c.execute("DELETE FROM note WHERE id <= 3", []).unwrap();
    b.c.execute("UPDATE note SET body = 'geändert' WHERE id = 4", []).unwrap();
    sync(&mut b, &f, T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    a.c.execute(&format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', 1002001, 1002001, NULL, NULL, 'neu', {T0}, {T0})"), []).unwrap();
    sync(&mut a, &f, T0 + 5000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM note"), 3);
    let listed = history::list(&kept);
    assert_eq!(listed.len(), 1);
    let bytes = history::read(&kept, &listed[0].name).unwrap();
    let n = history::restore_in(&RefCell::new(&mut a.c), &mut a.e, &Fake, &bytes, T0 + 6000).unwrap();
    assert_eq!(n, 4, "three deleted, one changed");
    assert_eq!(count(&a.c, "SELECT count(*) FROM note"), 6, "the new note stays");
    assert_eq!(count(&a.c, "SELECT count(*) FROM note WHERE body = 'Notiz 3'"), 1);
    let r = sync(&mut a, &f, T0 + 7000);
    assert!(r.wrote && r.confirmed);
    sync(&mut b, &f, T0 + 8000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM note"), 6, "restored everywhere");
    assert_eq!(count(&b.c, "SELECT count(*) FROM note WHERE body = 'geändert'"), 0);
    // nothing left to restore
    assert_eq!(history::restore_in(&RefCell::new(&mut a.c), &mut a.e, &Fake, &bytes, T0 + 9000).unwrap(), 0);
}

#[test]
fn damaged_files_never_make_the_decoder_panic() {
    let dir = Folder::new("fuzz");
    let mut a = dev("a", None);
    notes(&a.c, 40);
    create(&mut a, &dir.file(), T0);
    let good = dir.file().read().unwrap().unwrap();
    assert!(decode_file(&good, KeySource::None).is_ok());
    let mut seed: u64 = 0x5eed_5eed;
    let mut next = |n: usize| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((seed >> 33) as usize) % n.max(1)
    };
    for round in 0..3000 {
        let mut b = good.clone();
        match round % 4 {
            0 => {
                for _ in 0..1 + next(8) {
                    let i = next(b.len());
                    b[i] ^= 1 << next(8);
                }
            }
            1 => b.truncate(next(b.len())),
            2 => {
                // the header region, where lengths and offsets live
                let i = next(b.len().min(400));
                b[i] = next(256) as u8;
            }
            _ => {
                let i = next(b.len());
                let j = (i + next(64)).min(b.len());
                b.drain(i..j);
            }
        }
        let _ = decode_file(&b, KeySource::None);
        let _ = a.e.decode(&b);
        let _ = super::file::read_header_head(&b);
    }
}
