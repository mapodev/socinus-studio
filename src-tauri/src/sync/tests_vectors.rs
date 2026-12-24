//! Every vector of `docs/sync/vectors/` (SPEC §14), checked against this implementation the way
//! `scripts/sync-vectors/check.mjs` checks the reference.

use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::path::PathBuf;

use serde::de::{Deserializer, MapAccess, Visitor};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::canon::{canon, parse_canonical, sha256hex};
use super::catalogue::{global, Catalogue};
use super::crypto::derive_keys;
use super::file::{decode_file, encode_file, EncodeEnc, EncodeOpts, KeySource, PART_TARGET};
use super::hlc::{self, Clock};
use super::ids::{conflict_id, derived_id, seed_uid};
use super::merge::{decision_hash, get, merge_states, merge_with_conflicts, normalize, put, state_hash, State};
use super::protect::{anchor_error, anchor_protected, char_to_utf16, normalize_text, protect_error, text_check, utf16_to_char};
use super::record::{expanded, from_expanded, from_wire, is_id, to_wire, Record};
use super::schema::{project, type_error, Projection};
use super::sim::{keys_for, Device, DeviceConfig, Mode, SimFile};
use super::store::{is_retired_name, is_retiring_name, is_sibling_name, retired_name};
use super::{error_class, SyncError};

pub(crate) fn vectors_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../docs/sync/vectors")
}

/// Vectors write states as `{entity: [expanded record]}`; records are normalised on the way in.
pub(crate) fn state_from_json(v: &Value) -> State {
    let mut s = State::new();
    for (e, recs) in v.as_object().into_iter().flatten() {
        for r in recs.as_array().into_iter().flatten() {
            put(&mut s, e, normalize(&from_expanded(r).expect("vector record")));
        }
    }
    s
}

pub(crate) fn state_to_json(s: &State) -> Value {
    let mut out = Map::new();
    for (e, m) in s {
        if !m.is_empty() {
            out.insert(e.clone(), Value::Array(m.values().map(expanded).collect()));
        }
    }
    Value::Object(out)
}

fn record_from_json(entity: &str, v: &Value) -> Record {
    state_from_json(&json!({ entity: [v] }))[entity].values().next().cloned().expect("record")
}

fn c(v: &Value) -> String {
    canon(v).expect("canonical")
}

/// Collects failures instead of stopping at the first, like the reference checker.
struct Checker {
    failures: Vec<String>,
    checks: usize,
}

impl Checker {
    fn ok(&mut self, cond: bool, at: &str, msg: impl FnOnce() -> String) -> bool {
        self.checks += 1;
        if !cond {
            self.failures.push(format!("{at}: {}", msg()));
        }
        cond
    }

    fn pin(&mut self, expected: &Value, actual: &str, at: &str, field: &str) {
        self.ok(expected.as_str() == Some(actual), at, || format!("{field}: expected {expected}, got {actual}"));
    }

    /// The expected state must already be in normal form, so it reads exactly as written.
    fn expected_state(&mut self, v: &Value, at: &str) -> State {
        let s = state_from_json(v);
        let want = if v.is_null() { json!({}) } else { v.clone() };
        self.ok(c(&state_to_json(&s)) == c(&want), at, || "expected state is not in normal form".into());
        s
    }

    fn check_state(&mut self, actual: &State, expected: &Value, hash: &Value, at: &str) {
        let exp = self.expected_state(expected, at);
        let got = c(&state_to_json(actual));
        self.ok(got == c(&state_to_json(&exp)), at, || format!("state differs:\n    got {got}"));
        self.pin(hash, &state_hash(actual), at, "stateHash");
    }
}

fn err_code<T>(r: Result<T, SyncError>) -> Option<&'static str> {
    r.err().map(|e| e.code)
}

fn permutations(n: usize) -> Vec<Vec<usize>> {
    if n <= 1 {
        return vec![(0..n).collect()];
    }
    let mut out = Vec::new();
    for p in permutations(n - 1) {
        for i in 0..=p.len() {
            let mut q = p.clone();
            q.insert(i, n - 1);
            out.push(q);
        }
    }
    out
}

