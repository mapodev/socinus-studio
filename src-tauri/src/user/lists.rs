//! Verse list extras (FEATURES B5): a note per entry, section headings that group the entries, one
//! order over entries and headings, and smart lists (a saved rule that is evaluated when the list
//! is opened and can be frozen into a normal verse list).
//!
//! Storage: `collection_item.note` (multi-line plain text), `collection_heading` (headings share the
//! position space of the entries of their list; at an equal position a heading comes first) and
//! `smart_list` (name + rule as JSON). Only the user's own text and references are stored, never
//! text of a work or edition.
//!
//! Sync: notes, headings and smart lists are **local** (not in `docs/sync/catalogue.json`; the
//! mobile app's `collectionItem` has only `label`). The capture triggers watch only the catalogued
//! columns, so a note edit is not synced and a projected remote change keeps the note. Positions of
//! entries do sync; another device that renumbers them may move a heading among the entries.
//! Everything travels in backups (`backup::BackupData::{collection_headings, smart_lists}`).
//!
//! Every user-initiated change is one undoable action (`commands::lists`); the undo journal covers
//! the new tables and the column through its triggers on every user table.

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::model::{self, COLORS};
use super::{now_ms, Anchor, Result, UserError};

/// Schema step (appended to `schema::MIGRATIONS`; its number is its position).
pub const MIGRATION: &[&str] = &[
    "ALTER TABLE collection_item ADD COLUMN note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 4000)",
    "CREATE TABLE collection_heading (
       id            INTEGER PRIMARY KEY,
       collection_id INTEGER NOT NULL,
       title         TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       position      INTEGER NOT NULL,
       created_at    INTEGER NOT NULL)",
    "CREATE INDEX collection_heading_idx ON collection_heading (collection_id, position)",
    "CREATE TRIGGER collection_delete_headings AFTER DELETE ON collection
     BEGIN DELETE FROM collection_heading WHERE collection_id = OLD.id; END",
    "CREATE TABLE smart_list (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
       rule_json  TEXT NOT NULL CHECK (length(rule_json) <= 8192),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
];

/// Longest entry note (characters; the column check counts characters as well).
pub const MAX_NOTE: usize = 4000;
/// Longest heading or smart list name (characters).
pub const MAX_TITLE: usize = 200;
/// Most headings per verse list.
pub const MAX_HEADINGS: i64 = 200;
/// Most smart lists kept.
pub const MAX_SMART_LISTS: i64 = 100;
/// Most passages a smart list yields (and a frozen list receives); a larger result is cut and
/// marked `truncated`.
pub const MAX_SMART_ITEMS: usize = 500;
/// Largest serialized rule (bytes).
pub const MAX_RULE_BYTES: usize = 8192;
/// Longest tag or author name in a rule (characters).
pub const MAX_RULE_TEXT: usize = 200;
/// Longest search query in a rule (characters, as `searches::MAX_QUERY`).
pub const MAX_RULE_QUERY: usize = 2000;
/// Largest search filters object in a rule (bytes, as `searches::MAX_FILTERS_BYTES`).
pub const MAX_RULE_FILTERS: usize = 4096;
/// Search tabs a smart list can run (the ones whose hits are verses).
pub const SEARCH_KINDS: &[&str] = &["bible", "strong", "grammar"];

/// SQL for the next free position of a list (entries and headings); binds the list id twice.
pub const NEXT_POSITION: &str = "(SELECT max(coalesce((SELECT max(position) FROM collection_item WHERE collection_id = ?), -1),
         coalesce((SELECT max(position) FROM collection_heading WHERE collection_id = ?), -1)) + 1)";

fn check_len(what: &str, s: &str, max: usize) -> Result<()> {
    if s.chars().count() > max {
        return Err(UserError::Invalid(format!("{what} too long")));
    }
    Ok(())
}

fn check_title(what: &str, s: &str) -> Result<String> {
    let t = s.trim();
    if t.is_empty() {
        return Err(UserError::Invalid(format!("{what} missing")));
    }
    check_len(what, t, MAX_TITLE)?;
    Ok(t.to_string())
}

fn ensure_changed(n: usize) -> Result<()> {
    if n == 0 {
        Err(UserError::NotFound)
    } else {
        Ok(())
    }
}

// ---- entry notes --------------------------------------------------------------------------------

