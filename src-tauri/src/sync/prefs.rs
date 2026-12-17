//! Preferences of the sync set (§7.4): records `pref:<key>` with one field `value`, kept as rows of
//! `sync_local` beside Studio's tables. Studio's settings live in the web view; its bridge
//! (`src/app/sync/prefs.ts`) reads the applicable values and sends the keys the user changed.

use rusqlite::Connection;
use serde_json::{Map, Value};

use super::canon::canon;
use super::catalogue::Catalogue;
use super::engine::{Engine, Local, Row};
use super::merge::{get, State};
use super::schema::type_error;

/// A whitelisted key Studio applies, with a value of its type, at most 4096 bytes and with a
/// canonical form (no fractions, §7.4).
pub fn ok(cat: &Catalogue, key: &str, v: &Value) -> bool {
    cat.prefs.get(key).is_some_and(|p| p.studio && type_error(&p.ty, v).is_none()) && type_error("prefValue", v).is_none() && canon(v).is_ok()
}

/// The values Studio applies: this device's current preference rows (`sync_local`: the merged
/// values of the set plus local changes not yet synced, so a value changed offline is not taken
/// back at the next start), over the live records of the mirror (a Studio linked on 0.4.0 kept
/// preferences in the mirror only). Unknown keys, `app.*` keys and values of the wrong type stay
/// in the mirror only.
pub fn applicable(c: &Connection, mirror: &State, cat: &Catalogue) -> Map<String, Value> {
    let mut out = Map::new();
    let mut take = |id: &str, v: Option<&Value>| {
        if let (Some(k), Some(v)) = (id.strip_prefix("pref:"), v) {
            if ok(cat, k, v) {
                out.insert(k.to_string(), v.clone());
            }
        }
    };
    for r in mirror.get("pref").into_iter().flat_map(|m| m.values()).filter(|r| !r.del.v) {
        take(&r.id, r.f.get("value").map(|f| &f.v));
    }
    let Ok(mut st) = c.prepare("SELECT id, row FROM sync_local WHERE entity = 'pref'") else { return out };
    let Ok(rows) = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) else { return out };
    for (id, row) in rows.flatten() {
        if let Ok(Value::Object(f)) = serde_json::from_str::<Value>(&row) {
            take(&id, f.get("value"));
        }
    }
    out
}

/// Records local values as local changes. `only_missing`: only keys the sync set does not hold
/// (after joining, the set's values win). A value equal to the last one synced is no change;
/// invalid keys are skipped. Returns the number of changed keys.
pub fn record(e: &mut Engine, l: &mut dyn Local, values: &Map<String, Value>, only_missing: bool, at: i64) -> usize {
    let cat = e.cat.clone();
    let mut n = 0;
    for (k, v) in values {
        if !ok(&cat, k, v) {
            log::info!(target: "sync", "pref {k} not synced (not a Studio key or not of its type)");
            continue;
        }
        let id = format!("pref:{k}");
        if only_missing && get(&e.mirror, "pref", &id).is_some() {
            continue;
        }
        if l.row("pref", &id).and_then(|r| r.get("value").cloned()).as_ref() == Some(v) {
            continue;
        }
        let mut f = Row::new();
        f.insert("value".into(), v.clone());
        e.put(l, "pref", &id, &f, Some(at));
        n += 1;
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::catalogue::global;
    use serde_json::json;

    #[test]
    fn only_studio_keys_of_their_type_without_fractions() {
        let cat = global();
        assert!(ok(cat, "shared.redLetters", &json!(false)));
        assert!(ok(cat, "shared.fontStep", &json!(-2)));
        assert!(ok(cat, "studio.speech", &json!({"rateMilli": 1250, "continueChapters": true, "headings": false})));
        assert!(!ok(cat, "shared.fontStep", &json!(1.5)), "no fractions");
        assert!(!ok(cat, "studio.speech", &json!({"rate": 1.25})), "no fractions inside json prefs");
        assert!(!ok(cat, "app.contentLanguage", &json!("pl")), "app keys are not Studio's");
        assert!(!ok(cat, "app.quickCopy", &json!({"plain": true, "onRelease": false})), "app keys are not Studio's");
        assert!(!ok(cat, "studio.theme", &json!("dark")), "unknown keys are never applied");
        assert!(!ok(cat, "shared.bibleByLang.de", &json!("lut")));
    }
}
