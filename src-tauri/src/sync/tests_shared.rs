//! Format 1.1 through a real folder: verse lists as collections, preferences (§7.4) and reading
//! places (§7.6) between two Studios — round trip, nothing echoes, nothing is written once both
//! hold the same state.

use serde_json::{json, Map, Value};

use super::anchor::tests::Fake;
use super::db;
use super::engine::Engine;
use super::file::{decode_file, KeySource};
use super::place;
use super::prefs;
use super::store::SyncFile;
use super::tests_db::{count, create, dev, join, sync, text, Dev, Folder, T0};
use crate::user::{model, Anchor};

/// A local edit outside the capture triggers, saved as `runtime::quiet_edit` saves it: the state
/// only, because a local edit never changes the mirror (checked here).
fn edit<T>(d: &mut Dev, f: impl FnOnce(&mut Engine, &mut db::DbLocal<'_>) -> T) -> T {
    let before = d.e.mirror.clone();
    let cat = d.e.cat.clone();
    let tx = d.c.transaction().unwrap();
    let mut l = db::DbLocal { c: &tx, content: &Fake, cat: &cat };
    let out = f(&mut d.e, &mut l);
    assert!(d.e.mirror == before, "a local edit leaves the mirror alone");
    db::save_state(&tx, &d.e).unwrap();
    tx.commit().unwrap();
    out
}

fn file_state(f: &super::store::FsFile) -> super::merge::State {
    decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap().state
}

fn verse(c: i64) -> Anchor {
    Anchor::Bible { version: None, canon_from: c, canon_to: c, word_from: None, word_to: None }
}

#[test]
fn a_verse_list_saved_from_the_hit_analysis_is_a_collection_with_anchor_items() {
    let dir = Folder::new("lists");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    // what "Save result as verse list" sends: edition-less verses and runs of verses
    let anchors = vec![verse(43_003_016), Anchor::Bible { version: None, canon_from: 45_008_028, canon_to: 45_008_030, word_from: None, word_to: None }, verse(1_001_001)];
    model::create_collection_with_items(&a.c, "Gnade (Treffer)", "", &anchors).unwrap();
    assert!(sync(&mut a, &f, T0 + 2000).wrote);
    let s = file_state(&f);
    let lists: Vec<_> = s["collection"].values().collect();
    assert_eq!(lists.len(), 1);
    assert_eq!(lists[0].f["name"].v, json!("Gnade (Treffer)"));
    let items: Vec<_> = s["collectionItem"].values().filter(|r| !r.del.v).collect();
    assert_eq!(items.len(), 3);
    for r in &items {
        assert_eq!(r.f["collection"].v, json!(lists[0].id), "items point to the list by its uid");
        assert_eq!(r.f["anchor"].v["k"], json!("v"));
        assert!(r.f.get("ref").is_none_or(|x| x.v.is_null()), "anchor items, not record references");
        assert!(super::hlc::is_hex(&r.id, 32), "anchor items have uids (§8.3)");
    }
    let mut ranges: Vec<(i64, i64)> = items.iter().map(|r| (r.f["anchor"].v["from"].as_i64().unwrap(), r.f["anchor"].v["to"].as_i64().unwrap())).collect();
    ranges.sort();
    assert_eq!(ranges, vec![(1_001_001, 1_001_001), (43_003_016, 43_003_016), (45_008_028, 45_008_030)]);
    // the other device shows the same list; applying echoes nothing
    join(&mut b, &f, T0 + 3000);
    assert_eq!(text(&b.c, "SELECT name FROM collection"), "Gnade (Treffer)");
    assert_eq!(count(&b.c, "SELECT count(*) FROM collection_item"), 3);
    assert_eq!(count(&b.c, "SELECT count(*) FROM collection_item WHERE canon_from = 45008028 AND canon_to = 45008030 AND version IS NULL"), 1);
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_capture"), 0);
    assert!(!sync(&mut b, &f, T0 + 4000).wrote);
    assert!(!sync(&mut a, &f, T0 + 5000).wrote);
    // removing one passage on B removes it on A
    b.c.execute("DELETE FROM collection_item WHERE canon_from = 1001001", []).unwrap();
    assert!(sync(&mut b, &f, T0 + 6000).wrote);
    sync(&mut a, &f, T0 + 7000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM collection_item"), 2);
    assert!(!sync(&mut a, &f, T0 + 8000).wrote);
    assert!(!sync(&mut b, &f, T0 + 9000).wrote);
}

fn values(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}

#[test]
fn preferences_travel_both_ways_and_echo_nothing() {
    let dir = Folder::new("prefs");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    let mine = values(json!({
        "shared.bibleByLang.de": "ELB1905", "shared.redLetters": false, "shared.fontStep": 2, "studio.reader.headings": false,
        "studio.speech": {"rateMilli": 1250, "continueChapters": true, "headings": false},
        // never synced: an app key, an unknown key, a fraction
        "app.contentLanguage": "pl", "studio.theme": "dark", "studio.appearance": {"leading": 1.7},
    }));
    assert_eq!(edit(&mut a, |e, l| prefs::record(e, l, &mine, false, T0 + 1500)), 5);
    assert_eq!(edit(&mut a, |e, l| prefs::record(e, l, &mine, false, T0 + 1600)), 0, "the same values again are no change");
    // not synced yet (offline, quit before the cycle): the values read back are the new ones
    let here = prefs::applicable(&a.c, &a.e.mirror, &a.e.cat);
    assert_eq!((here.len(), &here["shared.fontStep"]), (5, &json!(2)));
    assert!(sync(&mut a, &f, T0 + 2000).wrote);
    let s = file_state(&f);
    assert_eq!(s["pref"].len(), 5);
    assert_eq!(s["pref"]["pref:shared.fontStep"].f["value"].v, json!(2));
    // B joins: the file's values win, B's own keys only fill what is missing
    join(&mut b, &f, T0 + 3000);
    b.e.quiet_changed.clear();
    let got = prefs::applicable(&b.c, &b.e.mirror, &b.e.cat);
    assert_eq!(got.len(), 5);
    assert_eq!(got["shared.bibleByLang.de"], json!("ELB1905"));
    let b_local = values(json!({"shared.bibleByLang.de": "LUT1912", "shared.markColor": "teal"}));
    assert_eq!(edit(&mut b, |e, l| prefs::record(e, l, &b_local, true, T0 + 3100)), 1, "only the missing key");
    assert!(sync(&mut b, &f, T0 + 4000).wrote);
    sync(&mut a, &f, T0 + 5000);
    assert_eq!(prefs::applicable(&a.c, &a.e.mirror, &a.e.cat)["shared.markColor"], json!("teal"));
    assert_eq!(prefs::applicable(&a.c, &a.e.mirror, &a.e.cat)["shared.bibleByLang.de"], json!("ELB1905"));
    assert_eq!(db::dirty_count(&a.c).unwrap(), 0);
    assert!(!sync(&mut a, &f, T0 + 6000).wrote);
    assert!(!sync(&mut b, &f, T0 + 7000).wrote);
    // A changes a value, B gets it; B then goes back to the old value: still a change
    edit(&mut a, |e, l| prefs::record(e, l, &values(json!({"shared.redLetters": true})), false, T0 + 8000));
    sync(&mut a, &f, T0 + 8100);
    b.e.quiet_changed.clear();
    let r = sync(&mut b, &f, T0 + 8200);
    assert_eq!(r.applied, 0, "a preference refreshes no view");
    assert!(b.e.quiet_changed.contains("pref"), "but tells the preference bridge");
    assert_eq!(prefs::applicable(&b.c, &b.e.mirror, &b.e.cat)["shared.redLetters"], json!(true));
    assert!(!sync(&mut b, &f, T0 + 8300).wrote, "applying echoes nothing");
    assert_eq!(edit(&mut b, |e, l| prefs::record(e, l, &values(json!({"shared.redLetters": false})), false, T0 + 9000)), 1);
    sync(&mut b, &f, T0 + 9100);
    sync(&mut a, &f, T0 + 9200);
    assert_eq!(prefs::applicable(&a.c, &a.e.mirror, &a.e.cat)["shared.redLetters"], json!(false));
    assert!(!sync(&mut a, &f, T0 + 9300).wrote);
    assert!(!sync(&mut b, &f, T0 + 9400).wrote);
    // a Studio linked on 0.4.0 kept preferences in the mirror only: they still apply
    b.c.execute("DELETE FROM sync_local WHERE entity = 'pref'", []).unwrap();
    let old = prefs::applicable(&b.c, &b.e.mirror, &b.e.cat);
    assert_eq!((old.len(), &old["shared.redLetters"]), (6, &json!(false)));
    assert_eq!(edit(&mut b, |e, l| prefs::record(e, l, &old, true, T0 + 9500)), 0, "and are not filled again");
}

fn place_at(d: &mut Dev, c: i64, at: i64) -> bool {
    let wire = json!({"k": "v", "ed": "LUT1912", "from": c, "to": c});
    edit(d, |e, l| place::record(e, l, wire, at))
}

fn offer(d: &Dev) -> Option<(String, i64)> {
    place::offer(&d.e.mirror, &d.e.device_id, &d.e.cat).map(|r| (r.id.clone(), r.f["anchor"].v["from"].as_i64().unwrap()))
}

#[test]
fn reading_places_are_offered_to_the_other_device_only() {
    let dir = Folder::new("places");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut b, &f, T0 + 1500);
    assert!(place_at(&mut a, 43_003_016, T0 + 2000));
    assert!(!place_at(&mut a, 43_003_016, T0 + 2100), "the same place again is no change");
    assert!(sync(&mut a, &f, T0 + 2500).wrote);
    let s = file_state(&f);
    let rec = &s["lastRead"][&format!("lastRead:{}", a.e.device_id)];
    assert_eq!(rec.f["anchor"].v, json!({"k": "v", "ed": "LUT1912", "from": 43_003_016, "to": 43_003_016}));
    assert_eq!(rec.f["updatedAt"].v, json!(T0 + 2000));
    assert_eq!(offer(&a), None, "never one's own place");
    b.e.quiet_changed.clear();
    let r = sync(&mut b, &f, T0 + 3000);
    assert_eq!(r.applied, 0, "a place refreshes no view");
    assert!(b.e.quiet_changed.contains("lastRead"));
    assert_eq!(offer(&b), Some((format!("lastRead:{}", a.e.device_id), 43_003_016)));
    assert_eq!(count(&b.c, "SELECT count(*) FROM bookmark") + count(&b.c, "SELECT count(*) FROM history"), 0, "a place is no row of the reader");
    assert!(!sync(&mut b, &f, T0 + 3100).wrote, "applying a place echoes nothing");
    // B follows the offer: its own place is newer and the same, the offer ends on both sides
    place_at(&mut b, 43_003_016, T0 + 4000);
    sync(&mut b, &f, T0 + 4100);
    assert_eq!(offer(&b), None);
    sync(&mut a, &f, T0 + 4200);
    assert_eq!(offer(&a), None, "the same place on the other device is no offer");
    // B reads on: A is offered B's place
    place_at(&mut b, 45_008_028, T0 + 5000);
    sync(&mut b, &f, T0 + 5100);
    sync(&mut a, &f, T0 + 5200);
    assert_eq!(offer(&a), Some((format!("lastRead:{}", b.e.device_id), 45_008_028)));
    // A reads later elsewhere: nothing to offer on A, A's place offered on B
    place_at(&mut a, 19_023_001, T0 + 6000);
    sync(&mut a, &f, T0 + 6100);
    sync(&mut b, &f, T0 + 6200);
    assert_eq!(offer(&a), None);
    assert_eq!(offer(&b).map(|x| x.1), Some(19_023_001));
    assert!(!sync(&mut a, &f, T0 + 6300).wrote);
    assert!(!sync(&mut b, &f, T0 + 6400).wrote);
    // a forgotten device is never offered
    let id = format!("device:{}", a.e.device_id);
    edit(&mut b, |e, l| e.capture(l, &super::engine::key("device", &id), &["$del".to_string()], T0 + 7000).unwrap());
    sync(&mut b, &f, T0 + 7100);
    assert_eq!(offer(&b), None);
}