/// A file written from a vector's `state` and `opts` (fixed nonces of the vector are not used:
/// writers draw random nonces, and readers compare states, not bytes).
pub(crate) fn encode_from_json(state: &Value, opts: &Value) -> Vec<u8> {
    let keys = opts["enc"].as_object().map(|e| {
        let (p, s, i) = (e["passphrase"].as_str().unwrap(), e["salt"].as_str().unwrap(), e["iter"].as_u64().unwrap() as u32);
        (keys_for(p, s, i), s.to_string(), i)
    });
    let strs = |v: &Value| v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect::<Vec<_>>());
    let o = EncodeOpts {
        sync_id: opts["syncId"].as_str().unwrap_or("").into(),
        aliases: strs(&opts["aliases"]).unwrap_or_default(),
        rev: opts["rev"].as_u64().unwrap_or(1),
        drop_epoch: opts["dropEpoch"].as_u64().unwrap_or(0),
        drop_acks: strs(&opts["dropAcks"]),
        restart_of: opts["restartOf"].as_str().map(str::to_string),
        written_by: opts["writtenBy"].as_str().unwrap_or("").into(),
        written_at: opts["writtenAt"].as_i64().unwrap_or(0),
        enc: keys.as_ref().map(|(k, s, i)| EncodeEnc { keys: k, salt: s.clone(), iter: *i }),
        part_raw: opts["partRaw"].as_u64().map_or(PART_TARGET, |x| x as usize),
    };
    encode_file(&state_from_json(state), &o).expect("encode")
}

fn check_canon(k: &mut Checker, v: &Value, w: &str) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let at = format!("{w}#{i}");
        if let Some(raw) = case.get("raw") {
            let code = err_code(parse_canonical(raw.as_str().unwrap()));
            k.ok(code == case["error"].as_str(), &at, || format!("parse: expected {:?}, got {code:?}", case["error"]));
        } else if let Some(e) = case["error"].as_str() {
            k.ok(err_code(canon(&case["value"])) == Some(e), &at, || format!("expected {e}"));
        } else {
            let got = canon(&case["value"]).unwrap_or_default();
            k.ok(Some(got.as_str()) == case["canonical"].as_str(), &at, || format!("canonical: got {got}"));
            k.pin(&case["sha256"], &sha256hex(got.as_bytes()), &at, "sha256");
        }
    }
}

fn check_hlc(k: &mut Checker, v: &Value, w: &str) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let op = case["op"].as_str().unwrap();
        let at = format!("{w}#{i} {op}");
        let s = |x: &str| case[x].as_str().unwrap_or("").to_string();
        let mut clock = Clock::new(s("dev"), case["state"]["l"].as_i64().unwrap_or(0), case["state"]["c"].as_u64().unwrap_or(0) as u32);
        let error = case["error"].as_str();
        match op {
            "parse" => {
                k.ok(err_code(hlc::parse(&s("h"))) == error, &at, || "parse".into());
            }
            "order" => {
                let got = match s("a").cmp(&s("b")) {
                    std::cmp::Ordering::Less => -1,
                    std::cmp::Ordering::Equal => 0,
                    std::cmp::Ordering::Greater => 1,
                };
                k.ok(Some(got) == case["expect"].as_i64(), &at, || "order".into());
            }
            "succ" => {
                let r = hlc::succ(&s("h"), &s("dev"));
                let ok = match (&r, error) {
                    (Err(e), Some(x)) => e.code == x,
                    (Ok(h), None) => *h == s("expect"),
                    _ => false,
                };
                k.ok(ok, &at, || format!("succ: {r:?}"));
            }
            "now" => {
                let got = clock.now(case["wall"].as_i64().unwrap());
                k.ok(got.as_deref().ok() == case["expect"].as_str(), &at, || format!("now: {got:?}"));
            }
            "recv" => {
                clock.recv(&s("h"), case["wall"].as_i64().unwrap()).unwrap();
            }
            "stamp" => {
                let rec = record_from_json("x", &case["record"]);
                let got = clock.stamp(Some(rec.max_h()), case["wall"].as_i64().unwrap());
                k.ok(got.as_deref().ok() == case["expect"].as_str(), &at, || format!("stamp: got {got:?}"));
            }
            _ => {
                k.ok(false, &at, || "unknown op".into());
            }
        }
        if let Some(after) = case.get("after") {
            k.ok(Some(clock.l) == after["l"].as_i64() && Some(clock.c as u64) == after["c"].as_u64(), &at, || {
                format!("clock after: got l={} c={}", clock.l, clock.c)
            });
        }
    }
}

fn check_record(k: &mut Checker, v: &Value, w: &str) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let at = format!("{w}#{i}");
        let line = case["line"].as_str().unwrap();
        let r = parse_canonical(line).and_then(|x| from_wire(&x));
        let code = err_code(r.clone());
        if !k.ok(code == case["error"].as_str(), &at, || format!("decode: expected {:?}, got {r:?}", case["error"])) || code.is_some() {
            continue;
        }
        let rec = r.unwrap();
        let exp = record_from_json("x", &case["expanded"]);
        k.ok(c(&expanded(&rec)) == c(&expanded(&exp)), &at, || "expanded form".into());
        k.ok(c(&to_wire(&rec)) == line, &at, || "wire round trip".into());
    }
}

