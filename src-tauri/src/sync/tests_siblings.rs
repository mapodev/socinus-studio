//! The lifecycle of siblings (§9.2): provider copies beside the sync file that arrive incomplete,
//! cannot be renamed, change under the cycle, are encrypted with another key or come by the
//! dozen. Studio against a real folder, with wrappers that play the provider's part.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, UNIX_EPOCH};

use proptest::prelude::*;
use rusqlite::Connection;

use super::anchor::tests::Fake;
use super::canon::sha256hex;
use super::file::{decode_file, encode_file, EncodeEnc, EncodeOpts, KeySource, PART_TARGET};
use super::service;
use super::store::{is_retired_name, is_retiring_name, is_sibling_name, FileStat, FsFile, SyncFile};
use super::tests_db::{count, create, dev, fill, join, opts, sync, text, Dev, Folder, BIBLE, T0};

/// Notes of pseudo-random text (incompressible, about 1.6 MB in the file): a file far larger than
/// the header-sized head that identified a sibling before.
fn big_notes(c: &Connection, n: i64) {
    let mut s = String::from("seed");
    for i in 0..n {
        let mut body = String::with_capacity(100_000);
        while body.len() < 99_000 {
            s = sha256hex(s.as_bytes());
            body.push_str(&s);
        }
        c.execute(
            &format!("INSERT INTO note ({BIBLE}, body, created_at, updated_at) VALUES ('bible', 'KJV', ?1, ?1, NULL, NULL, ?2, {T0}, {T0})"),
            rusqlite::params![1_002_001 + i, body],
        )
        .unwrap();
    }
}

/// B changes something and syncs; the provider keeps B's upload as a conflicted copy and puts the
/// older main file back. Returns B's file (the copy's bytes).
fn b_writes_a_copy(f: &FsFile, b: &mut Dev, sql: &str, at: i64) -> Vec<u8> {
    let base = f.read().unwrap().unwrap();
    b.c.execute(sql, []).unwrap();
    sync(b, f, at);
    let copy = f.read().unwrap().unwrap();
    f.write(&base).unwrap();
    copy
}

fn linked(tag: &str) -> (Folder, FsFile, Dev, Dev) {
    let dir = Folder::new(tag);
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    (dir, f, a, b)
}

/// Every retired file holds the bytes its name was made from (§9.2): nothing unmerged hides
/// under a retired name.
fn retired_files_are_what_their_names_say(dir: &Path, f: &FsFile) {
    for n in f.retired().unwrap() {
        let b = std::fs::read(dir.join(&n)).unwrap();
        assert!(n.contains(&sha256hex(&b)), "{n} holds other bytes than it was retired with");
    }
}

#[test]
fn a_large_copy_read_while_it_downloads_is_merged_once_complete() {
    // R3-1: the first read of a copy the provider still downloads failed; the copy was remembered
    // by its first megabyte, which the complete file shares, so it stayed unmerged until a restart
    let dir = Folder::new("sib-growing");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    big_notes(&a.c, 30);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let good = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    assert!(good.len() > 1_300_000, "{} bytes", good.len());
    let sib = dir.0.join("Socinus Sync (Marcins conflicted copy 2026-12-10).sscloud");
    std::fs::write(&sib, &good[..good.len() - 4096]).unwrap();
    sync(&mut a, &f, T0 + 4000);
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Liste", "an incomplete copy is not merged");
    assert!(sib.exists(), "and left alone");
    std::fs::write(&sib, &good).unwrap();
    for i in 0..3 {
        sync(&mut a, &f, T0 + 5000 + i * 20_000);
    }
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste", "merged once complete, in the same session");
    assert!(!sib.exists(), "and retired");
    retired_files_are_what_their_names_say(&dir.0, &f);
}

#[test]
fn a_copy_encrypted_with_another_key_is_refused_with_a_warning() {
    // the encryption is compared on the header first (§10.4): no key is derived for the copy's
    // salt and iterations, and the user is told instead of the copy being skipped silently
    let dir = Folder::new("sib-otherkey");
    let f = dir.file();
    let mut a = dev("a", Some("lange Passphrase 1"));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    let salt = "fedcba9876543210fedcba9876543210";
    let keys = super::engine::keys_for("eine andere Passphrase", salt, 100_000).unwrap();
    let o = EncodeOpts {
        sync_id: a.e.sync_id.clone().unwrap(),
        aliases: vec![],
        rev: 99,
        drop_epoch: 0,
        drop_acks: None,
        restart_of: None,
        written_by: "eeeeeeeeeeeeeeee".into(),
        written_at: T0,
        enc: Some(EncodeEnc { keys: &keys, salt: salt.into(), iter: 100_000 }),
        part_raw: PART_TARGET,
    };
    let bytes = encode_file(&a.e.mirror, &o).unwrap();
    let name = "Socinus Sync (1).sscloud";
    std::fs::write(dir.0.join(name), &bytes).unwrap();
    let r = sync(&mut a, &f, T0 + 2000);
    assert!(r.warnings.iter().any(|w| *w == format!("E_DOWNGRADE {name}")), "{:?}", r.warnings);
    assert!(!r.wrote, "nothing of it is merged");
    assert!(dir.0.join(name).exists(), "and it is left alone");
}

/// The provider's folder with a lock on renames: the first `refuse` renames fail.
struct RenameLocked<'a> {
    f: &'a FsFile,
    refuse: Cell<u32>,
}

impl SyncFile for RenameLocked<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> std::io::Result<Option<super::store::FileStat>> {
        self.f.stat()
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        self.f.write(bytes)
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        self.f.read_sibling(name)
    }
    fn read_sibling_head(&self, name: &str, max: usize) -> std::io::Result<Vec<u8>> {
        self.f.read_sibling_head(name, max)
    }
    fn sibling_stat(&self, name: &str) -> std::io::Result<Option<FileStat>> {
        self.f.sibling_stat(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        if self.refuse.get() > 0 {
            self.refuse.set(self.refuse.get() - 1);
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "the provider holds the file"));
        }
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        self.f.remove_retired(name)
    }
}

