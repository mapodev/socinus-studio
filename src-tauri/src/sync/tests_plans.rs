//! Reading plans of both apps through a real folder (§7.10): Studio's own plans travel with their
//! spec and their days as `readings`; the phone's plans arrive read-only with their progress; the
//! first cycle after the update takes up both sides once (§12.2).

use serde_json::{json, Value};

use super::db;
use super::file::{decode_file, KeySource};
use super::merge::State;
use super::record::Del;
use super::store::{FsFile, SyncFile};
use super::tests_db::{count, create, dev, join, sync, text, Folder, T0};
use super::tests_xref::{phone_writes, record, PHONE};
use crate::user::custom_plans::{self, app, PlanPace, PlanScope, PlanSpec};
use crate::user::plans;

fn file_state(f: &FsFile) -> State {
    decode_file(&f.read().unwrap().unwrap(), KeySource::None).unwrap().state
}

fn spec(days: i64) -> PlanSpec {
    PlanSpec { v: 1, scope: PlanScope::Books { books: vec![57, 64] }, pace: PlanPace::Days { days }, weekdays: 127, start_day: 20_800, split_long: false, keep: None }
}

const PHONE_PLAN: &str = "custom:0123456789abcdef";

fn range(from: i64, to: i64) -> Value {
    json!({"canonFrom": from, "canonTo": to})
}

fn phone_plan(name: &str, readings: Value) -> Value {
    json!({"planId": PHONE_PLAN, "name": name, "abbreviation": "Ps", "origin": "custom", "readings": readings, "studioSpec": null, "sourceLabel": null, "createdAt": T0})
}

fn psalms() -> Value {
    json!([
        {"morning": [range(19_001_000, 19_002_999)], "evening": [range(20_001_000, 20_001_999)]},
        {"morning": [range(19_003_000, 19_003_999)], "evening": []},
        {"morning": [range(19_004_000, 19_004_999)]},
    ])
}

#[test]
fn studio_plans_travel_with_their_days_and_progress_between_two_studios() {
    let dir = Folder::new("plans");
    let f = dir.file();
    let (mut a, mut b) = (dev("a", None), dev("b", None));
    let plan = custom_plans::create(&a.c, "Philemon und 3. Johannes", &spec(3), true).unwrap();
    plans::set_day(&a.c, &plan.id, 1, true).unwrap();
    create(&mut a, &f, T0 + 1000);

    let s = file_state(&f);
    let r = &s["customPlan"][&format!("customPlan:{}", plan.id)];
    assert_eq!(r.f["origin"].v, json!("studio"));
    assert_eq!(r.f["planId"].v, json!(plan.id));
    assert_eq!(r.f["name"].v, json!("Philemon und 3. Johannes"));
    assert_eq!(r.f["studioSpec"].v, serde_json::to_value(&plan.spec).unwrap());
    let days = custom_plans::generate_days(&plan.spec);
    let readings = r.f["readings"].v.as_array().unwrap();
    assert_eq!(readings.len(), days.len(), "one entry per day");
    assert_eq!(readings[0]["morning"][0], range(days[0].readings[0][0], days[0].readings[0][1]));
    assert_eq!(readings[0]["evening"], json!([]));
    assert!(!s["planDay"][&format!("planDay:{}:1", plan.id)].del.v, "its progress travels as before");

    join(&mut b, &f, T0 + 2000);
    assert_eq!(custom_plans::list(&b.c).unwrap(), vec![custom_plans::CustomPlan { updated_at: custom_plans::get(&b.c, &plan.id).unwrap().updated_at, ..plan.clone() }]);
    assert_eq!(plans::get(&b.c, &plan.id).unwrap().completed.len(), 1);
    assert_eq!(count(&b.c, "SELECT count(*) FROM app_plan"), 0, "a Studio plan is no plan of the app");
    assert_eq!(count(&b.c, "SELECT count(*) FROM sync_capture"), 0, "applying captures nothing");
    assert!(!sync(&mut b, &f, T0 + 3000).wrote, "no echo");
    assert!(!sync(&mut a, &f, T0 + 4000).wrote);

    // B edits the plan; A follows, readings with it
    custom_plans::update(&b.c, &plan.id, "Zwei kurze Briefe", &spec(2), None).unwrap();
    assert!(sync(&mut b, &f, T0 + 5000).wrote);
    let s = file_state(&f);
    assert_eq!(s["customPlan"][&format!("customPlan:{}", plan.id)].f["readings"].v.as_array().unwrap().len(), 2);
    sync(&mut a, &f, T0 + 6000);
    let got = custom_plans::get(&a.c, &plan.id).unwrap();
    assert_eq!((got.name.as_str(), &got.spec), ("Zwei kurze Briefe", &spec(2)));
    assert!(!sync(&mut a, &f, T0 + 7000).wrote);

    // A deletes it: the plan and its progress go on B too
    custom_plans::delete(&a.c, &plan.id).unwrap();
    assert!(sync(&mut a, &f, T0 + 8000).wrote);
    let s = file_state(&f);
    assert!(s["customPlan"][&format!("customPlan:{}", plan.id)].del.v);
    assert!(s["planState"][&format!("planState:{}", plan.id)].del.v);
    sync(&mut b, &f, T0 + 9000);
    assert_eq!(count(&b.c, "SELECT count(*) FROM custom_plan"), 0);
    assert_eq!(count(&b.c, "SELECT count(*) FROM plan_state"), 0);
    assert_eq!(count(&b.c, "SELECT count(*) FROM plan_day"), 0);
    assert!(!sync(&mut b, &f, T0 + 10_000).wrote);
}

