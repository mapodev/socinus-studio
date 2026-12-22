//! Studio's projection of the catalogue (§7.3, plan §1.1): which `user.db` table holds which
//! entity, how a row reads as canonical fields and how canonical fields are written back.
//!
//! A row is read as the fields Studio stores; fields Studio has no column for (a collection's
//! colour, Leitner state, …) are absent and stay untouched in the mirror. Records whose rows point
//! to other records (a bookmark's category, a block's project) carry the referenced uid; local ids
//! are translated through `sync_map`. A record whose reference or anchor cannot be placed yet is
//! pending (`Err(Pend)`), never written half.

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

use super::anchor::{self, Content};
use super::catalogue::Catalogue;
use super::engine::Row;
use super::ids;
use crate::user::{Anchor, ANCHOR_COLUMNS};

/// The record cannot be placed now (missing parent, anchor into missing content, a value Studio
/// cannot hold); it stays pending in the mirror.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pend(pub String);

impl From<rusqlite::Error> for Pend {
    fn from(e: rusqlite::Error) -> Self {
        Pend(e.to_string())
    }
}

pub type R<T> = Result<T, Pend>;

fn pend<T>(why: &str) -> R<T> {
    Err(Pend(why.into()))
}

/// Everything a mapper needs.
pub struct Ctx<'a> {
    pub c: &'a Connection,
    pub content: &'a dyn Content,
    pub cat: &'a Catalogue,
    /// This device's id: names its own per-device field of reading progress (§7.8).
    pub device: Option<&'a str>,
}

/// How a local row is named in `sync_map` and the capture table.
#[derive(Debug, Clone, Copy)]
pub enum LocalKey {
    /// `rowid` as decimal text.
    RowId,
    /// These columns joined with `|`.
    Cols(&'static [&'static str]),
}

/// One synced table.
pub struct Spec {
    pub entity: &'static str,
    pub table: &'static str,
    pub key: LocalKey,
    /// Watched columns and the canonical fields they feed (§9.3 capture per column).
    pub cols: &'static [(&'static str, &'static [&'static str])],
    /// Ids derived from the row (§8.3) instead of uids.
    pub derived: bool,
    /// The table has the anchor columns (`ANCHOR_COLS`), watched as the field `anchor`.
    pub anchor: bool,
}

pub const ANCHOR_COLS: [&str; 11] =
    ["anchor_type", "version", "canon_from", "canon_to", "word_from", "word_to", "work_slug", "lang", "block_id", "char_start", "char_end"];

/// The entities Studio projects, parents before children.
pub const SPECS: &[Spec] = &[
    Spec { entity: "bookmarkCategory", table: "bookmark_category", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("name", &["name"]), ("color", &["color"]), ("position", &["position"]), ("created_at", &["createdAt"])] },
    Spec { entity: "bookmark", table: "bookmark", key: LocalKey::RowId, derived: false, anchor: true,
        cols: &[("label", &["label"]), ("note", &["note"]), ("category_id", &["category"]), ("position", &["position"]), ("created_at", &["createdAt"])] },
    Spec { entity: "highlight", table: "highlight", key: LocalKey::RowId, derived: false, anchor: true,
        cols: &[("color", &["color"]), ("style", &["style"]), ("created_at", &["createdAt"])] },
    Spec { entity: "highlightLabel", table: "highlight_label", key: LocalKey::Cols(&["color"]), derived: true, anchor: false,
        cols: &[("name", &["name"])] },
    Spec { entity: "note", table: "note", key: LocalKey::RowId, derived: false, anchor: true,
        cols: &[("body", &["body"]), ("created_at", &["createdAt"]), ("updated_at", &["updatedAt"])] },
    Spec { entity: "folder", table: "folder", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("name", &["name"]), ("position", &["position"]), ("created_at", &["createdAt"])] },
    Spec { entity: "document", table: "note_document", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("title", &["title"]), ("doc_json", &["doc"]), ("kind", &["kind"]), ("folder_id", &["folder"]), ("created_at", &["createdAt"]), ("updated_at", &["updatedAt"])] },
    Spec { entity: "tag", table: "tag", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("name", &["name"]), ("created_at", &["createdAt"])] },
    Spec { entity: "tagLink", table: "tag_link", key: LocalKey::Cols(&["tag_id", "owner", "owner_id"]), derived: true, anchor: false, cols: &[] },
    Spec { entity: "collection", table: "collection", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("name", &["name"]), ("description", &["description"]), ("position", &["position"]), ("created_at", &["createdAt"])] },
    Spec { entity: "collectionItem", table: "collection_item", key: LocalKey::RowId, derived: false, anchor: true,
        cols: &[("collection_id", &["collection"]), ("label", &["label"]), ("position", &["position"]), ("added_at", &["addedAt"])] },
    Spec { entity: "planState", table: "plan_state", key: LocalKey::Cols(&["plan_id"]), derived: true, anchor: false,
        cols: &[("start_day", &["startDay"]), ("active", &["active"])] },
    Spec { entity: "planDay", table: "plan_day", key: LocalKey::Cols(&["plan_id", "day"]), derived: true, anchor: false,
        cols: &[("completed_at", &["completedAt"])] },
    Spec { entity: "memoryVerse", table: "memory_verse", key: LocalKey::RowId, derived: false, anchor: true,
        cols: &[("deck", &["tags"]), ("ease", &["sm2"]), ("interval_days", &["sm2"]), ("reps", &["sm2"]), ("lapses", &["sm2"]),
            ("due_day", &["sm2"]), ("last_day", &["sm2"]), ("last_grade", &["sm2"]), ("created_at", &["createdAt"])] },
    Spec { entity: "prayerList", table: "prayer_list", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("name", &["name"]), ("position", &["position"]), ("created_at", &["createdAt"])] },
    Spec { entity: "prayerItem", table: "prayer_item", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("list_id", &["list"]), ("title", &["title"]), ("body", &["body"]), ("status", &["status"]), ("schedule", &["schedule"]),
            ("answered_at", &["answeredAt"]), ("answer_note", &["answerNote"]), ("position", &["position"]), ("created_at", &["createdAt"])] },
    Spec { entity: "prayerLog", table: "prayer_log", key: LocalKey::Cols(&["item_id", "day"]), derived: true, anchor: false, cols: &[] },
    Spec { entity: "savedSearch", table: "saved_search", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("name", &["name"]), ("kind", &["kind"]), ("query", &["query"]), ("filters_json", &["filters"]), ("created_at", &["createdAt"])] },
    Spec { entity: "drillCard", table: "drill_card", key: LocalKey::Cols(&["card_id"]), derived: true, anchor: false,
        cols: &[("ease", &["easeMilli"]), ("interval_days", &["interval"]), ("reps", &["reps"]), ("lapses", &["lapses"]), ("due_day", &["dueDay"]),
            ("last_day", &["lastDay"]), ("last_grade", &["lastGrade"])] },
    Spec { entity: "bookProject", table: "book_project", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("title", &["title"]), ("subtitle", &["subtitle"]), ("author", &["author"]), ("lang", &["lang"]), ("page_size", &["pageSize"]),
            ("font", &["font"]), ("toc", &["toc"]), ("cover", &["cover"]), ("created_at", &["createdAt"])] },
    Spec { entity: "bookBlock", table: "book_block", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("project_id", &["project"]), ("position", &["position"]), ("kind", &["kind"]), ("data", &["data"]), ("created_at", &["createdAt"])] },
    // format 1.2 (§7.7): own cross references and chains
    Spec { entity: "userXref", table: "cross_link", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("from_canon", &["from"]), ("from_canon_end", &["from"]), ("to_canon", &["to"]), ("to_canon_end", &["to"]), ("kind", &["kind"]),
            ("label", &["label"]), ("note", &["note"]), ("created_at", &["createdAt"])] },
    Spec { entity: "xrefChain", table: "chain", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("title", &["title"]), ("intro", &["intro"]), ("created_at", &["createdAt"]), ("updated_at", &["updatedAt"])] },
    Spec { entity: "xrefChainItem", table: "chain_member", key: LocalKey::RowId, derived: false, anchor: false,
        cols: &[("chain_id", &["chain"]), ("position", &["position"]), ("canon_from", &["range"]), ("canon_to", &["range"]), ("note", &["note"])] },
    // format 1.2 (§7.8): reading progress, one record per chapter or section over all its readings
    Spec { entity: "readChapter", table: "reading_log", key: LocalKey::Cols(&["book", "chapter"]), derived: true, anchor: false,
        cols: &[("read_at", &[]), ("version", &[])] },
    Spec { entity: "readSection", table: "reading_log", key: LocalKey::Cols(&["work_slug", "lang", "section"]), derived: true, anchor: false,
        cols: &[("read_at", &[]), ("version", &[])] },
    // 1.0.0 (§7.10): reading plans of both apps. Studio's own plans are the rows of `custom_plan`
    // (captured); the app's plans arrive only through sync and live in `app_plan` (never edited
    // here, so never captured), see `read_plan` / `write_plan`.
    Spec { entity: "customPlan", table: "custom_plan", key: LocalKey::Cols(&["id"]), derived: true, anchor: false,
        cols: &[("name", &["name"]), ("spec_json", &["studioSpec", "readings"]), ("created_at", &["createdAt"])] },
    // 1.0.0 (§7.11, format 1.3): audiobooks. The `audiobookState` records are kept as they are in
    // `audiobook_sync` (Studio writes its own state into them, `audiobooks::sync`); bookmarks are
    // rows of the books held, their positions converted between the record's cut and the delivery
    // held; the listening statistics are their tables' rows.
    Spec { entity: "audiobookState", table: "audiobook_sync", key: LocalKey::Cols(&["book_key"]), derived: true, anchor: false,
        cols: &[("catalog_id", &["catalogId"]), ("title", &["title"]), ("author", &["author"]), ("lang", &["lang"]), ("work_slug", &["workSlug"]),
            ("total_ms", &["totalMs"]), ("position_ms", &["positionMs"]), ("rate_pct", &["ratePct"]), ("finished_at", &["finishedAt"]), ("updated_at", &["updatedAt"])] },
    Spec { entity: "audiobookBookmark", table: "audiobook_bookmark", key: LocalKey::Cols(&["id"]), derived: true, anchor: false,
        cols: &[("audiobook_id", &["bookKey", "positionMs"]), ("position_ms", &["positionMs"]), ("note", &["note"]), ("created_at", &["createdAt"])] },
    Spec { entity: "listeningDay", table: "listening_day", key: LocalKey::Cols(&["day", "chapter_idx", "book_key"]), derived: true, anchor: false,
        cols: &[("listened_ms", &["listenedMs"]), ("content_ms", &["contentMs"])] },
    Spec { entity: "listeningBook", table: "listening_book", key: LocalKey::Cols(&["book_key"]), derived: true, anchor: false,
        cols: &[("title", &["title"]), ("author", &["author"]), ("total_ms", &["totalMs"]), ("finished_at", &["finishedAt"])] },
];