#[test]
fn a_copy_whose_rename_is_refused_is_retired_later_without_writing_the_file_again() {
    let (dir, f, mut a, mut b) = linked("sib-renamelock");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    std::fs::write(dir.0.join("Socinus Sync-DESKTOP-ABC.sscloud"), &copy).unwrap();
    let lf = RenameLocked { f: &f, refuse: Cell::new(2) };
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &lf, T0 + 4000, &opts()).unwrap();
    assert!(r.wrote && r.confirmed);
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert_eq!(f.siblings().unwrap().len(), 1, "the provider still holds the copy");
    // nothing new: the copy is merged and confirmed, only its rename waits
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &lf, T0 + 30_000, &opts()).unwrap();
    assert!(!r.wrote, "a refused rename is no reason to upload the whole file again");
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &lf, T0 + 90_000, &opts()).unwrap();
    assert!(!r.wrote);
    assert!(f.siblings().unwrap().is_empty(), "retired once the provider lets go");
    assert_eq!(f.retired().unwrap().len(), 1);
    retired_files_are_what_their_names_say(&dir.0, &f);
}

/// The provider replaces a copy's bytes right after the main file is written (a newer conflict
/// under the same name, as OneDrive names copies by device).
struct Swap<'a> {
    f: &'a FsFile,
    dir: &'a Path,
    then: RefCell<Option<(String, Vec<u8>)>>,
}

impl SyncFile for Swap<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> std::io::Result<Option<super::store::FileStat>> {
        self.f.stat()
    }
    fn read(&self) -> std::io::Result<Option<Vec<u8>>> {
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> std::io::Result<()> {
        self.f.write(bytes)?;
        if let Some((name, b)) = self.then.borrow_mut().take() {
            std::fs::write(self.dir.join(name), b)?;
        }
        Ok(())
    }
    fn siblings(&self) -> std::io::Result<Vec<String>> {
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> std::io::Result<Vec<u8>> {
        self.f.read_sibling(name)
    }
    fn read_sibling_head(&self, name: &str, max: usize) -> std::io::Result<Vec<u8>> {
        self.f.read_sibling_head(name, max)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> std::io::Result<()> {
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> std::io::Result<Vec<String>> {
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> std::io::Result<()> {
        self.f.remove_retired(name)
    }
}

#[test]
fn a_copy_that_changes_after_its_merge_is_not_retired_unmerged() {
    let (dir, f, mut a, mut b) = linked("sib-swap");
    let first = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    // B's next upload (with the bookmark) lands under the same copy name a moment later
    let base = f.read().unwrap().unwrap();
    b.c.execute("UPDATE bookmark SET label = 'von B'", []).unwrap();
    sync(&mut b, &f, T0 + 3500);
    let second = f.read().unwrap().unwrap();
    f.write(&base).unwrap();
    let name = "Socinus Sync-DESKTOP-ABC.sscloud";
    std::fs::write(dir.0.join(name), &first).unwrap();
    let sw = Swap { f: &f, dir: &dir.0, then: RefCell::new(Some((name.into(), second))) };
    service::cycle(&mut a.c, &mut a.e, &Fake, &sw, T0 + 4000, &opts()).unwrap();
    for i in 0..3 {
        sync(&mut a, &f, T0 + 30_000 + i * 20_000);
    }
    assert_eq!(text(&a.c, "SELECT label FROM bookmark"), "von B", "the newer bytes are merged, not retired unread");
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert!(f.siblings().unwrap().is_empty());
    retired_files_are_what_their_names_say(&dir.0, &f);
}

/// A merged copy waits for its rename (the provider holds it) when newer bytes arrive under its
/// name, read by a cycle that stops before it judges the copies (the main file is half uploaded):
/// those bytes were never merged, so they are merged before the copy is renamed.
#[test]
fn newer_bytes_read_by_a_cycle_that_stopped_early_are_merged_before_the_rename() {
    let (dir, f, mut a, mut b) = linked("sib-unjudged");
    let first = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    let second = b_writes_a_copy(&f, &mut b, "UPDATE bookmark SET label = 'von B'", T0 + 3500);
    assert_ne!(first.len(), second.len(), "the listing sees the change");
    let name = "Socinus Sync-DESKTOP-ABC.sscloud";
    std::fs::write(dir.0.join(name), &first).unwrap();
    let lf = RenameLocked { f: &f, refuse: Cell::new(1) };
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &lf, T0 + 4000, &opts()).unwrap();
    assert!(r.wrote && r.confirmed);
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert_eq!(f.siblings().unwrap().len(), 1, "the provider holds the copy");
    // B's next upload lands under the copy's name while the main file is half uploaded
    std::fs::write(dir.0.join(name), &second).unwrap();
    let whole = f.read().unwrap().unwrap();
    f.write(&whole[..whole.len() / 2]).unwrap();
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &f, T0 + 30_000, &opts()).unwrap();
    assert!(r.error.is_some() && !r.wrote, "{:?}", r.error);
    f.write(&whole).unwrap();
    for i in 0..4 {
        sync(&mut a, &f, T0 + 60_000 + i * 30_000);
    }
    assert_eq!(text(&a.c, "SELECT label FROM bookmark"), "von B", "the newer bytes are merged, not renamed unread");
    assert!(f.siblings().unwrap().is_empty());
    retired_files_are_what_their_names_say(&dir.0, &f);
}

/// The provider writes a newer copy under the copy's name in the moment of its rename, and then
/// (`hold`) refuses the next rename for a while (it uploads the renamed file).
struct Racy<'a> {
    f: &'a FsFile,
    dir: &'a Path,
    then: RefCell<Option<Vec<u8>>>,
    hold: bool,
    held: Cell<bool>,
}

impl SyncFile for Racy<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> io::Result<Option<FileStat>> {
        self.f.stat()
    }
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        self.f.write(bytes)
    }
    fn siblings(&self) -> io::Result<Vec<String>> {
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>> {
        self.f.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        if let Some(b) = self.then.borrow_mut().take() {
            std::fs::write(self.dir.join(from), b)?;
            self.held.set(self.hold);
            return self.f.retire_sibling(from, to);
        }
        if self.held.replace(false) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the provider holds the file"));
        }
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> io::Result<Vec<String>> {
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> io::Result<()> {
        self.f.remove_retired(name)
    }
}

#[test]
fn a_copy_replaced_in_the_moment_of_its_rename_is_merged_even_when_the_next_rename_fails() {
    for hold in [false, true] {
        let (dir, f, mut a, mut b) = linked(&format!("sib-race-{hold}"));
        let first = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
        let second = b_writes_a_copy(&f, &mut b, "UPDATE bookmark SET label = 'von B'", T0 + 3500);
        std::fs::write(dir.0.join("Socinus Sync (Konflikt von B).sscloud"), &first).unwrap();
        let racy = Racy { f: &f, dir: &dir.0, then: RefCell::new(Some(second)), hold, held: Cell::new(false) };
        for i in 0..5 {
            service::cycle(&mut a.c, &mut a.e, &Fake, &racy, T0 + 4000 + i * 30_000, &opts()).unwrap();
        }
        assert!(racy.then.borrow().is_none(), "the race happened");
        assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
        assert_eq!(text(&a.c, "SELECT label FROM bookmark"), "von B", "the bytes that took the copy's place are merged (hold: {hold})");
        assert!(f.siblings().unwrap().is_empty());
        retired_files_are_what_their_names_say(&dir.0, &f);
    }
}

#[test]
fn copies_beyond_the_first_sixty_four_names_are_merged_too() {
    let (dir, f, mut a, mut b) = linked("sib-many");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    // 70 copies that are no sync files sort before the good one (a provider that never cleans up)
    for i in 0..70 {
        std::fs::write(dir.0.join(format!("Socinus Sync (a{i:02}).sscloud")), b"not a sync file").unwrap();
    }
    std::fs::write(dir.0.join("Socinus Sync (z).sscloud"), &copy).unwrap();
    for n in 0..15 {
        sync(&mut a, &f, T0 + 4000 + n * 20_000);
    }
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste", "the good copy is merged");
    assert!(!dir.0.join("Socinus Sync (z).sscloud").exists(), "and retired");
    assert_eq!(f.siblings().unwrap().len(), 70, "the others are left alone");
}

/// A provider that keeps a copy locked for its first `refuse` reads.
struct ReadLocked<'a> {
    f: &'a FsFile,
    refuse: Cell<u32>,
    reads: Cell<u32>,
}

