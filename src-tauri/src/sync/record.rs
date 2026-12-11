//! Record states (§5.1) and their wire form (§6.3).

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

use super::canon::safe_int;
use super::hlc::{self, is_device_id};
use super::SyncError;

/// §5.1 / §6.4: at most this many acknowledgements per tombstone.
pub const MAX_ACKS: usize = 256;

/// The counter class of a field (`m`, §5.2). Order: absent < `max` < `min` (§5.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Counter {
    Max,
    Min,
}

impl Counter {
    pub fn as_str(self) -> &'static str {
        match self {
            Counter::Max => "max",
            Counter::Min => "min",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "max" => Some(Counter::Max),
            "min" => Some(Counter::Min),
            _ => None,
        }
    }
}

/// `{v, h, o?, pb?, m?}` (§5.1).
#[derive(Debug, Clone, PartialEq)]
pub struct FieldState {
    pub v: Value,
    pub h: String,
    pub o: Option<String>,
    pub pb: Option<String>,
    pub m: Option<Counter>,
}

impl FieldState {
    pub fn plain(v: Value, h: impl Into<String>) -> Self {
        Self { v, h: h.into(), o: None, pb: None, m: None }
    }
    /// `origin(fs)`: the stamp the value was really written at (§5.1).
    pub fn origin(&self) -> &str {
        self.o.as_deref().unwrap_or(&self.h)
    }
}

/// The delete register.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Del {
    pub v: bool,
    pub h: String,
}

/// One `bt` entry: the text a deleter had seen (§5.5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeenText {
    pub o: String,
    pub pb: Option<String>,
}

/// A record in expanded form (§5.1).
#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    pub id: String,
    pub del: Del,
    pub dh: Option<String>,
    /// Field names are ASCII (§5.1), so the map order is the spec's string order.
    pub f: BTreeMap<String, FieldState>,
    pub ak: Option<Vec<String>>,
    pub bt: Option<BTreeMap<String, SeenText>>,
}

impl Record {
    /// The newest stamp in the record: `del.h`, `dh` and every field `h`.
    pub fn max_h(&self) -> &str {
        let mut m = self.del.h.as_str();
        if let Some(dh) = &self.dh {
            if dh.as_str() > m {
                m = dh;
            }
        }
        for fs in self.f.values() {
            if fs.h.as_str() > m {
                m = &fs.h;
            }
        }
        m
    }
}

fn is_name(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 40 && b[0].is_ascii_lowercase() && b.iter().all(u8::is_ascii_alphanumeric)
}

/// §5.1 field and entity names: `^[a-z][A-Za-z0-9]{0,39}$`.
pub fn is_field_name(s: &str) -> bool {
    is_name(s)
}

/// §5.1 / §8.1 ids: `^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$`.
pub fn is_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 200
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|c| c.is_ascii_alphanumeric() || b":._-".contains(c))
}

/// Field state → expanded JSON (`{h, v, o?, pb?, m?}`).
fn field_json(fs: &FieldState) -> Value {
    let mut o = Map::new();
    o.insert("h".into(), Value::String(fs.h.clone()));
    o.insert("v".into(), fs.v.clone());
    if let Some(x) = &fs.o {
        o.insert("o".into(), Value::String(x.clone()));
    }
    if let Some(x) = &fs.pb {
        o.insert("pb".into(), Value::String(x.clone()));
    }
    if let Some(m) = fs.m {
        o.insert("m".into(), Value::String(m.as_str().into()));
    }
    Value::Object(o)
}

fn bt_json(bt: &BTreeMap<String, SeenText>) -> Value {
    let mut out = Map::new();
    for (n, x) in bt {
        let mut e = Map::new();
        e.insert("o".into(), Value::String(x.o.clone()));
        if let Some(pb) = &x.pb {
            e.insert("pb".into(), Value::String(pb.clone()));
        }
        out.insert(n.clone(), Value::Object(e));
    }
    Value::Object(out)
}

/// The expanded form as JSON (§5.1), the input of the state hash (§5.6).
pub fn expanded(r: &Record) -> Value {
    let mut out = Map::new();
    out.insert("del".into(), json!({"h": r.del.h, "v": r.del.v}));
    out.insert("f".into(), Value::Object(r.f.iter().map(|(k, fs)| (k.clone(), field_json(fs))).collect()));
    out.insert("id".into(), Value::String(r.id.clone()));
    if let Some(dh) = &r.dh {
        out.insert("dh".into(), Value::String(dh.clone()));
    }
    if let Some(ak) = &r.ak {
        out.insert("ak".into(), json!(ak));
    }
    if let Some(bt) = &r.bt {
        out.insert("bt".into(), bt_json(bt));
    }
    Value::Object(out)
}

fn only_keys(v: &Value, allowed: &[&str]) -> bool {
    v.as_object().is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
}

fn str_of(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
}

/// A stamp field: `E_HLC` unless it is a valid stamp string.
fn stamp_of(v: &Value) -> Result<String, SyncError> {
    let s = v.as_str().ok_or_else(|| SyncError::new("E_HLC", v.to_string()))?;
    hlc::parse(s)?;
    Ok(s.to_string())
}