/// Entities whose record sums up several rows of their table (reading progress, §7.8): the rows
/// they own (`kind` = this value), captured under the entity's name instead of the table's.
pub fn aggregate(entity: &str) -> Option<&'static str> {
    match entity {
        "readChapter" => Some("chapter"),
        "readSection" => Some("section"),
        _ => None,
    }
}

/// The name a spec's captures carry in `sync_capture.tbl`.
pub fn capture_tag(s: &Spec) -> &'static str {
    if aggregate(s.entity).is_some() { s.entity } else { s.table }
}

/// Most readings one per-device field lists (§7.8 `readTimes`).
pub const MAX_READ_TIMES: usize = 200;

/// The entities Studio projected before format 1.2: a link saved by an older version knows only
/// these, so the others are newly projected entities (§12.2) on its first cycle after the update.
pub const PROJECTED_BEFORE_1_2: &[&str] = &[
    "bookmarkCategory", "bookmark", "highlight", "highlightLabel", "note", "folder", "document", "tag", "tagLink", "collection",
    "collectionItem", "planState", "planDay", "memoryVerse", "prayerList", "prayerItem", "prayerLog", "savedSearch", "drillCard",
    "bookProject", "bookBlock",
];

/// Child tables whose changes are changes of a field of their parent record.
pub const CHILDREN: &[(&str, &str, &str, &str)] = &[
    // (table, parent entity, parent key column, field)
    ("prayer_ref", "prayerItem", "item_id", "refs"),
];

pub fn spec(entity: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|s| s.entity == entity)
}

/// The spec of a capture tag: a table, or the entity name of an aggregate entity.
pub fn spec_of_table(table: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|s| capture_tag(s) == table)
}

/// The local key expression of a spec over `NEW.`/`OLD.` (capture triggers).
pub fn key_sql(s: &Spec, p: &str) -> String {
    match s.key {
        LocalKey::RowId => format!("CAST({p}rowid AS TEXT)"),
        LocalKey::Cols(cols) => cols.iter().map(|c| format!("CAST({p}{c} AS TEXT)")).collect::<Vec<_>>().join(" || '|' || "),
    }
}

/// The WHERE clause selecting a row by its local key. Each key column is compared as itself, too:
/// the text parameter takes the column's affinity there, so the table's index on the key columns
/// is used (a `CAST` alone scans the whole table per key: every reading of `reading_log` for each
/// chapter when a sync set is joined); the `CAST` keeps the exact text match of the key.
pub(crate) fn where_key(s: &Spec, lkey: &str) -> (String, Vec<SqlValue>) {
    match s.key {
        LocalKey::RowId => ("rowid = ?1".into(), vec![SqlValue::Integer(lkey.parse().unwrap_or(-1))]),
        LocalKey::Cols(cols) => {
            let parts: Vec<&str> = lkey.splitn(cols.len(), '|').collect();
            let w = cols.iter().enumerate().map(|(i, c)| format!("{c} = ?{n} AND CAST({c} AS TEXT) = ?{n}", n = i + 1)).collect::<Vec<_>>().join(" AND ");
            (w, parts.into_iter().map(|x| SqlValue::Text(x.into())).collect())
        }
    }
}

// ---- sync_map -----------------------------------------------------------------------------------

pub fn lkey_of(c: &Connection, entity: &str, id: &str) -> rusqlite::Result<Option<String>> {
    let mapped = c.query_row("SELECT lkey FROM sync_map WHERE entity = ?1 AND id = ?2", params![entity, id], |r| r.get(0)).optional()?;
    if mapped.is_none() && entity == "customPlan" {
        // A plan of the app kept from an earlier link (linking seeds only Studio's own plans): its
        // key is its plan id, so a tombstone that arrives after a new link still removes it.
        if let Some(plan_id) = id.strip_prefix("customPlan:").filter(|p| crate::user::custom_plans::app::is_app_plan_id(p)) {
            return Ok(crate::user::custom_plans::app::get(c, plan_id)?.map(|_| plan_id.to_string()));
        }
    }
    Ok(mapped)
}

pub fn id_of(c: &Connection, entity: &str, lkey: &str) -> rusqlite::Result<Option<String>> {
    c.query_row("SELECT id FROM sync_map WHERE entity = ?1 AND lkey = ?2", params![entity, lkey], |r| r.get(0)).optional()
}

pub fn set_map(c: &Connection, entity: &str, lkey: &str, id: &str) -> rusqlite::Result<()> {
    c.execute("DELETE FROM sync_map WHERE entity = ?1 AND (lkey = ?2 OR id = ?3)", params![entity, lkey, id])?;
    c.execute("INSERT INTO sync_map (entity, lkey, id) VALUES (?1, ?2, ?3)", params![entity, lkey, id])?;
    // the sync id is also the row's Studio uid, so wiki links (`[[…]]` to documents, keyed by
    // `item_uid`) and study packs name the same item on every device
    if matches!(entity, "note" | "document" | "highlight" | "collection") && super::hlc::is_hex(id, 32) {
        if let Ok(row) = lkey.parse::<i64>() {
            c.execute("INSERT OR IGNORE INTO item_uid (owner, uid, owner_id) VALUES (?1, ?2, ?3)", params![entity, id, row])?;
        }
    }
    Ok(())
}

pub fn random_uid() -> String {
    use rand::RngCore;
    let mut b = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut b);
    hex::encode(b)
}

/// The uid of a local row (assigned now when it has none: a row made since the last stamp pass).
/// Studio's `item_uid` is adopted when it is 32 lowercase hex (§8.1).
pub fn ensure_uid(c: &Connection, entity: &str, lkey: &str) -> rusqlite::Result<String> {
    if let Some(id) = id_of(c, entity, lkey)? {
        return Ok(id);
    }
    let owner = match entity {
        "note" => Some("note"),
        "document" => Some("document"),
        "highlight" => Some("highlight"),
        "collection" => Some("collection"),
        _ => None,
    };
    let adopted: Option<String> = match owner {
        Some(o) => c
            .query_row(
                "SELECT uid FROM item_uid WHERE owner = ?1 AND owner_id = ?2 AND length(uid) = 32 AND uid NOT GLOB '*[^0-9a-f]*'
                  AND NOT EXISTS (SELECT 1 FROM sync_map m WHERE m.entity = ?3 AND m.id = item_uid.uid) ORDER BY rowid LIMIT 1",
                params![o, lkey.parse::<i64>().unwrap_or(-1), entity],
                |r| r.get(0),
            )
            .optional()?,
        None => None,
    };
    let id = adopted.unwrap_or_else(random_uid);
    set_map(c, entity, lkey, &id)?;
    Ok(id)
}

/// The local row id of a referenced uid record; pending when it has no row here yet.
fn local_ref(c: &Connection, entity: &str, uid: &Value) -> R<Option<i64>> {
    match uid.as_str() {
        None => Ok(None),
        Some(u) => match lkey_of(c, entity, u)? {
            Some(k) => Ok(k.parse().ok()),
            None => pend(&format!("{entity} {u} not here")),
        },
    }
}

fn uid_ref(c: &Connection, entity: &str, local: Option<i64>) -> rusqlite::Result<Value> {
    Ok(match local {
        None => Value::Null,
        Some(id) => {
            let exists: bool = c.query_row(&format!("SELECT EXISTS (SELECT 1 FROM {} WHERE rowid = ?1)", spec(entity).map_or("x", |s| s.table)), [id], |r| r.get(0))?;
            if exists { Value::from(ensure_uid(c, entity, &id.to_string())?) } else { Value::Null }
        }
    })
}

// ---- derived ids ------------------------------------------------------------------------------

/// The record id of a row of a derived-id entity (§8.3); `None` when a referenced row has no uid.
pub fn derived_of(ctx: &Ctx<'_>, entity: &str, lkey: &str) -> rusqlite::Result<Option<String>> {
    let parts: Vec<&str> = lkey.split('|').collect();
    Ok(match entity {
        "highlightLabel" => Some(format!("highlightLabel:{lkey}")),
        "planState" => Some(format!("planState:{lkey}")),
        "planDay" => Some(format!("planDay:{}:{}", parts[0], parts.get(1).unwrap_or(&""))),
        "drillCard" => Some(format!("drillCard:{lkey}")),
        "customPlan" => Some(format!("customPlan:{lkey}")),
        "audiobookState" => ids::derived_id("audiobookState", &[json!(lkey)]).ok(),
        "listeningBook" => ids::derived_id("listeningBook", &[json!(lkey)]).ok(),
        // a bookmark's id is its uid (32 hex digits, `user::audiobooks::new_id`)
        "audiobookBookmark" => super::hlc::is_hex(lkey, 32).then(|| lkey.to_string()),
        "listeningDay" => {
            let mut it = lkey.splitn(3, '|');
            match (it.next(), it.next().and_then(|x| x.parse::<u64>().ok()), it.next()) {
                (Some(day), Some(chapter), Some(book)) => ids::derived_id("listeningDay", &[json!(day), json!(book), json!(chapter)]).ok(),
                _ => None,
            }
        }
        "readChapter" => match (parts[0].parse::<i64>(), parts.get(1).and_then(|x| x.parse::<i64>().ok())) {
            (Ok(b), Some(ch)) => Some(format!("readChapter:{}", b * 1_000_000 + ch * 1000)),
            _ => None,
        },
        "readSection" => {
            let mut it = lkey.splitn(3, '|');
            match (it.next(), it.next(), it.next()) {
                (Some(w), Some(l), Some(s)) => ids::derived_id("readSection", &[json!(w), json!(l), json!(s)]).ok(),
                _ => None,
            }
        }
        "prayerLog" => {
            let item = uid_ref(ctx.c, "prayerItem", parts[0].parse().ok())?;
            item.as_str().map(|u| format!("prayerLog:{u}:{}", parts.get(1).unwrap_or(&"")))
        }
        "tagLink" => {
            let tag = uid_ref(ctx.c, "tag", parts[0].parse().ok())?;
            let owner_entity = if parts.get(1) == Some(&"document") { "document" } else { "note" };
            let owner = uid_ref(ctx.c, owner_entity, parts.get(2).and_then(|x| x.parse().ok()))?;
            match (tag.as_str(), owner.as_str()) {
                (Some(t), Some(o)) => ids::derived_id("tagLink", &[json!(t), json!(parts[1]), json!(o)]).ok(),
                _ => None,
            }
        }
        _ => None,
    })
}