impl SyncFile for ReadLocked<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> io::Result<Option<FileStat>> {
        self.f.stat()
    }
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        self.f.write(bytes)
    }
    fn siblings(&self) -> io::Result<Vec<String>> {
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>> {
        if name.ends_with("(1).sscloud") {
            self.reads.set(self.reads.get() + 1);
            if self.refuse.get() > 0 {
                self.refuse.set(self.refuse.get() - 1);
                return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the provider holds the file"));
            }
        }
        self.f.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> io::Result<Vec<String>> {
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> io::Result<()> {
        self.f.remove_retired(name)
    }
    fn sibling_stat(&self, name: &str) -> io::Result<Option<FileStat>> {
        self.f.sibling_stat(name)
    }
}

#[test]
fn a_locked_copy_is_merged_once_the_provider_lets_go() {
    let (dir, f, mut a, mut b) = linked("sib-readlock");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    std::fs::write(dir.0.join("Socinus Sync (1).sscloud"), &copy).unwrap();
    let lf = ReadLocked { f: &f, refuse: Cell::new(2), reads: Cell::new(0) };
    let mut at = T0 + 4000;
    service::cycle(&mut a.c, &mut a.e, &Fake, &lf, at, &opts()).unwrap();
    let (waiting, refused, list) = a.e.siblings.summary();
    assert_eq!((waiting, refused), (1, 0), "a locked copy waits, visibly");
    assert_eq!(list[0].code, Some("E_IO"));
    // the next cycles read it again with backoff (not in every cycle), in this session
    for _ in 0..12 {
        at += 5000;
        service::cycle(&mut a.c, &mut a.e, &Fake, &lf, at, &opts()).unwrap();
    }
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert!(f.siblings().unwrap().is_empty(), "retired");
    assert_eq!(lf.reads.get(), 4, "two refused reads, the merged one and the check before the rename");
    assert_eq!(a.e.siblings.summary().0, 0);
}

#[test]
fn twenty_copies_of_which_ten_are_junk_are_merged_within_three_cycles() {
    let dir = Folder::new("sib-twenty");
    let f = dir.file();
    let mut a = dev("a", None);
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    let mut devs: Vec<Dev> = (1..=9).map(|i| dev(&i.to_string(), None)).chain([dev("d", None)]).collect();
    for (i, d) in devs.iter_mut().enumerate() {
        join(d, &f, T0 + 2000 + i as i64 * 10);
    }
    for (i, d) in devs.iter_mut().enumerate() {
        let copy = b_writes_a_copy(&f, d, &format!("INSERT INTO tag (name, created_at) VALUES ('t{i}', {T0})"), T0 + 3000 + i as i64 * 10);
        std::fs::write(dir.0.join(format!("Socinus Sync (k{i:02}a).sscloud")), copy).unwrap();
        std::fs::write(dir.0.join(format!("Socinus Sync (k{i:02}b).sscloud")), format!("junk {i}")).unwrap();
    }
    for n in 0..3 {
        sync(&mut a, &f, T0 + 10_000 + n * 20_000);
    }
    for i in 0..10 {
        assert_eq!(count(&a.c, &format!("SELECT count(*) FROM tag WHERE name = 't{i}'")), 1, "copy {i} merged");
    }
    let left = f.siblings().unwrap();
    assert_eq!(left.len(), 10, "{left:?}");
    assert!(left.iter().all(|n| n.ends_with("b).sscloud")), "only the junk stays: {left:?}");
    assert_eq!(f.retired().unwrap().len(), 10);
    assert_eq!(a.e.siblings.summary().0, 10, "the junk waits, visibly");
    retired_files_are_what_their_names_say(&dir.0, &f);
}

#[test]
fn a_restart_between_the_merge_and_the_rename_merges_the_copy_again_without_harm() {
    let (dir, f, mut a, mut b) = linked("sib-crash");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    let name = "Socinus Sync (1).sscloud";
    std::fs::write(dir.0.join(name), &copy).unwrap();
    // the phases up to the confirmed write; then the app stops before the rename
    let at = T0 + 4000;
    let inputs = service::read_inputs(&f, Some(a.e.sibling_memo(at)), at).unwrap();
    a.e.predecode(&inputs);
    let before = a.e.mirror.clone();
    let (report, job) = service::apply(&mut a.c, &mut a.e, &Fake, &inputs, before, at, &opts()).unwrap();
    let job = job.expect("a write");
    a.e.siblings.judged(&report.siblings, at);
    let back = service::write_file(&f, &job).unwrap();
    assert!(service::confirm(&mut a.c, &mut a.e, &Fake, &job, back.as_deref()).unwrap());
    assert!(dir.0.join(name).exists());
    // everything but the session's memory of the copy is in user.db
    a.e.siblings = Default::default();
    let tags = count(&a.c, "SELECT count(*) FROM tag");
    let r = sync(&mut a, &f, T0 + 10_000);
    assert!(r.copies.is_empty(), "merging the same bytes again changes nothing: {:?}", r.copies);
    assert_eq!(count(&a.c, "SELECT count(*) FROM tag"), tags);
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert!(!dir.0.join(name).exists(), "retired now");
    assert_eq!(f.retired().unwrap().len(), 1);
    assert!(!sync(&mut a, &f, T0 + 20_000).wrote, "and quiet afterwards");
}

#[test]
fn two_desktops_retiring_the_same_copy_leave_one_retired_file() {
    let (dir, f, mut a, mut b) = linked("sib-twice");
    let mut c = dev("c", None);
    join(&mut c, &f, T0 + 2500);
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    let name = "Socinus Sync (1).sscloud";
    std::fs::write(dir.0.join(name), &copy).unwrap();
    // C merges the copy and writes; A retires it before C gets to the rename
    let at = T0 + 4000;
    let inputs = service::read_inputs(&f, Some(c.e.sibling_memo(at)), at).unwrap();
    c.e.predecode(&inputs);
    let before = c.e.mirror.clone();
    let (report, job) = service::apply(&mut c.c, &mut c.e, &Fake, &inputs, before, at, &opts()).unwrap();
    let job = job.expect("a write");
    c.e.siblings.judged(&report.siblings, at);
    let back = service::write_file(&f, &job).unwrap();
    assert!(service::confirm(&mut c.c, &mut c.e, &Fake, &job, back.as_deref()).unwrap());
    c.e.siblings.confirmed(at);
    sync(&mut a, &f, T0 + 4500);
    assert!(!dir.0.join(name).exists(), "A retired it");
    service::retire(&f, &mut c.e.siblings, at, at);
    assert_eq!(c.e.siblings.next_due(), None, "C finds it gone: nothing left to do");
    assert_eq!(f.retired().unwrap().len(), 1);
    // the provider brings C's copy back (identical bytes): merged again, still one retired file
    std::fs::write(dir.0.join(name), &copy).unwrap();
    sync(&mut c, &f, T0 + 6000);
    assert!(!dir.0.join(name).exists());
    assert_eq!(f.retired().unwrap().len(), 1);
    // a provider's conflicted copy of the retired file is never taken for a sibling
    let retired = f.retired().unwrap()[0].clone();
    let dup = retired.replace(".sscloud", " (Marcins conflicted copy).sscloud");
    std::fs::copy(dir.0.join(&retired), dir.0.join(&dup)).unwrap();
    let r = sync(&mut a, &f, T0 + 7000);
    assert!(r.siblings.is_empty() && !r.wrote, "{:?}", r.siblings);
    assert_eq!(f.retired().unwrap().len(), 2, "it counts for the retention rule");
    assert_eq!(text(&c.c, "SELECT name FROM collection"), "Neue Liste");
}

/// A folder whose provider keeps copies online only and records the download requests.
struct Downloads<'a> {
    f: &'a FsFile,
    asked: RefCell<Vec<String>>,
}

impl SyncFile for Downloads<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> io::Result<Option<FileStat>> {
        self.f.stat()
    }
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        self.f.write(bytes)
    }
    fn siblings(&self) -> io::Result<Vec<String>> {
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>> {
        self.f.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> io::Result<Vec<String>> {
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> io::Result<()> {
        self.f.remove_retired(name)
    }
    fn sibling_stat(&self, name: &str) -> io::Result<Option<FileStat>> {
        self.f.sibling_stat(name)
    }
    fn placeholders(&self) -> io::Result<Vec<String>> {
        self.f.placeholders()
    }
    fn request_download(&self, name: &str) -> io::Result<()> {
        self.asked.borrow_mut().push(name.to_string());
        Ok(())
    }
}

#[test]
fn an_online_only_copy_is_downloaded_and_merged() {
    let (dir, f, mut a, mut b) = linked("sib-icloud");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    // iCloud Drive (macOS 13 and older) keeps the copy as a hidden placeholder
    let name = "Socinus Sync 2.sscloud";
    let stub = dir.0.join(format!(".{name}.icloud"));
    std::fs::write(&stub, b"bplist00").unwrap();
    let d = Downloads { f: &f, asked: RefCell::new(Vec::new()) };
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &d, T0 + 4000, &opts()).unwrap();
    assert!(!r.wrote);
    assert_eq!(*d.asked.borrow(), vec![name.to_string()], "the download is requested");
    let (waiting, refused, list) = a.e.siblings.summary();
    assert_eq!((waiting, refused), (1, 0), "and the copy shown as waiting");
    assert_eq!(list[0].code, Some("E_PLACEHOLDER"));
    service::cycle(&mut a.c, &mut a.e, &Fake, &d, T0 + 5000, &opts()).unwrap();
    assert_eq!(d.asked.borrow().len(), 1, "not asked again in every cycle");
    // the download completes: the placeholder gives way to the file
    std::fs::remove_file(&stub).unwrap();
    std::fs::write(dir.0.join(name), &copy).unwrap();
    service::cycle(&mut a.c, &mut a.e, &Fake, &d, T0 + 6000, &opts()).unwrap();
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert!(f.siblings().unwrap().is_empty() && f.placeholders().unwrap().is_empty());
    assert_eq!(a.e.siblings.summary().0, 0);
}

#[test]
fn a_copy_with_a_decomposed_name_is_merged_and_retired() {
    let (dir, f, mut a, mut b) = linked("sib-nfd");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    // a provider on another system wrote the name in NFD (a + combining diaeresis)
    let name = "Socinus Sync (Konflikt von Ma\u{0308}rcins Mac).sscloud";
    std::fs::write(dir.0.join(name), &copy).unwrap();
    assert_eq!(f.siblings().unwrap().len(), 1);
    sync(&mut a, &f, T0 + 4000);
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
    assert!(f.siblings().unwrap().is_empty());
    assert_eq!(f.retired().unwrap().len(), 1);
    retired_files_are_what_their_names_say(&dir.0, &f);
}

// ---- the second rename of a retirement ---------------------------------------------------------

fn take(c: &Cell<u32>) -> bool {
    match c.get() {
        0 => false,
        u32::MAX => true,
        n => {
            c.set(n - 1);
            true
        }
    }
}

fn is_held(name: &str) -> bool {
    name.contains(" (retiring ")
}

/// A provider folder whose failures hit the second step of a retirement: the check of a copy
/// under its held name (`held_reads`) and the rename into a retired name (`into_retired`), each
/// the given number of times (`u32::MAX`: for good).
struct SecondStep<'a> {
    f: &'a FsFile,
    held_reads: Cell<u32>,
    into_retired: Cell<u32>,
}

