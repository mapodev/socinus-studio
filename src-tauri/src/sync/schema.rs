//! Field types (§7.1) and the projection rule (§7.2): incomplete and quarantined records stay in the
//! mirror and are never projected.

use serde_json::{Map, Value};

use super::canon::{canon, is_int, safe_int, MAX_SAFE};
use super::catalogue::{global, Catalogue};
use super::hlc;
use super::protect::{anchor_error, is_js_space, patterns};
use super::record::{is_field_name, is_id, Record};

const COLORS: [&str; 5] = ["yellow", "green", "teal", "blue", "violet"];
const CANON_LO: i64 = 1_000_000;
const CANON_HI: i64 = 99_999_999;

fn only_keys(v: &Value, allowed: &[&str]) -> bool {
    v.as_object().is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
}

fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

fn bytes_of(v: &Value) -> Option<usize> {
    canon(v).ok().map(|c| c.len())
}

fn check(ok: bool, reason: &str) -> Option<String> {
    (!ok).then(|| reason.to_string())
}

/// §7.1: `None` when `v` has type `t`, else the reason.
pub fn type_error(t: &str, v: &Value) -> Option<String> {
    let t = match t.strip_suffix('?') {
        Some(_) if v.is_null() => return None,
        Some(base) => base,
        None => t,
    };
    let p = patterns();
    let str_ok = |re: &regex::Regex| v.as_str().is_some_and(|s| re.is_match(s));
    if let Some(rest) = t.strip_prefix("str1<=").map(|n| (true, n)).or_else(|| t.strip_prefix("str<=").map(|n| (false, n))) {
        let (non_empty, n) = rest;
        let Some(s) = v.as_str() else { return Some("string".into()) };
        if non_empty && s.chars().all(is_js_space) {
            return Some("empty".into());
        }
        return check(units(s) <= n.parse().unwrap_or(0), "too long");
    }
    for prefix in ["json<=", "doc<=", "deck<=", "blockData<="] {
        if let Some(n) = t.strip_prefix(prefix) {
            if !v.is_object() {
                return Some("object".into());
            }
            return check(bytes_of(v).is_some_and(|b| b <= n.parse().unwrap_or(0)), "too large");
        }
    }
    if let Some(list) = t.strip_prefix("enum:") {
        return check(v.as_str().is_some_and(|s| list.split(',').any(|x| x == s)), "enum");
    }
    if let Some(n) = t.strip_prefix("verseAnchors<=") {
        return check(v.as_array().is_some_and(|a| a.len() <= n.parse().unwrap_or(0)), "refs");
    }
    if let Some(n) = t.strip_prefix("editions<=") {
        let cat = global();
        let ok = v.as_array().is_some_and(|a| a.len() <= n.parse().unwrap_or(0) && a.iter().all(|x| x.as_str().is_some_and(|s| cat.edition_re.is_match(s))));
        return check(ok, "editions");
    }
    match t {
        "int" => check(is_int(v, -MAX_SAFE, MAX_SAFE), "int"),
        "int>=0" => check(is_int(v, 0, MAX_SAFE), "int>=0"),
        "int1<=3660" => check(is_int(v, 1, 3660), "range"),
        "ms" => check(is_int(v, 0, 9_999_999_999_999), "ms"),
        "day" => check(is_int(v, 0, 200_000), "day"),
        "bool" => check(v.is_boolean(), "bool"),
        "uid" => check(str_ok(&p.uid), "uid"),
        "hex32" => check(str_ok(&p.uid), "hex32"),
        "color" => check(v.as_str().is_some_and(|s| COLORS.contains(&s)), "color"),
        "canon" => check(is_int(v, CANON_LO, CANON_HI), "canon"),
        "edition" => check(v.as_str().is_some_and(|s| global().edition_re.is_match(s)), "edition"),
        "slug" => check(str_ok(&p.slug), "slug"),
        "lang" => check(str_ok(&p.lang), "lang"),
        "sec" => check(str_ok(&p.sec), "sec"),
        "planId" => check(str_ok(&p.plan_id), "planId"),
        "cardId" => check(str_ok(&p.card_id), "cardId"),
        "ease" => check(is_int(v, 1300, 5000), "ease"),
        "grade" => check(is_int(v, 0, 3), "grade"),
        "strong" => check(is_int(v, 1, 99_999), "strong"),
        "ratePct" => check(is_int(v, 25, 400), "ratePct"),
        "date" => check(str_ok(&p.date), "date"),
        "anchor" => anchor_error(v, &["v", "w"]),
        "target" => anchor_error(v, &["v", "w", "x"]),
        "tags" => check(
            v.as_array().is_some_and(|a| a.len() <= 20 && a.iter().all(|x| x.as_str().is_some_and(|s| (1..=80).contains(&units(s))))),
            "tags",
        ),
        "canonRange" => check(
            v.as_array().is_some_and(|a| {
                a.len() == 2 && is_int(&a[0], CANON_LO, CANON_HI) && safe_int(&a[0]).is_some_and(|lo| is_int(&a[1], lo, CANON_HI))
            }),
            "canonRange",
        ),
        "ownerRef" => check(
            only_keys(v, &["type", "uid"]) && matches!(v["type"].as_str(), Some("note" | "document")) && str_ok_at(v, "uid", &p.uid),
            "ownerRef",
        ),
        "itemRef" => check(
            only_keys(v, &["type", "uid"]) && matches!(v["type"].as_str(), Some("bookmark" | "highlight" | "note")) && str_ok_at(v, "uid", &p.uid),
            "itemRef",
        ),
        "conflictRef" => check(
            only_keys(v, &["id", "field", "h"])
                && v["id"].as_str().is_some_and(is_id)
                && v["field"].as_str().is_some_and(is_field_name)
                && v["h"].as_str().is_some_and(hlc::is_stamp_syntax),
            "conflictRef",
        ),
        "formatVersion" => check(only_keys(v, &["major", "minor"]) && is_int(&v["major"], 1, 255) && is_int(&v["minor"], 0, 65535), "formatVersion"),
        "prefValue" => check(bytes_of(v).is_some_and(|b| b <= 4096), "too large"),
        "readTimes" => read_times_error(v),
        "readings" => check(v.as_array().is_some_and(|a| (1..=3660).contains(&a.len()) && bytes_of(v).is_some_and(|b| b <= 262_144)), "readings"),
        "sm2" => {
            const KEYS: [(&str, &str); 7] = [
                ("easeMilli", "ease"),
                ("interval", "int>=0"),
                ("reps", "int>=0"),
                ("lapses", "int>=0"),
                ("dueDay", "day"),
                ("lastDay", "day?"),
                ("lastGrade", "grade?"),
            ];
            let ok = only_keys(v, &KEYS.map(|(k, _)| k))
                && KEYS[..5].iter().all(|(k, _)| v.get(*k).is_some())
                && KEYS.iter().all(|(k, t)| v.get(*k).is_none_or(|x| type_error(t, x).is_none()));
            check(ok, "sm2")
        }
        "leitner" => check(
            only_keys(v, &["box", "dueAt", "reviewCount"])
                && is_int(&v["box"], 1, 5)
                && type_error("ms", &v["dueAt"]).is_none()
                && v.get("reviewCount").filter(|x| !x.is_null()).is_none_or(|x| type_error("int>=0", x).is_none()),
            "leitner",
        ),
        _ => Some(format!("unknown type {t}")),
    }
}