// ---- reading rows -------------------------------------------------------------------------------

fn anchor_select() -> String {
    ANCHOR_COLUMNS.to_string()
}

fn read_anchor(ctx: &Ctx<'_>, r: &rusqlite::Row<'_>, at: usize, out: &mut Row) -> rusqlite::Result<()> {
    let a = Anchor::from_row(r, at)?;
    // not expressible here (range in a missing text): the field is left out, so nothing is folded
    if let Some(v) = anchor::to_canonical(&a, ctx.content, ctx.cat) {
        out.insert("anchor".into(), v);
    }
    Ok(())
}

/// Embedded anchors (`attrs.anchor` of document nodes, the `anchor` of a book quote) travel in the
/// wire form of §8.3 (`k`, `ed`/`w`, `r`, `tc`), never in Studio's own shape (§11.3). `to_wire`
/// converts Studio → wire; `false` when an anchor cannot be expressed here (the caller leaves the
/// field out, so nothing is folded, as for `read_anchor`).
fn embeds_to_wire(ctx: &Ctx<'_>, node: &mut Value, depth: usize) -> bool {
    if depth > 200 {
        return false;
    }
    if depth == 0 && node.get("type").and_then(Value::as_str).is_some_and(|t| t != "doc") {
        return anchors_to_wire(ctx, node, 0);
    }
    let Some(o) = node.as_object_mut() else { return true };
    if let Some(a) = o.get_mut("attrs").and_then(|at| at.get_mut("anchor")) {
        if a.get("type").is_some() {
            let Some(w) = serde_json::from_value::<Anchor>(a.clone()).ok().and_then(|x| anchor::to_canonical(&x, ctx.content, ctx.cat)) else { return false };
            *a = w;
        }
    }
    match o.get_mut("content").and_then(Value::as_array_mut) {
        Some(xs) => xs.iter_mut().all(|x| embeds_to_wire(ctx, x, depth + 1)),
        None => true,
    }
}

/// Bible studies and sermon outlines (§11.3 rule 4): every `anchor` at any depth, Studio → wire.
fn anchors_to_wire(ctx: &Ctx<'_>, v: &mut Value, depth: usize) -> bool {
    if depth > 200 {
        return false;
    }
    match v {
        Value::Object(o) => {
            if let Some(a) = o.get_mut("anchor").filter(|a| a.get("type").is_some()) {
                let Some(w) = serde_json::from_value::<Anchor>(a.clone()).ok().and_then(|x| anchor::to_canonical(&x, ctx.content, ctx.cat)) else { return false };
                *a = w;
            }
            o.iter_mut().filter(|(k, _)| k.as_str() != "anchor").all(|(_, x)| anchors_to_wire(ctx, x, depth + 1))
        }
        Value::Array(xs) => xs.iter_mut().all(|x| anchors_to_wire(ctx, x, depth + 1)),
        _ => true,
    }
}

/// Bible studies and sermon outlines: every wire `anchor` at any depth, wire → Studio.
fn anchors_to_local(ctx: &Ctx<'_>, v: &mut Value, depth: usize) -> R<()> {
    if depth > 200 {
        return pend("document too deep");
    }
    match v {
        Value::Object(o) => {
            if let Some(a) = o.get_mut("anchor").filter(|a| a.get("k").is_some()) {
                let local = anchor::to_local(a, ctx.content).map_err(|e| Pend(format!("embedded anchor {e:?}")))?;
                *a = anchor_json(&local)?;
            }
            for (k, x) in o.iter_mut() {
                if k != "anchor" {
                    anchors_to_local(ctx, x, depth + 1)?;
                }
            }
            Ok(())
        }
        Value::Array(xs) => xs.iter_mut().try_for_each(|x| anchors_to_local(ctx, x, depth + 1)),
        _ => Ok(()),
    }
}

/// A Studio anchor as the editor stores it (absent word range, not `null`).
fn anchor_json(a: &Anchor) -> R<Value> {
    let mut v = serde_json::to_value(a).map_err(|e| Pend(e.to_string()))?;
    if let Some(o) = v.as_object_mut() {
        o.retain(|_, x| !x.is_null());
    }
    Ok(v)
}

/// Wire → Studio for embedded anchors; pending when an anchor cannot be placed here.
fn embeds_to_local(ctx: &Ctx<'_>, node: &mut Value, depth: usize) -> R<()> {
    if depth > 200 {
        return pend("document too deep");
    }
    if depth == 0 && node.get("type").and_then(Value::as_str).is_some_and(|t| t != "doc") {
        return anchors_to_local(ctx, node, 0);
    }
    let Some(o) = node.as_object_mut() else { return Ok(()) };
    if let Some(a) = o.get_mut("attrs").and_then(|at| at.get_mut("anchor")) {
        if a.get("k").is_some() {
            let local = anchor::to_local(a, ctx.content).map_err(|e| Pend(format!("embedded anchor {e:?}")))?;
            *a = anchor_json(&local)?;
        }
    }
    if let Some(xs) = o.get_mut("content").and_then(Value::as_array_mut) {
        for x in xs {
            embeds_to_local(ctx, x, depth + 1)?;
        }
    }
    Ok(())
}

/// Book block data on the wire: without Studio's `kind` tag (the record has its own `kind`) and
/// with a wire anchor for quotes (§11.3 `blockData`).
fn block_to_wire(ctx: &Ctx<'_>, data: &mut Value) -> bool {
    let Some(o) = data.as_object_mut() else { return true };
    o.remove("kind");
    if let Some(a) = o.get_mut("anchor") {
        if a.get("type").is_some() {
            let Some(w) = serde_json::from_value::<Anchor>(a.clone()).ok().and_then(|x| anchor::to_canonical(&x, ctx.content, ctx.cat)) else { return false };
            *a = w;
        }
    }
    true
}

fn block_to_local(ctx: &Ctx<'_>, kind: &str, data: &Value) -> R<Value> {
    let mut d = data.clone();
    let Some(o) = d.as_object_mut() else { return pend("block data") };
    if let Some(a) = o.get_mut("anchor") {
        if a.get("k").is_some() {
            let local = anchor::to_local(a, ctx.content).map_err(|e| Pend(format!("quote anchor {e:?}")))?;
            *a = anchor_json(&local)?;
        }
    }
    o.insert("kind".into(), Value::from(kind));
    Ok(d)
}

fn conflict_of(c: &Connection, entity: &str, lkey: &str) -> rusqlite::Result<Value> {
    let v: Option<String> =
        c.query_row("SELECT ref FROM sync_conflict WHERE entity = ?1 AND lkey = ?2", params![entity, lkey], |r| r.get(0)).optional()?;
    Ok(v.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null))
}

fn obj(pairs: Vec<(&str, Value)>) -> Row {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn json_text(s: Option<String>) -> Value {
    s.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)
}