impl SyncFile for SecondStep<'_> {
    fn name(&self) -> String {
        self.f.name()
    }
    fn stat(&self) -> io::Result<Option<FileStat>> {
        self.f.stat()
    }
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        self.f.read()
    }
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        self.f.write(bytes)
    }
    fn siblings(&self) -> io::Result<Vec<String>> {
        self.f.siblings()
    }
    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>> {
        if is_held(name) && take(&self.held_reads) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the provider holds the file"));
        }
        self.f.read_sibling(name)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        if is_retired_name(&self.f.name(), to) && take(&self.into_retired) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the provider holds the file"));
        }
        self.f.retire_sibling(from, to)
    }
    fn retired(&self) -> io::Result<Vec<String>> {
        self.f.retired()
    }
    fn remove_retired(&self, name: &str) -> io::Result<()> {
        self.f.remove_retired(name)
    }
    fn sibling_stat(&self, name: &str) -> io::Result<Option<FileStat>> {
        self.f.sibling_stat(name)
    }
}

/// R3-1 re-review: a copy whose first rename went through but whose second one was refused sat
/// under its held name while the memo still knew it by its old name; the next cycle took the held
/// name for a new copy, merged it and wrote the file again, every 15 s while the lock lasted.
#[test]
fn a_copy_whose_second_rename_fails_waits_under_its_held_name_without_a_new_write() {
    for (tag, held_reads, into_retired) in [("rename", 0, 6), ("check", 2, 0)] {
        let (dir, f, mut a, mut b) = linked(&format!("sib-second-{tag}"));
        let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
        std::fs::write(dir.0.join("Socinus Sync (1).sscloud"), &copy).unwrap();
        let p = SecondStep { f: &f, held_reads: Cell::new(held_reads), into_retired: Cell::new(into_retired) };
        let r = service::cycle(&mut a.c, &mut a.e, &Fake, &p, T0 + 4000, &opts()).unwrap();
        assert!(r.wrote && r.confirmed, "{tag}");
        assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste");
        let held = f.siblings().unwrap();
        assert!(held.len() == 1 && is_held(&held[0]), "{tag}: the copy waits under its held name: {held:?}");
        let (_, _, list) = a.e.siblings.summary();
        assert_eq!((list.len(), list[0].name.as_str(), list[0].state), (1, held[0].as_str(), "retiring"), "{tag}: shown as such");
        for (i, at) in [T0 + 30_000, T0 + 70_000, T0 + 150_000].into_iter().enumerate() {
            let r = service::cycle(&mut a.c, &mut a.e, &Fake, &p, at, &opts()).unwrap();
            assert!(!r.wrote, "{tag}, cycle {i}: a held copy is no reason to write the file again");
            assert!(r.siblings.is_empty() && r.copies.is_empty(), "{tag}, cycle {i}: nor merged again: {:?}", r.siblings);
        }
        assert!(f.siblings().unwrap().is_empty(), "{tag}: retired once the provider lets go");
        assert_eq!(f.retired().unwrap().len(), 1);
        retired_files_are_what_their_names_say(&dir.0, &f);
        assert_eq!(a.e.siblings.next_due(), None);
    }
}