fn check_merge(k: &mut Checker, v: &Value, w: &str) {
    let inputs: Vec<State> = v["inputs"].as_array().unwrap().iter().map(state_from_json).collect();
    let exp = k.expected_state(&v["expected"], w);
    let want = c(&state_to_json(&exp));
    for order in permutations(inputs.len()) {
        let mut s = State::new();
        for i in &order {
            s = merge_states(&s, &inputs[*i]);
        }
        let got = c(&state_to_json(&s));
        k.ok(got == want, &format!("{w} order {order:?}"), || format!("got {got}"));
    }
    let mut d = State::new();
    for s in inputs.iter().chain(inputs.iter().rev()) {
        d = merge_states(&d, s);
    }
    k.ok(c(&state_to_json(&d)) == want, w, || "duplicated inputs change the result".into());
    k.ok(c(&state_to_json(&merge_states(&exp, &exp))) == want, w, || "merge is not idempotent".into());
    if inputs.len() >= 3 {
        let l = merge_states(&merge_states(&inputs[0], &inputs[1]), &inputs[2]);
        let r = merge_states(&inputs[0], &merge_states(&inputs[1], &inputs[2]));
        k.ok(state_hash(&l) == state_hash(&r), w, || "not associative".into());
    }
    k.pin(&v["stateHash"], &state_hash(&exp), w, "stateHash");
}

fn check_absence(k: &mut Checker, v: &Value, w: &str) {
    let mirror = state_from_json(&v["mirror"]);
    let file = state_from_json(&v["file"]);
    let merged = merge_states(&mirror, &file);
    k.check_state(&merged, &v["expected"], &v["stateHash"], w);
    let needs = state_hash(&merged) != state_hash(&file);
    k.ok(Some(needs) == v["needsWrite"].as_bool(), w, || "needsWrite".into());
}

fn check_textconflict(k: &mut Checker, v: &Value, w: &str, cat: &Catalogue) {
    let run = |base: &State, other: &State| {
        let mut s = base.clone();
        let mut copies: Vec<String> = Vec::new();
        for (e, m) in other {
            for r in m.values() {
                copies.extend(merge_with_conflicts(&mut s, e, r, cat).into_iter().map(|(_, id)| id));
            }
        }
        copies.sort();
        (s, copies)
    };
    let local = state_from_json(&v["local"]);
    let incoming = state_from_json(&v["incoming"]);
    let (a, copies) = run(&local, &incoming);
    k.check_state(&a, &v["expected"], &v["stateHash"], w);
    k.ok(json!(copies) == v["copies"], w, || format!("copies: got {copies:?}"));
    let (b, _) = run(&incoming, &local);
    k.ok(state_hash(&b) == state_hash(&a), w, || "conflict copies depend on which side is local".into());
}

fn check_file(k: &mut Checker, v: &Value, w: &str) {
    let path = vectors_dir().join(v["file"].as_str().unwrap());
    let Ok(buf) = std::fs::read(&path) else {
        k.ok(false, w, || format!("missing {}", path.display()));
        return;
    };
    let pass = v["passphrase"].as_str();
    let res = decode_file(&buf, pass.map_or(KeySource::None, KeySource::Passphrase));
    let code = err_code(res.clone());
    let e = &v["expect"];
    k.ok(code == e["error"].as_str(), w, || format!("expected {:?}, got {code:?}", e["error"]));
    if let Some(class) = e["class"].as_str() {
        k.ok(code.and_then(error_class) == Some(class), w, || "error class".into());
    }
    let Ok(res) = res else { return };
    for (key, x) in e["header"].as_object().into_iter().flatten() {
        k.ok(c(&res.header.raw[key]) == c(x), w, || format!("header.{key}"));
    }
    if !e["state"].is_null() {
        k.check_state(&res.state, &e["state"], &e["stateHash"], w);
    }
    if let Some(n) = e["chunks"].as_u64() {
        k.ok(res.header.chunks.len() as u64 == n, w, || format!("chunks: got {}", res.header.chunks.len()));
    }
    let g = &v["generate"];
    if g.get("state").is_some() {
        // a writer's output decodes to the same state (deflate bytes may differ, §6.3)
        let bytes = encode_from_json(&g["state"], &g["opts"]);
        let again = decode_file(&bytes, pass.map_or(KeySource::None, KeySource::Passphrase)).expect("re-encoded file is valid");
        k.ok(state_hash(&again.state) == state_hash(&res.state), w, || "re-encode".into());
        if let Some(n) = e["chunks"].as_u64() {
            k.ok(again.header.chunks.len() as u64 == n, w, || "re-encoded parts".into());
        }
    }
}