/// The row of `lkey` in canonical fields; `None` when there is no such row.
pub fn read(ctx: &Ctx<'_>, entity: &str, lkey: &str) -> rusqlite::Result<Option<Row>> {
    let Some(s) = spec(entity) else { return Ok(None) };
    if entity == "customPlan" {
        return read_plan(ctx.c, lkey);
    }
    let (w, p) = where_key(s, lkey);
    let c = ctx.c;
    let one = |sql: &str, f: &dyn Fn(&rusqlite::Row<'_>) -> rusqlite::Result<Row>| -> rusqlite::Result<Option<Row>> {
        c.query_row(&format!("{sql} WHERE {w}"), params_from_iter(p.iter()), |r| f(r)).optional()
    };
    let a = anchor_select();
    let mut row = match entity {
        "bookmarkCategory" => one("SELECT name, color, position, created_at FROM bookmark_category", &|r| {
            Ok(obj(vec![("name", r.get::<_, String>(0)?.into()), ("color", r.get::<_, String>(1)?.into()), ("position", r.get::<_, i64>(2)?.into()), ("createdAt", r.get::<_, i64>(3)?.into())]))
        })?,
        "bookmark" => one(&format!("SELECT label, note, category_id, position, created_at, {a} FROM bookmark"), &|r| {
            let mut o = obj(vec![
                ("label", r.get::<_, String>(0)?.into()),
                ("note", r.get::<_, String>(1)?.into()),
                ("category", uid_ref(c, "bookmarkCategory", r.get(2)?)?),
                ("position", r.get::<_, i64>(3)?.into()),
                ("createdAt", r.get::<_, i64>(4)?.into()),
            ]);
            read_anchor(ctx, r, 5, &mut o)?;
            Ok(o)
        })?,
        "highlight" => one(&format!("SELECT color, style, created_at, {a} FROM highlight"), &|r| {
            let mut o = obj(vec![("color", r.get::<_, String>(0)?.into()), ("style", r.get::<_, String>(1)?.into()), ("createdAt", r.get::<_, i64>(2)?.into())]);
            read_anchor(ctx, r, 3, &mut o)?;
            Ok(o)
        })?,
        "highlightLabel" => one("SELECT name FROM highlight_label", &|r| Ok(obj(vec![("name", r.get::<_, String>(0)?.into())])))?,
        "note" => one(&format!("SELECT body, created_at, updated_at, {a} FROM note"), &|r| {
            let mut o = obj(vec![
                ("body", r.get::<_, String>(0)?.into()),
                ("createdAt", r.get::<_, i64>(1)?.into()),
                ("updatedAt", r.get::<_, i64>(2)?.into()),
                ("conflictOf", conflict_of(c, "note", lkey)?),
            ]);
            read_anchor(ctx, r, 3, &mut o)?;
            Ok(o)
        })?,
        "folder" => one("SELECT name, position, created_at FROM folder", &|r| {
            Ok(obj(vec![("name", r.get::<_, String>(0)?.into()), ("position", r.get::<_, i64>(1)?.into()), ("createdAt", r.get::<_, i64>(2)?.into())]))
        })?,
        "document" => one("SELECT title, doc_json, kind, folder_id, created_at, updated_at FROM note_document", &|r| {
            Ok(obj(vec![
                ("title", r.get::<_, String>(0)?.into()),
                ("doc", json_text(r.get(1)?)),
                ("kind", r.get::<_, String>(2)?.into()),
                ("folder", uid_ref(c, "folder", r.get(3)?)?),
                ("createdAt", r.get::<_, i64>(4)?.into()),
                ("updatedAt", r.get::<_, i64>(5)?.into()),
                ("conflictOf", conflict_of(c, "document", lkey)?),
            ]))
        })?,
        "tag" => one("SELECT name, created_at FROM tag", &|r| Ok(obj(vec![("name", r.get::<_, String>(0)?.into()), ("createdAt", r.get::<_, i64>(1)?.into())])))?,
        "tagLink" => one("SELECT tag_id, owner, owner_id FROM tag_link", &|r| {
            let owner: String = r.get(1)?;
            let ent = if owner == "document" { "document" } else { "note" };
            Ok(obj(vec![("tag", uid_ref(c, "tag", r.get(0)?)?), ("owner", json!({"type": owner, "uid": uid_ref(c, ent, r.get(2)?)?}))]))
        })?,
        "collection" => one("SELECT name, description, position, created_at FROM collection", &|r| {
            Ok(obj(vec![
                ("name", r.get::<_, String>(0)?.into()),
                ("description", r.get::<_, String>(1)?.into()),
                ("position", r.get::<_, i64>(2)?.into()),
                ("createdAt", r.get::<_, i64>(3)?.into()),
            ]))
        })?,
        "collectionItem" => one(&format!("SELECT collection_id, label, position, added_at, {a} FROM collection_item"), &|r| {
            let mut o = obj(vec![
                ("collection", uid_ref(c, "collection", r.get(0)?)?),
                ("label", r.get::<_, String>(1)?.into()),
                ("position", r.get::<_, i64>(2)?.into()),
                ("addedAt", r.get::<_, i64>(3)?.into()),
            ]);
            read_anchor(ctx, r, 4, &mut o)?;
            Ok(o)
        })?,
        "planState" => one("SELECT plan_id, start_day, active FROM plan_state", &|r| {
            Ok(obj(vec![("planId", r.get::<_, String>(0)?.into()), ("startDay", r.get::<_, i64>(1)?.into()), ("active", (r.get::<_, i64>(2)? != 0).into())]))
        })?,
        "planDay" => one("SELECT plan_id, day, completed_at FROM plan_day", &|r| {
            Ok(obj(vec![("planId", r.get::<_, String>(0)?.into()), ("day", r.get::<_, i64>(1)?.into()), ("completedAt", r.get::<_, i64>(2)?.into())]))
        })?,
        "memoryVerse" => one(
            &format!("SELECT deck, ease, interval_days, reps, lapses, due_day, last_day, last_grade, created_at, {a} FROM memory_verse"),
            &|r| {
                let deck: String = r.get(0)?;
                let mut sm2 = json!({
                    "easeMilli": (r.get::<_, f64>(1)? * 1000.0).round() as i64, "interval": r.get::<_, i64>(2)?, "reps": r.get::<_, i64>(3)?,
                    "lapses": r.get::<_, i64>(4)?, "dueDay": r.get::<_, i64>(5)?,
                });
                if let Some(d) = r.get::<_, Option<i64>>(6)? {
                    sm2["lastDay"] = d.into();
                }
                if let Some(g) = r.get::<_, Option<i64>>(7)? {
                    sm2["lastGrade"] = g.into();
                }
                let a = Anchor::from_row(r, 9)?;
                let mut o = obj(vec![
                    ("tags", if deck.is_empty() { json!([]) } else { json!([deck]) }),
                    ("sm2", sm2),
                    ("createdAt", r.get::<_, i64>(8)?.into()),
                ]);
                if let Anchor::Bible { version: Some(v), canon_from, canon_to, .. } = a {
                    o.insert("ed".into(), v.into());
                    o.insert("from".into(), canon_from.into());
                    o.insert("to".into(), canon_to.into());
                }
                Ok(o)
            },
        )?,
        "prayerList" => one("SELECT name, position, created_at FROM prayer_list", &|r| {
            Ok(obj(vec![("name", r.get::<_, String>(0)?.into()), ("position", r.get::<_, i64>(1)?.into()), ("createdAt", r.get::<_, i64>(2)?.into())]))
        })?,
        "prayerItem" => one(
            "SELECT list_id, title, body, status, schedule, answered_at, answer_note, position, created_at, rowid FROM prayer_item",
            &|r| {
                let rowid: i64 = r.get(9)?;
                let mut stmt = c.prepare_cached("SELECT version, canon_from, canon_to FROM prayer_ref WHERE item_id = ?1 ORDER BY id")?;
                let refs: Vec<Value> = stmt
                    .query_map([rowid], |x| Ok(json!({"k": "v", "ed": x.get::<_, Option<String>>(0)?, "from": x.get::<_, i64>(1)?, "to": x.get::<_, i64>(2)?})))?
                    .collect::<rusqlite::Result<_>>()?;
                Ok(obj(vec![
                    ("list", uid_ref(c, "prayerList", r.get(0)?)?),
                    ("title", r.get::<_, String>(1)?.into()),
                    ("body", r.get::<_, String>(2)?.into()),
                    ("status", r.get::<_, String>(3)?.into()),
                    ("schedule", r.get::<_, String>(4)?.into()),
                    ("answeredAt", r.get::<_, Option<i64>>(5)?.into()),
                    ("answerNote", r.get::<_, Option<String>>(6)?.into()),
                    ("refs", Value::Array(refs)),
                    ("position", r.get::<_, i64>(7)?.into()),
                    ("createdAt", r.get::<_, i64>(8)?.into()),
                    ("conflictOf", conflict_of(c, "prayerItem", lkey)?),
                ]))
            },
        )?,
        "prayerLog" => one("SELECT item_id, day FROM prayer_log", &|r| {
            Ok(obj(vec![("item", uid_ref(c, "prayerItem", r.get(0)?)?), ("day", r.get::<_, i64>(1)?.into())]))
        })?,
        "savedSearch" => one("SELECT name, kind, query, filters_json, created_at FROM saved_search", &|r| {
            Ok(obj(vec![
                ("name", r.get::<_, String>(0)?.into()),
                ("kind", r.get::<_, String>(1)?.into()),
                ("query", r.get::<_, String>(2)?.into()),
                ("filters", json_text(r.get(3)?)),
                ("createdAt", r.get::<_, i64>(4)?.into()),
            ]))
        })?,
        "drillCard" => one("SELECT card_id, ease, interval_days, reps, lapses, due_day, last_day, last_grade FROM drill_card", &|r| {
            Ok(obj(vec![
                ("cardId", r.get::<_, String>(0)?.into()),
                ("easeMilli", ((r.get::<_, f64>(1)? * 1000.0).round() as i64).into()),
                ("interval", r.get::<_, i64>(2)?.into()),
                ("reps", r.get::<_, i64>(3)?.into()),
                ("lapses", r.get::<_, i64>(4)?.into()),
                ("dueDay", r.get::<_, i64>(5)?.into()),
                ("lastDay", r.get::<_, i64>(6)?.into()),
                ("lastGrade", r.get::<_, i64>(7)?.into()),
            ]))
        })?,
        "bookProject" => one("SELECT title, subtitle, author, lang, page_size, font, toc, cover, created_at FROM book_project", &|r| {
            Ok(obj(vec![
                ("title", r.get::<_, String>(0)?.into()),
                ("subtitle", r.get::<_, String>(1)?.into()),
                ("author", r.get::<_, String>(2)?.into()),
                ("lang", r.get::<_, String>(3)?.into()),
                ("pageSize", r.get::<_, String>(4)?.into()),
                ("font", r.get::<_, String>(5)?.into()),
                ("toc", (r.get::<_, i64>(6)? != 0).into()),
                ("cover", (r.get::<_, i64>(7)? != 0).into()),
                ("createdAt", r.get::<_, i64>(8)?.into()),
            ]))
        })?,
        "bookBlock" => one("SELECT project_id, position, kind, data, created_at FROM book_block", &|r| {
            Ok(obj(vec![
                ("project", uid_ref(c, "bookProject", r.get(0)?)?),
                ("position", r.get::<_, i64>(1)?.into()),
                ("kind", r.get::<_, String>(2)?.into()),
                ("data", json_text(r.get(3)?)),
                ("createdAt", r.get::<_, i64>(4)?.into()),
                ("conflictOf", conflict_of(c, "bookBlock", lkey)?),
            ]))
        })?,
        "userXref" => one("SELECT from_canon, from_canon_end, to_canon, to_canon_end, kind, label, note, created_at FROM cross_link", &|r| {
            Ok(obj(vec![
                ("from", json!([r.get::<_, i64>(0)?, r.get::<_, i64>(1)?])),
                ("to", json!([r.get::<_, i64>(2)?, r.get::<_, i64>(3)?])),
                ("kind", r.get::<_, String>(4)?.into()),
                ("label", r.get::<_, String>(5)?.into()),
                ("note", r.get::<_, String>(6)?.into()),
                ("createdAt", r.get::<_, i64>(7)?.into()),
            ]))
        })?,
        "xrefChain" => one("SELECT title, intro, created_at, updated_at FROM chain", &|r| {
            Ok(obj(vec![
                ("title", r.get::<_, String>(0)?.into()),
                ("intro", r.get::<_, String>(1)?.into()),
                ("createdAt", r.get::<_, i64>(2)?.into()),
                ("updatedAt", r.get::<_, i64>(3)?.into()),
            ]))
        })?,
        "xrefChainItem" => one("SELECT chain_id, position, canon_from, canon_to, note FROM chain_member", &|r| {
            Ok(obj(vec![
                ("chain", uid_ref(c, "xrefChain", r.get(0)?)?),
                ("position", r.get::<_, i64>(1)?.into()),
                ("range", json!([r.get::<_, i64>(2)?, r.get::<_, i64>(3)?])),
                ("note", r.get::<_, String>(4)?.into()),
            ]))
        })?,
        "readChapter" | "readSection" => read_readings(ctx, s, entity, lkey)?,
        "audiobookState" => crate::audiobooks::sync::get(c, lkey).map_err(user_err)?.map(|r| {
            let opt = |v: Option<String>| v.map_or(Value::Null, Value::from);
            obj(vec![
                ("bookKey", r.book_key.into()),
                ("catalogId", opt(r.catalog_id)),
                ("title", r.title.into()),
                ("author", opt(r.author)),
                ("lang", opt(r.lang)),
                ("workSlug", opt(r.work_slug)),
                ("totalMs", r.total_ms.into()),
                ("positionMs", r.position_ms.into()),
                ("ratePct", r.rate_pct.into()),
                ("finishedAt", r.finished_at.map_or(Value::Null, Value::from)),
                ("updatedAt", r.updated_at.into()),
            ])
        }),
        "audiobookBookmark" => read_audiobook_bookmark(c, lkey)?,
        "listeningDay" => one("SELECT day, book_key, chapter_idx, listened_ms, content_ms FROM listening_day", &|r| {
            Ok(obj(vec![
                ("day", r.get::<_, String>(0)?.into()),
                ("bookKey", r.get::<_, String>(1)?.into()),
                ("chapter", r.get::<_, i64>(2)?.into()),
                ("listenedMs", r.get::<_, i64>(3)?.into()),
                ("contentMs", r.get::<_, i64>(4)?.into()),
            ]))
        })?,
        "listeningBook" => one("SELECT book_key, title, author, total_ms, finished_at FROM listening_book", &|r| {
            Ok(obj(vec![
                ("bookKey", r.get::<_, String>(0)?.into()),
                ("title", r.get::<_, String>(1)?.into()),
                ("author", r.get::<_, Option<String>>(2)?.map_or(Value::Null, Value::from)),
                ("totalMs", r.get::<_, i64>(3)?.into()),
                ("finishedAt", r.get::<_, Option<i64>>(4)?.map_or(Value::Null, Value::from)),
            ]))
        })?,
        _ => None,
    };
    if let Some(r) = row.as_mut() {
        let ok = match entity {
            "document" => r.get_mut("doc").is_none_or(|d| embeds_to_wire(ctx, d, 0)),
            "bookBlock" => r.get_mut("data").is_none_or(|d| block_to_wire(ctx, d)),
            _ => true,
        };
        if !ok {
            r.remove(if entity == "document" { "doc" } else { "data" });
        }
    }
    Ok(row)
}

