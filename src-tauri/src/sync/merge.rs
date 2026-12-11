//! The merge (§5.3): a join over record states, plus states, state hashes (§5.6), text
//! conflict copies (§5.5) and the revive repair (§5.4).

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};

use super::canon::{canon, canon_key, cmp_utf16, safe_int, sha256hex};
use super::catalogue::Catalogue;
use super::hlc::author;
use super::ids::conflict_id;
use super::record::{covered, expanded, Del, FieldState, Record, SeenText};

/// A state: entity → id → record. Entity names and ids are ASCII (§5.1, §8), so the map order is
/// the spec's string order.
pub type State = BTreeMap<String, BTreeMap<String, Record>>;

pub fn get<'a>(s: &'a State, entity: &str, id: &str) -> Option<&'a Record> {
    s.get(entity)?.get(id)
}

pub fn put(s: &mut State, entity: &str, r: Record) {
    s.entry(entity.to_string()).or_default().insert(r.id.clone(), r);
}

/// §5.3 total order of field states: counter class, `h`, repaired, `o`, canonical value, `pb`.
pub fn field_order(a: &FieldState, b: &FieldState) -> Ordering {
    a.m.cmp(&b.m)
        .then_with(|| a.h.cmp(&b.h))
        .then_with(|| a.o.is_some().cmp(&b.o.is_some()))
        .then_with(|| a.o.as_deref().unwrap_or("").cmp(b.o.as_deref().unwrap_or("")))
        .then_with(|| cmp_utf16(&canon_key(&a.v), &canon_key(&b.v)))
        .then_with(|| a.pb.as_deref().unwrap_or("").cmp(b.pb.as_deref().unwrap_or("")))
}

/// §5.3 step 3 for one field present on both sides.
pub fn merge_field(a: &FieldState, b: &FieldState) -> FieldState {
    if let (Some(m), true) = (a.m, a.m == b.m) {
        let vs: Vec<i64> = [&a.v, &b.v].into_iter().filter_map(safe_int).collect();
        let v = match m {
            super::record::Counter::Max => vs.iter().max(),
            super::record::Counter::Min => vs.iter().min(),
        };
        return FieldState { v: v.map_or(Value::Null, |x| json!(x)), h: a.h.clone().max(b.h.clone()), o: None, pb: None, m: Some(m) };
    }
    if field_order(a, b) != Ordering::Less {
        a.clone()
    } else {
        b.clone()
    }
}

/// §5.5: per-field union of the texts deleters had seen (the larger by `o`, then `pb`).
fn merge_bt<'a>(bts: impl Iterator<Item = &'a BTreeMap<String, SeenText>>) -> BTreeMap<String, SeenText> {
    let mut out: BTreeMap<String, SeenText> = BTreeMap::new();
    for bt in bts {
        for (n, x) in bt {
            let key = |s: &SeenText| (s.o.clone(), s.pb.clone().unwrap_or_default());
            if out.get(n).is_none_or(|cur| key(x) > key(cur)) {
                out.insert(n.clone(), x.clone());
            }
        }
    }
    out
}

fn filter_covered(r: &mut Record) {
    let cover = if r.del.v { Some(r.del.h.clone()) } else { r.dh.clone() };
    if let Some(c) = cover {
        r.f.retain(|_, fs| !covered(fs, &c));
    }
}

/// §5.1 normal form of a record state given from outside (vectors, local deltas).
pub fn normalize(r: &Record) -> Record {
    let mut out = Record { id: r.id.clone(), del: r.del.clone(), dh: None, f: r.f.clone(), ak: None, bt: None };
    if !r.del.v {
        out.dh = r.dh.clone();
    }
    if r.del.v {
        if let Some(ak) = r.ak.as_ref().filter(|a| !a.is_empty()) {
            out.ak = Some(ak.iter().cloned().collect::<BTreeSet<_>>().into_iter().collect());
        }
        out.bt = r.bt.as_ref().map(|b| merge_bt(std::iter::once(b)));
    }
    filter_covered(&mut out);
    out
}