#[test]
fn a_phone_plan_arrives_read_only_with_its_progress_and_goes_with_its_tombstone() {
    let dir = Folder::new("plans-phone");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    let id = format!("customPlan:{PHONE_PLAN}");
    let plan = record(&id, phone_plan("Psalmen", psalms()), T0 + 3000, PHONE);
    phone_writes(&mut p, &f, "customPlan", vec![plan], T0 + 3000);
    let state = record(&format!("planState:{PHONE_PLAN}"), json!({"planId": PHONE_PLAN, "startDay": 20_800, "active": true}), T0 + 3500, PHONE);
    phone_writes(&mut p, &f, "planState", vec![state], T0 + 3500);
    let day = record(&format!("planDay:{PHONE_PLAN}:2"), json!({"planId": PHONE_PLAN, "day": 2, "completedAt": T0 + 3600}), T0 + 3600, PHONE);
    phone_writes(&mut p, &f, "planDay", vec![day], T0 + 3600);

    sync(&mut a, &f, T0 + 4000);
    let shown = app::list(&a.c).unwrap();
    assert_eq!(shown.len(), 1);
    assert_eq!((shown[0].id.as_str(), shown[0].name.as_str(), shown[0].origin.as_str()), (PHONE_PLAN, "Psalmen", "custom"));
    assert_eq!(shown[0].days.iter().map(|d| d.readings.clone()).collect::<Vec<_>>(), vec![
        vec![[19_001_000, 19_002_999], [20_001_000, 20_001_999]],
        vec![[19_003_000, 19_003_999]],
        vec![[19_004_000, 19_004_999]],
    ]);
    assert_eq!(plans::get(&a.c, PHONE_PLAN).unwrap().completed.iter().map(|d| d.day).collect::<Vec<_>>(), vec![2]);
    assert_eq!(count(&a.c, "SELECT count(*) FROM custom_plan"), 0, "never one of Studio's own");
    assert!(!sync(&mut a, &f, T0 + 5000).wrote, "the phone's plan as it is: no echo");

    // ticking a day of it in Studio goes back to the phone
    plans::set_day(&a.c, PHONE_PLAN, 1, true).unwrap();
    assert!(sync(&mut a, &f, T0 + 6000).wrote);
    let s = file_state(&f);
    assert!(!s["planDay"][&format!("planDay:{PHONE_PLAN}:1")].del.v);
    assert!(s["customPlan"][&id].f.get("readings").is_some_and(|r| r.v == psalms()), "the plan itself is untouched");

    // the phone renames it: Studio follows
    let renamed = record(&id, json!({"name": "Psalmen und Sprüche"}), T0 + 7000, PHONE);
    phone_writes(&mut p, &f, "customPlan", vec![renamed], T0 + 7000);
    sync(&mut a, &f, T0 + 8000);
    assert_eq!(text(&a.c, "SELECT name FROM app_plan"), "Psalmen und Sprüche");

    // plans Studio cannot hold wait in the mirror: readings the app would refuse, a Studio plan
    // under a phone's id, an origin of a newer version
    let bad = [
        record("customPlan:import:00000000000000a1", json!({"planId": "import:00000000000000a1", "name": "x", "origin": "import", "readings": [{"evening": []}], "createdAt": T0}), T0 + 9000, PHONE),
        record("customPlan:custom:00000000000000a2", json!({"planId": "custom:00000000000000a2", "name": "x", "origin": "studio", "readings": psalms(), "studioSpec": spec(2), "createdAt": T0}), T0 + 9000, PHONE),
        record("customPlan:import:00000000000000a3", json!({"planId": "import:00000000000000a3", "name": "x", "origin": "web", "readings": psalms(), "createdAt": T0}), T0 + 9000, PHONE),
    ];
    phone_writes(&mut p, &f, "customPlan", bad.to_vec(), T0 + 9000);
    sync(&mut a, &f, T0 + 10_000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM app_plan"), 1);
    assert_eq!(count(&a.c, "SELECT count(*) FROM custom_plan"), 0);
    let s = file_state(&f);
    assert!(bad.iter().all(|r| s["customPlan"].get(&r.id).is_some_and(|x| !x.del.v)), "kept in the file");

    // the phone deletes its plan (and its progress): gone in Studio, also without the plan's map
    // entry (a new link maps only Studio's own plans; the app's are found by their plan id)
    a.c.execute("DELETE FROM sync_map WHERE entity = 'customPlan'", []).unwrap();
    let mut gone = vec![];
    for (entity, rid) in [("customPlan", id.clone()), ("planState", format!("planState:{PHONE_PLAN}")), ("planDay", format!("planDay:{PHONE_PLAN}:1")), ("planDay", format!("planDay:{PHONE_PLAN}:2"))] {
        let mut t = record(&rid, json!({}), T0 + 11_000, PHONE);
        t.del = Del { v: true, h: t.del.h.clone() };
        gone.push((entity, t));
    }
    for (entity, t) in gone {
        phone_writes(&mut p, &f, entity, vec![t], T0 + 11_000);
    }
    sync(&mut a, &f, T0 + 12_000);
    assert_eq!(count(&a.c, "SELECT count(*) FROM app_plan"), 0);
    assert_eq!(count(&a.c, "SELECT count(*) FROM plan_state"), 0);
    assert_eq!(count(&a.c, "SELECT count(*) FROM plan_day"), 0);
    assert!(!sync(&mut a, &f, T0 + 13_000).wrote);
}

#[test]
fn the_first_cycle_after_the_update_takes_up_plans_on_both_sides_once() {
    let dir = Folder::new("plans-up");
    let f = dir.file();
    let (mut a, mut p) = (dev("a", None), dev("d", None));
    create(&mut a, &f, T0 + 1000);
    join(&mut p, &f, T0 + 2000);
    let plan = record(&format!("customPlan:{PHONE_PLAN}"), phone_plan("Psalmen", psalms()), T0 + 2500, PHONE);
    phone_writes(&mut p, &f, "customPlan", vec![plan], T0 + 3000);
    sync(&mut a, &f, T0 + 4000);
    // what an older version left: the phone's plan only in the mirror, an own plan never captured
    a.c.execute("DELETE FROM app_plan", []).unwrap();
    a.c.execute("DELETE FROM sync_map WHERE entity = 'customPlan'", []).unwrap();
    a.c.execute("DELETE FROM sync_snap WHERE entity = 'customPlan'", []).unwrap();
    db::set_enabled(&a.c, false).unwrap();
    let own = custom_plans::create(&a.c, "Philemon", &spec(2), false).unwrap();
    db::set_enabled(&a.c, true).unwrap();
    let before: Vec<&str> = super::studio::SPECS.iter().map(|s| s.entity).filter(|e| *e != "customPlan").collect();
    db::set_meta(&a.c, "projected", &json!(before)).unwrap();
    a.c.execute("DELETE FROM sync_capture", []).unwrap();

    assert!(sync(&mut a, &f, T0 + 5000).wrote, "the own plan is sent");
    let s = file_state(&f);
    assert_eq!(s["customPlan"][&format!("customPlan:{}", own.id)].f["origin"].v, json!("studio"));
    assert_eq!(app::list(&a.c).unwrap().len(), 1, "the phone's plan appears in the first cycle");
    assert!(!sync(&mut a, &f, T0 + 6000).wrote, "once only");
}
