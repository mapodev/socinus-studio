//! §10.4 at join and re-join: the syncId is in the cleartext header, so anyone who can write to
//! the folder can put a plaintext file of an encrypted set in place. No join, re-join or join
//! after an unlink may take it as the set's file: the device would write all its data
//! unencrypted from then on.

use super::anchor::tests::Fake;
use super::db;
use super::engine::{Inputs, Report};
use super::service;
use super::store::SyncFile;
use super::tests_db::{count, create, dev, fill, sync, Dev, Folder, T0};
use crate::user::{backup, UserError};

const PASS: &str = "geheim1234";
const OTHER_SET: &str = "77777777777777777777777777777777";

/// A plaintext file of the set `create` makes (same syncId), as anyone with write access could
/// make it, with a foreign device's entries.
fn plaintext_of_the_set(tag: &str, at: i64) -> Vec<u8> {
    let dir = Folder::new(tag);
    let f = dir.file();
    let mut x = dev("e", None);
    fill(&x.c);
    create(&mut x, &f, at);
    f.read().unwrap().unwrap()
}

fn refused(r: Result<Report, UserError>) -> bool {
    matches!(r, Err(UserError::Invalid(code)) if code == "E_DOWNGRADE")
}

fn linked_records(d: &Dev) -> i64 {
    count(&d.c, "SELECT count(*) FROM sync_record")
}

#[test]
fn a_rejoin_after_a_restore_refuses_a_plaintext_file_of_the_set() {
    let dir = Folder::new("dg-rejoin");
    let f = dir.file();
    let mut a = dev("a", Some(PASS));
    fill(&a.c);
    let old = backup::collect(&a.c).unwrap();
    create(&mut a, &f, T0 + 1000);
    let encrypted = f.read().unwrap().unwrap();
    let plain = plaintext_of_the_set("dg-rejoin-x", T0 + 1500);
    backup::restore(&mut a.c, &old, backup::ImportMode::Replace).unwrap();
    // the plaintext file lies in place when the re-join reads
    f.write(&plain).unwrap();
    let r = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs { main: Some(plain.clone()), ..Default::default() }, T0 + 3000).unwrap();
    assert_eq!(r, Some("E_DOWNGRADE"));
    assert!(db::meta(&a.c, "rejoin").unwrap().is_some(), "the request stays");
    // the re-join read the encrypted file, its first cycle meets the plaintext one
    let r = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs { main: Some(encrypted.clone()), ..Default::default() }, T0 + 4000).unwrap();
    assert_eq!(r, Some("E_DOWNGRADE"));
    assert!(db::meta(&a.c, "rejoin").unwrap().is_some(), "the request stays");
    assert_eq!(f.read().unwrap().unwrap(), plain, "nothing written into the plaintext file");
    // control: the set's own file in place, the re-join goes through
    f.write(&encrypted).unwrap();
    let r = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs { main: Some(encrypted), ..Default::default() }, T0 + 5000).unwrap();
    assert_eq!(r, None);
    assert!(db::meta(&a.c, "rejoin").unwrap().is_none());
}

#[test]
fn a_join_refuses_a_plaintext_file_put_in_place_after_the_preview() {
    let dir = Folder::new("dg-preview");
    let f = dir.file();
    let mut a = dev("a", Some(PASS));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    // the preview showed an encrypted file, so the user entered the passphrase; then the file
    // was replaced, and the confirmation reads the plaintext one
    let plain = plaintext_of_the_set("dg-preview-x", T0 + 1500);
    f.write(&plain).unwrap();
    let mut b = dev("b", Some(PASS));
    let dec = b.e.decode(&plain).unwrap();
    assert!(dec.header.enc.is_none(), "a plaintext file decodes with any passphrase");
    let r = service::link(&mut b.c, &mut b.e, &Fake, &f, &dec.header.sync_id, Some(&dec), T0 + 2000);
    assert!(refused(r), "joined a plaintext file the user took for an encrypted one");
    assert_eq!(linked_records(&b), 0, "nothing linked");
    assert_eq!(f.read().unwrap().unwrap(), plain, "nothing written");
}

