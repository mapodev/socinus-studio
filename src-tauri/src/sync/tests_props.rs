//! Properties of the core: the merge is a join (§5.3) over random records of every kind, the wire
//! form round-trips (§6.3), and random histories over the simulated provider converge (§9.4).
//! Plus a timing of the heavy fixture of the plan (decode, merge, encode).

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use proptest::prelude::*;
use serde_json::{json, Value};

use super::canon::{canon, parse_canonical};
use super::catalogue::global;
use super::file::{decode_file, encode_file, EncodeOpts, KeySource, PART_TARGET};
use super::hlc::fmt;
use super::merge::{decision_hash, get, merge_record, merge_states, normalize, put, state_hash, State};
use super::schema::{project, Projection};
use super::record::{covered, expanded, from_wire, to_wire, Counter, Del, FieldState, Record, SeenText};
use super::sim::{Device, DeviceConfig, Mode, Row, SimFile};

/// A small deterministic generator, so one proptest seed describes a whole record.
struct Gen(u64);

impl Gen {
    fn next(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) % n
    }
    fn stamp(&mut self) -> String {
        let dev = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"][self.next(3) as usize];
        fmt(1_796_774_400_000 + self.next(5) as i64, self.next(2) as u32, dev).unwrap()
    }
    fn value(&mut self) -> Value {
        match self.next(6) {
            0 => Value::Null,
            1 => json!("x"),
            2 => json!("ﬁ😀z"),
            3 => json!(self.next(4)),
            4 => json!({"k": "v", "n": [1, 2]}),
            _ => json!(""),
        }
    }
}

/// A random record state of one id: plain, text (with `pb`), repaired (`o`), counters of both
/// classes, a field of mixed kinds, tombstones with `ak` and `bt`, live records with `dh`.
fn random_record(seed: u64) -> Record {
    let mut g = Gen(seed);
    let del = Del { v: g.next(3) == 0, h: g.stamp() };
    let mut r = Record { id: "x".into(), del, dh: None, f: BTreeMap::new(), ak: None, bt: None };
    for name in ["a", "b", "c"] {
        if g.next(3) == 0 {
            continue;
        }
        let mut fs = FieldState::plain(g.value(), g.stamp());
        let o = g.stamp();
        if g.next(3) == 0 && o < fs.h {
            fs.o = Some(o);
        }
        let pb = g.stamp();
        if name == "a" && g.next(2) == 0 && pb.as_str() < fs.origin() {
            fs.pb = Some(pb);
        }
        if name == "c" && g.next(3) == 0 {
            // the same field name under another kind (a faulty writer, §5.2)
            fs = FieldState { v: json!(g.next(9)), h: fs.h, o: None, pb: None, m: Some(Counter::Max) };
        }
        r.f.insert(name.into(), fs);
    }
    if g.next(2) == 0 {
        let m = if g.next(2) == 0 { Counter::Max } else { Counter::Min };
        let v = if g.next(5) == 0 { Value::Null } else { json!(g.next(7)) };
        r.f.insert("k".into(), FieldState { v, h: g.stamp(), o: None, pb: None, m: Some(m) });
    }
    if !r.del.v && g.next(2) == 0 {
        let dh = g.stamp();
        if dh < r.del.h {
            r.dh = Some(dh);
        }
    }
    if r.del.v {
        let mut ak: Vec<String> = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"].iter().filter(|_| g.next(2) == 0).map(|x| x.to_string()).collect();
        if ak.is_empty() {
            ak.push("bbbbbbbbbbbbbbbb".into());
        }
        r.ak = Some(ak);
        if g.next(2) == 0 {
            let mut bt = BTreeMap::new();
            for n in ["a", "b"] {
                let (o, pb) = (g.stamp(), g.stamp());
                if g.next(2) == 0 && o < r.del.h {
                    bt.insert(n.to_string(), SeenText { pb: (g.next(2) == 0 && pb < o).then_some(pb), o });
                }
            }
            r.bt = Some(bt);
        }
    }
    normalize(&r)
}

fn text(r: &Record) -> String {
    canon(&expanded(r)).unwrap()
}

