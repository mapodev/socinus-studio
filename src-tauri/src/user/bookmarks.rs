//! Bookmarks with categories and the list of visited places (V030-PLAN F1, MyBible bookmarks).
//!
//! A bookmark (`model::Bookmark`) may belong to one category (`bookmark_category`), carries a
//! label, a note and a manual position. Deleting a category keeps its bookmarks (trigger: they
//! lose the category). Visited places are the `history` table (`model::add_history` records them;
//! here they are listed page by page and deleted).
//!
//! All writes are plain functions on a connection; the commands (`commands::bookmarks`) run them
//! as undoable actions.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::model::{self, Bookmark, HistoryEntry, COLORS, HISTORY_KEEP};
use super::{now_ms, Anchor, Result, UserError, ANCHOR_COLUMNS};

/// Schema step of this module (appended to `schema::MIGRATIONS` after the undo journal; V10).
/// Existing bookmarks keep their data; their manual order starts as the order of creation.
/// `history` is rebuilt with `AUTOINCREMENT`: ids are kept, and the sequence starts above every id
/// still in the table or in the undo journal (V6 `undo_change`; a removal journaled before the
/// update must not meet a new visit under its id). The journal's TEMP triggers are installed after
/// the migrations on every open (`undo::install`), so they cover the rebuilt table.
pub const MIGRATION: &[&str] = &[
    super::schema::HISTORY_AUTOINCREMENT,
    "INSERT INTO history_new (id, anchor_type, version, canon_from, canon_to, word_from, word_to, work_slug, lang,
       block_id, char_start, char_end, visited_at)
     SELECT id, anchor_type, version, canon_from, canon_to, word_from, word_to, work_slug, lang,
       block_id, char_start, char_end, visited_at FROM history",
    "DROP TABLE history",
    "ALTER TABLE history_new RENAME TO history",
    "DELETE FROM sqlite_sequence WHERE name = 'history'",
    "INSERT INTO sqlite_sequence (name, seq) SELECT 'history', max(
       coalesce((SELECT max(id) FROM history), 0),
       coalesce((SELECT max(rid) FROM undo_change WHERE tbl = 'history'), 0))",
    "CREATE INDEX history_visited_idx ON history (visited_at, id)",
    "CREATE TABLE bookmark_category (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
       color      TEXT NOT NULL CHECK (color IN ('yellow', 'green', 'teal', 'blue', 'violet')),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL)",
    "ALTER TABLE bookmark ADD COLUMN category_id INTEGER",
    "ALTER TABLE bookmark ADD COLUMN position INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE bookmark ADD COLUMN note TEXT NOT NULL DEFAULT ''",
    "CREATE INDEX bookmark_category_idx ON bookmark (category_id)",
    "CREATE TRIGGER bookmark_category_delete AFTER DELETE ON bookmark_category
     BEGIN UPDATE bookmark SET category_id = NULL WHERE category_id = OLD.id; END",
    "UPDATE bookmark SET position = (SELECT count(*) FROM bookmark b
       WHERE b.created_at < bookmark.created_at OR (b.created_at = bookmark.created_at AND b.id <= bookmark.id))",
];

/// Most bookmarks one list call returns and one reorder accepts.
pub const MAX_LIST: usize = 5_000;
/// Most bookmarks one delete or move accepts.
pub const MAX_BATCH: usize = 1_000;
/// Most categories.
pub const MAX_CATEGORIES: i64 = 200;
/// Longest category name (characters).
pub const MAX_CATEGORY_NAME: usize = 60;
/// Longest bookmark label and note (characters).
const MAX_LABEL: usize = 200;
const MAX_NOTE: usize = 10_000;
/// Longest search text.
const MAX_QUERY: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkCategory {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// Bookmarks in the category (computed; ignored on import).
    #[serde(default)]
    pub count: i64,
}

/// Which bookmarks a list shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BookmarkFilter {
    /// Only this category.
    pub category: Option<i64>,
    /// Only bookmarks without a category (ignored when `category` is set).
    pub uncategorized: bool,
    /// Text in label or note (case-insensitive).
    pub query: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BookmarkSort {
    /// Bible order, then works by slug, block and position.
    Canon,
    /// Newest first.
    #[default]
    Date,
    /// The user's own order (drag and drop).
    Manual,
}

fn check_len(what: &str, s: &str, max: usize) -> Result<()> {
    if s.chars().count() > max {
        return Err(UserError::Invalid(format!("{what} too long")));
    }
    Ok(())
}

fn check_color(color: &str) -> Result<()> {
    if COLORS.contains(&color) {
        Ok(())
    } else {
        Err(UserError::Invalid(format!("unknown color {color}")))
    }
}

fn check_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(UserError::Invalid("empty name".into()));
    }
    check_len("name", name, MAX_CATEGORY_NAME)?;
    Ok(name.to_string())
}