/// The join of two states of one record (§5.3). Pure, commutative, associative, idempotent.
pub fn merge_record(a: &Record, b: &Record) -> Record {
    let del: &Del = match a.del.h.cmp(&b.del.h).then(a.del.v.cmp(&b.del.v)) {
        Ordering::Less => &b.del,
        _ => &a.del,
    };
    let mut dh: Option<&str> = None;
    for x in [a.dh.as_deref(), b.dh.as_deref(), a.del.v.then_some(a.del.h.as_str()), b.del.v.then_some(b.del.h.as_str())]
        .into_iter()
        .flatten()
    {
        if dh.is_none_or(|d| x > d) {
            dh = Some(x);
        }
    }
    let mut f = a.f.clone();
    for (name, fs) in &b.f {
        let merged = match f.get(name) {
            Some(cur) => merge_field(cur, fs),
            None => fs.clone(),
        };
        f.insert(name.clone(), merged);
    }
    let mut out = Record { id: a.id.clone(), del: del.clone(), dh: None, f, ak: None, bt: None };
    if del.v {
        // ak and bt belong to the winning delete register (§5.7, §5.5)
        let same: Vec<&Record> = [a, b].into_iter().filter(|x| x.del.v && x.del.h == del.h).collect();
        let ak: BTreeSet<String> = same.iter().flat_map(|x| x.ak.iter().flatten().cloned()).collect();
        if !ak.is_empty() {
            out.ak = Some(ak.into_iter().collect());
        }
        let bts: Vec<&BTreeMap<String, SeenText>> = same.iter().filter_map(|x| x.bt.as_ref()).collect();
        if !bts.is_empty() {
            out.bt = Some(merge_bt(bts.into_iter()));
        }
    } else {
        out.dh = dh.map(str::to_string);
    }
    filter_covered(&mut out);
    out
}

/// Merges `r` into the record of `s` with the same id.
pub fn merge_into(s: &mut State, entity: &str, r: &Record) {
    let merged = match get(s, entity, &r.id) {
        Some(cur) => merge_record(cur, r),
        None => normalize(r),
    };
    put(s, entity, merged);
}

/// `merge` of whole states: the per-record merge over the union of keys.
pub fn merge_states(a: &State, b: &State) -> State {
    let mut out = a.clone();
    for (e, m) in b {
        for r in m.values() {
            merge_into(&mut out, e, r);
        }
    }
    out
}

/// §5.6: hash of one entity's records.
pub fn entity_hash(records: &BTreeMap<String, Record>) -> String {
    let mut ids: Vec<&String> = records.keys().collect();
    ids.sort_by(|a, b| cmp_utf16(a, b));
    let mut text = String::new();
    for id in ids {
        text.push_str(&canon(&expanded(&records[id])).unwrap_or_default());
        text.push('\n');
    }
    sha256hex(text.as_bytes())
}

/// §5.6 state hash over the per-entity hashes.
pub fn state_hash(s: &State) -> String {
    let mut names: Vec<&String> = s.keys().filter(|e| !s[*e].is_empty()).collect();
    names.sort_by(|a, b| cmp_utf16(a, b));
    let mut text = String::new();
    for e in names {
        text.push_str(e);
        text.push('\t');
        text.push_str(&entity_hash(&s[e]));
        text.push('\n');
    }
    sha256hex(text.as_bytes())
}

/// §9.1 step 9: the hash for the write decision, without the refused ids and without `ak` unless
/// acknowledgements are due (§5.7).
pub fn decision_hash(s: &State, refused: &BTreeSet<(String, String)>, with_acks: bool) -> String {
    if refused.is_empty() && (with_acks || !s.values().flat_map(|m| m.values()).any(|r| r.ak.is_some())) {
        return state_hash(s);
    }
    let mut out = State::new();
    for (e, m) in s {
        for r in m.values() {
            if refused.contains(&(e.clone(), r.id.clone())) {
                continue;
            }
            let mut r = r.clone();
            if !with_acks {
                r.ak = None;
            }
            put(&mut out, e, r);
        }
    }
    state_hash(&out)
}

fn non_empty(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
        _ => true,
    }
}

/// §5.5: whether the deleter (tombstone `del_h`, seen text `seen`) did not know the live text `a`.
fn unseen_by_deleter(a: &FieldState, seen: Option<&SeenText>, del_h: &str) -> bool {
    let oa = a.origin();
    if author(oa) == author(del_h) {
        return false; // the deleter knows its own writes
    }
    let Some(s) = seen else { return true }; // the deleter had no text in this field
    if oa == s.o || Some(oa) == s.pb.as_deref() {
        return false;
    }
    if oa > s.o.as_str() {
        return true;
    }
    author(oa) != author(&s.o) // older: known if its author superseded it, else a third author
}