/// Readings of one chapter or section (§7.8): `readAt`/`lastReadAt` over every row, and the
/// readings this device recorded itself as its per-device field (rows that came from other devices
/// through sync or from a Socinus Bible backup are not its own).
fn read_readings(ctx: &Ctx<'_>, s: &Spec, entity: &str, lkey: &str) -> rusqlite::Result<Option<Row>> {
    let (w, p) = where_key(s, lkey);
    let kind = aggregate(entity).unwrap_or("");
    let mut stmt = ctx.c.prepare_cached(&format!("SELECT read_at, version, source FROM reading_log WHERE kind = '{kind}' AND {w} ORDER BY read_at, version"))?;
    let rows: Vec<(i64, Option<String>, String)> = stmt.query_map(params_from_iter(p.iter()), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
    let (Some(first), Some(last)) = (rows.iter().map(|r| r.0).min(), rows.iter().map(|r| r.0).max()) else { return Ok(None) };
    let mut o = if entity == "readChapter" {
        let mut it = lkey.split('|').map(|x| x.parse::<i64>().unwrap_or(0));
        let (b, ch) = (it.next().unwrap_or(0), it.next().unwrap_or(0));
        obj(vec![("canonId", (b * 1_000_000 + ch * 1000).into())])
    } else {
        let mut it = lkey.splitn(3, '|');
        obj(vec![("work", it.next().unwrap_or("").into()), ("lang", it.next().unwrap_or("").into()), ("sec", it.next().unwrap_or("").into())])
    };
    o.insert("readAt".into(), first.into());
    o.insert("lastReadAt".into(), last.into());
    if let Some(dev) = ctx.device {
        let mut own: Vec<(i64, String)> = rows
            .iter()
            .filter(|r| !matches!(r.2.as_str(), "sync" | "mobile"))
            .map(|r| (r.0, if entity == "readChapter" { r.1.clone().unwrap_or_default() } else { String::new() }))
            .collect();
        own.sort();
        own.dedup();
        let skip = own.len().saturating_sub(MAX_READ_TIMES);
        let times: Vec<Value> = own[skip..].iter().map(|(t, ed)| if ed.is_empty() { json!([t]) } else { json!([t, ed]) }).collect();
        o.insert(format!("d{dev}"), Value::Array(times));
    }
    Ok(Some(o))
}

/// A reading plan (§7.10): Studio's own (`u-…`, `custom_plan`; `readings` are its generated days)
/// or one of the app's (`app_plan`, as the app wrote it). A Studio plan whose spec this version
/// cannot read, or whose days exceed the format's `readings`, is not read: it stays on this device.
fn read_plan(c: &Connection, lkey: &str) -> rusqlite::Result<Option<Row>> {
    use crate::user::custom_plans::{app, PlanSpec};
    if !lkey.starts_with("u-") {
        return Ok(app::get(c, lkey)?.map(|p| {
            obj(vec![
                ("planId", p.plan_id.into()),
                ("name", p.name.into()),
                ("abbreviation", p.abbreviation.into()),
                ("origin", p.origin.into()),
                ("readings", p.readings),
                ("studioSpec", Value::Null),
                ("sourceLabel", p.source_label.map_or(Value::Null, Value::from)),
                ("createdAt", p.created_at.into()),
            ])
        }));
    }
    let row = c
        .query_row("SELECT name, spec_json, created_at FROM custom_plan WHERE id = ?1", [lkey], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
        })
        .optional()?;
    let Some((name, spec_json, created_at)) = row else { return Ok(None) };
    let (Ok(spec), Ok(spec_value)) = (serde_json::from_str::<PlanSpec>(&spec_json), serde_json::from_str::<Value>(&spec_json)) else { return Ok(None) };
    let Some(readings) = app::readings_of(&spec) else { return Ok(None) };
    Ok(Some(obj(vec![
        ("planId", lkey.into()),
        ("name", name.into()),
        ("abbreviation", "".into()),
        ("origin", "studio".into()),
        ("readings", readings),
        ("studioSpec", spec_value),
        ("sourceLabel", Value::Null),
        ("createdAt", created_at.into()),
    ])))
}

/// Writes a reading plan record (§7.10) by its origin: a Studio plan (`studio`, `u-…`) from its
/// `studioSpec` (its `readings` follow from the spec), a plan of the app (`custom`, `import`) as it
/// is. A plan Studio cannot hold (a spec of a newer version, readings the app would refuse, the
/// limit of plans reached) stays pending in the mirror.
fn write_plan(c: &Connection, id: &str, f: &Row, now: i64) -> R<String> {
    use crate::user::custom_plans::{self, app, PlanSpec};
    let plan_id = s(f, "planId")?;
    if id.strip_prefix("customPlan:") != Some(plan_id) {
        return pend("plan id");
    }
    let (name, created_at) = (s(f, "name")?, i(f, "createdAt")?);
    match s(f, "origin")? {
        "studio" => {
            let spec: PlanSpec = serde_json::from_value(f.get("studioSpec").cloned().unwrap_or(Value::Null)).map_err(|_| Pend("plan spec Studio cannot read".into()))?;
            custom_plans::put_synced(c, plan_id, name, &spec, created_at, now).map_err(|e| Pend(e.to_string()))?;
        }
        origin @ ("custom" | "import") => {
            let plan = app::StoredPlan {
                plan_id: plan_id.into(),
                name: name.into(),
                abbreviation: f.get("abbreviation").and_then(Value::as_str).unwrap_or("").into(),
                origin: origin.into(),
                readings: f.get("readings").cloned().unwrap_or(Value::Null),
                source_label: f.get("sourceLabel").and_then(Value::as_str).map(str::to_string),
                created_at,
            };
            app::put(c, &plan, now).map_err(|e| Pend(e.to_string()))?;
        }
        _ => return pend("plan origin"),
    }
    Ok(plan_id.to_string())
}

fn user_err(e: crate::user::UserError) -> rusqlite::Error {
    match e {
        crate::user::UserError::Sql(e) => e,
        other => rusqlite::Error::ToSqlConversionFailure(Box::new(other)),
    }
}

fn user_pend(e: crate::user::UserError) -> Pend {
    Pend(e.to_string())
}

/// An audiobook bookmark (§7.11) as the record of reference has it: the book's reference key and
/// the position on that cut. A bookmark of a book no longer held is no row.
fn read_audiobook_bookmark(c: &Connection, id: &str) -> rusqlite::Result<Option<Row>> {
    use crate::user::{audiobooks, UserError};
    let row: Option<(String, i64, Option<String>, i64)> = c
        .query_row("SELECT audiobook_id, position_ms, note, created_at FROM audiobook_bookmark WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .optional()?;
    let Some((book, position, note, created_at)) = row else { return Ok(None) };
    let b = match audiobooks::get(c, &book) {
        Ok(b) => b,
        Err(UserError::NotFound) => return Ok(None),
        Err(e) => return Err(user_err(e)),
    };
    let (key, position) = crate::audiobooks::sync::to_reference(c, &b, position.max(0) as u64).map_err(user_err)?;
    Ok(Some(obj(vec![("bookKey", key.into()), ("positionMs", position.into()), ("note", note.map_or(Value::Null, Value::from)), ("createdAt", created_at.into())])))
}

/// An `audiobookState` record (§7.11), kept as it is (also for books this device does not hold).
fn write_audiobook_state(c: &Connection, id: &str, f: &Row) -> R<String> {
    let key = s(f, "bookKey")?;
    if ids::derived_id("audiobookState", &[json!(key)]).ok().as_deref() != Some(id) {
        return pend("audiobook id");
    }
    let opt = |k: &str| f.get(k).and_then(Value::as_str).map(str::to_string);
    let n = |k: &str| f.get(k).and_then(Value::as_u64).unwrap_or(0);
    let r = crate::audiobooks::sync::Record {
        book_key: key.to_string(),
        catalog_id: opt("catalogId"),
        title: s(f, "title")?.to_string(),
        author: opt("author"),
        lang: opt("lang"),
        work_slug: opt("workSlug"),
        total_ms: n("totalMs"),
        position_ms: n("positionMs"),
        rate_pct: f.get("ratePct").and_then(Value::as_u64).unwrap_or(100).clamp(25, 400) as u32,
        finished_at: f.get("finishedAt").and_then(Value::as_i64),
        updated_at: crate::audiobooks::sync::received_time(f.get("updatedAt").and_then(Value::as_i64).unwrap_or(0)),
    };
    crate::audiobooks::sync::put(c, &r).map_err(user_pend)?;
    Ok(key.to_string())
}

/// An audiobook bookmark (§7.11) placed on the book held, its position converted from the record's
/// cut; pending while the book is not held, its cut unknown or the book's bookmarks full.
fn write_audiobook_bookmark(c: &Connection, id: &str, f: &Row) -> R<String> {
    use crate::audiobooks::sync as ab;
    use crate::user::audiobooks::{valid_id, MAX_BOOKMARKS};
    if !valid_id(id) {
        return pend("bookmark id");
    }
    let key = s(f, "bookKey")?;
    let b = ab::book_for_key(c, key).map_err(user_pend)?.ok_or_else(|| Pend("audiobook not held".into()))?;
    let position = ab::to_held(c, &b, key, f.get("positionMs").and_then(Value::as_u64).unwrap_or(0)).map_err(user_pend)?.ok_or_else(|| Pend("cut unknown".into()))?;
    let note = f.get("note").and_then(Value::as_str);
    let created_at = i(f, "createdAt")?;
    let exists: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM audiobook_bookmark WHERE id = ?1)", [id], |r| r.get(0))?;
    if exists {
        c.execute("UPDATE audiobook_bookmark SET audiobook_id = ?2, position_ms = ?3, note = ?4, created_at = ?5 WHERE id = ?1", params![id, b.id, position as i64, note, created_at])?;
    } else {
        if c.query_row("SELECT count(*) FROM audiobook_bookmark WHERE audiobook_id = ?1", [&b.id], |r| r.get::<_, i64>(0))? >= MAX_BOOKMARKS {
            return pend("bookmarks full");
        }
        c.execute(
            "INSERT INTO audiobook_bookmark (id, audiobook_id, position_ms, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, b.id, position as i64, note, created_at],
        )?;
    }
    Ok(id.to_string())
}