/// §7.8 `readTimes`: at most 200 entries `[t]` or `[t, ed]`, sorted by `t`, then `ed` (an entry
/// without `ed` first), no entry twice.
fn read_times_error(v: &Value) -> Option<String> {
    let Some(a) = v.as_array().filter(|a| a.len() <= 200) else { return Some("readTimes".into()) };
    let mut prev: Option<(i64, &str)> = None;
    for x in a {
        let Some(e) = x.as_array().filter(|e| (1..=2).contains(&e.len())) else { return Some("readTimes".into()) };
        if type_error("ms", &e[0]).is_some() || e.get(1).is_some_and(|ed| type_error("edition", ed).is_some()) {
            return Some("readTimes".into());
        }
        let cur = (e[0].as_i64().unwrap_or(0), e.get(1).and_then(Value::as_str).unwrap_or(""));
        if prev.is_some_and(|p| cur <= p) {
            return Some("readTimes order".into());
        }
        prev = Some(cur);
    }
    None
}

fn str_ok_at(v: &Value, key: &str, re: &regex::Regex) -> bool {
    v.get(key).and_then(Value::as_str).is_some_and(|s| re.is_match(s))
}

/// The result of projecting a live record (§7.2).
#[derive(Debug, Clone, PartialEq)]
pub enum Projection {
    /// Every catalogue field with its value or default.
    Fields(Map<String, Value>),
    /// A key field is missing.
    Incomplete(String),
    /// A value breaks its type (or an entity rule).
    Quarantine(String),
}

/// §7.2: projection of a record; `None` for a tombstone or an entity the catalogue does not know.
pub fn project(entity: &str, rec: &Record, cat: &Catalogue) -> Option<Projection> {
    let spec = cat.entities.get(entity)?;
    if rec.del.v {
        return None;
    }
    let mut out = Map::new();
    for (name, fs) in &spec.fields {
        match rec.f.get(name) {
            Some(cur) => {
                out.insert(name.clone(), cur.v.clone());
            }
            None if fs.key => return Some(Projection::Incomplete(name.clone())),
            None => {
                out.insert(name.clone(), fs.default.clone().unwrap_or(Value::Null));
            }
        }
    }
    for (name, fs) in &spec.fields {
        if let Some(e) = type_error(&fs.ty, &out[name]) {
            return Some(Projection::Quarantine(format!("{name}: {e}")));
        }
    }
    if entity == "collectionItem" && out["ref"].is_null() == out["anchor"].is_null() {
        return Some(Projection::Quarantine("ref xor anchor".into()));
    }
    // §7.8: valid per-device fields travel along; an invalid one is left out, never quarantined
    if let Some(d) = &spec.device_fields {
        for (name, cur) in &rec.f {
            if spec.is_device_field(name) && type_error(&d.ty, &cur.v).is_none() {
                out.insert(name.clone(), cur.v.clone());
            }
        }
    }
    Some(Projection::Fields(out))
}