fn check_anchors(k: &mut Checker, v: &Value, w: &str) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let op = case["op"].as_str().unwrap();
        let at = format!("{w}#{i} {op}");
        match op {
            "valid" => {
                let kinds: Vec<&str> =
                    case["kinds"].as_array().map_or_else(|| vec!["v", "w"], |a| a.iter().filter_map(Value::as_str).collect());
                let e = anchor_error(&case["anchor"], &kinds);
                let ok = match case["expect"].as_str() {
                    None => e.is_none(),
                    Some(x) => e.as_deref().is_some_and(|e| e.contains(x)),
                };
                k.ok(ok, &at, || format!("got {e:?}"));
            }
            "protected" => {
                k.ok(Some(anchor_protected(&case["anchor"], global())) == case["expect"].as_bool(), &at, || "protected".into());
            }
            "tc" => {
                let units: Vec<&str> = case["units"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
                k.pin(&case["expect"], &text_check(&units), &at, "expect");
            }
            "normalize" => {
                let got = normalize_text(case["text"].as_str().unwrap());
                k.ok(Some(got.as_str()) == case["expect"].as_str(), &at, || format!("got {got:?}"));
            }
            "charToUtf16" | "utf16ToChar" => {
                let text = case["text"].as_str().unwrap();
                let r = if op == "charToUtf16" {
                    char_to_utf16(text, case["chars"].as_u64().unwrap() as usize)
                } else {
                    utf16_to_char(text, case["units"].as_u64().unwrap() as usize)
                };
                let ok = match (&r, case["error"].as_str()) {
                    (Err(e), Some(x)) => e.code == x,
                    (Ok(n), None) => Some(*n as u64) == case["expect"].as_u64(),
                    _ => false,
                };
                k.ok(ok, &at, || format!("{op}: {r:?}"));
            }
            _ => {
                k.ok(false, &at, || "unknown op".into());
            }
        }
    }
}

fn check_protect(k: &mut Checker, v: &Value, w: &str, cat: &Catalogue) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let entity = case["entity"].as_str().unwrap();
        let rec = record_from_json(entity, &case["record"]);
        let e = protect_error(entity, &rec, cat);
        let ok = if case["expect"] == "accept" {
            e.is_none()
        } else {
            e.as_deref().is_some_and(|e| case["reason"].as_str().is_none_or(|r| e.contains(r)))
        };
        k.ok(ok, &format!("{w}#{i}"), || format!("expected {}, got {e:?}", case["expect"]));
    }
}

fn check_schema(k: &mut Checker, v: &Value, w: &str, cat: &Catalogue) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let entity = case["entity"].as_str().unwrap();
        let rec = record_from_json(entity, &case["record"]);
        let p = project(entity, &rec, cat);
        let reason = case["reason"].as_str().unwrap_or("");
        let ok = match (case["expect"].as_str().unwrap(), &p) {
            ("deleted", None) => true,
            ("fields", Some(Projection::Fields(f))) => c(&Value::Object(f.clone())) == c(&case["fields"]),
            ("incomplete", Some(Projection::Incomplete(r))) | ("quarantine", Some(Projection::Quarantine(r))) => r.contains(reason),
            _ => false,
        };
        k.ok(ok, &format!("{w}#{i}"), || format!("expected {}, got {p:?}", case["expect"]));
    }
}

fn check_prefs(k: &mut Checker, v: &Value, w: &str, cat: &Catalogue) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let key = case["key"].as_str().unwrap();
        let at = format!("{w}#{i}");
        let spec = cat.prefs.get(key);
        let verdict = match spec {
            None => "unknown",
            Some(s) if type_error(&s.ty, &case["value"]).is_none() => "accept",
            Some(_) => "reject",
        };
        k.ok(Some(verdict) == case["expect"].as_str(), &at, || format!("{key}: got {verdict}"));
        if let Some(s) = spec {
            let owners = (key.starts_with("shared.") && s.studio && s.app)
                || (key.starts_with("studio.") && s.studio && !s.app)
                || (key.starts_with("app.") && s.app && !s.studio);
            k.ok(owners, &at, || "namespace owners".into());
        }
    }
}

