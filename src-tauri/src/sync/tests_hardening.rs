//! Hardening after the 0.4.0 QA round: stamps at the end of time, the cost of a capture.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::catalogue::global;
use super::engine::{key, DeviceConfig, DirtyEntry, Engine, Key, Local, Projected, Row};
use super::merge::{get, put};
use super::record::{Del, FieldState, Record};
use super::sim::MemLocal;

const T0: i64 = 1_796_774_400_000;
/// The largest stamp §4.1 accepts: no successor exists.
const LAST: &str = "4102444800000.ffff.bbbbbbbbbbbbbbbb";

fn engine() -> Engine {
    let cfg = DeviceConfig {
        device_id: "a".repeat(16),
        name: "Mac".into(),
        app: "studio".into(),
        platform: "macos".into(),
        app_version: "0.4.0".into(),
        skew_ms: 0,
        instance: "a".repeat(32),
        passphrase: None,
        salt: None,
        iter: 100_000,
        no_protect: false,
    };
    Engine::new(&cfg, global().clone(), &Value::Null)
}

fn row(v: Value) -> Row {
    v.as_object().cloned().unwrap()
}

fn last_tag(id: &str) -> Record {
    let mut f = BTreeMap::new();
    f.insert("name".to_string(), FieldState::plain(json!("fremd"), LAST));
    f.insert("createdAt".to_string(), FieldState::plain(json!(T0), LAST));
    Record { id: id.into(), del: Del { v: false, h: LAST.into() }, dh: None, f, ak: None, bt: None }
}

#[test]
fn a_record_stamped_at_the_end_of_time_cannot_crash_local_edits() {
    let mut e = engine();
    let mut l = MemLocal::default();
    let id = "t1";
    put(&mut e.mirror, "tag", last_tag(id));
    // an edit captured now: no successor of the record's stamp exists
    e.put(&mut l, "tag", id, &row(json!({"name": "neu", "createdAt": T0})), Some(T0));
    assert!(e.not_synced.contains(&key("tag", id)), "the edit stays local and is shown as not synced");
    // an edit captured before the record arrived: folding it needs a fresh stamp, which fails too
    let id2 = "t2";
    l.put_row("tag", id2, Some(row(json!({"name": "alt", "createdAt": T0}))));
    let mut d = DirtyEntry::new();
    d.insert("name".into(), format!("{T0:013}.0000.{}", "a".repeat(16)));
    l.set_dirty(&key("tag", id2), &d);
    put(&mut e.mirror, "tag", last_tag(id2));
    e.fold(&mut l, T0);
    assert!(e.not_synced.contains(&key("tag", id2)));
    assert_eq!(get(&e.mirror, "tag", id2).unwrap().f["name"].v, json!("fremd"), "the mirror is unchanged");
    // a delete of such a record does not crash either
    e.remove(&mut l, "tag", id, Some(T0 + 1));
}

/// A `Local` that counts full reads of the captured changes.
#[derive(Default)]
struct Counting {
    inner: MemLocal,
    full_reads: usize,
}

impl Local for Counting {
    fn row(&mut self, e: &str, id: &str) -> Option<Row> {
        self.inner.row(e, id)
    }
    fn put_row(&mut self, e: &str, id: &str, row: Option<Row>) {
        self.inner.put_row(e, id, row)
    }
    fn snap(&mut self, e: &str, id: &str) -> Option<Row> {
        self.inner.snap(e, id)
    }
    fn set_snap(&mut self, e: &str, id: &str, row: Option<Row>) {
        self.inner.set_snap(e, id, row)
    }
    fn project(&mut self, e: &str, id: &str, fields: Option<&Row>) -> Projected {
        self.inner.project(e, id, fields)
    }
    fn dirty(&mut self) -> Vec<(Key, DirtyEntry)> {
        self.full_reads += 1;
        self.inner.dirty()
    }
    fn dirty_of(&mut self, k: &Key) -> DirtyEntry {
        self.inner.dirty_of(k)
    }
    fn set_dirty(&mut self, k: &Key, entry: &DirtyEntry) {
        self.inner.set_dirty(k, entry)
    }
    fn undirty(&mut self, k: &Key) {
        self.inner.undirty(k)
    }
}

#[test]
fn a_capture_reads_only_the_captured_record_not_every_change() {
    let mut e = engine();
    let mut l = Counting::default();
    for i in 0..50 {
        e.capture(&mut l, &key("tag", &format!("t{i}")), &["name".to_string()], T0 + i).unwrap();
    }
    e.capture(&mut l, &key("tag", "t7"), &["createdAt".to_string()], T0 + 99).unwrap();
    assert_eq!(l.full_reads, 0, "stamping n captures must not read the whole table n times");
    assert_eq!(l.inner.dirty.len(), 50);
    assert_eq!(l.inner.dirty[7].1.len(), 2, "a later change of the same record adds its field");
}

/// Names of `Object.prototype` (`constructor`, `toString`, …) pass the name rule (§5.1). Here they
/// are ordinary unknown names (the catalogue and records are `BTreeMap`s): an unknown entity and an
/// unknown field of such a name stay in the file, and the cycle runs.
#[test]
fn names_of_object_prototype_are_ordinary_unknown_names() {
    use super::engine::{CycleOpts, Inputs};
    use super::file::{decode_file, encode_file, EncodeOpts, KeySource, PART_TARGET};
    use super::merge::State;
    const SET: &str = "55555555555555555555555555555555";
    const NAMES: [&str; 5] = ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf"];
    let h = format!("{T0:013}.0000.{}", "b".repeat(16));
    let fs = |v: Value| FieldState::plain(v, &h);
    let mut state = State::new();
    for name in NAMES {
        let mut f = BTreeMap::new();
        f.insert("a".to_string(), fs(json!(1)));
        put(&mut state, name, Record { id: "x1".into(), del: Del { v: false, h: h.clone() }, dh: None, f, ak: None, bt: None });
    }
    let note = "0".repeat(31) + "1";
    let mut f = BTreeMap::new();
    f.insert("anchor".to_string(), fs(json!({"k": "v", "ed": "LUT1912", "from": 43003016, "to": 43003016})));
    f.insert("body".to_string(), fs(json!("fremd")));
    f.insert("createdAt".to_string(), fs(json!(T0)));
    f.insert("constructor".to_string(), fs(json!("k")));
    put(&mut state, "note", Record { id: note.clone(), del: Del { v: false, h: h.clone() }, dh: None, f, ak: None, bt: None });
    let opts = EncodeOpts {
        sync_id: SET.into(),
        aliases: vec![],
        rev: 5,
        drop_epoch: 0,
        drop_acks: None,
        restart_of: None,
        written_by: "b".repeat(16),
        written_at: T0,
        enc: None,
        part_raw: PART_TARGET,
    };
    let bytes = encode_file(&state, &opts).unwrap();
    let mut e = engine();
    let mut l = MemLocal::default();
    e.link(&mut l, SET, T0);
    let (report, job) = e.cycle(&mut l, &Inputs { main: Some(bytes), ..Default::default() }, T0 + 1000, &CycleOpts::default());
    assert_eq!(report.error, None);
    let written = decode_file(&job.expect("its device record is new").bytes, KeySource::None).unwrap().state;
    for name in NAMES {
        assert_eq!(get(&written, name, "x1").map(|r| r.f["a"].v.clone()), Some(json!(1)), "{name}");
    }
    assert_eq!(get(&written, "note", &note).map(|r| r.f["constructor"].v.clone()), Some(json!("k")));
}