fn in_normal_form(r: &Record) -> bool {
    let cover = if r.del.v { Some(r.del.h.as_str()) } else { r.dh.as_deref() };
    cover.is_none_or(|c| !r.f.values().any(|fs| covered(fs, c)))
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 4000, ..ProptestConfig::default() })]

    /// §5.3: commutative, associative, idempotent, and the result is in normal form.
    #[test]
    fn merge_is_a_join(a in any::<u64>(), b in any::<u64>(), c in any::<u64>()) {
        let (a, b, c) = (random_record(a), random_record(b), random_record(c));
        let ab = merge_record(&a, &b);
        prop_assert_eq!(text(&ab), text(&merge_record(&b, &a)));
        prop_assert_eq!(text(&merge_record(&ab, &c)), text(&merge_record(&a, &merge_record(&b, &c))));
        prop_assert_eq!(text(&merge_record(&a, &a)), text(&a));
        prop_assert_eq!(text(&merge_record(&ab, &b)), text(&ab));
        prop_assert!(in_normal_form(&ab));
    }

    /// §6.3: every normal-form record survives the wire form byte for byte.
    #[test]
    fn wire_form_round_trips(seed in any::<u64>()) {
        let r = random_record(seed);
        let line = canon(&to_wire(&r)).unwrap();
        let back = from_wire(&parse_canonical(&line).unwrap()).unwrap();
        prop_assert_eq!(text(&back), text(&r));
        prop_assert_eq!(canon(&to_wire(&back)).unwrap(), line);
    }
}

// ---- convergence of random histories over the simulated provider -----------------------------

const T0: i64 = 1_796_774_400_000;

#[derive(Debug, Clone)]
enum Op {
    Put { dev: usize, ent: usize, id: usize, val: usize },
    Remove { dev: usize, ent: usize, id: usize },
    Sync { dev: usize, read: usize, write: usize, crash: bool },
    Advance(i64),
    Garbage,
    Rollback(usize),
    Rename,
    RenameBack,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => (0..3usize, 0..4usize, 0..3usize, 0..5usize).prop_map(|(dev, ent, id, val)| Op::Put { dev, ent, id, val }),
        2 => (0..3usize, 0..4usize, 0..3usize).prop_map(|(dev, ent, id)| Op::Remove { dev, ent, id }),
        5 => (0..3usize, 0..7usize, 0..5usize, prop::bool::weighted(0.1)).prop_map(|(dev, read, write, crash)| Op::Sync { dev, read, write, crash }),
        1 => (1..86_400_000i64).prop_map(Op::Advance),
        1 => Just(Op::Garbage),
        1 => (0..20usize).prop_map(Op::Rollback),
        1 => Just(Op::Rename),
        1 => Just(Op::RenameBack),
    ]
}

const BODIES: [&str; 5] = ["", "Gnade", "Glaube", "Hoffnung 😀", "Liebe"];
const ENTITIES: [&str; 4] = ["note", "bookmark", "listeningDay", "planDay"];

fn record_id(ent: usize, id: usize) -> String {
    match ENTITIES[ent] {
        "listeningDay" => format!("listeningDay:{id}"),
        "planDay" => format!("planDay:nt:{}", id + 1),
        _ => format!("{:032x}", 0x100 * (ent + 1) + id),
    }
}

/// Full rows, so a put on a deleted record projects again; `val` varies the user-written fields.
/// Listening counters only grow over time, as on a real device: every op advances `now` by at
/// least a second, which outweighs `val`.
fn row(ent: usize, id: usize, val: usize, now: i64) -> Row {
    let anchor = json!({"k": "v", "ed": "LUT1912", "from": 43_003_016 + id as i64, "to": 43_003_016 + id as i64});
    let v = match ENTITIES[ent] {
        "note" => json!({"anchor": anchor, "body": BODIES[val], "createdAt": T0}),
        "bookmark" => json!({"anchor": anchor, "label": format!("L{}", val % 2), "position": val as i64 / 2, "createdAt": T0}),
        "listeningDay" => json!({"day": "2026-12-09", "bookKey": "catalog:x:de", "chapter": id, "listenedMs": (now - T0) / 100 + val as i64, "contentMs": (now - T0) / 2000}),
        _ => json!({"planId": "nt", "day": id + 1, "completedAt": T0 + val as i64}),
    };
    v.as_object().cloned().unwrap()
}