/// An expanded record (§5.1) from JSON, as the vectors write states. Not validated beyond its
/// shape: the input is trusted (vectors, the own mirror).
pub fn from_expanded(v: &Value) -> Result<Record, SyncError> {
    let bad = |d: &str| SyncError::new("E_RECORD", d.to_string());
    if !only_keys(v, &["id", "del", "dh", "f", "ak", "bt"]) {
        return Err(bad("record keys"));
    }
    let id = str_of(v.get("id")).ok_or_else(|| bad("id"))?.to_string();
    let del = v.get("del").ok_or_else(|| bad("del"))?;
    let del = Del {
        v: del.get("v").and_then(Value::as_bool).ok_or_else(|| bad("del.v"))?,
        h: str_of(del.get("h")).ok_or_else(|| bad("del.h"))?.to_string(),
    };
    let mut f = BTreeMap::new();
    if let Some(fv) = v.get("f") {
        for (n, x) in fv.as_object().ok_or_else(|| bad("f"))? {
            let fs = FieldState {
                v: x.get("v").cloned().ok_or_else(|| bad("v"))?,
                h: str_of(x.get("h")).ok_or_else(|| bad("h"))?.to_string(),
                o: str_of(x.get("o")).map(str::to_string),
                pb: str_of(x.get("pb")).map(str::to_string),
                m: str_of(x.get("m")).and_then(Counter::parse),
            };
            f.insert(n.clone(), fs);
        }
    }
    let ak = match v.get("ak") {
        None | Some(Value::Null) => None,
        Some(a) => Some(
            a.as_array()
                .ok_or_else(|| bad("ak"))?
                .iter()
                .map(|x| x.as_str().map(str::to_string).ok_or_else(|| bad("ak")))
                .collect::<Result<Vec<_>, _>>()?,
        ),
    };
    let bt = match v.get("bt") {
        None | Some(Value::Null) => None,
        Some(b) => {
            let mut out = BTreeMap::new();
            for (n, x) in b.as_object().ok_or_else(|| bad("bt"))? {
                out.insert(
                    n.clone(),
                    SeenText { o: str_of(x.get("o")).ok_or_else(|| bad("bt.o"))?.to_string(), pb: str_of(x.get("pb")).map(str::to_string) },
                );
            }
            Some(out)
        }
    };
    Ok(Record { id, del, dh: str_of(v.get("dh")).map(str::to_string), f, ak, bt })
}

/// §6.3: the wire form of a record (stamps equal to `H` omitted).
pub fn to_wire(r: &Record) -> Value {
    let hh = r.max_h().to_string();
    let mut w = Map::new();
    w.insert("id".into(), Value::String(r.id.clone()));
    let mut del = Map::new();
    del.insert("v".into(), Value::Bool(r.del.v));
    if r.del.h != hh {
        del.insert("h".into(), Value::String(r.del.h.clone()));
    }
    w.insert("del".into(), Value::Object(del));
    if let Some(dh) = &r.dh {
        w.insert("dh".into(), Value::String(dh.clone()));
    }
    if let Some(bt) = &r.bt {
        w.insert("bt".into(), bt_json(bt));
    }
    if let Some(ak) = &r.ak {
        w.insert("ak".into(), json!(ak));
    }
    if !r.f.is_empty() {
        let mut f = Map::new();
        for (n, fs) in &r.f {
            let mut o = Map::new();
            o.insert("v".into(), fs.v.clone());
            if fs.h != hh {
                o.insert("h".into(), Value::String(fs.h.clone()));
            }
            if let Some(x) = &fs.o {
                o.insert("o".into(), Value::String(x.clone()));
            }
            if let Some(x) = &fs.pb {
                o.insert("pb".into(), Value::String(x.clone()));
            }
            if let Some(m) = fs.m {
                o.insert("m".into(), Value::String(m.as_str().into()));
            }
            f.insert(n.clone(), Value::Object(o));
        }
        w.insert("f".into(), Value::Object(f));
    }
    w.insert("h".into(), Value::String(hh));
    Value::Object(w)
}

/// §5.1 normal form: a plain field at or below the cover is covered (repaired values survive at
/// `h = cover`); counters never are.
pub fn covered(fs: &FieldState, cover: &str) -> bool {
    fs.m.is_none() && (fs.h.as_str() < cover || (fs.h == cover && fs.o.is_none()))
}