fn check_offer(k: &mut Checker, v: &Value, w: &str, cat: &Catalogue) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let s = state_from_json(&case["state"]);
        let got = super::place::offer(&s, case["own"].as_str().unwrap(), cat).map(|r| r.id.clone());
        k.ok(got.as_deref() == case["expect"].as_str(), &format!("{w}#{i} {}", case["name"].as_str().unwrap_or("")), || format!("expected {}, got {got:?}", case["expect"]));
    }
}

fn check_kdf(k: &mut Checker, v: &Value, w: &str) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let at = format!("{w}#{i}");
        let keys = derive_keys(case["passphrase"].as_str().unwrap(), case["salt"].as_str().unwrap(), case["iter"].as_u64().unwrap() as u32).unwrap();
        k.pin(&case["master"], &hex::encode(keys.master), &at, "master");
        k.pin(&case["encKey"], &hex::encode(keys.enc), &at, "encKey");
        k.pin(&case["macKey"], &hex::encode(keys.mac), &at, "macKey");
        k.pin(&case["keyCheck"], &keys.key_check, &at, "keyCheck");
    }
}

/// §7.11: positions between cuts of an audiobook, and the trimmed catalogue cut of a `@<s>` key.
fn check_timeline(k: &mut Checker, v: &Value, w: &str) {
    use crate::audiobooks::canon::spans_from_durations;
    use crate::audiobooks::sync::{convert, trimmed};
    let ms = |x: &Value| -> Vec<u64> { x.as_array().map(|a| a.iter().filter_map(Value::as_u64).collect()).unwrap_or_default() };
    for (i, c) in v["cases"].as_array().unwrap().iter().enumerate() {
        let at = format!("{w}#{i} {}", c["name"].as_str().unwrap_or(""));
        let got = match c["op"].as_str() {
            Some("convert") => convert(c["positionMs"].as_u64().unwrap(), &spans_from_durations(&ms(&c["from"])), &spans_from_durations(&ms(&c["to"]))).map_or(Value::Null, Value::from),
            Some("trim") => trimmed(&ms(&c["catalogue"]), c["seconds"].as_u64().unwrap()).map_or(Value::Null, Value::from),
            other => {
                k.ok(false, &at, || format!("unknown op {other:?}"));
                continue;
            }
        };
        k.ok(got == c["expect"], &at, || format!("expected {}, got {got}", c["expect"]));
    }
}

fn check_ids(k: &mut Checker, v: &Value, w: &str) {
    for (i, case) in v["cases"].as_array().unwrap().iter().enumerate() {
        let op = case["op"].as_str().unwrap();
        let at = format!("{w}#{i} {op}");
        let s = |x: &str| case[x].as_str().unwrap_or("");
        let got = match op {
            "seed" => seed_uid(s("entity"), &case["key"]).unwrap(),
            "derived" => derived_id(s("entity"), case["parts"].as_array().unwrap()).unwrap(),
            "conflict" => conflict_id(s("entity"), s("id"), s("field"), s("h")),
            "valid" => {
                k.ok(Some(is_id(s("id"))) == case["expect"].as_bool(), &at, || s("id").to_string());
                continue;
            }
            _ => {
                k.ok(false, &at, || "unknown op".into());
                continue;
            }
        };
        k.pin(&case["expect"], &got, &at, "expect");
    }
}

fn check_siblings(k: &mut Checker, v: &Value, w: &str) {
    let main = v["main"].as_str().unwrap();
    for case in v["cases"].as_array().unwrap() {
        let name = case[0].as_str().unwrap();
        let expect = case[1].as_bool().unwrap();
        k.ok(is_sibling_name(main, name) == expect, w, || format!("{name:?} → {}", !expect));
    }
    for case in v["retired"].as_array().into_iter().flatten() {
        let name = case[0].as_str().unwrap();
        let expect = case[1].as_bool().unwrap();
        k.ok(is_retired_name(main, name) == expect, w, || format!("retired {name:?} → {}", !expect));
    }
    for case in v["retiring"].as_array().into_iter().flatten() {
        let name = case[0].as_str().unwrap();
        let expect = case[1].as_bool().unwrap();
        k.ok(is_retiring_name(main, name) == expect, w, || format!("retiring {name:?} → {}", !expect));
    }
    for case in v["retire"].as_array().into_iter().flatten() {
        let got = retired_name(main, case["bytes"].as_str().unwrap().as_bytes());
        k.ok(Some(got.as_str()) == case["name"].as_str(), w, || format!("retiredName: got {got}"));
    }
}

/// `devices` in file order: the first device decodes the final file, and the default quiescence
/// order is the declaration order.
struct Ordered(Vec<(String, Value)>);