/// §5.5: the conflict copy of `base` whose field `name` holds the losing value `loser`; `None`
/// when a record with that id exists already (live or tombstone).
fn make_copy(s: &mut State, entity: &str, base: &Record, name: &str, loser: &FieldState, cat: &Catalogue) -> Option<(String, String)> {
    let hl = loser.origin().to_string();
    let id = conflict_id(entity, &base.id, name, &hl);
    if get(s, entity, &id).is_some() {
        return None;
    }
    let mut f = BTreeMap::new();
    for (n, x) in &base.f {
        f.insert(n.clone(), FieldState { v: x.v.clone(), h: hl.clone(), o: None, pb: None, m: x.m });
    }
    f.insert(name.to_string(), FieldState::plain(loser.v.clone(), hl.clone()));
    if cat.entities.get(entity).is_some_and(|e| e.fields.contains_key("conflictOf")) {
        f.insert("conflictOf".into(), FieldState::plain(json!({"field": name, "h": hl, "id": base.id}), hl.clone()));
    }
    put(s, entity, Record { id: id.clone(), del: Del { v: false, h: hl }, dh: None, f, ak: None, bt: None });
    Some((entity.to_string(), id))
}

/// §5.5: merges one incoming record into `s` and creates the conflict copies the copy rules ask
/// for. Returns the `(entity, id)` of each new copy.
pub fn merge_with_conflicts(s: &mut State, entity: &str, incoming: &Record, cat: &Catalogue) -> Vec<(String, String)> {
    let local = get(s, entity, &incoming.id).cloned();
    let merged = match &local {
        Some(l) => merge_record(l, incoming),
        None => normalize(incoming),
    };
    put(s, entity, merged.clone());
    let mut copies = Vec::new();
    let (Some(local), Some(spec)) = (local, cat.entities.get(entity)) else { return copies };
    let texts: Vec<String> = spec.text_fields().map(str::to_string).collect();
    if merged.del.v {
        // delete against a text the deleter never saw (bt): keep the text as a copy
        let live: Vec<&Record> = [&local, incoming].into_iter().filter(|x| !x.del.v).collect();
        let (true, Some(bt)) = (live.len() == 1, merged.bt.as_ref()) else { return copies };
        let base = live[0];
        for name in &texts {
            if let Some(a) = base.f.get(name) {
                if non_empty(&a.v) && unseen_by_deleter(a, bt.get(name), &merged.del.h) {
                    copies.extend(make_copy(s, entity, base, name, a, cat));
                }
            }
        }
        return copies;
    }
    if local.del.v {
        return copies;
    }
    for name in &texts {
        let (Some(a), Some(b), Some(w)) = (local.f.get(name), incoming.f.get(name), merged.f.get(name)) else { continue };
        if canon_key(&a.v) == canon_key(&b.v) {
            continue;
        }
        let loser = if w == a { b } else { a };
        if author(w.origin()) == author(loser.origin()) || w.pb.as_deref() == Some(loser.origin()) {
            continue; // the winner knew the loser
        }
        copies.extend(make_copy(s, entity, &merged, name, loser, cat));
    }
    copies
}

/// §5.4 revive repair: values a merged delete covered come back from the pre-merge mirror
/// `before`, stamped `h = dh` with their original stamp as `o`.
pub fn revive_repair(s: &mut State, before: &State) {
    let mut repairs: Vec<(String, Record)> = Vec::new();
    for (e, m) in s.iter() {
        for r in m.values() {
            let (Some(pre), Some(dh)) = (get(before, e, &r.id), r.dh.as_deref()) else { continue };
            if pre.del.v || r.del.v {
                continue;
            }
            let mut f = BTreeMap::new();
            for (n, fs) in &pre.f {
                if fs.m.is_some() || !covered(fs, dh) || fs.origin() >= dh {
                    continue;
                }
                f.insert(n.clone(), FieldState { v: fs.v.clone(), h: dh.to_string(), o: Some(fs.origin().to_string()), pb: fs.pb.clone(), m: None });
            }
            if !f.is_empty() {
                repairs.push((e.clone(), Record { id: r.id.clone(), del: r.del.clone(), dh: None, f, ak: None, bt: None }));
            }
        }
    }
    for (e, delta) in repairs {
        merge_into(s, &e, &delta);
    }
}