#[test]
fn the_first_cycle_of_a_join_keeps_the_encryption_of_the_decoded_file() {
    let dir = Folder::new("dg-first");
    let f = dir.file();
    let mut a = dev("a", Some(PASS));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    let mut b = dev("b", Some(PASS));
    let dec = b.e.decode(&f.read().unwrap().unwrap()).unwrap();
    assert!(dec.header.enc.is_some());
    // replaced between the join's read and the read of its first cycle
    let plain = plaintext_of_the_set("dg-first-x", T0 + 1500);
    f.write(&plain).unwrap();
    let r = service::link(&mut b.c, &mut b.e, &Fake, &f, &dec.header.sync_id, Some(&dec), T0 + 2000);
    assert!(refused(r), "the first cycle took the plaintext file as the expectation");
    assert_eq!(f.read().unwrap().unwrap(), plain, "nothing written");
}

#[test]
fn joining_again_after_an_unlink_refuses_a_plaintext_file_of_the_encrypted_set() {
    let dir = Folder::new("dg-unlink");
    let f = dir.file();
    let mut a = dev("a", Some(PASS));
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    let plain = plaintext_of_the_set("dg-unlink-x", T0 + 1500);
    f.write(&plain).unwrap();
    assert_eq!(sync(&mut a, &f, T0 + 2000).error, Some("E_DOWNGRADE"), "the cycle warns");
    // the user unlinks (the link state stays, as `runtime::unlink` leaves it) and opens the file
    // again; the preview shows no encryption, so no passphrase is given
    db::set_enabled(&a.c, false).unwrap();
    a.c.execute("DELETE FROM sync_meta WHERE key = 'config'", []).unwrap();
    let mut again = Dev { c: a.c, e: dev("d", None).e };
    let dec = again.e.decode(&plain).unwrap();
    let r = service::link(&mut again.c, &mut again.e, &Fake, &f, &dec.header.sync_id, Some(&dec), T0 + 3000);
    assert!(refused(r), "joined a plaintext file of a set this installation knew as encrypted");
    assert_eq!(f.read().unwrap().unwrap(), plain, "nothing written");
    assert!(db::stored_link(&again.c).unwrap().is_some_and(|(_, _, enc)| matches!(enc, Some(Some(_)))), "the old link state is kept");
    // a plaintext file of another set is joined as usual
    let other = Folder::new("dg-unlink-other");
    let g = other.file();
    let mut x = dev("c", None);
    service::link(&mut x.c, &mut x.e, &Fake, &g, OTHER_SET, None, T0 + 4000).unwrap();
    let dec = again.e.decode(&g.read().unwrap().unwrap()).unwrap();
    service::link(&mut again.c, &mut again.e, &Fake, &g, OTHER_SET, Some(&dec), T0 + 5000).unwrap();
    assert!(again.e.enc_expected.as_ref().is_some_and(Option::is_none), "linked to the plaintext set");
}

#[test]
fn a_plaintext_set_is_joined_and_rejoined_as_before() {
    let dir = Folder::new("dg-plain");
    let f = dir.file();
    let mut a = dev("a", None);
    fill(&a.c);
    let old = backup::collect(&a.c).unwrap();
    create(&mut a, &f, T0 + 1000);
    let mut b = dev("b", None);
    let dec = b.e.decode(&f.read().unwrap().unwrap()).unwrap();
    service::link(&mut b.c, &mut b.e, &Fake, &f, &dec.header.sync_id, Some(&dec), T0 + 2000).unwrap();
    assert!(b.e.enc_expected.as_ref().is_some_and(Option::is_none));
    backup::restore(&mut a.c, &old, backup::ImportMode::Replace).unwrap();
    let bytes = f.read().unwrap().unwrap();
    let r = service::rejoin(&mut a.c, &mut a.e, &Fake, &f, &Inputs { main: Some(bytes), ..Default::default() }, T0 + 3000).unwrap();
    assert_eq!(r, None);
}

#[test]
fn an_encrypted_file_in_place_of_a_plaintext_set_is_refused_too() {
    let dir = Folder::new("dg-up");
    let f = dir.file();
    let mut a = dev("a", None);
    fill(&a.c);
    create(&mut a, &f, T0 + 1000);
    // another passphrase, salt and iteration count of someone else's choosing
    let other = Folder::new("dg-up-x");
    let g = other.file();
    let mut x = dev("c", Some("fremd56789"));
    create(&mut x, &g, T0 + 1500);
    f.write(&g.read().unwrap().unwrap()).unwrap();
    assert_eq!(sync(&mut a, &f, T0 + 2000).error, Some("E_DOWNGRADE"));
}
