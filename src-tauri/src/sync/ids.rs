//! Ids (§8): seed uids, derived ids and conflict-copy ids.

use serde_json::Value;

use super::canon::{canon, h32};
use super::{fail, SyncError};

/// `anchorKey(a)`: the anchor without `r` and `tc` (§8.3).
pub fn anchor_key(a: &Value) -> Value {
    let mut a = a.clone();
    if let Some(o) = a.as_object_mut() {
        o.remove("r");
        o.remove("tc");
    }
    a
}

/// §8.2 seed uid of a row that existed before linking; `key` = `[dedupe key…, n]`.
pub fn seed_uid(entity: &str, key: &Value) -> Result<String, SyncError> {
    Ok(h32(&format!("sscloud-seed-v1|{entity}|{}", canon(key)?)))
}

/// §8.3 derived id of `entity` from its natural key `parts` (anchors given whole).
pub fn derived_id(entity: &str, parts: &[Value]) -> Result<String, SyncError> {
    let with = |tag: &str, parts: &[Value]| -> Result<String, SyncError> {
        let mut xs = vec![Value::String(tag.into())];
        xs.extend(parts.iter().cloned());
        Ok(h32(&canon(&Value::Array(xs))?))
    };
    let first = || parts.first().map(anchor_key).unwrap_or(Value::Null);
    Ok(match entity {
        "tagLink" | "collectionItem" => with(entity, parts)?,
        "history" | "readingPosition" => format!("{entity}:{}", with(entity, &[first()])?),
        "readSection" | "moduleFavorite" | "listeningDay" | "listeningBook" => format!("{entity}:{}", with(entity, parts)?),
        "audiobookState" => format!("audiobookState:{}", with("audiobook", parts)?),
        _ => return fail("E_ENTITY", format!("no derived id for {entity}")),
    })
}

/// §8.4 id of the conflict copy of `entity`/`id` for `field`, losing value written at `h_loser`.
pub fn conflict_id(entity: &str, id: &str, field: &str, h_loser: &str) -> String {
    h32(&format!("sscloud-conflict-v1|{entity}|{id}|{field}|{h_loser}"))
}