/// Every local key of a table (linking, §8.2).
pub fn all_keys(c: &Connection, s: &Spec) -> rusqlite::Result<Vec<String>> {
    let k = key_sql(s, "");
    if let Some(kind) = aggregate(s.entity) {
        let mut stmt = c.prepare(&format!("SELECT {k} FROM {} WHERE kind = '{kind}' GROUP BY {k} ORDER BY min(rowid)", s.table))?;
        let rows = stmt.query_map([], |r| r.get(0))?.collect();
        return rows;
    }
    let mut stmt = c.prepare(&format!("SELECT {k} FROM {} ORDER BY rowid", s.table))?;
    let rows = stmt.query_map([], |r| r.get(0))?.collect();
    rows
}

/// The time of a row for its initial stamps (§8.2): `updated_at`, else `created_at`, else 0.
pub fn row_time(c: &Connection, s: &Spec, lkey: &str) -> rusqlite::Result<i64> {
    let (w, p) = where_key(s, lkey);
    // reading progress: the kind selects the partial index of its rows (and only its rows)
    let w = match aggregate(s.entity) {
        Some(kind) => format!("kind = '{kind}' AND {w}"),
        None => w,
    };
    let cols: Vec<String> =
        c.prepare_cached(&format!("SELECT name FROM pragma_table_info('{}')", s.table))?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let expr = ["updated_at", "completed_at", "created_at", "added_at", "read_at"].iter().find(|x| cols.iter().any(|c| c == *x)).copied();
    let Some(expr) = expr else { return Ok(0) };
    Ok(c.query_row(&format!("SELECT {expr} FROM {} WHERE {w}", s.table), params_from_iter(p.iter()), |r| r.get::<_, Option<i64>>(0))?.unwrap_or(0))
}

// ---- writing rows ---------------------------------------------------------------------------------

fn s<'a>(f: &'a Row, k: &str) -> R<&'a str> {
    f.get(k).and_then(Value::as_str).map_or_else(|| pend(&format!("{k} not text")), Ok)
}

fn i(f: &Row, k: &str) -> R<i64> {
    f.get(k).and_then(Value::as_i64).map_or_else(|| pend(&format!("{k} not int")), Ok)
}

fn b(f: &Row, k: &str) -> bool {
    f.get(k).and_then(Value::as_bool).unwrap_or(false)
}

/// A `canonRange` field as `[from, to]`.
fn passage(f: &Row, k: &str) -> R<[i64; 2]> {
    match f.get(k).and_then(Value::as_array).map(|a| a.iter().map(Value::as_i64).collect::<Vec<_>>()).as_deref() {
        Some([Some(a), Some(b)]) => Ok([*a, *b]),
        _ => pend(&format!("{k} not a passage")),
    }
}

fn anchor_of(ctx: &Ctx<'_>, f: &Row) -> R<Anchor> {
    anchor::to_local(&f["anchor"], ctx.content).map_err(|e| Pend(format!("anchor {e:?}")))
}

/// Inserts or updates by local key; returns the local key.
fn upsert(c: &Connection, table: &str, lkey: Option<&str>, cols: &[&str], vals: Vec<SqlValue>) -> R<String> {
    match lkey.and_then(|k| k.parse::<i64>().ok()) {
        Some(id) if c.query_row(&format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE rowid = ?1)"), [id], |r| r.get::<_, bool>(0))? => {
            let set = cols.iter().enumerate().map(|(n, col)| format!("{col} = ?{}", n + 2)).collect::<Vec<_>>().join(", ");
            let mut p = vec![SqlValue::Integer(id)];
            p.extend(vals);
            c.execute(&format!("UPDATE {table} SET {set} WHERE rowid = ?1"), params_from_iter(p.iter()))?;
            Ok(id.to_string())
        }
        _ => {
            let q = (1..=cols.len()).map(|n| format!("?{n}")).collect::<Vec<_>>().join(", ");
            c.execute(&format!("INSERT INTO {table} ({}) VALUES ({q})", cols.join(", ")), params_from_iter(vals.iter()))?;
            Ok(c.last_insert_rowid().to_string())
        }
    }
}

fn text(v: &str) -> SqlValue {
    SqlValue::Text(v.into())
}

fn int(v: i64) -> SqlValue {
    SqlValue::Integer(v)
}

fn opt_int(v: Option<i64>) -> SqlValue {
    v.map_or(SqlValue::Null, SqlValue::Integer)
}

fn anchor_vals(a: &Anchor) -> Vec<SqlValue> {
    a.values().to_vec()
}

fn set_conflict(c: &Connection, entity: &str, lkey: &str, v: &Value) -> rusqlite::Result<()> {
    if v.is_null() {
        c.execute("DELETE FROM sync_conflict WHERE entity = ?1 AND lkey = ?2", params![entity, lkey])?;
    } else {
        c.execute(
            "INSERT INTO sync_conflict (entity, lkey, ref, created_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (entity, lkey) DO UPDATE SET ref = excluded.ref",
            params![entity, lkey, v.to_string(), crate::user::now_ms()],
        )?;
    }
    Ok(())
}