#[test]
fn a_restart_while_a_copy_is_held_merges_it_once_and_never_moves_it_to_another_held_name() {
    let (dir, f, mut a, mut b) = linked("sib-held-restart");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    std::fs::write(dir.0.join("Socinus Sync-DESKTOP-ABC.sscloud"), &copy).unwrap();
    let p = SecondStep { f: &f, held_reads: Cell::new(0), into_retired: Cell::new(u32::MAX) };
    service::cycle(&mut a.c, &mut a.e, &Fake, &p, T0 + 4000, &opts()).unwrap();
    let held = f.siblings().unwrap();
    assert!(held.len() == 1 && is_held(&held[0]), "{held:?}");
    // the session's memory is gone: the held copy is read again, merged once and written once
    a.e.siblings = Default::default();
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &p, T0 + 10_000, &opts()).unwrap();
    assert!(r.wrote && r.copies.is_empty(), "merging the same bytes again changes nothing");
    for (i, at) in [T0 + 40_000, T0 + 100_000, T0 + 400_000].into_iter().enumerate() {
        assert!(!service::cycle(&mut a.c, &mut a.e, &Fake, &p, at, &opts()).unwrap().wrote, "cycle {i}");
        assert_eq!(f.siblings().unwrap(), held, "cycle {i}: a held copy needs only the second rename, under the same name");
    }
    p.into_retired.set(0);
    service::cycle(&mut a.c, &mut a.e, &Fake, &p, T0 + 1_000_000, &opts()).unwrap();
    assert!(f.siblings().unwrap().is_empty());
    assert_eq!(f.retired().unwrap().len(), 1);
    retired_files_are_what_their_names_say(&dir.0, &f);
}

#[test]
fn a_merged_copy_touched_while_its_rename_waits_is_not_merged_again() {
    let (dir, f, mut a, mut b) = linked("sib-touched");
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    let sib = dir.0.join("Socinus Sync (1).sscloud");
    std::fs::write(&sib, &copy).unwrap();
    let lf = RenameLocked { f: &f, refuse: Cell::new(1) };
    assert!(service::cycle(&mut a.c, &mut a.e, &Fake, &lf, T0 + 4000, &opts()).unwrap().wrote);
    assert!(sib.exists(), "its rename was refused");
    // the provider touches the copy (same bytes, new time)
    let later = std::time::SystemTime::now() + Duration::from_secs(3600);
    std::fs::File::options().write(true).open(&sib).unwrap().set_modified(later).unwrap();
    let r = service::cycle(&mut a.c, &mut a.e, &Fake, &f, T0 + 5000, &opts()).unwrap();
    assert!(!r.wrote && r.siblings.is_empty(), "read again, but its bytes are in the file: {:?}", r.siblings);
    service::cycle(&mut a.c, &mut a.e, &Fake, &f, T0 + 30_000, &opts()).unwrap();
    assert!(!sib.exists() && f.retired().unwrap().len() == 1, "and retired");
}