fn devices() -> Vec<Device> {
    let cfg = |id: &str, app: &str, skew: i64| DeviceConfig {
        device_id: id.into(),
        app: app.into(),
        skew_ms: skew,
        instance: None,
        passphrase: None,
        salt: None,
        iter: 600_000,
        no_protect: false,
    };
    vec![
        Device::new("A", &cfg("aaaaaaaaaaaaaaaa", "studio", 0), global().clone(), &Value::Null),
        // a phone whose clock runs three days ahead (§4.3 clamp)
        Device::new("B", &cfg("bbbbbbbbbbbbbbbb", "bible", 3 * 86_400_000), global().clone(), &Value::Null),
        Device::new("C", &cfg("cccccccccccccccc", "studio", -3_600_000), global().clone(), &Value::Null),
    ]
}

fn run_history(ops: &[Op]) -> Result<(), TestCaseError> {
    let mut p = SimFile::new("Socinus Sync.sscloud");
    let mut ds = devices();
    let mut now = T0;
    let sync_id = "55555555555555555555555555555555";
    ds[0].link(sync_id, now);
    ds[0].put("note", &record_id(0, 0), &row(0, 0, 1, now), Some(now));
    let r = ds[0].sync(&mut p, now + 1000, &Mode { create: true, ..Mode::from_json(None) });
    prop_assert!(r.error.is_none());
    for d in ds.iter_mut().skip(1) {
        now += 1000;
        d.link(sync_id, now);
        let r = d.sync(&mut p, now, &Mode::from_json(None));
        prop_assert!(r.error.is_none());
    }
    for op in ops {
        now += 1000;
        match op {
            Op::Put { dev, ent, id, val } => ds[*dev].put(ENTITIES[*ent], &record_id(*ent, *id), &row(*ent, *id, *val, now), Some(now)),
            Op::Remove { dev, ent, id } => {
                let k = (ENTITIES[*ent].to_string(), record_id(*ent, *id));
                if ds[*dev].local.rows.contains_key(&k) {
                    ds[*dev].remove(&k.0, &k.1, Some(now));
                }
            }
            Op::Sync { dev, read, write, crash } => {
                let mode = Mode {
                    read: ["normal", "normal", "stale", "stale:2", "partial", "placeholder", "missing"][*read].into(),
                    write: ["normal", "normal", "lost", "conflict", "noTruncate"][*write].into(),
                    create: false,
                    accept_other: false,
                    crash: *crash,
                };
                ds[*dev].sync(&mut p, now, &mode);
            }
            Op::Advance(ms) => now += ms,
            Op::Garbage => {
                if p.current.is_some() {
                    p.act(&json!({"action": "garbage"}), None);
                }
            }
            Op::Rollback(i) => {
                if !p.versions.is_empty() && p.current.is_some() {
                    p.act(&json!({"action": "rollback", "to": i % p.versions.len()}), None);
                }
            }
            Op::Rename => p.rename("Socinus Sync renamed.sscloud"),
            Op::RenameBack => p.rename_back(),
        }
    }
    // the providers stop misbehaving; the user re-picks a renamed file (§9.6)
    p.rename_back();
    let mut rounds = 0;
    loop {
        let mut wrote = false;
        for d in ds.iter_mut() {
            now += 1000;
            let r = d.sync(&mut p, now, &Mode::from_json(None));
            prop_assert!(r.error.is_none(), "{} failed with {:?}", d.name, r.error);
            wrote |= r.wrote;
        }
        if !wrote {
            break;
        }
        rounds += 1;
        prop_assert!(rounds < 10, "no quiescence after 10 rounds");
    }
    let file = decode_file(p.current.as_deref().unwrap(), KeySource::None).unwrap();
    let none = BTreeSet::new();
    let want = decision_hash(&file.state, &none, false);
    for d in &ds {
        prop_assert_eq!(decision_hash(&d.mirror, &none, false), want.clone(), "device {} differs from the file", d.name);
        prop_assert!(d.local.dirty.is_empty(), "device {} still has unsynced changes", d.name);
    }
    // what the user sees is the same everywhere: the same rows, each holding the projected values
    // (a device's own rows keep what it wrote, without the defaults of fields it never set)
    for d in &ds {
        let visible: BTreeSet<_> = d.local.rows.keys().filter(|(e, _)| e != "device").cloned().collect();
        let first: BTreeSet<_> = ds[0].local.rows.keys().filter(|(e, _)| e != "device").cloned().collect();
        prop_assert_eq!(&visible, &first, "device {} shows other rows", d.name);
        for ((e, id), row) in d.local.rows.iter().filter(|((e, _), _)| e != "device") {
            let rec = get(&file.state, e, id).expect("row without record");
            let Some(Projection::Fields(p)) = project(e, rec, global()) else { return Err(TestCaseError::fail(format!("{e} {id} not projectable"))) };
            for (n, v) in row {
                prop_assert_eq!(canon(v).unwrap(), canon(&p[n]).unwrap(), "{} {} {}.{}", d.name, e, id, n);
            }
        }
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 400, ..ProptestConfig::default() })]

    /// §9.4: with lost updates, conflicted copies, stale and partial reads, trailing garbage,
    /// rollbacks, renames, crashes and a skewed clock, every device reaches the file's state once
    /// the provider behaves, and nobody writes any more.
    #[test]
    fn random_histories_converge(ops in prop::collection::vec(op(), 1..64)) {
        run_history(&ops)?;
    }
}

