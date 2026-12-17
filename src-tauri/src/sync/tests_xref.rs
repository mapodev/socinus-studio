//! Format 1.2 through a real folder: own cross references and chains (§7.7) between two Studios
//! and a phone of minor 1, and the one-time step for newly projected entities (§12.2).

use std::collections::BTreeMap;

use rusqlite::params;
use serde_json::{json, Value};

use super::db;
use super::file::{decode_file, KeySource};
use super::merge::{get, put, State};
use super::record::{Del, FieldState, Record};
use super::store::{FsFile, SyncFile};
use super::tests_db::{count, create, dev, join, sync, text, Dev, Folder, T0};
use crate::user::crosslinks::{self, ChainInput, LinkInput, MemberInput};

pub(super) const PHONE: &str = "dddddddddddddddd";

fn file_state(f: &FsFile) -> State {
    decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap().state
}

/// A record as another device wrote it (stamped by `author` at `ms`).
pub(super) fn record(id: &str, fields: Value, ms: i64, author: &str) -> Record {
    let h = format!("{ms:013}.0000.{author}");
    let f: BTreeMap<String, FieldState> = fields.as_object().unwrap().iter().map(|(k, v)| (k.clone(), FieldState::plain(v.clone(), h.clone()))).collect();
    Record { id: id.into(), del: Del { v: false, h }, dh: None, f, ak: None, bt: None }
}

/// What a phone sends: `d` takes the records into its mirror (it does not project them itself)
/// and writes them with its next cycle.
pub(super) fn phone_writes(d: &mut Dev, f: &FsFile, entity: &str, recs: Vec<Record>, at: i64) {
    let before = d.e.mirror.clone();
    for r in recs {
        let merged = match get(&d.e.mirror, entity, &r.id) {
            Some(old) => super::merge::merge_record(old, &r),
            None => r,
        };
        put(&mut d.e.mirror, entity, merged);
    }
    db::save_engine(&d.c, &d.e, &before).unwrap();
    assert!(sync(d, f, at).wrote, "the phone's records reach the file");
}

fn link(from: [i64; 2], to: [i64; 2]) -> LinkInput {
    LinkInput { from, to, kind: String::new(), label: String::new(), note: String::new() }
}

fn member(a: i64, b: i64, note: &str) -> MemberInput {
    MemberInput { range: [a, b], note: note.into() }
}