pub fn set_item_note(c: &Connection, id: i64, note: &str) -> Result<model::CollectionItem> {
    check_len("note", note, MAX_NOTE)?;
    ensure_changed(c.execute("UPDATE collection_item SET note = ?2 WHERE id = ?1", params![id, note])?)?;
    model::get_item(c, id)
}

// ---- headings -----------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Heading {
    pub id: i64,
    pub collection_id: i64,
    pub title: String,
    pub position: i64,
    pub created_at: i64,
}

fn heading_row(r: &Row<'_>) -> rusqlite::Result<Heading> {
    Ok(Heading { id: r.get(0)?, collection_id: r.get(1)?, title: r.get(2)?, position: r.get(3)?, created_at: r.get(4)? })
}

const HEADING_SELECT: &str = "SELECT id, collection_id, title, position, created_at FROM collection_heading";

pub fn headings(c: &Connection, collection_id: i64) -> Result<Vec<Heading>> {
    let mut stmt = c.prepare(&format!("{HEADING_SELECT} WHERE collection_id = ?1 ORDER BY position, id"))?;
    let rows = stmt.query_map([collection_id], heading_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn all_headings(c: &Connection) -> Result<Vec<Heading>> {
    let mut stmt = c.prepare(&format!("{HEADING_SELECT} ORDER BY collection_id, position, id"))?;
    let rows = stmt.query_map([], heading_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_heading(c: &Connection, id: i64) -> Result<Heading> {
    c.query_row(&format!("{HEADING_SELECT} WHERE id = ?1"), [id], heading_row).optional()?.ok_or(UserError::NotFound)
}

/// A heading at the end of the list, or before the entry/heading at `before` (an index into
/// [`entries`]); the rows from there on move one place down.
pub fn add_heading(c: &Connection, collection_id: i64, title: &str, before: Option<usize>) -> Result<Heading> {
    let title = check_title("heading", title)?;
    model::get_collection(c, collection_id)?;
    let n: i64 = c.query_row("SELECT count(*) FROM collection_heading WHERE collection_id = ?1", [collection_id], |r| r.get(0))?;
    if n >= MAX_HEADINGS {
        return Err(UserError::Invalid(format!("at most {MAX_HEADINGS} headings")));
    }
    let now = now_ms();
    let order = entries(c, collection_id)?;
    match before.filter(|&b| b < order.len()) {
        None => {
            c.execute(
                &format!("INSERT INTO collection_heading (collection_id, title, position, created_at) VALUES (?, ?, {NEXT_POSITION}, ?)"),
                params![collection_id, title, collection_id, collection_id, now],
            )?;
        }
        Some(at) => {
            c.execute(
                "INSERT INTO collection_heading (collection_id, title, position, created_at) VALUES (?1, ?2, 0, ?3)",
                params![collection_id, title, now],
            )?;
            let id = c.last_insert_rowid();
            let mut order = order;
            order.insert(at, EntryRef::Heading { id });
            write_order(c, collection_id, &order)?;
            touch(c, collection_id, now)?;
            return get_heading(c, id);
        }
    }
    touch(c, collection_id, now)?;
    get_heading(c, c.last_insert_rowid())
}

pub fn rename_heading(c: &Connection, id: i64, title: &str) -> Result<Heading> {
    let title = check_title("heading", title)?;
    ensure_changed(c.execute("UPDATE collection_heading SET title = ?2 WHERE id = ?1", params![id, title])?)?;
    get_heading(c, id)
}

pub fn delete_heading(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM collection_heading WHERE id = ?1", [id])?)
}

fn touch(c: &Connection, collection_id: i64, now: i64) -> Result<()> {
    c.execute("UPDATE collection SET updated_at = ?2 WHERE id = ?1", params![collection_id, now])?;
    Ok(())
}

// ---- one order over entries and headings ---------------------------------------------------------

/// A row of a verse list in display order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EntryRef {
    Item { id: i64 },
    Heading { id: i64 },
}

/// Entries and headings of a list in display order: by position; at an equal position (entries
/// renumbered by another device) headings first, then by id.
pub fn entries(c: &Connection, collection_id: i64) -> Result<Vec<EntryRef>> {
    let mut stmt = c.prepare(
        "SELECT 1, id, position FROM collection_item WHERE collection_id = ?1
         UNION ALL SELECT 0, id, position FROM collection_heading WHERE collection_id = ?1
         ORDER BY 3, 1, 2",
    )?;
    let rows = stmt
        .query_map([collection_id], |r| {
            let id: i64 = r.get(1)?;
            Ok(if r.get::<_, i64>(0)? == 0 { EntryRef::Heading { id } } else { EntryRef::Item { id } })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn write_order(c: &Connection, collection_id: i64, order: &[EntryRef]) -> Result<()> {
    for (pos, e) in order.iter().enumerate() {
        let n = match e {
            EntryRef::Item { id } => c.execute(
                "UPDATE collection_item SET position = ?3 WHERE id = ?1 AND collection_id = ?2 AND position IS NOT ?3",
                params![id, collection_id, pos as i64],
            )?,
            EntryRef::Heading { id } => c.execute(
                "UPDATE collection_heading SET position = ?3 WHERE id = ?1 AND collection_id = ?2 AND position IS NOT ?3",
                params![id, collection_id, pos as i64],
            )?,
        };
        // unchanged rows are not written (no journal or sync noise); a foreign id must still fail
        if n == 0 {
            let table = if matches!(e, EntryRef::Item { .. }) { "collection_item" } else { "collection_heading" };
            let id = match e {
                EntryRef::Item { id } | EntryRef::Heading { id } => *id,
            };
            let ok: bool = c.query_row(&format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1 AND collection_id = ?2)"), params![id, collection_id], |r| r.get(0))?;
            if !ok {
                return Err(UserError::NotFound);
            }
        }
    }
    Ok(())
}

/// New order of a list's entries and headings: `order` complete, each exactly once.
pub fn reorder_entries(c: &Connection, collection_id: i64, order: &[EntryRef]) -> Result<()> {
    let current = entries(c, collection_id)?;
    let mut seen = std::collections::HashSet::new();
    if order.len() != current.len() || !order.iter().all(|e| seen.insert(*e)) || !order.iter().all(|e| current.contains(e)) {
        return Err(UserError::Invalid("incomplete order".into()));
    }
    write_order(c, collection_id, order)
}

/// New order of the entries alone (`model::reorder_items`): the headings keep their places.
pub fn reorder_items_keep_headings(c: &Connection, collection_id: i64, ids: &[i64]) -> Result<()> {
    let current = entries(c, collection_id)?;
    let mut next = ids.iter();
    let order: Vec<EntryRef> = current
        .iter()
        .map(|e| match e {
            EntryRef::Heading { .. } => *e,
            EntryRef::Item { .. } => EntryRef::Item { id: next.next().copied().unwrap_or(-1) },
        })
        .collect();
    write_order(c, collection_id, &order)
}

// ---- smart lists --------------------------------------------------------------------------------

/// A saved search run by a smart list (as `searches::SavedSearch` without name and id).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleSearch {
    /// `bible` | `strong` | `grammar` (`SEARCH_KINDS`).
    pub kind: String,
    pub query: String,
    #[serde(default)]
    pub filters: Map<String, Value>,
}

/// What a smart list collects. Evaluated on every open; `search` runs in the UI (its query parser
/// and grammar builder live there), the others here (`evaluate_user`, `commands::lists`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Rule {
    /// Verses the user highlighted in one of these colours.
    Highlight { colors: Vec<String> },
    /// Verses of notes with this tag.
    Tag { tag: String },
    /// Verses cited by works of this author (library references).
    Author { author: String },
    /// Hits of a Bible, Strong or grammar search.
    Search { search: RuleSearch },
}

impl Rule {
    pub fn validate(&self) -> Result<()> {
        match self {
            Rule::Highlight { colors } => {
                if colors.is_empty() || colors.len() > COLORS.len() || colors.iter().any(|c| !COLORS.contains(&c.as_str())) {
                    return Err(UserError::Invalid("invalid highlight colours".into()));
                }
            }
            Rule::Tag { tag } => {
                if tag.trim().is_empty() {
                    return Err(UserError::Invalid("tag missing".into()));
                }
                check_len("tag", tag, MAX_RULE_TEXT)?;
            }
            Rule::Author { author } => {
                if author.trim().is_empty() {
                    return Err(UserError::Invalid("author missing".into()));
                }
                check_len("author", author, MAX_RULE_TEXT)?;
            }
            Rule::Search { search } => {
                if !SEARCH_KINDS.contains(&search.kind.as_str()) {
                    return Err(UserError::Invalid("search kind not usable".into()));
                }
                if search.query.trim().is_empty() && search.kind != "grammar" {
                    return Err(UserError::Invalid("query missing".into()));
                }
                check_len("query", &search.query, MAX_RULE_QUERY)?;
                let bytes = serde_json::to_string(&search.filters).map_err(|e| UserError::Invalid(e.to_string()))?.len();
                if bytes > MAX_RULE_FILTERS {
                    return Err(UserError::Invalid("filters too large".into()));
                }
            }
        }
        let bytes = serde_json::to_string(self).map_err(|e| UserError::Invalid(e.to_string()))?.len();
        if bytes > MAX_RULE_BYTES {
            return Err(UserError::Invalid("rule too large".into()));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartList {
    pub id: i64,
    pub name: String,
    pub rule: Rule,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// The passages of a smart list, in canon order, at most [`MAX_SMART_ITEMS`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartItems {
    pub anchors: Vec<Anchor>,
    /// More passages matched than were returned.
    pub truncated: bool,
}

fn smart_row(r: &Row<'_>) -> rusqlite::Result<(i64, String, String, i64, i64, i64)> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
}

const SMART_SELECT: &str = "SELECT id, name, rule_json, position, created_at, updated_at FROM smart_list";

fn to_smart((id, name, rule, position, created_at, updated_at): (i64, String, String, i64, i64, i64)) -> Option<SmartList> {
    // a rule this version cannot read (a newer backup) is left out instead of failing the list
    serde_json::from_str(&rule).ok().map(|rule| SmartList { id, name, rule, position, created_at, updated_at })
}

pub fn smart_lists(c: &Connection) -> Result<Vec<SmartList>> {
    let mut stmt = c.prepare(&format!("{SMART_SELECT} ORDER BY position, id"))?;
    let rows = stmt.query_map([], smart_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().filter_map(to_smart).collect())
}

pub fn get_smart(c: &Connection, id: i64) -> Result<SmartList> {
    c.query_row(&format!("{SMART_SELECT} WHERE id = ?1"), [id], smart_row).optional()?.and_then(to_smart).ok_or(UserError::NotFound)
}

fn rule_json(rule: &Rule) -> Result<String> {
    rule.validate()?;
    serde_json::to_string(rule).map_err(|e| UserError::Invalid(e.to_string()))
}

pub fn create_smart(c: &Connection, name: &str, rule: &Rule) -> Result<SmartList> {
    let name = check_title("name", name)?;
    let json = rule_json(rule)?;
    let n: i64 = c.query_row("SELECT count(*) FROM smart_list", [], |r| r.get(0))?;
    if n >= MAX_SMART_LISTS {
        return Err(UserError::Invalid(format!("at most {MAX_SMART_LISTS} smart lists")));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO smart_list (name, rule_json, position, created_at, updated_at)
         VALUES (?1, ?2, (SELECT coalesce(max(position), -1) + 1 FROM smart_list), ?3, ?3)",
        params![name, json, now],
    )?;
    get_smart(c, c.last_insert_rowid())
}

pub fn update_smart(c: &Connection, id: i64, name: &str, rule: &Rule) -> Result<SmartList> {
    let name = check_title("name", name)?;
    let json = rule_json(rule)?;
    ensure_changed(c.execute("UPDATE smart_list SET name = ?2, rule_json = ?3, updated_at = ?4 WHERE id = ?1", params![id, name, json, now_ms()])?)?;
    get_smart(c, id)
}

pub fn delete_smart(c: &Connection, id: i64) -> Result<()> {
    ensure_changed(c.execute("DELETE FROM smart_list WHERE id = ?1", [id])?)
}

/// Freezes a smart list: a normal verse list of the same name with `anchors` (the passages the UI
/// shows, at most [`MAX_SMART_ITEMS`]) replaces it. Call inside one undo action.
pub fn freeze_smart(c: &Connection, id: i64, anchors: &[Anchor]) -> Result<model::Collection> {
    let smart = get_smart(c, id)?;
    if anchors.len() > MAX_SMART_ITEMS {
        return Err(UserError::Invalid(format!("at most {MAX_SMART_ITEMS} passages")));
    }
    for a in anchors {
        a.validate()?;
    }
    let list = model::create_collection_with_items(c, &smart.name, "", anchors)?;
    delete_smart(c, id)?;
    Ok(list)
}

/// Verse anchors (no edition, no word range) of canon ranges, deduplicated, in canon order, cut at
/// [`MAX_SMART_ITEMS`].
pub fn verse_anchors(mut ranges: Vec<(i64, i64)>, more: bool) -> SmartItems {
    ranges.sort_unstable();
    ranges.dedup();
    let truncated = more || ranges.len() > MAX_SMART_ITEMS;
    ranges.truncate(MAX_SMART_ITEMS);
    SmartItems {
        anchors: ranges.into_iter().map(|(f, t)| Anchor::Bible { version: None, canon_from: f, canon_to: t, word_from: None, word_to: None }).collect(),
        truncated,
    }
}

/// Evaluates a rule over the user's own data (`highlight`, `tag`); `None` for rules that need the
/// library or the search (evaluated elsewhere).
pub fn evaluate_user(c: &Connection, rule: &Rule) -> Result<Option<SmartItems>> {
    rule.validate()?;
    let limit = MAX_SMART_ITEMS as i64 * 4 + 1;
    let ranges: Vec<(i64, i64)> = match rule {
        Rule::Highlight { colors } => {
            let marks = colors.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
            let mut stmt = c.prepare(&format!(
                "SELECT DISTINCT canon_from, canon_to FROM highlight WHERE anchor_type = 'bible' AND color IN ({marks})
                 ORDER BY canon_from, canon_to LIMIT {limit}"
            ))?;
            let rows = stmt.query_map(params_from_iter(colors.iter()), |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        }
        Rule::Tag { tag } => {
            let mut stmt = c.prepare(&format!(
                "SELECT DISTINCT n.canon_from, n.canon_to FROM note n
                   JOIN tag_link l ON l.owner = 'note' AND l.owner_id = n.id
                   JOIN tag t ON t.id = l.tag_id
                  WHERE n.anchor_type = 'bible' AND t.name = ?1 COLLATE NOCASE
                  ORDER BY n.canon_from, n.canon_to LIMIT {limit}"
            ))?;
            let rows = stmt.query_map([tag.trim()], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        }
        Rule::Author { .. } | Rule::Search { .. } => return Ok(None),
    };
    let more = ranges.len() as i64 >= limit;
    Ok(Some(verse_anchors(ranges, more)))
}

// ---- backup -------------------------------------------------------------------------------------

/// Headings of a backup's list, with the list's backup id (`BackupData::collection_headings`).
pub fn export_headings(c: &Connection) -> Result<Vec<Value>> {
    Ok(all_headings(c)?.into_iter().filter_map(|h| serde_json::to_value(h).ok()).collect())
}

pub fn export_smart(c: &Connection) -> Result<Vec<Value>> {
    Ok(smart_lists(c)?.into_iter().filter_map(|s| serde_json::to_value(s).ok()).collect())
}

/// Adds a backup's smart list unless one with the same name and rule exists; false when skipped.
pub fn merge_smart(c: &Connection, s: &SmartList) -> Result<bool> {
    let json = rule_json(&s.rule)?;
    let same: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM smart_list WHERE name = ?1 AND rule_json = ?2)", params![s.name.trim(), json], |r| r.get(0))?;
    if same {
        return Ok(false);
    }
    create_smart(c, &s.name, &s.rule)?;
    Ok(true)
}

/// A row of a backup's list in its backup order ([`restore_order`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestoreRow<'a> {
    /// The local id of a restored entry.
    Item(i64),
    Heading(&'a str),
}

/// Rebuilds a restored list's order: the backup's entries and headings in their backup order,
/// after the rows the list already had (a heading with a title the list has already is skipped).
/// Returns the number of headings added.
pub fn restore_order(c: &Connection, target: i64, rows: &[RestoreRow<'_>]) -> Result<usize> {
    let mut order = entries(c, target)?;
    let placed: std::collections::HashSet<i64> = rows.iter().filter_map(|r| if let RestoreRow::Item(id) = r { Some(*id) } else { None }).collect();
    order.retain(|e| !matches!(e, EntryRef::Item { id } if placed.contains(id)));
    let existing: Vec<String> = headings(c, target)?.into_iter().map(|h| h.title).collect();
    let mut added = 0;
    for row in rows {
        match row {
            RestoreRow::Item(id) => order.push(EntryRef::Item { id: *id }),
            RestoreRow::Heading(title) => {
                if existing.iter().any(|t| t == title.trim()) {
                    continue;
                }
                let h = add_heading(c, target, title, None)?;
                order.push(EntryRef::Heading { id: h.id });
                added += 1;
            }
        }
    }
    write_order(c, target, &order)?;
    Ok(added)
}

#[cfg(test)]
mod tests;