fn check_ids(ids: &[i64], max: usize) -> Result<()> {
    let mut seen = HashSet::new();
    if ids.len() > max {
        return Err(UserError::Invalid(format!("at most {max} entries per call")));
    }
    if !ids.iter().all(|i| seen.insert(*i)) {
        return Err(UserError::Invalid("duplicate ids".into()));
    }
    Ok(())
}

fn ensure_category(c: &Connection, id: i64) -> Result<()> {
    let found: Option<i64> = c.query_row("SELECT id FROM bookmark_category WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    found.map(|_| ()).ok_or(UserError::NotFound)
}

fn ensure_bookmarks(c: &Connection, ids: &[i64]) -> Result<()> {
    for id in ids {
        let found: Option<i64> = c.query_row("SELECT id FROM bookmark WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        if found.is_none() {
            return Err(UserError::NotFound);
        }
    }
    Ok(())
}

// ---- bookmarks ------------------------------------------------------------------------------

/// Bookmarks matching `filter`, in `sort` order, at most [`MAX_LIST`].
pub fn list(c: &Connection, filter: &BookmarkFilter, sort: BookmarkSort) -> Result<Vec<Bookmark>> {
    let mut sql = format!("SELECT {} FROM bookmark WHERE 1 = 1", model::bookmark_columns());
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(cat) = filter.category {
        sql.push_str(" AND category_id = ?");
        values.push(cat.into());
    } else if filter.uncategorized {
        sql.push_str(" AND category_id IS NULL");
    }
    if let Some(q) = filter.query.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        check_len("query", q, MAX_QUERY)?;
        sql.push_str(" AND (instr(lower(label), lower(?)) > 0 OR instr(lower(note), lower(?)) > 0)");
        values.push(q.to_string().into());
        values.push(q.to_string().into());
    }
    sql.push_str(match sort {
        BookmarkSort::Canon => {
            " ORDER BY anchor_type, canon_from, canon_to, work_slug, lang, block_id, char_start, id"
        }
        BookmarkSort::Date => " ORDER BY created_at DESC, id DESC",
        BookmarkSort::Manual => " ORDER BY position, id",
    });
    sql.push_str(&format!(" LIMIT {MAX_LIST}"));
    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), model::bookmark_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Most bookmarks per group and most category groups [`menu`] returns.
pub const MAX_MENU_PER_GROUP: usize = 100;

/// The bookmarks the Go › Bookmarks menu shows: the newest `per_group` of each of the first
/// `groups` categories that hold bookmarks (category order), and the newest `per_group` without
/// a category. Bounded however many bookmarks there are; `more` says whether anything was left out.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuBookmarks {
    pub bookmarks: Vec<Bookmark>,
    pub more: bool,
}