#[test]
fn links_and_chains_travel_between_two_studios_without_echo() {
    let dir = Folder::new("xref");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    let mut l = link([43_003_016, 43_003_016], [45_005_008, 45_005_008]);
    l.kind = "parallel".into();
    l.label = "Liebe Gottes".into();
    l.note = "Gott liebt zuerst".into();
    let made = crosslinks::create_link(&a.c, &l).unwrap().link;
    let chain = crosslinks::create_chain(
        &a.c,
        &ChainInput { title: "Christus und der Vater".into(), intro: "Unterordnung".into(), members: vec![member(43_014_028, 43_014_028, "größer"), member(46_015_028, 46_015_028, "")] },
    )
    .unwrap();
    create(&mut a, &f, T0 + 1000);
    let s = file_state(&f);
    let x = s["userXref"].values().next().unwrap();
    assert_eq!(x.f["from"].v, json!([43_003_016, 43_003_016]));
    assert_eq!(x.f["kind"].v, json!("parallel"));
    assert_eq!(x.f["label"].v, json!("Liebe Gottes"));
    let ch = s["xrefChain"].values().next().unwrap();
    assert_eq!(ch.f["title"].v, json!("Christus und der Vater"));
    assert_eq!(s["xrefChainItem"].len(), 2);
    for it in s["xrefChainItem"].values() {
        assert_eq!(it.f["chain"].v, json!(ch.id), "items point to their chain by uid");
    }

    join(&mut b, &f, T0 + 2000);
    assert_eq!(text(&b.c, "SELECT kind || '|' || label || '|' || note FROM cross_link"), "parallel|Liebe Gottes|Gott liebt zuerst");
    let got = crosslinks::get_chain(&b.c, crosslinks::list_chains(&b.c).unwrap()[0].id).unwrap();
    assert_eq!(got.title, "Christus und der Vater");
    assert_eq!(got.members.iter().map(|m| m.range[0]).collect::<Vec<_>>(), vec![43_014_028, 46_015_028]);
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_capture"), 0, "applying captures nothing");
    assert!(!sync(&mut b, &f, T0 + 3000).wrote);
    assert!(!sync(&mut a, &f, T0 + 4000).wrote);

    // B reorders the chain and edits the link; A follows
    let bc = crosslinks::get_chain(&b.c, got.id).unwrap();
    let ids: Vec<i64> = bc.members.iter().rev().map(|m| m.id).collect();
    crosslinks::reorder_members(&b.c, bc.id, &ids).unwrap();
    let bl = crosslinks::all_links(&b.c).unwrap()[0].clone();
    let mut edit = link(bl.from, bl.to);
    edit.kind = "theme".into();
    edit.label = "Liebe".into();
    edit.note = bl.note.clone();
    crosslinks::update_link(&b.c, bl.id, &edit).unwrap();
    assert!(sync(&mut b, &f, T0 + 5000).wrote);
    sync(&mut a, &f, T0 + 6000);
    let ac = crosslinks::get_chain(&a.c, chain.id).unwrap();
    assert_eq!(ac.members.iter().map(|m| m.range[0]).collect::<Vec<_>>(), vec![46_015_028, 43_014_028], "the new order arrives");
    assert_eq!(crosslinks::get_link(&a.c, made.id).unwrap().kind, "theme");
    assert!(!sync(&mut a, &f, T0 + 7000).wrote);

    // deleting the chain on A removes it and its passages on B; deleting the link too
    crosslinks::delete_chain(&a.c, chain.id).unwrap();
    crosslinks::delete_link(&a.c, made.id).unwrap();
    assert!(sync(&mut a, &f, T0 + 8000).wrote);
    let s = file_state(&f);
    assert!(s["xrefChainItem"].values().all(|r| r.del.v), "the deleter buries every passage of the chain");
    sync(&mut b, &f, T0 + 9000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM chain"), 0);
    assert_eq!(count(&b.c, "SELECT count(*) FROM chain_member"), 0);
    assert_eq!(count(&b.c, "SELECT count(*) FROM cross_link"), 0);
    assert!(!sync(&mut b, &f, T0 + 10_000).wrote);
}

#[test]
fn a_phone_link_without_type_arrives_and_an_unknown_type_is_kept() {
    let dir = Folder::new("xref-phone");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    // a phone of minor 1: no kind, no label
    let old = record("0000000000000000000000000000000a", json!({"from": [1_001_001, 1_001_001], "to": [43_001_001, 43_001_003], "note": "Im Anfang", "createdAt": T0}), T0 + 3000, PHONE);
    // a newer device: a type this Studio does not know
    let newer = record(
        "0000000000000000000000000000000b",
        json!({"from": [23_053_005, 23_053_005], "to": [40_008_017, 40_008_017], "createdAt": T0, "kind": "prophecy", "label": "Heilung"}),
        T0 + 3000,
        PHONE,
    );
    // one link across books, which Studio's panel cannot hold
    let wide = record("0000000000000000000000000000000c", json!({"from": [1_001_001, 2_001_001], "to": [43_001_001, 43_001_001], "createdAt": T0}), T0 + 3000, PHONE);
    phone_writes(&mut p, &f, "userXref", vec![old, newer, wide], T0 + 4000);
    sync(&mut a, &f, T0 + 5000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM cross_link"), 2, "the link across books waits in the mirror");
    assert_eq!(text(&a.c, "SELECT kind || '|' || label || '|' || note FROM cross_link WHERE from_canon = 1001001"), "||Im Anfang");
    assert_eq!(text(&a.c, "SELECT kind || '|' || label FROM cross_link WHERE from_canon = 23053005"), "|Heilung", "an unknown type shows as none");
    assert!(!sync(&mut a, &f, T0 + 6000).wrote, "showing a type as none is no change");

    // editing the label keeps the unknown type in the record
    let id: i64 = a.c.query_row("SELECT id FROM cross_link WHERE from_canon = 23053005", [], |r| r.get(0)).unwrap();
    let cur = crosslinks::get_link(&a.c, id).unwrap();
    let mut e = link(cur.from, cur.to);
    e.label = "Heilung durch Wunden".into();
    crosslinks::update_link(&a.c, id, &e).unwrap();
    assert!(sync(&mut a, &f, T0 + 7000).wrote);
    let s = file_state(&f);
    let r = &s["userXref"]["0000000000000000000000000000000b"];
    assert_eq!(r.f["label"].v, json!("Heilung durch Wunden"));
    assert_eq!(r.f["kind"].v, json!("prophecy"), "the newer type survives an edit on an older device");
    assert!(!s["userXref"]["0000000000000000000000000000000c"].del.v, "the unprojected link stays in the file");

    // the phone's chain items wait for their chain and appear with it
    let ch = "000000000000000000000000000000d1";
    let item = record("000000000000000000000000000000d2", json!({"chain": ch, "range": [43_014_028, 43_014_028], "position": 0}), T0 + 8000, PHONE);
    phone_writes(&mut p, &f, "xrefChainItem", vec![item], T0 + 8000);
    sync(&mut a, &f, T0 + 9000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM chain_member"), 0, "no chain yet: the passage is pending");
    let chain = record(ch, json!({"title": "Gottes Sohn", "createdAt": T0}), T0 + 10_000, PHONE);
    phone_writes(&mut p, &f, "xrefChain", vec![chain], T0 + 10_000);
    sync(&mut a, &f, T0 + 11_000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM chain_member m JOIN chain c ON c.id = m.chain_id WHERE c.title = 'Gottes Sohn'"), 1);
}

#[test]
fn the_first_cycle_after_the_update_takes_up_links_on_both_sides_once() {
    let dir = Folder::new("xref-up");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    // links of the phone that a Studio of minor 1 kept in its mirror without showing them
    let same = record("000000000000000000000000000000e1", json!({"from": [45_005_008, 45_005_008], "to": [43_003_016, 43_003_016], "note": "vom Telefon", "createdAt": T0}), T0 + 2500, PHONE);
    let other = record("000000000000000000000000000000e2", json!({"from": [19_023_001, 19_023_001], "to": [43_010_011, 43_010_011], "createdAt": T0}), T0 + 2500, PHONE);
    phone_writes(&mut p, &f, "userXref", vec![same, other], T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    // what an older version left: the records in the mirror, own links outside the capture
    // (imported from the phone's backup, the reverse of one of its links) and no projection
    a.c.execute("DELETE FROM cross_link", []).unwrap();
    a.c.execute("DELETE FROM sync_map WHERE entity = 'userXref'", []).unwrap();
    a.c.execute("DELETE FROM sync_snap WHERE entity = 'userXref'", []).unwrap();
    db::set_enabled(&a.c, false).unwrap();
    crosslinks::create_link(&a.c, &link([43_003_016, 43_003_016], [45_005_008, 45_005_008])).unwrap();
    crosslinks::create_link(&a.c, &link([1_001_001, 1_001_001], [43_001_001, 43_001_001])).unwrap();
    db::set_enabled(&a.c, true).unwrap();
    a.c.execute("DELETE FROM sync_meta WHERE key = 'projected'", []).unwrap();
    a.c.execute("DELETE FROM sync_capture", []).unwrap();
    let pending_before = a.e.pending.len();

    assert!(sync(&mut a, &f, T0 + 5000).wrote, "the own link nobody had is sent");
    assert_eq!(count(&a.c, "SELECT count(*) FROM cross_link"), 3, "one link matched, one from the phone, one own");
    let matched: String = a.c.query_row("SELECT m.id FROM sync_map m JOIN cross_link l ON CAST(l.id AS TEXT) = m.lkey WHERE m.entity = 'userXref' AND l.from_canon IN (43003016, 45005008)", [], |r| r.get(0)).unwrap();
    assert_eq!(matched, "000000000000000000000000000000e1", "the reverse link is the phone's link (§8.2)");
    // the own row was made after the phone's edit: its values win, stamped at its time (§8.2)
    assert_eq!(text(&a.c, "SELECT note FROM cross_link WHERE from_canon IN (43003016, 45005008)"), "");
    assert_eq!(count(&a.c, "SELECT count(*) FROM cross_link WHERE from_canon = 19023001"), 1);
    let s = file_state(&f);
    assert_eq!(s["userXref"].len(), 3);
    assert_eq!(s["userXref"]["000000000000000000000000000000e1"].f["note"].v, json!(""));
    let projected: Value = db::meta(&a.c, "projected").unwrap().unwrap();
    assert!(projected.as_array().unwrap().contains(&json!("xrefChainItem")));
    assert_eq!(a.e.pending.len(), pending_before, "nothing left pending");
    // once only
    assert!(!sync(&mut a, &f, T0 + 6000).wrote);
    let n: i64 = a.c.query_row("SELECT count(*) FROM cross_link", params![], |r| r.get(0)).unwrap();
    assert_eq!(n, 3);
}