// ---- heavy fixture (plan §2.7, §6.3) -----------------------------------------------------------

const WORDS: [&str; 24] = [
    "Gott", "Vater", "Sohn", "Gnade", "Glaube", "Hoffnung", "Liebe", "Gesetz", "Evangelium", "Wahrheit", "Leben", "Licht", "Welt", "Herz",
    "Wort", "Geist", "Reich", "Himmel", "Erde", "Kirche", "Schrift", "Heil", "Frieden", "Gerechtigkeit",
];

fn words(g: &mut Gen, chars: usize) -> String {
    let mut s = String::new();
    while s.len() < chars {
        s.push_str(WORDS[g.next(WORDS.len() as u64) as usize]);
        s.push(if g.next(9) == 0 { '.' } else { ' ' });
    }
    s
}

fn add(s: &mut State, g: &mut Gen, entity: &str, id: String, fields: Value) {
    let h = fmt(T0 + g.next(30_000_000_000) as i64, 0, "aaaaaaaaaaaaaaaa").unwrap();
    let f = fields.as_object().unwrap().iter().map(|(k, v)| (k.clone(), FieldState::plain(v.clone(), h.clone()))).collect();
    put(s, entity, Record { id, del: Del { v: false, h }, dh: None, f, ak: None, bt: None });
}

/// The heavy user of plan §2.7 (~13 MB raw).
fn heavy_state() -> State {
    let mut g = Gen(7);
    let mut s = State::new();
    let anchor = |i: usize| json!({"k": "v", "ed": "LUT1912", "from": 40_001_001 + (i as i64 % 30_000), "to": 40_001_001 + (i as i64 % 30_000), "r": [0, 12]});
    for i in 0..20_000 {
        add(&mut s, &mut g, "highlight", format!("{i:032x}"), json!({"anchor": anchor(i), "color": "yellow", "style": "fill", "createdAt": T0}));
    }
    for i in 0..5_000 {
        let body = words(&mut g, 400);
        add(&mut s, &mut g, "note", format!("{:032x}", 0x1_0000_0000u64 + i), json!({"anchor": anchor(i as usize), "body": body, "createdAt": T0, "updatedAt": T0}));
    }
    for i in 0..2_000 {
        add(&mut s, &mut g, "bookmark", format!("{:032x}", 0x2_0000_0000u64 + i), json!({"anchor": anchor(i as usize), "label": "Lesezeichen", "createdAt": T0}));
    }
    for i in 0..300 {
        add(&mut s, &mut g, "memoryVerse", format!("{:032x}", 0x3_0000_0000u64 + i), json!({"ed": "LUT1912", "from": 43_003_016, "to": 43_003_017, "tags": ["Gnade"], "createdAt": T0}));
    }
    for i in 0..1_189 {
        add(&mut s, &mut g, "readChapter", format!("readChapter:{}", 1_001_000 + i * 1000), json!({"canonId": 1_001_000 + i * 1000, "readAt": T0}));
    }
    for i in 0..3_000 {
        add(&mut s, &mut g, "planDay", format!("planDay:p{}:{}", i / 365, i % 365 + 1), json!({"planId": format!("p{}", i / 365), "day": i % 365 + 1, "completedAt": T0}));
    }
    for i in 0..1_000 {
        let body = words(&mut g, 200);
        add(&mut s, &mut g, "prayerItem", format!("{:032x}", 0x4_0000_0000u64 + i), json!({"list": format!("{:032x}", 1), "title": "Bitte", "body": body, "createdAt": T0}));
    }
    for i in 0..60 {
        let paras: Vec<Value> = (0..60).map(|_| json!({"type": "paragraph", "content": [{"type": "text", "text": words(&mut g, 480)}]})).collect();
        add(&mut s, &mut g, "document", format!("{:032x}", 0x5_0000_0000u64 + i), json!({"title": "Predigt", "doc": {"type": "doc", "content": paras}, "createdAt": T0}));
    }
    for i in 0..500 {
        add(&mut s, &mut g, "history", format!("history:{i:032x}"), json!({"target": anchor(i), "visitedAt": T0}));
    }
    for i in 0..40 {
        let slides: Vec<Value> = (0..20).map(|_| json!({"kind": "text", "text": words(&mut g, 200)})).collect();
        add(&mut s, &mut g, "slideDeck", format!("{:032x}", 0x6_0000_0000u64 + i), json!({"deck": {"slides": slides}}));
    }
    s
}

