//! Content protection (§11): anchors carry addresses only, the text check `tc`, and the
//! protection check every record passes at fold time and before it is merged.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

use super::canon::{is_int, safe_int, sha256hex, MAX_DEPTH};
use super::catalogue::{global, Catalogue};
use super::merge::State;
use super::record::Record;
use super::{fail, SyncError};

const CANON_LO: i64 = 1_000_000;
const CANON_HI: i64 = 99_999_999;
const FORBIDDEN_KEYS: [&str; 2] = ["snippet", "fingerprint"];

pub(crate) struct Patterns {
    pub slug: Regex,
    pub lang: Regex,
    pub sec: Regex,
    pub tc: Regex,
    pub plan_id: Regex,
    pub card_id: Regex,
    pub date: Regex,
    pub uid: Regex,
}

/// The fixed patterns of §7.1 and §11.1 (ASCII classes: ECMAScript `\d` is ASCII, Rust's is not).
pub(crate) fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| {
        let r = |p: &str| Regex::new(p).expect("valid pattern");
        Patterns {
            slug: r("^[a-z0-9][a-z0-9-]{0,99}$"),
            lang: r("^[a-z]{2,3}$"),
            sec: r("^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$"),
            tc: r("^[0-9a-f]{16}$"),
            plan_id: r("^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$"),
            card_id: r("^[A-Za-z0-9-]{1,78}:[fr]$"),
            date: r("^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
            uid: r("^[0-9a-f]{32}$"),
        }
    })
}

fn is_match(re: &Regex, v: Option<&Value>) -> bool {
    v.and_then(Value::as_str).is_some_and(|s| re.is_match(s))
}

fn only_keys(v: &Value, allowed: &[&str]) -> bool {
    v.as_object().is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
}

/// §11.1: a work anchor, or a verse anchor whose edition is unknown or not free.
pub fn anchor_protected(a: &Value, cat: &Catalogue) -> bool {
    match a.get("k").and_then(Value::as_str) {
        Some("w") => true,
        Some("v") => match a.get("ed").and_then(Value::as_str) {
            Some(ed) => !cat.is_free(ed),
            None => true,
        },
        _ => false,
    }
}

/// §11.1: `None` when `a` is a valid anchor of one of `kinds`, else the reason.
pub fn anchor_error(a: &Value, kinds: &[&str]) -> Option<String> {
    let cat = global();
    let p = patterns();
    let Some(o) = a.as_object() else { return Some("not an object".into()) };
    let k = o.get("k").and_then(Value::as_str).filter(|k| kinds.contains(k));
    let Some(k) = k else { return Some("kind".into()) };
    let range_ok = |r: &Value, single: bool, max: i64| {
        r.as_array().is_some_and(|r| {
            r.len() == 2 && is_int(&r[0], 0, max) && is_int(&r[1], 0, max) && {
                let (s, e) = (safe_int(&r[0]).unwrap_or(0), safe_int(&r[1]).unwrap_or(0));
                if single {
                    s < e
                } else {
                    e >= 1
                }
            }
        })
    };
    match k {
        "v" => {
            if !only_keys(a, &["k", "ed", "from", "to", "r", "tc"]) {
                return Some("keys".into());
            }
            let ed_ok = match o.get("ed") {
                Some(Value::Null) => true,
                Some(Value::String(s)) => cat.edition_re.is_match(s),
                _ => false,
            };
            if !ed_ok {
                return Some("ed".into());
            }
            let from = o.get("from").filter(|x| is_int(x, CANON_LO, CANON_HI)).and_then(safe_int);
            let Some(from) = from.filter(|f| o.get("to").is_some_and(|t| is_int(t, *f, CANON_HI))) else {
                return Some("from/to".into());
            };
            let single = o.get("to").and_then(safe_int) == Some(from);
            if o.get("r").is_some_and(|r| !range_ok(r, single, 100_000)) {
                return Some("r".into());
            }
        }
        "w" => {
            if !only_keys(a, &["k", "work", "lang", "sec", "ord", "r", "tc"]) {
                return Some("keys".into());
            }
            if !is_match(&p.slug, o.get("work")) {
                return Some("work".into());
            }
            if !is_match(&p.lang, o.get("lang")) {
                return Some("lang".into());
            }
            if !is_match(&p.sec, o.get("sec")) {
                return Some("sec".into());
            }
            if !o.get("ord").is_some_and(|x| is_int(x, 0, 1_000_000)) {
                return Some("ord".into());
            }
            if o.get("r").is_some_and(|r| !range_ok(r, true, 1_000_000)) {
                return Some("r".into());
            }
        }
        _ => {
            if !only_keys(a, &["k", "t", "n"]) {
                return Some("keys".into());
            }
            if !matches!(o.get("t").and_then(Value::as_str), Some("H" | "G")) {
                return Some("t".into());
            }
            if !o.get("n").is_some_and(|x| is_int(x, 1, 99_999)) {
                return Some("n".into());
            }
        }
    }
    if let Some(tc) = o.get("tc") {
        if !is_match(&p.tc, Some(tc)) {
            return Some("tc".into());
        }
        if !anchor_protected(a, cat) || o.get("ed").is_some_and(Value::is_null) {
            return Some("tc on an unprotected or edition-less anchor".into());
        }
    }
    None
}