#[test]
fn a_retired_name_too_long_for_the_folder_is_not_attempted_and_the_file_not_written_again() {
    // a main stem of 180 bytes: the held name (216 bytes) would fit, the retired name (260) not
    let dir = Folder::new("sib-longname");
    let stem = "Socinus Sync ".to_string() + &"x".repeat(167);
    assert_eq!(stem.len(), 180);
    let f = FsFile::new(dir.0.join(format!("{stem}.sscloud")));
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 2000);
    let copy = b_writes_a_copy(&f, &mut b, "UPDATE collection SET name = 'Neue Liste'", T0 + 3000);
    let name = format!("{stem} (1).sscloud");
    std::fs::write(dir.0.join(&name), &copy).unwrap();
    assert!(sync(&mut a, &f, T0 + 4000).wrote);
    assert_eq!(text(&a.c, "SELECT name FROM collection"), "Neue Liste", "merged");
    for at in [T0 + 30_000, T0 + 100_000, T0 + 400_000] {
        assert!(!sync(&mut a, &f, at).wrote, "no new write for a copy that cannot be renamed");
    }
    assert_eq!(f.siblings().unwrap(), vec![name.clone()], "left as it is, never moved to a held name");
    assert!(f.retired().unwrap().is_empty());
    let (_, _, list) = a.e.siblings.summary();
    assert_eq!((list[0].name.as_str(), list[0].state, list[0].code), (name.as_str(), "retiring", Some("E_NAME_TOO_LONG")));
}

// ---- property: random sets of copies -----------------------------------------------------------

/// The main file of a set and copies of it, each holding one more tag (`p<k>`, by its own device),
/// plus a valid file of another set.
struct Fixture {
    base: Vec<u8>,
    copies: Vec<Vec<u8>>,
    other: Vec<u8>,
}

fn fixture() -> &'static Fixture {
    static F: OnceLock<Fixture> = OnceLock::new();
    F.get_or_init(|| {
        let dir = Folder::new("sib-prop");
        let f = dir.file();
        let mut a = dev("a", None);
        fill(&a.c);
        create(&mut a, &f, T0 + 1000);
        let mut devs: Vec<Dev> = (1..=8).map(|i| dev(&i.to_string(), None)).collect();
        for (i, d) in devs.iter_mut().enumerate() {
            join(d, &f, T0 + 2000 + i as i64 * 10);
        }
        let base = f.read().unwrap().unwrap();
        let copies = devs
            .iter_mut()
            .enumerate()
            .map(|(i, d)| b_writes_a_copy(&f, d, &format!("INSERT INTO tag (name, created_at) VALUES ('p{i}', {T0})"), T0 + 3000 + i as i64 * 10))
            .collect();
        let od = Folder::new("sib-prop-other");
        let mut o = dev("e", None);
        fill(&o.c);
        service::link(&mut o.c, &mut o.e, &Fake, &od.file(), "77777777777777777777777777777777", None, T0 + 1000).unwrap();
        let other = od.file().read().unwrap().unwrap();
        Fixture { base, copies, other }
    })
}

const MAIN: &str = "Socinus Sync.sscloud";

/// A provider folder in memory, with locks, placeholders and replaced copies.
#[derive(Default)]
struct Mem {
    files: RefCell<BTreeMap<String, (Vec<u8>, i64)>>,
    clock: Cell<i64>,
    cycle: Cell<usize>,
    read_locks: RefCell<BTreeMap<String, u32>>,
    rename_locks: RefCell<BTreeMap<String, u32>>,
    /// Names read at least once; download requests by cycle.
    seen: RefCell<BTreeSet<String>>,
    asked: RefCell<BTreeMap<String, usize>>,
    /// Bytes the provider puts under a name at the first write of the main file after it was read.
    swap: RefCell<BTreeMap<String, Vec<u8>>>,
    /// The cycle of the first rename of a name (only a merged and confirmed copy is renamed).
    tried: RefCell<BTreeMap<String, usize>>,
    /// Failures by a copy's bytes (SHA-256), wherever they are: reads under a held name (the check
    /// between a retirement's two renames) and renames into a retired name (`u32::MAX`: for good).
    held_read_locks: RefCell<BTreeMap<String, u32>>,
    target_locks: RefCell<BTreeMap<String, u32>>,
}

impl Mem {
    fn put(&self, name: &str, b: Vec<u8>) {
        self.clock.set(self.clock.get() + 1);
        self.files.borrow_mut().insert(name.to_string(), (b, self.clock.get()));
    }
    fn get(&self, name: &str) -> Option<Vec<u8>> {
        self.files.borrow().get(name).map(|(b, _)| b.clone())
    }
    fn names(&self, f: impl Fn(&str) -> bool) -> Vec<String> {
        self.files.borrow().keys().filter(|n| f(n)).cloned().collect()
    }
    fn locked(map: &RefCell<BTreeMap<String, u32>>, name: &str) -> bool {
        let mut m = map.borrow_mut();
        match m.get_mut(name) {
            Some(n) if *n > 0 => {
                *n -= 1;
                true
            }
            _ => false,
        }
    }
}

impl SyncFile for Mem {
    fn name(&self) -> String {
        MAIN.into()
    }
    fn stat(&self) -> io::Result<Option<FileStat>> {
        Ok(self.files.borrow().get(MAIN).map(|(b, _)| FileStat { len: b.len() as u64, modified: None }))
    }
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        Ok(self.get(MAIN))
    }
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        self.put(MAIN, bytes.to_vec());
        let due: Vec<String> = self.swap.borrow().keys().filter(|n| self.seen.borrow().contains(*n)).cloned().collect();
        for n in due {
            let b = self.swap.borrow_mut().remove(&n).unwrap();
            if self.files.borrow().contains_key(&n) {
                self.put(&n, b);
            }
        }
        Ok(())
    }
    fn siblings(&self) -> io::Result<Vec<String>> {
        Ok(self.names(|n| is_sibling_name(MAIN, n)))
    }
    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>> {
        if Self::locked(&self.read_locks, name) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "locked"));
        }
        let b = self.get(name).ok_or(io::ErrorKind::NotFound)?;
        if is_held(name) && Self::locked(&self.held_read_locks, &sha256hex(&b)) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "locked"));
        }
        self.seen.borrow_mut().insert(name.to_string());
        Ok(b)
    }
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        self.tried.borrow_mut().entry(from.to_string()).or_insert(self.cycle.get());
        if Self::locked(&self.rename_locks, from) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "locked"));
        }
        let sha = self.get(from).map(|b| sha256hex(&b)).unwrap_or_default();
        if is_retired_name(MAIN, to) && Self::locked(&self.target_locks, &sha) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "locked"));
        }
        let v = self.files.borrow_mut().remove(from).ok_or(io::ErrorKind::NotFound)?;
        self.files.borrow_mut().insert(to.to_string(), v);
        Ok(())
    }
    fn retired(&self) -> io::Result<Vec<String>> {
        Ok(self.names(|n| is_retired_name(MAIN, n)))
    }
    fn remove_retired(&self, name: &str) -> io::Result<()> {
        self.files.borrow_mut().remove(name).map(|_| ()).ok_or(io::ErrorKind::NotFound.into())
    }
    fn sibling_stat(&self, name: &str) -> io::Result<Option<FileStat>> {
        Ok(self.files.borrow().get(name).map(|(b, t)| FileStat { len: b.len() as u64, modified: Some(UNIX_EPOCH + Duration::from_millis(*t as u64)) }))
    }
    fn placeholders(&self) -> io::Result<Vec<String>> {
        Ok(self
            .names(|n| n.starts_with('.') && n.ends_with(".icloud"))
            .into_iter()
            .map(|n| n[1..n.len() - 7].to_string())
            .filter(|n| is_sibling_name(MAIN, n))
            .collect())
    }
    fn request_download(&self, name: &str) -> io::Result<()> {
        self.asked.borrow_mut().entry(name.to_string()).or_insert(self.cycle.get());
        Ok(())
    }
}