fn with_anchor(base: &[&'static str]) -> Vec<&'static str> {
    let mut v = base.to_vec();
    v.extend(ANCHOR_COLS);
    v
}

/// Writes the projected fields of a record (§7.2) to the row `lkey` (or a new row); returns the
/// row's local key.
pub fn write(ctx: &Ctx<'_>, entity: &str, id: &str, lkey: Option<&str>, f: &Row) -> R<String> {
    let c = ctx.c;
    let now = crate::user::now_ms();
    let upd = f.get("updatedAt").and_then(Value::as_i64).filter(|x| *x > 0).unwrap_or(now);
    let key = match entity {
        "bookmarkCategory" => upsert(c, "bookmark_category", lkey, &["name", "color", "position", "created_at", "updated_at"],
            vec![text(s(f, "name")?), text(s(f, "color")?), int(i(f, "position")?), int(i(f, "createdAt")?), int(now)])?,
        "bookmark" => {
            let a = anchor_of(ctx, f)?;
            let mut v = vec![text(s(f, "label")?), text(s(f, "note")?), opt_int(local_ref(c, "bookmarkCategory", &f["category"])?), int(i(f, "position")?), int(i(f, "createdAt")?)];
            v.extend(anchor_vals(&a));
            upsert(c, "bookmark", lkey, &with_anchor(&["label", "note", "category_id", "position", "created_at"]), v)?
        }
        "highlight" => {
            let a = anchor_of(ctx, f)?;
            let color = s(f, "color")?;
            if !crate::user::model::COLORS.contains(&color) {
                return pend("colour Studio cannot show");
            }
            let mut v = vec![text(color), text(s(f, "style")?), int(i(f, "createdAt")?), int(now)];
            v.extend(anchor_vals(&a));
            upsert(c, "highlight", lkey, &with_anchor(&["color", "style", "created_at", "updated_at"]), v)?
        }
        "highlightLabel" => {
            let color = id.strip_prefix("highlightLabel:").ok_or_else(|| Pend("label id".into()))?.to_string();
            c.execute(
                "INSERT INTO highlight_label (color, name, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (color) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
                params![color, s(f, "name")?, now],
            )?;
            color
        }
        "note" => {
            let a = anchor_of(ctx, f)?;
            let mut v = vec![text(s(f, "body")?), int(i(f, "createdAt")?), int(upd)];
            v.extend(anchor_vals(&a));
            let k = upsert(c, "note", lkey, &with_anchor(&["body", "created_at", "updated_at"]), v)?;
            set_conflict(c, "note", &k, &f["conflictOf"])?;
            k
        }
        "folder" => upsert(c, "folder", lkey, &["name", "position", "created_at", "updated_at"],
            vec![text(s(f, "name")?), int(i(f, "position")?), int(i(f, "createdAt")?), int(now)])?,
        "document" => {
            let kind = s(f, "kind")?;
            // sanitized on apply as on emit (§11.4): only what Studio's editor may hold
            let mut doc = f["doc"].clone();
            embeds_to_local(ctx, &mut doc, 0)?;
            let (doc, plain) = crate::user::structured::sanitize(kind, &doc).map_err(|e| Pend(e.to_string()))?;
            let k = upsert(c, "note_document", lkey, &["title", "doc_json", "plain_text", "kind", "folder_id", "created_at", "updated_at"], vec![
                text(s(f, "title")?), text(&doc.to_string()), text(&plain), text(kind), opt_int(local_ref(c, "folder", &f["folder"])?), int(i(f, "createdAt")?), int(upd),
            ])?;
            set_conflict(c, "document", &k, &f["conflictOf"])?;
            k
        }
        "tag" => upsert(c, "tag", lkey, &["name", "created_at"], vec![text(s(f, "name")?), int(i(f, "createdAt")?)])?,
        "tagLink" => {
            let tag = local_ref(c, "tag", &f["tag"])?.ok_or_else(|| Pend("tag".into()))?;
            let ty = f["owner"]["type"].as_str().unwrap_or("note");
            let owner = local_ref(c, if ty == "document" { "document" } else { "note" }, &f["owner"]["uid"])?.ok_or_else(|| Pend("owner".into()))?;
            c.execute("INSERT OR IGNORE INTO tag_link (tag_id, owner, owner_id) VALUES (?1, ?2, ?3)", params![tag, ty, owner])?;
            format!("{tag}|{ty}|{owner}")
        }
        "collection" => upsert(c, "collection", lkey, &["name", "description", "position", "created_at", "updated_at"],
            vec![text(s(f, "name")?), text(s(f, "description")?), int(i(f, "position")?), int(i(f, "createdAt")?), int(now)])?,
        "collectionItem" => {
            // Studio items hold anchors; an item pointing to a record shows that record's anchor
            let a = if f["anchor"].is_null() {
                let ty = f["ref"]["type"].as_str().unwrap_or("");
                let lk = f["ref"]["uid"].as_str().and_then(|u| lkey_of(c, ty, u).ok().flatten()).ok_or_else(|| Pend("ref not here".into()))?;
                let table = spec(ty).map(|x| x.table).ok_or_else(|| Pend("ref type".into()))?;
                c.query_row(&format!("SELECT {ANCHOR_COLUMNS} FROM {table} WHERE rowid = ?1"), [lk.parse::<i64>().unwrap_or(-1)], |r| Anchor::from_row(r, 0))?
            } else {
                anchor_of(ctx, f)?
            };
            let coll = local_ref(c, "collection", &f["collection"])?.ok_or_else(|| Pend("collection".into()))?;
            let mut v = vec![int(coll), text(s(f, "label")?), int(i(f, "position")?), int(i(f, "addedAt")?)];
            v.extend(anchor_vals(&a));
            upsert(c, "collection_item", lkey, &with_anchor(&["collection_id", "label", "position", "added_at"]), v)?
        }
        "planState" => {
            let id = s(f, "planId")?;
            c.execute(
                "INSERT INTO plan_state (plan_id, start_day, active, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (plan_id) DO UPDATE SET start_day = excluded.start_day, active = excluded.active, updated_at = excluded.updated_at",
                params![id, i(f, "startDay")?, b(f, "active") as i64, now],
            )?;
            id.to_string()
        }
        "planDay" => {
            let (id, day) = (s(f, "planId")?, i(f, "day")?);
            c.execute(
                "INSERT INTO plan_day (plan_id, day, completed_at) VALUES (?1, ?2, ?3) ON CONFLICT (plan_id, day) DO UPDATE SET completed_at = excluded.completed_at",
                params![id, day, i(f, "completedAt")?],
            )?;
            format!("{id}|{day}")
        }
        "memoryVerse" => {
            let ed = s(f, "ed")?;
            let a = Anchor::Bible { version: Some(ed.into()), canon_from: i(f, "from")?, canon_to: i(f, "to")?, word_from: None, word_to: None };
            let deck = f["tags"].as_array().and_then(|t| t.first()).and_then(Value::as_str).unwrap_or("");
            let sm = &f["sm2"];
            let today = now / 86_400_000;
            let g = |k: &str, d: i64| sm[k].as_i64().unwrap_or(d);
            let ease = sm["easeMilli"].as_i64().map_or(2.5, |e| e as f64 / 1000.0);
            let mut v = vec![
                text(&deck.chars().take(80).collect::<String>()), SqlValue::Real(ease), int(g("interval", 0)), int(g("reps", 0)), int(g("lapses", 0)),
                int(g("dueDay", today)), opt_int(sm["lastDay"].as_i64()), opt_int(sm["lastGrade"].as_i64()), int(i(f, "createdAt")?), int(now),
            ];
            v.extend(anchor_vals(&a));
            upsert(c, "memory_verse", lkey, &with_anchor(&["deck", "ease", "interval_days", "reps", "lapses", "due_day", "last_day", "last_grade", "created_at", "updated_at"]), v)?
        }
        "prayerList" => upsert(c, "prayer_list", lkey, &["name", "position", "created_at", "updated_at"],
            vec![text(s(f, "name")?), int(i(f, "position")?), int(i(f, "createdAt")?), int(now)])?,
        "prayerItem" => {
            let list = local_ref(c, "prayerList", &f["list"])?.ok_or_else(|| Pend("list".into()))?;
            let k = upsert(c, "prayer_item", lkey, &["list_id", "title", "body", "status", "schedule", "answered_at", "answer_note", "position", "created_at", "updated_at"], vec![
                int(list), text(s(f, "title")?), text(s(f, "body")?), text(s(f, "status")?), text(s(f, "schedule")?), opt_int(f["answeredAt"].as_i64()),
                f["answerNote"].as_str().map_or(SqlValue::Null, text), int(i(f, "position")?), int(i(f, "createdAt")?), int(now),
            ])?;
            let id: i64 = k.parse().unwrap_or(-1);
            c.execute("DELETE FROM prayer_ref WHERE item_id = ?1", [id])?;
            for r in f["refs"].as_array().into_iter().flatten() {
                let a = anchor::to_local(r, ctx.content).map_err(|e| Pend(format!("ref {e:?}")))?;
                let mut v = vec![SqlValue::Integer(id)];
                v.extend(anchor_vals(&a));
                c.execute(&format!("INSERT INTO prayer_ref (item_id, {ANCHOR_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"), params_from_iter(v.iter()))?;
            }
            set_conflict(c, "prayerItem", &k, &f["conflictOf"])?;
            k
        }
        "prayerLog" => {
            let item = local_ref(c, "prayerItem", &f["item"])?.ok_or_else(|| Pend("item".into()))?;
            let day = i(f, "day")?;
            c.execute("INSERT OR IGNORE INTO prayer_log (item_id, day) VALUES (?1, ?2)", params![item, day])?;
            format!("{item}|{day}")
        }
        "savedSearch" => upsert(c, "saved_search", lkey, &["name", "kind", "query", "filters_json", "created_at", "updated_at"], vec![
            text(s(f, "name")?), text(s(f, "kind")?), text(s(f, "query")?), text(&f.get("filters").cloned().unwrap_or(json!({})).to_string()), int(i(f, "createdAt")?), int(now),
        ])?,
        "drillCard" => {
            let id = s(f, "cardId")?;
            c.execute(
                "INSERT INTO drill_card (card_id, ease, interval_days, reps, lapses, due_day, last_day, last_grade, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT (card_id) DO UPDATE SET ease = excluded.ease, interval_days = excluded.interval_days, reps = excluded.reps, lapses = excluded.lapses,
                   due_day = excluded.due_day, last_day = excluded.last_day, last_grade = excluded.last_grade, updated_at = excluded.updated_at",
                params![id, i(f, "easeMilli")? as f64 / 1000.0, i(f, "interval")?, i(f, "reps")?, i(f, "lapses")?, i(f, "dueDay")?, i(f, "lastDay")?, i(f, "lastGrade")?, now],
            )?;
            id.to_string()
        }
        "bookProject" => upsert(c, "book_project", lkey, &["title", "subtitle", "author", "lang", "page_size", "font", "toc", "cover", "created_at", "updated_at"], vec![
            text(s(f, "title")?), text(s(f, "subtitle")?), text(s(f, "author")?), text(s(f, "lang")?), text(s(f, "pageSize")?), text(s(f, "font")?),
            int(b(f, "toc") as i64), int(b(f, "cover") as i64), int(i(f, "createdAt")?), int(now),
        ])?,
        "bookBlock" => {
            let project = local_ref(c, "bookProject", &f["project"])?.ok_or_else(|| Pend("project".into()))?;
            let k = upsert(c, "book_block", lkey, &["project_id", "position", "kind", "data", "created_at", "updated_at"],
                vec![int(project), int(i(f, "position")?), text(s(f, "kind")?), text(&block_to_local(ctx, s(f, "kind")?, &f["data"])?.to_string()), int(i(f, "createdAt")?), int(now)])?;
            set_conflict(c, "bookBlock", &k, &f["conflictOf"])?;
            k
        }
        "userXref" => {
            use crate::user::crosslinks::{check_range, KINDS, MAX_LINKS};
            let (from, to) = (passage(f, "from")?, passage(f, "to")?);
            // a link the cross-references panel cannot hold (one book per side) stays in the mirror
            if check_range(&from).is_err() || check_range(&to).is_err() {
                return pend("link across books");
            }
            // a type this version does not know is shown as none and kept in the record (§7.7)
            let kind = s(f, "kind")?;
            let kind = if KINDS.contains(&kind) { kind } else { "" };
            let new = lkey.and_then(|k| k.parse::<i64>().ok()).is_none_or(|id| {
                !c.query_row("SELECT EXISTS (SELECT 1 FROM cross_link WHERE id = ?1)", [id], |r| r.get::<_, bool>(0)).unwrap_or(false)
            });
            if new {
                let total: i64 = c.query_row("SELECT count(*) FROM cross_link", [], |r| r.get(0))?;
                // the same pair (either direction) twice is one link here: the second waits
                let twin: bool = c.query_row(
                    "SELECT EXISTS (SELECT 1 FROM cross_link WHERE (from_canon = ?1 AND from_canon_end = ?2 AND to_canon = ?3 AND to_canon_end = ?4)
                        OR (from_canon = ?3 AND from_canon_end = ?4 AND to_canon = ?1 AND to_canon_end = ?2))",
                    params![from[0], from[1], to[0], to[1]],
                    |r| r.get(0),
                )?;
                if total >= MAX_LINKS || twin {
                    return pend("link limit or same link");
                }
            }
            upsert(c, "cross_link", lkey, &["from_canon", "from_canon_end", "to_canon", "to_canon_end", "kind", "label", "note", "created_at", "updated_at"], vec![
                int(from[0]), int(from[1]), int(to[0]), int(to[1]), text(kind), text(s(f, "label")?), text(s(f, "note")?), int(i(f, "createdAt")?), int(now),
            ])?
        }
        "xrefChain" => {
            use crate::user::crosslinks::MAX_CHAINS;
            let exists = lkey.and_then(|k| k.parse::<i64>().ok()).is_some_and(|id| {
                c.query_row("SELECT EXISTS (SELECT 1 FROM chain WHERE id = ?1)", [id], |r| r.get::<_, bool>(0)).unwrap_or(false)
            });
            if !exists && c.query_row("SELECT count(*) FROM chain", [], |r| r.get::<_, i64>(0))? >= MAX_CHAINS {
                return pend("chain limit");
            }
            let title = s(f, "title")?.trim();
            if title.is_empty() || title.chars().count() > crate::user::crosslinks::MAX_TITLE {
                return pend("chain title");
            }
            upsert(c, "chain", lkey, &["title", "intro", "created_at", "updated_at"], vec![text(title), text(s(f, "intro")?), int(i(f, "createdAt")?), int(upd)])?
        }
        "xrefChainItem" => {
            use crate::user::crosslinks::{check_range, MAX_MEMBERS};
            let chain = local_ref(c, "xrefChain", &f["chain"])?.ok_or_else(|| Pend("chain".into()))?;
            let range = passage(f, "range")?;
            if check_range(&range).is_err() {
                return pend("passage across books");
            }
            let moved_in = lkey.and_then(|k| k.parse::<i64>().ok()).is_none_or(|id| {
                c.query_row("SELECT chain_id FROM chain_member WHERE id = ?1", [id], |r| r.get::<_, i64>(0)).ok() != Some(chain)
            });
            if moved_in && c.query_row("SELECT count(*) FROM chain_member WHERE chain_id = ?1", [chain], |r| r.get::<_, i64>(0))? >= MAX_MEMBERS as i64 {
                return pend("chain full");
            }
            upsert(c, "chain_member", lkey, &["chain_id", "position", "canon_from", "canon_to", "note"],
                vec![int(chain), int(i(f, "position")?), int(range[0]), int(range[1]), text(s(f, "note")?)])?
        }
        "readChapter" | "readSection" => write_readings(ctx, entity, f)?,
        "customPlan" => write_plan(c, id, f, now)?,
        "audiobookState" => write_audiobook_state(c, id, f)?,
        "audiobookBookmark" => write_audiobook_bookmark(c, id, f)?,
        // the larger value per day, book and chapter (`max`, §7.11)
        "listeningDay" => {
            let (day, book, chapter) = (s(f, "day")?, s(f, "bookKey")?, i(f, "chapter")?);
            if ids::derived_id("listeningDay", &[json!(day), json!(book), json!(chapter)]).ok().as_deref() != Some(id) {
                return pend("listening id");
            }
            let n = |k: &str| f.get(k).and_then(Value::as_i64).unwrap_or(0).max(0);
            c.execute(
                "INSERT INTO listening_day (day, book_key, chapter_idx, listened_ms, content_ms) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (day, book_key, chapter_idx) DO UPDATE SET listened_ms = max(listening_day.listened_ms, excluded.listened_ms),
                   content_ms = max(listening_day.content_ms, excluded.content_ms)",
                params![day, book, chapter, n("listenedMs"), n("contentMs")],
            )?;
            format!("{day}|{chapter}|{book}")
        }
        // the first end of a book is kept (`min`, §7.11)
        "listeningBook" => {
            let book = s(f, "bookKey")?;
            if ids::derived_id("listeningBook", &[json!(book)]).ok().as_deref() != Some(id) {
                return pend("listening id");
            }
            c.execute(
                "INSERT INTO listening_book (book_key, title, author, total_ms, finished_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (book_key) DO UPDATE SET title = excluded.title, author = excluded.author, total_ms = excluded.total_ms,
                   finished_at = CASE WHEN listening_book.finished_at IS NULL THEN excluded.finished_at
                                      WHEN excluded.finished_at IS NULL THEN listening_book.finished_at
                                      ELSE min(listening_book.finished_at, excluded.finished_at) END",
                params![book, s(f, "title")?, f.get("author").and_then(Value::as_str), f.get("totalMs").and_then(Value::as_i64).unwrap_or(0).max(0), f.get("finishedAt").and_then(Value::as_i64), now],
            )?;
            book.to_string()
        }
        other => return pend(&format!("{other} is not projected")),
    };
    Ok(key)
}

/// The readings of other devices in a record (§7.8): `(deviceId, time, edition)` per entry of their
/// valid per-device fields (the projection left out invalid ones).
fn remote_readings(ctx: &Ctx<'_>, entity: &str, f: &Row) -> Vec<(String, i64, Option<String>)> {
    let Some(spec) = ctx.cat.entities.get(entity) else { return Vec::new() };
    let own = ctx.device.map(|d| format!("d{d}"));
    let mut out = Vec::new();
    for (name, v) in f {
        if !spec.is_device_field(name) || own.as_deref() == Some(name.as_str()) {
            continue;
        }
        let dev = &name[1..];
        for e in v.as_array().into_iter().flatten() {
            let Some(t) = e.get(0).and_then(Value::as_i64) else { continue };
            let ed = e.get(1).and_then(Value::as_str).filter(|x| crate::user::reading::check_version(x).is_ok()).map(str::to_string);
            out.push((dev.to_string(), t, if entity == "readChapter" { ed } else { None }));
        }
    }
    out
}

/// Every entry of every per-device field, own included (for the reading of a writer without one).
fn all_read_times(ctx: &Ctx<'_>, entity: &str, f: &Row) -> Vec<i64> {
    let Some(spec) = ctx.cat.entities.get(entity) else { return Vec::new() };
    f.iter()
        .filter(|(n, _)| spec.is_device_field(n))
        .flat_map(|(_, v)| v.as_array().into_iter().flatten().filter_map(|e| e.get(0).and_then(Value::as_i64)))
        .collect()
}

/// Reading progress of other devices into `reading_log` (§7.8): one row per reading (`source`
/// `sync`, `ref` = the device), replacing the rows of earlier projections; the own rows stay as
/// they are. A record whose per-device fields list no reading (written by an app of minor 1) counts
/// once at `readAt`, unless a reading imported from the phone's backup has the same time (within a
/// second: the backup stores seconds). `readAt` is a counter that outlives an unmark (§5.1), so it
/// is not counted beside listed readings.
fn write_readings(ctx: &Ctx<'_>, entity: &str, f: &Row) -> R<String> {
    use crate::user::reading::{chapter_of_canon, check_section, MAX_ROWS};
    let c = ctx.c;
    let (kind, lkey, cols, vals): (&str, String, &str, Vec<SqlValue>) = if entity == "readChapter" {
        let ch = chapter_of_canon(i(f, "canonId")?).ok_or_else(|| Pend("not a KJV chapter".into()))?;
        ("chapter", format!("{}|{}", ch.book, ch.chapter), "book, chapter", vec![int(ch.book), int(ch.chapter)])
    } else {
        let (w, l, s_) = (s(f, "work")?, s(f, "lang")?, s(f, "sec")?);
        check_section(w, l, s_).map_err(|e| Pend(e.to_string()))?;
        ("section", format!("{w}|{l}|{s_}"), "work_slug, lang, section", vec![text(w), text(l), text(s_)])
    };
    let n = vals.len();
    let wh = cols.split(", ").enumerate().map(|(k, col)| format!("{col} = ?{}", k + 1)).collect::<Vec<_>>().join(" AND ");
    c.execute(&format!("DELETE FROM reading_log WHERE kind = '{kind}' AND source = 'sync' AND {wh}"), params_from_iter(vals.iter()))?;
    let mut rows: Vec<(String, i64, Option<String>)> = remote_readings(ctx, entity, f);
    let read_at = i(f, "readAt")?;
    let listed = all_read_times(ctx, entity, f);
    if listed.is_empty() {
        let near: bool = c.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM reading_log WHERE kind = '{kind}' AND source = 'mobile' AND {wh} AND abs(read_at - ?{}) <= 1000)", n + 1),
            params_from_iter(vals.iter().cloned().chain([int(read_at)])),
            |r| r.get(0),
        )?;
        if !near {
            rows.push((String::new(), read_at, None));
        }
    }
    let total: i64 = c.query_row("SELECT count(*) FROM reading_log", [], |r| r.get(0))?;
    if total + rows.len() as i64 > MAX_ROWS {
        return pend("reading log full");
    }
    let q = (1..=n).map(|k| format!("?{k}")).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "INSERT OR IGNORE INTO reading_log (kind, {cols}, version, source, ref, read_at) VALUES ('{kind}', {q}, ?{}, 'sync', ?{}, ?{})",
        n + 1,
        n + 2,
        n + 3
    );
    for (dev, t, ed) in rows {
        let mut v = vals.clone();
        v.extend([ed.map_or(SqlValue::Null, |e| text(&e)), text(&dev), int(t.clamp(1, 4_102_444_800_000))]);
        c.execute(&sql, params_from_iter(v.iter()))?;
    }
    Ok(lkey)
}

