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
