//! Canonical JSON (§3): byte-identical with the TypeScript side, because hashes, ids and the
//! header MAC are computed over it.

use std::cmp::Ordering;

use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{fail, SyncError};

/// §3.1: a value nested deeper than this has no canonical form (64 itself is allowed).
pub const MAX_DEPTH: usize = 64;
/// `Number.MAX_SAFE_INTEGER`.
pub const MAX_SAFE: i64 = 9_007_199_254_740_991;

/// The value of a JSON number as ECMAScript sees it, if it is a safe integer (`1.0` and `-0`
/// included, as `JSON.parse` turns them into `1` and `0`).
pub fn safe_int(v: &Value) -> Option<i64> {
    let Value::Number(n) = v else { return None };
    if let Some(i) = n.as_i64() {
        return (i.unsigned_abs() <= MAX_SAFE as u64).then_some(i);
    }
    if let Some(u) = n.as_u64() {
        return (u <= MAX_SAFE as u64).then_some(u as i64);
    }
    let f = n.as_f64()?;
    (f.fract() == 0.0 && f.abs() <= MAX_SAFE as f64).then_some(f as i64)
}

/// Whether `v` is a safe integer in `lo ..= hi` (the reference's `isInt`).
pub fn is_int(v: &Value, lo: i64, hi: i64) -> bool {
    safe_int(v).is_some_and(|i| i >= lo && i <= hi)
}

/// String order of the spec: UTF-16 code units (ECMAScript `<`), not Rust's code point order.
pub fn cmp_utf16(a: &str, b: &str) -> Ordering {
    let unit = |c: char| {
        let u = c as u32;
        if u >= 0x10000 {
            0xD800 + ((u - 0x10000) >> 10)
        } else {
            u
        }
    };
    let (mut x, mut y) = (a.chars(), b.chars());
    loop {
        match (x.next(), y.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(p), Some(q)) if p == q => {}
            // Different characters: their first code units decide; with equal high surrogates
            // the low surrogates order like the code points.
            (Some(p), Some(q)) => return unit(p).cmp(&unit(q)).then((p as u32).cmp(&(q as u32))),
        }
    }
}

/// `canon(v)` of §3.1. Errors (`E_NUMBER`, `E_DEPTH`) mean "no canonical form".
pub fn canon(v: &Value) -> Result<String, SyncError> {
    let mut out = String::new();
    write_value(v, 0, &mut out)?;
    Ok(out)
}

/// `canon(v)` for comparisons inside the merge, which must be total: values in a state always have
/// a canonical form (they come from canonical lines or pass the fold checks); should one not, its
/// serde text keeps the order deterministic.
pub fn canon_key(v: &Value) -> String {
    canon(v).unwrap_or_else(|_| v.to_string())
}

/// Equality of two values as the spec compares them (`canon(a) == canon(b)`).
pub fn same(a: &Value, b: &Value) -> bool {
    canon_key(a) == canon_key(b)
}

fn write_value(v: &Value, depth: usize, out: &mut String) -> Result<(), SyncError> {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => match safe_int(v) {
            Some(i) => out.push_str(&i.to_string()),
            None => return fail("E_NUMBER", n.to_string()),
        },
        Value::String(s) => write_string(s, out),
        Value::Array(xs) => {
            if depth >= MAX_DEPTH {
                return fail("E_DEPTH", "");
            }
            out.push('[');
            for (i, x) in xs.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_value(x, depth + 1, out)?;
            }
            out.push(']');
        }
        Value::Object(m) => {
            if depth >= MAX_DEPTH {
                return fail("E_DEPTH", "");
            }
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort_by(|a, b| cmp_utf16(a, b));
            out.push('{');
            for (i, k) in keys.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_string(k, out);
                out.push(':');
                write_value(&m[k], depth + 1, out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

/// ECMAScript `JSON.stringify` of a string (§3.1). Rust strings hold no lone surrogates, so the
/// `E_STRING` case of the reference cannot arise here.
fn write_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// §3.2: parses `text` and requires it to be byte-identical to its canonical encoding. Every
/// failure is `E_CANON`. The nesting depth is checked before the recursive parser runs, so a deeply
/// nested line cannot exhaust the stack.
pub fn parse_canonical(text: &str) -> Result<Value, SyncError> {
    if nesting_depth(text.as_bytes()) > MAX_DEPTH {
        return fail("E_CANON", "too deep");
    }
    let v: Value = serde_json::from_str(text).map_err(|e| SyncError::new("E_CANON", e.to_string()))?;
    let c = canon(&v).map_err(|e| SyncError::new("E_CANON", e.code))?;
    if c != text {
        return fail("E_CANON", "not canonical");
    }
    Ok(v)
}

/// The largest number of open arrays/objects anywhere in a JSON text (brackets inside strings do
/// not count). Malformed text is left to the parser.
fn nesting_depth(b: &[u8]) -> usize {
    let (mut depth, mut max, mut in_str, mut esc) = (0usize, 0usize, false, false);
    for &c in b {
        if in_str {
            if esc {
                esc = false;
            } else if c == b'\\' {
                esc = true;
            } else if c == b'"' {
                in_str = false;
            }
            continue;
        }
        match c {
            b'"' => in_str = true,
            b'[' | b'{' => {
                depth += 1;
                max = max.max(depth);
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    max
}

/// Lowercase hex SHA-256.
pub fn sha256hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// §8.2: the first 32 hex digits of SHA-256 of the UTF-8 of `s`.
pub fn h32(s: &str) -> String {
    let mut h = sha256hex(s.as_bytes());
    h.truncate(32);
    h
}