/// What a copy of the property test does.
#[derive(Debug, Clone)]
enum Kind {
    Valid(usize),
    /// Arrives cut off, complete `after` cycles later.
    Growing(usize, usize, usize),
    ReadLocked(usize, u32),
    RenameLocked(usize, u32),
    /// A placeholder, downloaded `after` cycles after the request.
    Online(usize, usize),
    /// Replaced by the second copy right after its first merge.
    Replaced(usize, usize),
    /// Its rename is refused until the provider reuses the name for the second copy, `after`
    /// cycles after the first rename, in a cycle with a half-uploaded main file if `broken`.
    Reused(usize, usize, usize, bool),
    Junk,
    OtherSet,
    /// Cut off for good.
    Damaged(usize),
    /// The rename into its retired name fails this often (`u32::MAX`: for good).
    TargetLocked(usize, u32),
    /// The check of its bytes under a held name fails this often (`u32::MAX`: for good).
    HeldReadLocked(usize, u32),
}

impl Kind {
    /// A copy that is merged but can never be retired: it stays under a held name.
    fn stuck(&self) -> bool {
        matches!(self, Kind::TargetLocked(_, u32::MAX) | Kind::HeldReadLocked(_, u32::MAX))
    }
}

/// A small deterministic generator: one seed describes a whole history.
struct Gen(u64);

impl Gen {
    fn next(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) % n
    }
}