pub fn menu(c: &Connection, per_group: usize, groups: usize) -> Result<MenuBookmarks> {
    let per_group = per_group.clamp(1, MAX_MENU_PER_GROUP) as i64;
    let groups = groups.clamp(1, MAX_CATEGORIES as usize) as i64;
    let cols = model::bookmark_columns();
    // `grp` = the category, or NULL for bookmarks without a (known) category.
    let sql = format!(
        "WITH g AS (SELECT {cols}, CASE WHEN category_id IN (SELECT id FROM bookmark_category) THEN category_id END AS grp FROM bookmark),
              r AS (SELECT {cols}, grp, row_number() OVER (PARTITION BY grp ORDER BY created_at DESC, id DESC) AS rn FROM g),
              shown AS (SELECT c.id FROM bookmark_category c WHERE EXISTS (SELECT 1 FROM bookmark b WHERE b.category_id = c.id)
                        ORDER BY c.position, c.id LIMIT ?2)
         SELECT {cols} FROM r WHERE rn <= ?1 AND (grp IS NULL OR grp IN (SELECT id FROM shown))
         ORDER BY created_at DESC, id DESC"
    );
    let mut stmt = c.prepare(&sql)?;
    let bookmarks = stmt.query_map(params![per_group, groups], model::bookmark_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    let filled: i64 = c.query_row("SELECT count(*) FROM bookmark_category c WHERE EXISTS (SELECT 1 FROM bookmark b WHERE b.category_id = c.id)", [], |r| r.get(0))?;
    let loose: i64 = c.query_row(
        "SELECT count(*) FROM bookmark WHERE category_id IS NULL OR category_id NOT IN (SELECT id FROM bookmark_category)",
        [],
        |r| r.get(0),
    )?;
    Ok(MenuBookmarks { bookmarks, more: filled > groups || loose > per_group })
}

pub fn get(c: &Connection, id: i64) -> Result<Bookmark> {
    c.query_row(&format!("SELECT {} FROM bookmark WHERE id = ?1", model::bookmark_columns()), [id], model::bookmark_row)
        .optional()?
        .ok_or(UserError::NotFound)
}

/// What [`add_to`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AddOutcome {
    /// A new bookmark.
    Added,
    /// The anchor already had a bookmark; it changed its category.
    Moved,
    /// The anchor already had a bookmark; its category stays.
    Kept,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedBookmark {
    pub bookmark: Bookmark,
    pub outcome: AddOutcome,
}

/// Adds a bookmark. `category`: `Some(Some(id))` = into that category, `Some(None)` = explicitly
/// without category, `None` = no choice (a new bookmark gets none, an existing one keeps its own).
/// A bookmark with the same anchor is reused (it gets the label if it had none).
pub fn add_to(c: &Connection, anchor: &Anchor, label: &str, category: Option<Option<i64>>) -> Result<AddedBookmark> {
    check_len("label", label, MAX_LABEL)?;
    if let Some(Some(cat)) = category {
        ensure_category(c, cat)?;
    }
    let count = |c: &Connection| c.query_row("SELECT count(*) FROM bookmark", [], |r| r.get::<_, i64>(0));
    let before = count(c)?;
    let b = model::add_bookmark(c, anchor, label)?;
    let added = count(c)? > before;
    let label = if b.label.is_empty() { label } else { b.label.as_str() };
    let target = category.unwrap_or(b.category_id);
    if target != b.category_id || label != b.label {
        c.execute("UPDATE bookmark SET category_id = ?2, label = ?3 WHERE id = ?1", params![b.id, target, label])?;
    }
    let outcome = match () {
        _ if added => AddOutcome::Added,
        _ if target != b.category_id => AddOutcome::Moved,
        _ => AddOutcome::Kept,
    };
    Ok(AddedBookmark { bookmark: get(c, b.id)?, outcome })
}

/// Changes label, note and category of a bookmark.
pub fn update(c: &Connection, id: i64, label: &str, note: &str, category: Option<i64>) -> Result<Bookmark> {
    check_len("label", label, MAX_LABEL)?;
    check_len("note", note, MAX_NOTE)?;
    if let Some(cat) = category {
        ensure_category(c, cat)?;
    }
    let n = c.execute("UPDATE bookmark SET label = ?2, note = ?3, category_id = ?4 WHERE id = ?1", params![id, label, note, category])?;
    if n == 0 {
        return Err(UserError::NotFound);
    }
    get(c, id)
}

/// Moves bookmarks into a category (`None` = no category).
pub fn move_to(c: &Connection, ids: &[i64], category: Option<i64>) -> Result<usize> {
    check_ids(ids, MAX_BATCH)?;
    if let Some(cat) = category {
        ensure_category(c, cat)?;
    }
    ensure_bookmarks(c, ids)?;
    for id in ids {
        c.execute("UPDATE bookmark SET category_id = ?2 WHERE id = ?1", params![id, category])?;
    }
    Ok(ids.len())
}

/// Puts the given bookmarks into the given order. The ids may be a subset (a filtered list): they
/// take over the positions they occupied together, the other bookmarks keep theirs.
pub fn reorder(c: &Connection, ids: &[i64]) -> Result<()> {
    check_ids(ids, MAX_LIST)?;
    ensure_bookmarks(c, ids)?;
    // The whole manual order; the listed ids fill the slots they held, in their new order.
    let mut order: Vec<(i64, i64)> = {
        let mut stmt = c.prepare("SELECT id, position FROM bookmark ORDER BY position, id")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let current: HashMap<i64, i64> = order.iter().copied().collect();
    let mine: HashSet<i64> = ids.iter().copied().collect();
    let mut next = ids.iter();
    for slot in order.iter_mut().filter(|(id, _)| mine.contains(id)) {
        slot.0 = *next.next().ok_or_else(|| UserError::Invalid("invalid order".into()))?;
    }
    // Positions 1..n; only rows whose position changes are written (small undo journal).
    for (i, (id, _)) in order.iter().enumerate() {
        let pos = i as i64 + 1;
        if current.get(id) != Some(&pos) {
            c.execute("UPDATE bookmark SET position = ?2 WHERE id = ?1", params![id, pos])?;
        }
    }
    Ok(())
}

/// Deletes bookmarks; returns how many.
pub fn delete(c: &Connection, ids: &[i64]) -> Result<usize> {
    check_ids(ids, MAX_BATCH)?;
    ensure_bookmarks(c, ids)?;
    for id in ids {
        c.execute("DELETE FROM bookmark WHERE id = ?1", [id])?;
    }
    Ok(ids.len())
}

// ---- categories -----------------------------------------------------------------------------

fn category_row(r: &Row<'_>) -> rusqlite::Result<BookmarkCategory> {
    Ok(BookmarkCategory {
        id: r.get(0)?,
        name: r.get(1)?,
        color: r.get(2)?,
        position: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
        count: r.get(6)?,
    })
}

const CATEGORY_SELECT: &str = "SELECT c.id, c.name, c.color, c.position, c.created_at, c.updated_at,
       (SELECT count(*) FROM bookmark b WHERE b.category_id = c.id) FROM bookmark_category c";

/// All categories in their order, with bookmark counts.
pub fn categories(c: &Connection) -> Result<Vec<BookmarkCategory>> {
    let mut stmt = c.prepare(&format!("{CATEGORY_SELECT} ORDER BY c.position, c.id"))?;
    let rows = stmt.query_map([], category_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_category(c: &Connection, id: i64) -> Result<BookmarkCategory> {
    c.query_row(&format!("{CATEGORY_SELECT} WHERE c.id = ?1"), [id], category_row).optional()?.ok_or(UserError::NotFound)
}

/// Creates a category at the end of the list.
pub fn create_category(c: &Connection, name: &str, color: &str) -> Result<BookmarkCategory> {
    let name = check_name(name)?;
    check_color(color)?;
    let n: i64 = c.query_row("SELECT count(*) FROM bookmark_category", [], |r| r.get(0))?;
    if n >= MAX_CATEGORIES {
        return Err(UserError::Invalid(format!("at most {MAX_CATEGORIES} categories")));
    }
    let now = now_ms();
    c.execute(
        "INSERT INTO bookmark_category (name, color, position, created_at, updated_at)
         VALUES (?1, ?2, (SELECT coalesce(max(position), 0) + 1 FROM bookmark_category), ?3, ?3)",
        params![name, color, now],
    )?;
    get_category(c, c.last_insert_rowid())
}

pub fn rename_category(c: &Connection, id: i64, name: &str) -> Result<BookmarkCategory> {
    let name = check_name(name)?;
    if c.execute("UPDATE bookmark_category SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, name, now_ms()])? == 0 {
        return Err(UserError::NotFound);
    }
    get_category(c, id)
}

pub fn recolor_category(c: &Connection, id: i64, color: &str) -> Result<BookmarkCategory> {
    check_color(color)?;
    if c.execute("UPDATE bookmark_category SET color = ?2, updated_at = ?3 WHERE id = ?1", params![id, color, now_ms()])? == 0 {
        return Err(UserError::NotFound);
    }
    get_category(c, id)
}

/// Deletes a category; its bookmarks stay, without category (trigger).
pub fn delete_category(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM bookmark_category WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

/// New order of all categories (a permutation of their ids).
pub fn reorder_categories(c: &Connection, ids: &[i64]) -> Result<()> {
    check_ids(ids, MAX_CATEGORIES as usize)?;
    let total: i64 = c.query_row("SELECT count(*) FROM bookmark_category", [], |r| r.get(0))?;
    if ids.len() as i64 != total {
        return Err(UserError::Invalid("incomplete order".into()));
    }
    for (pos, id) in ids.iter().enumerate() {
        if c.execute("UPDATE bookmark_category SET position = ?2 WHERE id = ?1", params![id, pos as i64 + 1])? == 0 {
            return Err(UserError::NotFound);
        }
    }
    Ok(())
}

// ---- visited places -------------------------------------------------------------------------

/// Where the next page of visits starts: the last entry of the previous page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCursor {
    pub visited_at: i64,
    pub id: i64,
}

/// Visits newest first, after `before` in that order (all if `None`), at most `limit` (≤ 500).
/// The cursor includes the id, so visits with the same time are neither skipped nor repeated.
pub fn history(c: &Connection, limit: i64, before: Option<HistoryCursor>) -> Result<Vec<HistoryEntry>> {
    let before = before.unwrap_or(HistoryCursor { visited_at: i64::MAX, id: i64::MAX });
    let mut stmt = c.prepare(&format!(
        "SELECT id, visited_at, {ANCHOR_COLUMNS} FROM history WHERE visited_at < ?2 OR (visited_at = ?2 AND id < ?3)
         ORDER BY visited_at DESC, id DESC LIMIT ?1"
    ))?;
    let rows = stmt
        .query_map(params![limit.clamp(1, HISTORY_KEEP), before.visited_at, before.id], |r| {
            Ok(HistoryEntry { id: r.get(0)?, visited_at: r.get(1)?, anchor: Anchor::from_row(r, 2)? })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn delete_history(c: &Connection, id: i64) -> Result<()> {
    if c.execute("DELETE FROM history WHERE id = ?1", [id])? == 0 {
        return Err(UserError::NotFound);
    }
    Ok(())
}

// ---- backups --------------------------------------------------------------------------------

/// Result of [`merge_categories`].
#[derive(Debug, Default)]
pub struct MergedCategories {
    /// Backup id → id here; a missing id means its bookmarks come without category.
    pub map: HashMap<i64, i64>,
    pub created: usize,
    /// Categories not taken over: empty name, or the limit of [`MAX_CATEGORIES`] reached.
    pub skipped: usize,
}

/// Merges backup categories by name (case-insensitive). Never fails on the backup's content:
/// names are trimmed and cut to [`MAX_CATEGORY_NAME`], unknown colors become the first one, empty
/// names and categories beyond the limit are skipped (and counted).
pub fn merge_categories(c: &Connection, cats: &[BookmarkCategory]) -> Result<MergedCategories> {
    let mut sorted: Vec<&BookmarkCategory> = cats.iter().collect();
    sorted.sort_by_key(|k| (k.position, k.id));
    let mut by_name: HashMap<String, i64> = HashMap::new();
    for e in categories(c)? {
        by_name.entry(e.name.to_lowercase()).or_insert(e.id);
    }
    let mut total: i64 = c.query_row("SELECT count(*) FROM bookmark_category", [], |r| r.get(0))?;
    let mut out = MergedCategories::default();
    for cat in sorted {
        let name: String = cat.name.trim().chars().take(MAX_CATEGORY_NAME).collect();
        let name = name.trim();
        if name.is_empty() {
            out.skipped += 1;
            continue;
        }
        let id = match by_name.get(&name.to_lowercase()) {
            Some(id) => *id,
            None if total >= MAX_CATEGORIES => {
                out.skipped += 1;
                continue;
            }
            None => {
                let color = if COLORS.contains(&cat.color.as_str()) { cat.color.as_str() } else { COLORS[0] };
                let id = create_category(c, name, color)?.id;
                by_name.insert(name.to_lowercase(), id);
                total += 1;
                out.created += 1;
                id
            }
        };
        out.map.insert(cat.id, id);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::{open_memory, schema, undo};

    fn verse(id: i64) -> Anchor {
        Anchor::Bible { version: None, canon_from: id, canon_to: id, word_from: None, word_to: None }
    }

    fn ids(list: &[Bookmark]) -> Vec<i64> {
        list.iter().map(|b| b.id).collect()
    }

    fn manual(c: &Connection) -> Vec<i64> {
        ids(&list(c, &BookmarkFilter::default(), BookmarkSort::Manual).unwrap())
    }

    /// Runs `f` as one undoable action, then checks undo → `snap` equals the state before, redo →
    /// the state after.
    fn roundtrip<S: PartialEq + std::fmt::Debug>(c: &mut Connection, snap: impl Fn(&Connection) -> S, f: impl FnOnce(&Connection) -> Result<()>) {
        let before = snap(c);
        undo::action(c, undo::Act::new("undo.bookmarks.test"), |tx| f(tx)).unwrap();
        let after = snap(c);
        assert_ne!(before, after, "the action changed nothing");
        assert!(undo::undo_step(c, None).unwrap().is_some(), "action was recorded");
        assert_eq!(snap(c), before, "undo restores");
        assert!(undo::redo_step(c, None).unwrap().is_some());
        assert_eq!(snap(c), after, "redo repeats");
    }

    fn everything(c: &Connection) -> (Vec<Bookmark>, Vec<BookmarkCategory>) {
        (list(c, &BookmarkFilter::default(), BookmarkSort::Manual).unwrap(), categories(c).unwrap())
    }

    #[test]
    fn categories_filter_sort_and_move() {
        let c = open_memory().unwrap();
        let promises = create_category(&c, " Verheißungen ", "yellow").unwrap();
        let sermon = create_category(&c, "Predigt", "blue").unwrap();
        assert_eq!(promises.name, "Verheißungen");
        let a = add_to(&c, &verse(43_003_016), "", Some(Some(promises.id))).unwrap().bookmark;
        let b = add_to(&c, &verse(1_001_001), "Anfang", Some(Some(sermon.id))).unwrap().bookmark;
        let d = add_to(&c, &verse(45_008_028), "", None).unwrap().bookmark;
        assert_eq!(a.category_id, Some(promises.id));
        // The same anchor again moves it and keeps its label.
        let b2 = add_to(&c, &verse(1_001_001), "anders", Some(Some(promises.id))).unwrap();
        assert_eq!(b2.outcome, AddOutcome::Moved);
        let b2 = b2.bookmark;
        assert_eq!((b2.id, b2.label.as_str(), b2.category_id), (b.id, "Anfang", Some(promises.id)));
        // Without a choice an existing bookmark keeps its category; "no category" chosen moves it out.
        let kept = add_to(&c, &verse(1_001_001), "", None).unwrap();
        assert_eq!((kept.outcome, kept.bookmark.category_id), (AddOutcome::Kept, Some(promises.id)));
        let out = add_to(&c, &verse(43_003_016), "", Some(None)).unwrap();
        assert_eq!((out.outcome, out.bookmark.category_id), (AddOutcome::Moved, None));
        assert_eq!(add_to(&c, &verse(43_003_016), "", Some(Some(promises.id))).unwrap().outcome, AddOutcome::Moved);
        assert_eq!(add_to(&c, &verse(2_001_001), "", None).unwrap().outcome, AddOutcome::Added);
        delete(&c, &[manual(&c).last().copied().unwrap()]).unwrap();

        let canon = list(&c, &BookmarkFilter::default(), BookmarkSort::Canon).unwrap();
        assert_eq!(ids(&canon), vec![b.id, a.id, d.id]);
        assert_eq!(manual(&c), vec![a.id, b.id, d.id]);
        let only = |f: BookmarkFilter| ids(&list(&c, &f, BookmarkSort::Manual).unwrap());
        assert_eq!(only(BookmarkFilter { category: Some(promises.id), ..Default::default() }), vec![a.id, b.id]);
        assert_eq!(only(BookmarkFilter { uncategorized: true, ..Default::default() }), vec![d.id]);
        assert_eq!(only(BookmarkFilter { query: Some("anf".into()), ..Default::default() }), vec![b.id]);

        let counts: Vec<i64> = categories(&c).unwrap().iter().map(|k| k.count).collect();
        assert_eq!(counts, vec![2, 0]);
        assert_eq!(move_to(&c, &[a.id], Some(sermon.id)).unwrap(), 1);
        assert_eq!(get(&c, a.id).unwrap().category_id, Some(sermon.id));
        let u = update(&c, d.id, "Röm", "Predigt am Sonntag", Some(sermon.id)).unwrap();
        assert_eq!((u.label.as_str(), u.note.as_str()), ("Röm", "Predigt am Sonntag"));
        assert_eq!(only(BookmarkFilter { query: Some("SONNTAG".into()), ..Default::default() }), vec![d.id]);

        assert_eq!(rename_category(&c, sermon.id, "Predigten").unwrap().name, "Predigten");
        assert_eq!(recolor_category(&c, sermon.id, "violet").unwrap().color, "violet");
        reorder_categories(&c, &[sermon.id, promises.id]).unwrap();
        assert_eq!(categories(&c).unwrap()[0].id, sermon.id);
    }

    /// The menu gets a bounded slice: the newest few per filled category (first groups only) and
    /// without category, whatever the total.
    #[test]
    fn menu_is_bounded_per_group_and_in_groups() {
        let c = open_memory().unwrap();
        let cats: Vec<i64> = (0..4).map(|i| create_category(&c, &format!("K{i}"), "blue").unwrap().id).collect();
        let empty = create_category(&c, "leer", "green").unwrap().id;
        reorder_categories(&c, &[cats[0], empty, cats[1], cats[2], cats[3]]).unwrap();
        let mut verse_no = 1_001_000;
        let mut add = |cat: Option<i64>| {
            verse_no += 1;
            add_to(&c, &verse(verse_no), "", Some(cat)).unwrap().bookmark
        };
        let mut by_cat: HashMap<Option<i64>, Vec<i64>> = HashMap::new();
        for round in 0..5 {
            for k in &cats {
                by_cat.entry(Some(*k)).or_default().push(add(Some(*k)).id);
            }
            if round < 4 {
                by_cat.entry(None).or_default().push(add(None).id);
            }
        }
        // Newest first: the ids of each group were added in rising order.
        let newest = |k: Option<i64>, n: usize| -> HashSet<i64> { by_cat[&k].iter().rev().take(n).copied().collect() };

        let m = menu(&c, 3, 2).unwrap();
        let got: HashSet<i64> = m.bookmarks.iter().map(|b| b.id).collect();
        let want: HashSet<i64> = newest(Some(cats[0]), 3).into_iter().chain(newest(Some(cats[1]), 3)).chain(newest(None, 3)).collect();
        assert_eq!(got, want, "first two filled categories (the empty one skipped) and the loose ones, three each");
        assert!(m.bookmarks.windows(2).all(|w| (w[0].created_at, w[0].id) >= (w[1].created_at, w[1].id)), "newest first");
        assert!(m.more);

        let all = menu(&c, 10, 10).unwrap();
        assert_eq!(all.bookmarks.len(), 4 * 5 + 4);
        assert!(!all.more, "nothing left out");
        // Loose bookmarks over the limit alone also count as more.
        assert!(menu(&c, 3, 10).unwrap().more);
    }

    #[test]
    fn category_delete_nulls_the_links() {
        let c = open_memory().unwrap();
        let k = create_category(&c, "Predigt", "green").unwrap();
        let a = add_to(&c, &verse(43_003_016), "", Some(Some(k.id))).unwrap().bookmark;
        delete_category(&c, k.id).unwrap();
        assert_eq!(get(&c, a.id).unwrap().category_id, None);
        assert!(delete_category(&c, k.id).is_err());
    }

    #[test]
    fn reorder_full_and_subset() {
        let c = open_memory().unwrap();
        let k = create_category(&c, "K", "teal").unwrap();
        let b: Vec<i64> = (1..=5).map(|i| add_to(&c, &verse(1_001_000 + i), "", Some(if i % 2 == 1 { Some(k.id) } else { None })).unwrap().bookmark.id).collect();
        reorder(&c, &[b[4], b[3], b[2], b[1], b[0]]).unwrap();
        assert_eq!(manual(&c), vec![b[4], b[3], b[2], b[1], b[0]]);
        // Reorder only the category's bookmarks (1, 3, 5): the others keep their places.
        reorder(&c, &[b[0], b[4], b[2]]).unwrap();
        assert_eq!(manual(&c), vec![b[0], b[3], b[4], b[1], b[2]]);
        // Equal positions (as after a migration of equal times) still give a strict order.
        c.execute("UPDATE bookmark SET position = 0", []).unwrap();
        reorder(&c, &[b[2], b[0]]).unwrap();
        let order = manual(&c);
        let at = |id| order.iter().position(|x| *x == id).unwrap();
        assert!(at(b[2]) < at(b[0]));
        assert_eq!(order.len(), 5);
    }

    #[test]
    fn bounds_are_enforced() {
        let c = open_memory().unwrap();
        assert!(create_category(&c, "   ", "yellow").is_err());
        assert!(create_category(&c, &"x".repeat(61), "yellow").is_err());
        assert!(create_category(&c, &"ß".repeat(60), "yellow").is_ok());
        assert!(create_category(&c, "Rot", "red").is_err());
        assert!(add_to(&c, &verse(1_001_001), "", Some(Some(999))).is_err());
        let a = add_to(&c, &verse(1_001_001), "", None).unwrap().bookmark;
        assert!(update(&c, a.id, "", &"n".repeat(MAX_NOTE + 1), None).is_err());
        assert!(delete(&c, &[a.id; 2]).is_err(), "duplicates");
        assert!(delete(&c, &(0..MAX_BATCH as i64 + 1).collect::<Vec<_>>()).is_err());
        assert!(reorder(&c, &(0..MAX_LIST as i64 + 1).collect::<Vec<_>>()).is_err());
        assert!(delete(&c, &[a.id, 424242]).is_err());
        assert_eq!(manual(&c), vec![a.id], "nothing deleted on error");
        assert!(reorder_categories(&c, &[]).is_err());
        assert!(list(&c, &BookmarkFilter { query: Some("q".repeat(201)), ..Default::default() }, BookmarkSort::Date).is_err());
        for i in 0..MAX_CATEGORIES - 1 {
            create_category(&c, &format!("k{i}"), "blue").unwrap();
        }
        assert!(create_category(&c, "too many", "blue").is_err());
    }

    #[test]
    fn history_pages_and_delete() {
        let c = open_memory().unwrap();
        for i in 0..5 {
            c.execute(
                &format!("INSERT INTO history ({ANCHOR_COLUMNS}, visited_at) VALUES ('bible', NULL, ?1, ?1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?2)"),
                params![1_001_001 + i, 1000 + i / 2],
            )
            .unwrap();
        }
        // Pairs of visits share a time: the cursor (time, id) neither skips nor repeats one.
        let page = |before: Option<&HistoryEntry>| {
            history(&c, 2, before.map(|h| HistoryCursor { visited_at: h.visited_at, id: h.id })).unwrap()
        };
        let first = page(None);
        let second = page(first.last());
        let third = page(second.last());
        let all: Vec<i64> = [&first, &second, &third].iter().flat_map(|p| p.iter().map(|h| h.id)).collect();
        assert_eq!(all, vec![5, 4, 3, 2, 1]);
        assert!(page(third.last()).is_empty());
        assert_eq!(history(&c, 10_000, None).unwrap().len(), 5);
        delete_history(&c, first[0].id).unwrap();
        assert!(delete_history(&c, first[0].id).is_err());
        assert_eq!(history(&c, 10, None).unwrap().len(), 4);
    }

    #[test]
    fn undo_roundtrips() {
        let mut c = open_memory().unwrap();
        let k = create_category(&c, "Verheißungen", "yellow").unwrap();
        let p = create_category(&c, "Predigt", "blue").unwrap();
        let a = add_to(&c, &verse(43_003_016), "", Some(Some(k.id))).unwrap().bookmark;
        let b = add_to(&c, &verse(1_001_001), "", Some(Some(k.id))).unwrap().bookmark;
        roundtrip(&mut c, everything, |tx| add_to(tx, &verse(45_008_028), "", Some(Some(p.id))).map(drop));
        roundtrip(&mut c, everything, |tx| update(tx, a.id, "Joh", "Notiz", None).map(drop));
        roundtrip(&mut c, everything, |tx| move_to(tx, &[a.id, b.id], Some(p.id)).map(drop));
        roundtrip(&mut c, everything, |tx| reorder(tx, &[b.id, a.id]));
        roundtrip(&mut c, everything, |tx| delete(tx, &[a.id]).map(drop));
        roundtrip(&mut c, everything, |tx| create_category(tx, "Trost", "green").map(drop));
        roundtrip(&mut c, everything, |tx| rename_category(tx, k.id, "Zusagen").map(drop));
        roundtrip(&mut c, everything, |tx| recolor_category(tx, k.id, "teal").map(drop));
        roundtrip(&mut c, everything, |tx| reorder_categories(tx, &categories(tx)?.iter().rev().map(|x| x.id).collect::<Vec<_>>()));
        // Undo of a category delete restores the category and all its links.
        roundtrip(&mut c, everything, |tx| delete_category(tx, k.id));
        model::add_history(&c, &verse(1_001_001)).unwrap();
        model::add_history(&c, &verse(2_001_001)).unwrap();
        let hist = |c: &Connection| history(c, 100, None).unwrap();
        let first = hist(&c)[0].id;
        roundtrip(&mut c, hist, |tx| delete_history(tx, first));
        roundtrip(&mut c, hist, model::clear_history);

        // Ids are never reused: undoing a removal does not meet a newer visit under the same id.
        model::add_history(&c, &verse(3_001_001)).unwrap();
        let gone = model::add_history(&c, &verse(4_001_001)).unwrap().id;
        undo::action(&mut c, undo::Act::new("undo.history.delete"), |tx| delete_history(tx, gone)).unwrap();
        let fresh = model::add_history(&c, &verse(5_001_001)).unwrap();
        assert!(fresh.id > gone, "id {gone} reused");
        assert!(undo::undo_step(&mut c, None).unwrap().is_some(), "undo of the removal");
        assert!(hist(&c).iter().any(|h| h.id == gone), "removed visit is back");
        assert!(hist(&c).iter().any(|h| h.id == fresh.id), "newer visit stays");
    }

    #[test]
    fn migration_keeps_existing_bookmarks() {
        // By content: a `const` has no fixed address, so pointer identity depends on codegen.
        let step = schema::MIGRATIONS.iter().position(|s| *s == MIGRATION).expect("registered in MIGRATIONS");
        let mut c = Connection::open_in_memory().unwrap();
        let tx = c.transaction().unwrap();
        for ddl in schema::MIGRATIONS[..step].iter().flat_map(|s| s.iter()) {
            tx.execute_batch(ddl).unwrap();
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [step as i64]).unwrap();
        for (canon, at) in [(43_003_016, 300), (1_001_001, 100), (45_008_028, 200)] {
            tx.execute(
                &format!("INSERT INTO bookmark ({ANCHOR_COLUMNS}, label, created_at) VALUES ('bible', NULL, ?1, ?1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'x', ?2)"),
                params![canon, at],
            )
            .unwrap();
        }
        for id in [3, 7] {
            tx.execute(
                &format!("INSERT INTO history (id, {ANCHOR_COLUMNS}, visited_at) VALUES (?1, 'bible', NULL, ?2, ?2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?1)"),
                params![id, 1_001_000 + id],
            )
            .unwrap();
        }
        for id in [5, 9] {
            tx.execute(
                &format!("INSERT INTO history (id, {ANCHOR_COLUMNS}, visited_at) VALUES (?1, 'bible', NULL, ?2, ?2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?1)"),
                params![id, 1_001_000 + id],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        // The old program journals two removals before the update: visit 9 (the highest id) and 5.
        undo::install(&c).unwrap();
        undo::action(&mut c, undo::Act::new("undo.history.delete"), |tx| delete_history(tx, 9)).unwrap();
        undo::action(&mut c, undo::Act::new("undo.history.delete"), |tx| delete_history(tx, 5)).unwrap();
        // Update: migrate, then the journal is installed again (as `open_db` does).
        crate::user::migrate(&mut c).unwrap();
        undo::install(&c).unwrap();
        let ids = |c: &Connection| history(c, 10, None).unwrap().iter().map(|h| h.id).collect::<Vec<_>>();
        assert_eq!(ids(&c), vec![7, 3], "visits keep their ids");
        // The journal still covers the rebuilt table: a removal after the update undoes ...
        undo::action(&mut c, undo::Act::new("undo.history.delete"), |tx| delete_history(tx, 7)).unwrap();
        assert_eq!(ids(&c), vec![3]);
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(ids(&c), vec![7, 3], "removed visit is back");
        // ... and so does the removal journaled before the update.
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(ids(&c), vec![7, 5, 3]);
        // The id of visit 9 (only in the journal now) is not given out again: its undo still works.
        let fresh = model::add_history(&c, &verse(2_001_001)).unwrap().id;
        assert_eq!(fresh, 10);
        assert!(undo::undo_step(&mut c, None).unwrap().is_some());
        assert_eq!(ids(&c), vec![fresh, 9, 7, 5, 3]);
        let all = list(&c, &BookmarkFilter::default(), BookmarkSort::Manual).unwrap();
        assert_eq!(all.iter().map(|b| b.created_at).collect::<Vec<_>>(), vec![100, 200, 300], "manual order = creation order");
        assert!(all.iter().all(|b| b.category_id.is_none() && b.note.is_empty() && b.label == "x"));
        assert_eq!(all.iter().map(|b| b.position).collect::<Vec<_>>(), vec![1, 2, 3]);
        // A new bookmark goes last.
        let n = model::add_bookmark(&c, &verse(2_001_001), "").unwrap();
        assert_eq!(n.position, 4);
    }
}