/// §6.3: a wire record (already canonical JSON) → expanded record, checking every rule. Stamp
/// errors are `E_HLC`, all others `E_RECORD` (a file reports both as `E_RECORD`).
pub fn from_wire(w: &Value) -> Result<Record, SyncError> {
    let bad = |d: &str| SyncError::new("E_RECORD", d.to_string());
    if !only_keys(w, &["id", "h", "del", "dh", "bt", "ak", "f"]) {
        return Err(bad("record keys"));
    }
    let id = match str_of(w.get("id")) {
        Some(s) if is_id(s) => s.to_string(),
        _ => return Err(bad("id")),
    };
    let hh = stamp_of(w.get("h").unwrap_or(&Value::Null))?;
    let wdel = w.get("del").unwrap_or(&Value::Null);
    let del_v = match (only_keys(wdel, &["v", "h"]), wdel.get("v").and_then(Value::as_bool)) {
        (true, Some(b)) => b,
        _ => return Err(bad("del")),
    };
    let del_h = match wdel.get("h") {
        Some(x) => {
            let s = stamp_of(x)?;
            if s == hh {
                return Err(bad("del.h must be omitted"));
            }
            s
        }
        None => hh.clone(),
    };
    let mut r = Record { id, del: Del { v: del_v, h: del_h }, dh: None, f: BTreeMap::new(), ak: None, bt: None };
    if let Some(x) = w.get("dh") {
        let dh = stamp_of(x)?;
        if del_v {
            return Err(bad("dh on a tombstone"));
        }
        if dh >= r.del.h {
            return Err(bad("dh must be older than del.h"));
        }
        r.dh = Some(dh);
    }
    if del_v {
        let ak = w.get("ak").and_then(Value::as_array).ok_or_else(|| bad("tombstone without ak"))?;
        if ak.is_empty() || ak.len() > MAX_ACKS {
            return Err(bad("tombstone without ak"));
        }
        let mut out: Vec<String> = Vec::with_capacity(ak.len());
        for d in ak {
            match d.as_str() {
                Some(s) if is_device_id(s) && out.last().is_none_or(|p| p.as_str() < s) => out.push(s.to_string()),
                _ => return Err(bad("ak")),
            }
        }
        r.ak = Some(out);
        if let Some(bt) = w.get("bt") {
            let obj = bt.as_object().ok_or_else(|| bad("bt"))?;
            let mut out = BTreeMap::new();
            for (n, x) in obj {
                if !is_name(n) || !only_keys(x, &["o", "pb"]) || !x.get("o").is_some_and(Value::is_string) {
                    return Err(bad("bt"));
                }
                let o = stamp_of(&x["o"])?;
                if o >= r.del.h {
                    return Err(bad("bt.o must be older than del.h"));
                }
                let pb = match x.get("pb") {
                    None => None,
                    Some(p) => {
                        if !p.is_string() {
                            return Err(bad("bt.pb must be older than bt.o"));
                        }
                        let pb = stamp_of(p)?;
                        if pb >= o {
                            return Err(bad("bt.pb must be older than bt.o"));
                        }
                        Some(pb)
                    }
                };
                out.insert(n.clone(), SeenText { o, pb });
            }
            r.bt = Some(out);
        }
    } else if w.get("ak").is_some() || w.get("bt").is_some() {
        return Err(bad("ak/bt on a live record"));
    }
    if let Some(fv) = w.get("f") {
        let obj = fv.as_object().ok_or_else(|| bad("empty f"))?;
        if obj.is_empty() {
            return Err(bad("empty f"));
        }
        for (n, fs) in obj {
            if !is_name(n) {
                return Err(bad("field name"));
            }
            if !only_keys(fs, &["v", "h", "o", "pb", "m"]) || fs.get("v").is_none() {
                return Err(bad("field state"));
            }
            let h = match fs.get("h") {
                Some(x) => {
                    let s = stamp_of(x)?;
                    if s == hh {
                        return Err(bad("field h must be omitted"));
                    }
                    s
                }
                None => hh.clone(),
            };
            let mut st = FieldState::plain(fs["v"].clone(), h);
            if let Some(x) = fs.get("o") {
                let o = stamp_of(x)?;
                if o >= st.h {
                    return Err(bad("o must be older than h"));
                }
                st.o = Some(o);
            }
            if let Some(x) = fs.get("pb") {
                let pb = stamp_of(x)?;
                if pb.as_str() >= st.origin() {
                    return Err(bad("pb must be older than the value"));
                }
                st.pb = Some(pb);
            }
            if let Some(x) = fs.get("m") {
                let m = x.as_str().and_then(Counter::parse).ok_or_else(|| bad("m"))?;
                if st.pb.is_some() || st.o.is_some() {
                    return Err(bad("pb/o on a counter"));
                }
                if !st.v.is_null() && safe_int(&st.v).is_none() {
                    return Err(bad("counter value"));
                }
                st.m = Some(m);
            }
            r.f.insert(n.clone(), st);
        }
    }
    if r.max_h() != hh {
        return Err(bad("h is not the newest stamp"));
    }
    let cover = if r.del.v { Some(r.del.h.clone()) } else { r.dh.clone() };
    if let Some(c) = cover {
        if r.f.values().any(|fs| covered(fs, &c)) {
            return Err(bad("covered field present"));
        }
    }
    Ok(r)
}

/// Shorthand used by the decoder and tests: `from_wire` with every error reported as `E_RECORD`.
pub fn from_wire_in_file(w: &Value) -> Result<Record, SyncError> {
    from_wire(w).map_err(|e| SyncError::new("E_RECORD", e.to_string()))
}