/// One random history: copies of every kind arrive in the first 13 cycles (one cycle every 20 s),
/// the engine forgets its memory up to twice (restarts), the main file is half uploaded in up to
/// two cycles (and in those where a reused copy name shows new bytes, if so drawn), and 70 cycles
/// run in all. Failures also hit a retirement's second step (the check under the held name, the
/// rename into the retired name), a few times or for good.
fn run_copies(seed: u64) -> Result<(), TestCaseError> {
    let fx = fixture();
    let mut g = Gen(seed);
    let mut ks: Vec<usize> = (0..fx.copies.len()).collect();
    for i in (1..ks.len()).rev() {
        ks.swap(i, g.next(i as u64 + 1) as usize);
    }
    let mut take = || ks.pop();
    let n = 1 + g.next(10) as usize;
    let mut copies: Vec<(String, usize, Kind)> = Vec::new();
    for i in 0..n {
        let name = match g.next(5) {
            0 => format!("Socinus Sync ({i}).sscloud"),
            1 => format!("Socinus Sync-DEV{i}.sscloud"),
            2 => format!("Socinus Sync {}.sscloud", i + 2),
            3 => format!("Socinus Sync.sync-conflict-20261210-{i:06}.sscloud"),
            _ => format!("Socinus Sync (Konflikt von Ma\u{0308}rc {i}).sscloud"),
        };
        // failures of a retirement's second step: for good, or a few times (a failed check under
        // the held name also fails the reads after a restart, so fewer, for quiet by cycle 60)
        let times = |g: &mut Gen, max: u64| if g.next(3) == 0 { u32::MAX } else { 1 + g.next(max) as u32 };
        let kind = match g.next(13) {
            0 | 1 => take().map(Kind::Valid),
            2 => take().map(|k| Kind::Growing(k, 1 + g.next(8) as usize, 1 + g.next(6) as usize)),
            3 => take().map(|k| Kind::ReadLocked(k, 1 + g.next(4) as u32)),
            4 => take().map(|k| Kind::RenameLocked(k, 1 + g.next(4) as u32)),
            5 => take().map(|k| Kind::Online(k, 1 + g.next(4) as usize)),
            6 => take().and_then(|k| Some(Kind::Replaced(k, take()?))),
            7 => take().and_then(|k| Some(Kind::Reused(k, take()?, 1 + g.next(5) as usize, g.next(2) == 0))),
            8 => Some(Kind::Junk),
            9 => Some(Kind::OtherSet),
            10 => Some(Kind::Damaged(g.next(10) as usize)),
            11 => take().map(|k| Kind::TargetLocked(k, times(&mut g, 6))),
            _ => take().map(|k| Kind::HeldReadLocked(k, times(&mut g, 4))),
        }
        .unwrap_or(Kind::Junk);
        copies.push((name, g.next(13) as usize, kind));
    }
    let restarts: Vec<usize> = (0..g.next(3)).map(|_| g.next(40) as usize).collect();
    // cycles in which another device's upload of the main file is half done
    let broken: BTreeSet<usize> = (0..g.next(3)).map(|_| g.next(45) as usize).collect();
    let cut = |b: &[u8], tenth: usize| b[..b.len() * (1 + tenth) / 12].to_vec();

    let mem = Mem::default();
    mem.put(MAIN, fx.base.clone());
    let mut x = dev("c", None);
    let dec = x.e.decode(&fx.base).unwrap();
    let id = dec.header.sync_id.clone();
    service::link(&mut x.c, &mut x.e, &Fake, &mem, &id, Some(&dec.state), T0 + 50_000).unwrap();
    for c in 0..70usize {
        mem.cycle.set(c);
        let mut half = broken.contains(&c);
        for (name, arrive, kind) in &copies {
            let full = |k: &usize| fx.copies[*k].clone();
            if c == *arrive {
                match kind {
                    Kind::Valid(k) => mem.put(name, full(k)),
                    Kind::Growing(k, tenth, _) => mem.put(name, cut(&fx.copies[*k], *tenth)),
                    Kind::ReadLocked(k, r) => {
                        mem.put(name, full(k));
                        mem.read_locks.borrow_mut().insert(name.clone(), *r);
                    }
                    Kind::RenameLocked(k, r) => {
                        mem.put(name, full(k));
                        mem.rename_locks.borrow_mut().insert(name.clone(), *r);
                    }
                    Kind::Online(..) => mem.put(&format!(".{name}.icloud"), b"bplist00".to_vec()),
                    Kind::Replaced(k, k2) => {
                        mem.put(name, full(k));
                        mem.swap.borrow_mut().insert(name.clone(), full(k2));
                    }
                    Kind::Reused(k, ..) => {
                        mem.put(name, full(k));
                        mem.rename_locks.borrow_mut().insert(name.clone(), u32::MAX);
                    }
                    Kind::Junk => mem.put(name, format!("junk {name}").into_bytes()),
                    Kind::OtherSet => mem.put(name, fx.other.clone()),
                    Kind::Damaged(tenth) => mem.put(name, cut(&fx.base, *tenth)),
                    Kind::TargetLocked(k, r) => {
                        mem.put(name, full(k));
                        mem.target_locks.borrow_mut().insert(sha256hex(&fx.copies[*k]), *r);
                    }
                    Kind::HeldReadLocked(k, r) => {
                        mem.put(name, full(k));
                        mem.held_read_locks.borrow_mut().insert(sha256hex(&fx.copies[*k]), *r);
                    }
                }
            }
            if let Kind::Growing(k, _, after) = kind {
                if c == arrive + after {
                    mem.put(name, full(k));
                }
            }
            if let Kind::Reused(_, k2, after, brk) = kind {
                let first = mem.tried.borrow().get(name).copied();
                if first.is_some_and(|t| c == t + after) && mem.rename_locks.borrow_mut().remove(name).is_some() {
                    mem.put(name, full(k2));
                    half |= *brk;
                }
            }
            if let Kind::Online(k, after) = kind {
                let stub = format!(".{name}.icloud");
                let asked = mem.asked.borrow().get(name).copied();
                if mem.files.borrow().contains_key(&stub) && asked.is_some_and(|q| c >= q + after) {
                    mem.files.borrow_mut().remove(&stub);
                    mem.put(name, full(k));
                }
            }
        }
        if restarts.contains(&c) {
            x.e.siblings = Default::default();
        }
        let whole = mem.get(MAIN).unwrap();
        // what a half-done cycle reads is not merged: a replaced copy waits for a cycle that is
        let seen = half.then(|| mem.seen.borrow().clone());
        if half {
            mem.put(MAIN, whole[..whole.len() / 2].to_vec());
        }
        let at = T0 + 100_000 + c as i64 * 20_000;
        let r = service::cycle(&mut x.c, &mut x.e, &Fake, &mem, at, &opts()).map_err(|e| TestCaseError::fail(format!("cycle {c}: {e}")))?;
        if let Some(seen) = seen {
            prop_assert!(r.error.is_some() && !r.wrote, "cycle {}: a half-uploaded file is neither merged nor written over", c);
            *mem.seen.borrow_mut() = seen;
            mem.put(MAIN, whole);
            continue;
        }
        prop_assert!(r.error.is_none(), "cycle {}: {:?}", c, r.error);
        prop_assert!(!(c >= 60 && r.wrote), "cycle {} writes although nothing is new ({:?})", c, copies);
    }
    // every valid copy's tag is here and in the file
    let file = decode_file(&mem.get(MAIN).unwrap(), KeySource::None).unwrap();
    let in_file: BTreeSet<String> =
        file.state.get("tag").into_iter().flat_map(|m| m.values()).filter(|r| !r.del.v).filter_map(|r| r.f.get("name")?.v.as_str().map(str::to_string)).collect();
    let mut stay = BTreeSet::new();
    for (name, _, kind) in &copies {
        let ks: Vec<usize> = match kind {
            Kind::Valid(k)
            | Kind::Growing(k, ..)
            | Kind::ReadLocked(k, _)
            | Kind::RenameLocked(k, _)
            | Kind::Online(k, _)
            | Kind::TargetLocked(k, _)
            | Kind::HeldReadLocked(k, _) => vec![*k],
            Kind::Replaced(k, k2) | Kind::Reused(k, k2, ..) => vec![*k, *k2],
            Kind::Junk | Kind::OtherSet | Kind::Damaged(_) => {
                stay.insert(name.clone());
                vec![]
            }
        };
        for k in ks {
            let tag = format!("p{k}");
            prop_assert_eq!(count(&x.c, &format!("SELECT count(*) FROM tag WHERE name = '{tag}'")), 1, "{} of {} ({:?})", tag, name, copies);
            prop_assert!(in_file.contains(&tag), "{} not in the file ({:?})", tag, copies);
        }
    }
    // only the copies that cannot merge are left, and those that can never be renamed, each once
    // under a held name; all are shown; every retired file is what its name says
    let left: BTreeSet<String> = mem.siblings().unwrap().into_iter().collect();
    let mut held: BTreeSet<String> = BTreeSet::new();
    for (_, _, kind) in copies.iter().filter(|c| c.2.stuck()) {
        let (Kind::TargetLocked(k, _) | Kind::HeldReadLocked(k, _)) = kind else { continue };
        let under: Vec<&String> = left.iter().filter(|n| mem.get(n).as_deref() == Some(&fx.copies[*k][..])).collect();
        prop_assert!(under.len() == 1 && is_retiring_name(MAIN, under[0]), "copy p{} that cannot be renamed: {:?} ({:?})", k, under, copies);
        held.insert(under[0].clone());
    }
    prop_assert_eq!(&left, &stay.union(&held).cloned().collect::<BTreeSet<String>>(), "copies left ({:?})", copies);
    let (waiting, refused, list) = x.e.siblings.summary();
    prop_assert!((stay.len()..=stay.len() + held.len()).contains(&(waiting + refused)), "shown: {} + {} ({:?})", waiting, refused, copies);
    let shown: BTreeSet<String> = list.into_iter().map(|v| v.name).collect();
    prop_assert!(left.is_subset(&shown), "listed: {:?} of {:?}", shown, left);
    for n in mem.retired().unwrap() {
        prop_assert!(n.contains(&sha256hex(&mem.get(&n).unwrap())), "{} holds other bytes", n);
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 40, ..ProptestConfig::default() })]

    /// Copies that arrive late, incomplete, locked, online only, replaced after their merge, or
    /// that can never merge, with restarts in between: every mergeable copy ends up in the file
    /// and retired, the others stay and are shown, and the file is not written once all is merged.
    #[test]
    fn random_copies_all_end_up_in_the_file(seed in any::<u64>()) {
        run_copies(seed)?;
    }
}