impl<'de> Deserialize<'de> for Ordered {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Ordered;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Ordered, A::Error> {
                let mut out = Vec::new();
                while let Some(e) = m.next_entry::<String, Value>()? {
                    out.push(e);
                }
                Ok(Ordered(out))
            }
        }
        d.deserialize_map(V)
    }
}

#[derive(Deserialize)]
struct ScenarioDevices {
    devices: Ordered,
}

fn check_scenario(k: &mut Checker, v: &Value, text: &str, w: &str, cat: &Catalogue) {
    let mut provider = SimFile::new(v["mainName"].as_str().unwrap_or("Socinus Sync.sscloud"));
    let order: Vec<(String, Value)> = serde_json::from_str::<ScenarioDevices>(text).expect("devices").devices.0;
    let mut names: Vec<String> = Vec::new();
    let mut devices: std::collections::HashMap<String, Device> = Default::default();
    for (name, cfg) in &order {
        // an older minor that does not know some entities (§12.2) or some free editions (§12.1)
        let mut c = cat.clone();
        for e in cfg["catalogueWithout"].as_array().into_iter().flatten() {
            c.entities.remove(e.as_str().unwrap());
        }
        let without: Vec<&str> = cfg["freeWithout"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        c.free_editions.retain(|x| !without.contains(&x.as_str()));
        devices.insert(name.clone(), Device::new(name, &DeviceConfig::from_json(cfg), c, &v["params"]));
        names.push(name.clone());
    }
    let mut now: i64 = 0;
    let mut backups = std::collections::HashMap::new();
    for (i, s) in v["steps"].as_array().unwrap().iter().enumerate() {
        let at = format!("{w} step {i}");
        if let Some(t) = s["at"].as_i64() {
            now = now.max(t);
        }
        let dev = s["dev"].as_str().unwrap_or("").to_string();
        let entity = s["entity"].as_str().unwrap_or("");
        let id_of = || -> String {
            if let Some(id) = s["id"].as_str() {
                id.to_string()
            } else if !s["seed"].is_null() {
                seed_uid(entity, &s["seed"]["key"]).unwrap()
            } else {
                derived_id(entity, s["derived"].as_array().unwrap()).unwrap()
            }
        };
        match s["op"].as_str().unwrap() {
            "link" => devices.get_mut(&dev).unwrap().link(s["syncId"].as_str().unwrap(), s["at"].as_i64().unwrap()),
            "put" => {
                let id = id_of();
                devices.get_mut(&dev).unwrap().put(entity, &id, s["fields"].as_object().unwrap(), Some(now));
            }
            "remove" => {
                let id = id_of();
                devices.get_mut(&dev).unwrap().remove(entity, &id, Some(now));
            }
            "resolve" => devices.get_mut(&dev).unwrap().resolve(s["choice"].as_str().unwrap(), Some(now)),
            "backup" => {
                backups.insert(dev.clone(), devices[&dev].backup());
            }
            "restoreBackup" => {
                let b = backups[&dev].clone();
                devices.get_mut(&dev).unwrap().restore(&b);
            }
            "clone" => {
                // the backup of `dev` restored on another machine (another instance, no outside counter)
                let as_name = s["as"].as_str().unwrap().to_string();
                let base_cfg = order.iter().find(|(n, _)| *n == dev).map(|(_, c)| c.clone()).unwrap();
                let mut cfg = DeviceConfig::from_json(&base_cfg);
                cfg.instance = s["instance"].as_str().map(str::to_string);
                let src = &devices[&dev];
                let mut cl = Device::new(&as_name, &cfg, src.cat.clone(), &v["params"]);
                cl.restore(&src.backup());
                devices.insert(as_name.clone(), cl);
                names.push(as_name);
            }
            "provider" => {
                let forged = (s["action"] == "forge").then(|| encode_from_json(&s["state"], &s["opts"]));
                provider.act(s, forged);
            }
            "sync" => {
                let r = devices.get_mut(&dev).unwrap().sync(&mut provider, s["at"].as_i64().unwrap(), &Mode::from_json(s.get("mode")));
                match s.get("expectError") {
                    Some(e) => k.ok(r.error == e.as_str(), &at, || format!("error: expected {e}, got {:?}", r.error)),
                    None => k.ok(r.error.is_none(), &at, || format!("unexpected error {:?}", r.error)),
                };
                if let Some(x) = s.get("expectWrite") {
                    k.ok(Some(r.wrote) == x.as_bool(), &at, || format!("wrote: expected {x}"));
                }
                if let Some(x) = s.get("expectPrompt") {
                    k.ok(Some(r.prompt as u64) == x.as_u64(), &at, || format!("prompt: expected {x}, got {}", r.prompt));
                }
                if let Some(x) = s.get("expectCopies") {
                    k.ok(Some(r.copies.len() as u64) == x.as_u64(), &at, || format!("copies: expected {x}, got {}", r.copies.len()));
                }
                if let Some(x) = s.get("expectRefused") {
                    k.ok(Some(r.refused as u64) == x.as_u64(), &at, || format!("refused: expected {x}, got {}", r.refused));
                }
                if let Some(x) = s.get("expectWarnings") {
                    k.ok(Some(r.warnings.len() as u64) == x.as_u64(), &at, || format!("warnings: expected {x}, got {:?}", r.warnings));
                }
                if let Some(x) = s.get("expectIdentity") {
                    k.ok(r.identity == x.as_str(), &at, || format!("identity: expected {x}, got {:?}", r.identity));
                }
                if let Some(x) = s.get("expectReadOnly") {
                    k.ok(Some(r.read_only) == x.as_bool(), &at, || format!("readOnly: expected {x}"));
                }
                if let Some(x) = s.get("expectSiblingsLeft") {
                    k.ok(Some(provider.open_siblings() as u64) == x.as_u64(), &at, || format!("siblings left: {}", provider.open_siblings()));
                }
                if let Some(x) = s.get("expectRetired") {
                    k.ok(Some(provider.retired_files().len() as u64) == x.as_u64(), &at, || format!("retired files: {}", provider.retired_files().len()));
                }
                if let Some(x) = s.get("expectJournal") {
                    k.ok(Some(r.journal) == x.as_bool(), &at, || format!("journal: expected {x}"));
                }
            }
            "quiesce" => {
                // rounds of normal syncs by every device until nobody writes (bounded)
                let mut t = s["at"].as_i64().unwrap();
                let quiesce_order: Vec<String> =
                    s["order"].as_array().map_or_else(|| names.clone(), |a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect());
                let mut rounds = 0;
                while rounds < 10 {
                    let mut wrote = false;
                    for name in &quiesce_order {
                        t += 1000;
                        now = t;
                        let r = devices.get_mut(name).unwrap().sync(&mut provider, t, &Mode::from_json(None));
                        let want = s["expectErrors"][name].as_str();
                        k.ok(r.error == want, &at, || format!("{name}: {:?}", r.error));
                        wrote |= r.wrote;
                    }
                    if !wrote {
                        break;
                    }
                    rounds += 1;
                }
                k.ok(rounds < 10, &at, || "no quiescence after 10 rounds".into());
            }
            op => {
                k.ok(false, &at, || format!("unknown op {op}"));
            }
        }
    }
    let e = &v["expect"];
    let pass = order[0].1["passphrase"].as_str();
    let file = decode_file(provider.current.as_deref().unwrap_or_default(), pass.map_or(KeySource::None, KeySource::Passphrase)).expect("final file");
    let listed = |n: &str| e["devices"].as_array().is_none_or(|a| a.iter().any(|x| x == n));
    let none = BTreeSet::new();
    if e["converged"] == true {
        let fh = decision_hash(&file.state, &none, false);
        for n in &names {
            if listed(n) {
                k.ok(decision_hash(&devices[n].mirror, &none, false) == fh, w, || format!("device {n} differs from the file"));
            }
        }
        k.pin(&e["stateHash"], &state_hash(&file.state), w, "stateHash");
    }
    if let Some(x) = e["siblingsLeft"].as_u64() {
        k.ok(provider.open_siblings() as u64 == x, w, || format!("siblings left: {}", provider.open_siblings()));
    }
    if let Some(x) = e["retired"].as_u64() {
        k.ok(provider.retired_files().len() as u64 == x, w, || format!("retired files: {}", provider.retired_files().len()));
    }
    if let Some(x) = e["rev"].as_u64() {
        k.ok(file.header.rev == x, w, || format!("rev: got {}", file.header.rev));
    }
    if let Some(x) = e["dropEpoch"].as_u64() {
        k.ok(file.header.drop_epoch == x, w, || format!("dropEpoch: got {}", file.header.drop_epoch));
    }
    if let Some(x) = e["encrypted"].as_bool() {
        k.ok(file.header.enc.is_some() == x, w, || "encrypted".into());
    }
    let has_row = |d: &Device, r: &str| {
        let (ent, id) = r.split_once(' ').unwrap();
        d.local.rows.contains_key(&(ent.to_string(), id.to_string()))
    };
    for (n, refs) in e["goneOn"].as_object().into_iter().flatten() {
        for r in refs.as_array().unwrap() {
            k.ok(!has_row(&devices[n], r.as_str().unwrap()), &format!("{w} {n}"), || format!("{r} should be gone"));
        }
    }
    for (n, refs) in e["liveOn"].as_object().into_iter().flatten() {
        for r in refs.as_array().unwrap() {
            k.ok(has_row(&devices[n], r.as_str().unwrap()), &format!("{w} {n}"), || format!("{r} should be live"));
        }
    }
    if let Some(x) = e["syncId"].as_str() {
        k.ok(file.header.sync_id == x, w, || "syncId".into());
    }
    if let Some(x) = e.get("aliases") {
        k.ok(json!(file.header.aliases) == *x, w, || format!("aliases: got {:?}", file.header.aliases));
    }
    // semantic expectations, written by hand: what the user sees on every device
    for n in &names {
        if !listed(n) {
            continue;
        }
        let d = &devices[n];
        let at = format!("{w} {n}");
        for r in e["mirrorFields"].as_array().into_iter().flatten() {
            let p: Vec<&str> = r.as_str().unwrap().split(' ').collect();
            k.ok(get(&d.mirror, p[0], p[1]).is_some_and(|x| x.f.contains_key(p[2])), &at, || format!("mirror lacks {r}"));
        }
        for (ent, ids) in e["live"].as_object().into_iter().flatten() {
            for (id, fields) in ids.as_object().unwrap() {
                let row = d.local.rows.get(&(ent.clone(), id.clone()));
                k.ok(row.is_some(), &at, || format!("{ent} {id} missing"));
                for (f, x) in fields.as_object().unwrap() {
                    let got = row.and_then(|r| r.get(f)).cloned().unwrap_or(Value::Null);
                    k.ok(row.is_some() && c(&got) == c(x), &at, || format!("{ent} {id}.{f}: got {got}"));
                }
            }
        }
        for r in e["gone"].as_array().into_iter().flatten() {
            k.ok(!has_row(d, r.as_str().unwrap()), &at, || format!("{r} should be gone"));
        }
        for (ent, want) in e["count"].as_object().into_iter().flatten() {
            let live = d.local.rows.keys().filter(|(x, _)| x == ent).count();
            k.ok(Some(live as u64) == want.as_u64(), &at, || format!("{ent}: {live} rows, expected {want}"));
        }
    }
}

#[test]
fn every_vector_passes() {
    let cat = global();
    let mut k = Checker { failures: Vec::new(), checks: 0 };
    let mut files: Vec<PathBuf> =
        std::fs::read_dir(vectors_dir()).unwrap().filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    files.sort();
    let mut count = 0;
    let mut timings = String::new();
    for path in &files {
        let text = std::fs::read_to_string(path).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        let w = path.file_stem().unwrap().to_string_lossy().to_string();
        k.ok(v["vector"] == w.as_str(), &w, || "vector name must equal the file name".into());
        let started = std::time::Instant::now();
        match v["kind"].as_str().unwrap_or("") {
            "canon" => check_canon(&mut k, &v, &w),
            "hlc" => check_hlc(&mut k, &v, &w),
            "record" => check_record(&mut k, &v, &w),
            "merge" => check_merge(&mut k, &v, &w),
            "absence" => check_absence(&mut k, &v, &w),
            "textconflict" => check_textconflict(&mut k, &v, &w, cat),
            "file" => check_file(&mut k, &v, &w),
            "siblings" => check_siblings(&mut k, &v, &w),
            "anchors" => check_anchors(&mut k, &v, &w),
            "protect" => check_protect(&mut k, &v, &w, cat),
            "schema" => check_schema(&mut k, &v, &w, cat),
            "prefs" => check_prefs(&mut k, &v, &w, cat),
            "offer" => check_offer(&mut k, &v, &w, cat),
            "kdf" => check_kdf(&mut k, &v, &w),
            "ids" => check_ids(&mut k, &v, &w),
            "timeline" => check_timeline(&mut k, &v, &w),
            "scenario" => check_scenario(&mut k, &v, &text, &w, cat),
            other => {
                k.ok(false, &w, || format!("unknown kind {other}"));
                continue;
            }
        }
        let _ = writeln!(timings, "{w}: {} ms", started.elapsed().as_millis());
        count += 1;
    }
    eprintln!("sync vectors: {count} vectors, {} checks, {} failures\n{timings}", k.checks, k.failures.len());
    assert_eq!(count, 119, "every vector file is checked");
    assert!(k.failures.is_empty(), "{} of {} checks failed:\n  {}", k.failures.len(), k.checks, k.failures.join("\n  "));
}