fn forbidden_key(v: &Value, depth: usize) -> Option<&'static str> {
    if depth > MAX_DEPTH {
        return None;
    }
    match v {
        Value::Object(o) => {
            for (k, x) in o {
                if let Some(f) = FORBIDDEN_KEYS.iter().find(|f| **f == k.as_str()) {
                    return Some(f);
                }
                if let Some(f) = forbidden_key(x, depth + 1) {
                    return Some(f);
                }
            }
            None
        }
        Value::Array(xs) => xs.iter().find_map(|x| forbidden_key(x, depth + 1)),
        _ => None,
    }
}

fn doc_error(node: &Value, cat: &Catalogue) -> Option<String> {
    let Some(o) = node.as_object() else { return Some("node".into()) };
    if o.get("type").and_then(Value::as_str) == Some("dossierEmbed") {
        if ["content", "text", "marks"].iter().any(|k| o.contains_key(*k)) {
            return Some("dossier embed with text".into());
        }
        let ok = match o.get("attrs") {
            None | Some(Value::Null) => true,
            Some(at) => {
                only_keys(at, &["dossierId", "lang"])
                    && at.as_object().is_some_and(|m| m.values().all(|x| x.as_str().is_some_and(|s| s.encode_utf16().count() <= 64)))
            }
        };
        return (!ok).then(|| "dossier attrs".into());
    }
    if let Some(anchor) = o.get("attrs").and_then(|at| at.get("anchor")) {
        if let Some(e) = anchor_error(anchor, &["v", "w"]) {
            return Some(format!("embedded anchor: {e}"));
        }
        if anchor_protected(anchor, cat) {
            if o.contains_key("content") || o.contains_key("text") {
                return Some("protected embed with content".into());
            }
            for k in ["text", "html", "content", "quote"] {
                if o["attrs"].get(k).is_some() {
                    return Some(format!("protected embed attr {k}"));
                }
            }
        }
    }
    if let Some(c) = o.get("content") {
        let Some(xs) = c.as_array() else { return Some("content".into()) };
        for x in xs {
            if let Some(e) = doc_error(x, cat) {
                return Some(e);
            }
        }
    }
    None
}

/// §11.3 rule 4 for document types other than `doc` (Bible studies, sermon outlines, types of a
/// later minor): every object with an anchor has a valid one; a protected one carries no text.
fn structured_error(v: &Value, depth: usize, cat: &Catalogue) -> Option<String> {
    if depth > MAX_DEPTH {
        return None;
    }
    match v {
        Value::Object(o) => {
            if let Some(a) = o.get("anchor").filter(|a| !a.is_null()) {
                if let Some(e) = anchor_error(a, &["v", "w"]) {
                    return Some(format!("embedded anchor: {e}"));
                }
                if anchor_protected(a, cat) {
                    if let Some(k) = ["html", "content", "quote"].iter().find(|k| o.contains_key(**k)) {
                        return Some(format!("protected anchor with {k}"));
                    }
                    if o.get("text").is_some_and(|t| t.as_str() != Some("")) {
                        return Some("protected anchor with text".into());
                    }
                }
            }
            o.iter().filter(|(k, _)| k.as_str() != "anchor").find_map(|(_, x)| structured_error(x, depth + 1, cat))
        }
        Value::Array(xs) => xs.iter().find_map(|x| structured_error(x, depth + 1, cat)),
        _ => None,
    }
}

fn deck_error(deck: &Value) -> Option<String> {
    let Some(slides) = deck.get("slides").and_then(Value::as_array) else { return Some("deck".into()) };
    for s in slides {
        if !(s.is_object() || s.is_array()) {
            return Some("slide".into());
        }
        let protected = |x: &Value| x.get("protected") == Some(&Value::Bool(true));
        if (s.get("kind").and_then(Value::as_str) == Some("quote") || protected(s)) && s.get("text").is_some() {
            return Some("protected slide with text".into());
        }
        for c in s.get("columns").and_then(Value::as_array).into_iter().flatten() {
            if protected(c) && c.get("text").is_some() {
                return Some("protected column with text".into());
            }
        }
    }
    None
}