fn opts(rev: u64) -> EncodeOpts<'static> {
    EncodeOpts {
        sync_id: "55555555555555555555555555555555".into(),
        aliases: vec![],
        rev,
        drop_epoch: 0,
        drop_acks: None,
        restart_of: None,
        written_by: "aaaaaaaaaaaaaaaa".into(),
        written_at: T0,
        enc: None,
        part_raw: PART_TARGET,
    }
}

/// Plan §6.3 budget: read + merge + write of the heavy fixture. Prints the times (debug build of
/// this crate; dependencies are optimised) and checks the round trip.
#[test]
fn heavy_fixture_decode_merge_encode() {
    let state = heavy_state();
    let bytes = encode_file(&state, &opts(1)).unwrap();
    // another device changed 200 notes and deleted 50 highlights
    let mut other = state.clone();
    let h2 = fmt(T0 + 40_000_000_000, 0, "bbbbbbbbbbbbbbbb").unwrap();
    for r in other.get_mut("note").unwrap().values_mut().take(200) {
        r.f.get_mut("body").unwrap().v = json!("geändert");
        r.f.get_mut("body").unwrap().h = h2.clone();
        r.del.h = h2.clone();
    }
    for r in other.get_mut("highlight").unwrap().values_mut().take(50) {
        *r = merge_record(r, &Record { id: r.id.clone(), del: Del { v: true, h: h2.clone() }, dh: None, f: BTreeMap::new(), ak: Some(vec!["bbbbbbbbbbbbbbbb".into()]), bt: None });
    }
    let t = Instant::now();
    let file = decode_file(&bytes, KeySource::None).unwrap();
    let t_read = t.elapsed();
    let t = Instant::now();
    let merged = merge_states(&other, &file.state);
    let needs = decision_hash(&merged, &BTreeSet::new(), false) != decision_hash(&file.state, &BTreeSet::new(), false);
    let t_merge = t.elapsed();
    let t = Instant::now();
    let out = encode_file(&merged, &opts(2)).unwrap();
    let t_write = t.elapsed();
    let raw: u64 = file.header.chunks.iter().map(|c| c.raw_len).sum();
    eprintln!(
        "heavy fixture: {} records, raw {:.1} MB, file {:.2} MB, {} chunks; read {} ms, merge+decide {} ms, write {} ms (total {} ms)",
        state.values().map(|m| m.len()).sum::<usize>(),
        raw as f64 / 1e6,
        bytes.len() as f64 / 1e6,
        file.header.chunks.len(),
        t_read.as_millis(),
        t_merge.as_millis(),
        t_write.as_millis(),
        (t_read + t_merge + t_write).as_millis(),
    );
    assert_eq!(state_hash(&file.state), state_hash(&state));
    assert!(needs);
    assert_eq!(state_hash(&decode_file(&out, KeySource::None).unwrap().state), state_hash(&merged));
}
