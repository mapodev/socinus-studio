//! Reading places of devices (`lastRead`, SPEC §7.6, format 1.1): each device writes where it reads
//! now; another device offers "Continue reading at John 3:16 (from iPhone)" and never moves its
//! reader on its own.

use serde_json::{json, Value};

use super::anchor::Content;
use super::canon::canon;
use super::catalogue::Catalogue;
use super::engine::{Engine, Local, Row};
use super::hlc::is_device_id;
use super::merge::State;
use super::record::Record;
use super::schema::{project, Projection};
use crate::user::Anchor;

pub const ENTITY: &str = "lastRead";

/// The record id of a device's place.
pub fn id_of(device_id: &str) -> String {
    format!("{ENTITY}:{device_id}")
}

/// The fields of a valid, complete, live `lastRead` record (§7.2); `None` otherwise.
fn fields(r: &Record, cat: &Catalogue) -> Option<serde_json::Map<String, Value>> {
    match project(ENTITY, r, cat)? {
        Projection::Fields(f) => Some(f),
        _ => None,
    }
}

/// A place without edition, range and text check: two anchors name the same place when equal.
fn place_key(a: &Value) -> String {
    let mut a = a.clone();
    if let Some(o) = a.as_object_mut() {
        o.remove("ed");
        o.remove("r");
        o.remove("tc");
    }
    canon(&a).unwrap_or_default()
}

/// §7.6: the `lastRead` record another device offers to continue at.
pub fn offer<'a>(s: &'a State, own: &str, cat: &Catalogue) -> Option<&'a Record> {
    let places = s.get(ENTITY)?;
    let devices = s.get("device");
    let mine = places.get(&id_of(own)).and_then(|r| Some((r, fields(r, cat)?)));
    let mut best: Option<&Record> = None;
    for r in places.values() {
        let Some(d) = r.id.strip_prefix("lastRead:") else { continue };
        if !is_device_id(d) || d == own || fields(r, cat).is_none() {
            continue;
        }
        if !devices.and_then(|m| m.get(&format!("device:{d}"))).is_some_and(|x| !x.del.v) {
            continue;
        }
        let better = match best {
            None => true,
            Some(b) => r.max_h() > b.max_h() || (r.max_h() == b.max_h() && r.id < b.id),
        };
        if better {
            best = Some(r);
        }
    }
    let best = best?;
    if let Some((m, mf)) = mine {
        if best.max_h() <= m.max_h() {
            return None;
        }
        let theirs = best.f.get("anchor").map(|f| &f.v)?;
        if place_key(theirs) == place_key(&mf["anchor"]) {
            return None;
        }
    }
    Some(best)
}

/// The wire anchor of a reading place (§7.6): addresses only, no range and no text check. A verse
/// place names its first verse; a work place its block. `None` when it cannot be expressed here
/// (an unknown block).
pub fn to_wire(a: &Anchor, content: &dyn Content, cat: &Catalogue) -> Option<Value> {
    match a {
        Anchor::Bible { version, canon_from, .. } => {
            if !(1_000_000..=99_999_999).contains(canon_from) {
                return None;
            }
            let ed = version.as_deref().filter(|v| cat.edition_re.is_match(v));
            Some(json!({"k": "v", "ed": ed, "from": canon_from, "to": canon_from}))
        }
        Anchor::Work { block_id, .. } => {
            let b = content.block_by_id(*block_id)?;
            Some(json!({"k": "w", "work": b.work, "lang": b.lang, "sec": b.sec, "ord": b.ord}))
        }
    }
}

/// Records this device's place (§7.6) as a local change of its own `lastRead` record; the same
/// place again changes nothing. Returns whether it changed.
pub fn record(e: &mut Engine, l: &mut dyn Local, wire: Value, at: i64) -> bool {
    let id = id_of(&e.device_id);
    if l.row(ENTITY, &id).is_some_and(|r| r.get("anchor") == Some(&wire)) {
        return false;
    }
    let mut f = Row::new();
    f.insert("anchor".into(), wire);
    f.insert("updatedAt".into(), json!(e.wall(at)));
    e.put(l, ENTITY, &id, &f, Some(at));
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::anchor::NoContent;
    use crate::sync::catalogue::global;

    #[test]
    fn a_verse_place_names_its_first_verse_without_range() {
        let a = Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43_003_016, canon_to: 43_003_018, word_from: Some(1), word_to: Some(2) };
        assert_eq!(to_wire(&a, &NoContent, global()), Some(json!({"k": "v", "ed": "RNT1630", "from": 43_003_016, "to": 43_003_016})));
        let bad = Anchor::Bible { version: Some("lut".into()), canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None };
        assert_eq!(to_wire(&bad, &NoContent, global()).unwrap()["ed"], Value::Null);
        let w = Anchor::Work { work_slug: "x".into(), lang: "de".into(), block_id: 7, char_start: 0, char_end: 1 };
        assert_eq!(to_wire(&w, &NoContent, global()), None, "an unknown block is no place");
    }

    #[test]
    fn a_work_place_is_an_address_only() {
        use crate::sync::anchor::tests::Fake;
        let w = Anchor::Work { work_slug: "retter".into(), lang: "de".into(), block_id: 7, char_start: 0, char_end: 40 };
        // exact: no text, no text check, no range of the protected block
        assert_eq!(to_wire(&w, &Fake, global()), Some(json!({"k": "w", "work": "retter", "lang": "de", "sec": "kap-1", "ord": 3})));
    }
}