fn block_data_error(d: &Value) -> Option<String> {
    let Some(o) = d.as_object() else { return Some("data".into()) };
    if let Some(a) = o.get("anchor") {
        if !only_keys(d, &["anchor", "note"]) {
            return Some("quote keys".into());
        }
        if let Some(e) = anchor_error(a, &["w"]) {
            return Some(format!("quote anchor: {e}"));
        }
    }
    if o.contains_key("passages") && !only_keys(d, &["passages", "versions", "layout", "verseNumbers"]) {
        return Some("bible block keys".into());
    }
    None
}

/// §11.3: the protection check of one record state; `None` or the reason for refusal.
pub fn protect_error(entity: &str, rec: &Record, cat: &Catalogue) -> Option<String> {
    for (name, fs) in &rec.f {
        if FORBIDDEN_KEYS.contains(&name.as_str()) {
            return Some(format!("field named {name}"));
        }
        if let Some(k) = forbidden_key(&fs.v, 0) {
            return Some(format!("{name}: forbidden key {k}"));
        }
        let Some(spec) = cat.entities.get(entity).and_then(|e| e.fields.get(name)) else { continue };
        if fs.v.is_null() {
            continue;
        }
        let t = spec.ty.as_str();
        let e = if t == "anchor" || t == "anchor?" {
            anchor_error(&fs.v, &["v", "w"])
        } else if t == "target" {
            anchor_error(&fs.v, &["v", "w", "x"])
        } else if t.starts_with("verseAnchors") {
            match fs.v.as_array() {
                None => Some("refs".into()),
                Some(xs) => xs.iter().find_map(|a| {
                    anchor_error(a, &["v"]).or_else(|| a.get("r").is_some().then(|| "r on a reference".to_string()))
                }),
            }
        } else if t.starts_with("doc") {
            match fs.v.get("type").and_then(Value::as_str) {
                Some("doc") => doc_error(&fs.v, cat),
                Some(ty) if !ty.is_empty() && ty.encode_utf16().count() <= 32 => structured_error(&fs.v, 0, cat),
                _ => Some("doc type".into()),
            }
        } else if t.starts_with("deck") {
            deck_error(&fs.v)
        } else if t.starts_with("blockData") {
            block_data_error(&fs.v)
        } else {
            None
        };
        if let Some(e) = e {
            return Some(format!("{name}: {e}"));
        }
    }
    None
}

/// The refused records of a state (§11.3): `(entity, id)` of each record failing the check.
pub fn refused_ids(s: &State, cat: &Catalogue) -> Vec<(String, String)> {
    s.iter().flat_map(|(e, m)| m.values().filter(|r| protect_error(e, r, cat).is_some()).map(|r| (e.clone(), r.id.clone()))).collect()
}

/// ECMAScript `\s` (§1 "whitespace").
pub fn is_js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// §11.2 `normalize(s)`: whitespace runs → one space, typographic quotes → ASCII quotes.
pub fn normalize_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_space = false;
    for c in s.chars() {
        if is_js_space(c) {
            if !in_space {
                out.push(' ');
            }
            in_space = true;
            continue;
        }
        in_space = false;
        out.push(match c {
            '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}' | '\u{b4}' | '`' => '\'',
            '\u{201c}' | '\u{201d}' | '\u{201e}' | '\u{201f}' => '"',
            c => c,
        });
    }
    out
}

/// §11.2 `tc` of whole units (verses or a block).
pub fn text_check(units: &[&str]) -> String {
    let mut h = sha256hex(format!("scb-sync-v1:{}", normalize_text(&units.join("\n"))).as_bytes());
    h.truncate(16);
    h
}

/// UTF-16 offset of the first `chars` characters of `s` (§11.1, Studio counts characters).
pub fn char_to_utf16(s: &str, chars: usize) -> Result<usize, SyncError> {
    if chars > s.chars().count() {
        return fail("E_RANGE", "");
    }
    Ok(s.chars().take(chars).map(char::len_utf16).sum())
}

/// Number of characters in the first `units` UTF-16 code units of `s`; `E_RANGE` inside a
/// surrogate pair or beyond the end.
pub fn utf16_to_char(s: &str, units: usize) -> Result<usize, SyncError> {
    let (mut acc, mut n) = (0usize, 0usize);
    for c in s.chars() {
        if acc >= units {
            break;
        }
        acc += c.len_utf16();
        n += 1;
    }
    if acc != units {
        return fail("E_RANGE", if acc > units { "inside a surrogate pair" } else { "beyond the end" });
    }
    Ok(n)
}