/// Removes the row of `lkey` (a tombstone, §7.2).
pub fn delete(c: &Connection, entity: &str, lkey: &str) -> rusqlite::Result<()> {
    let Some(s) = spec(entity) else { return Ok(()) };
    // a plan of the app is not a row of the spec's table (§7.10)
    if entity == "customPlan" && !lkey.starts_with("u-") {
        crate::user::custom_plans::app::delete(c, lkey)?;
        c.execute("DELETE FROM sync_conflict WHERE entity = ?1 AND lkey = ?2", params![entity, lkey])?;
        return Ok(());
    }
    let (w, p) = where_key(s, lkey);
    // reading progress: unmarked on some device, every reading of every device goes (§7.8)
    let w = match aggregate(entity) {
        Some(kind) => format!("kind = '{kind}' AND {w}"),
        None => w,
    };
    c.execute(&format!("DELETE FROM {} WHERE {w}", s.table), params_from_iter(p.iter()))?;
    c.execute("DELETE FROM sync_conflict WHERE entity = ?1 AND lkey = ?2", params![entity, lkey])?;
    Ok(())
}

/// Dedupe key of a canonical row (§8.2) for seeding and joining; `None` for entities without one.
pub fn dedupe_key(entity: &str, f: &Map<String, Value>) -> Option<Vec<Value>> {
    let ak = |k: &str| f.get(k).map(ids::anchor_key).unwrap_or(Value::Null);
    let g = |k: &str| f.get(k).cloned().unwrap_or(Value::Null);
    Some(match entity {
        "bookmark" => vec![ak("anchor")],
        "highlight" => {
            let mut a = g("anchor");
            if let Some(o) = a.as_object_mut() {
                o.remove("tc");
            }
            vec![a, g("style")]
        }
        "note" => vec![ak("anchor"), g("createdAt")],
        "collection" => vec![Value::from(f.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase())],
        "collectionItem" => vec![g("collection"), if f.get("ref").is_some_and(|r| !r.is_null()) { g("ref") } else { ak("anchor") }],
        "memoryVerse" => vec![g("ed"), g("from"), g("to")],
        "prayerList" | "tag" | "folder" | "bookmarkCategory" => vec![g("name")],
        "prayerItem" => vec![g("list"), g("title"), g("createdAt")],
        "document" => vec![g("title"), g("createdAt")],
        "savedSearch" => vec![g("kind"), g("query")],
        // a link and its reverse are the same link (§7.7, §8.2)
        "userXref" => {
            let (a, b) = (g("from"), g("to"));
            let k = |v: &Value| (v[0].as_i64().unwrap_or(0), v[1].as_i64().unwrap_or(0));
            if k(&b) < k(&a) { vec![b, a] } else { vec![a, b] }
        }
        _ => return None,
    })
}
