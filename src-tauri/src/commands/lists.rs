//! Verse list extras (FEATURES B5; `user::lists`): entry notes, section headings, one order over
//! entries and headings, and smart lists. Every user-initiated change is one undoable action (area
//! `collections`, so the verse list panel redraws); label args carry only the user's own names.
//!
//! Content protection: no command takes SQL; a smart rule is a closed enum validated in
//! `user::lists::Rule::validate`, and every evaluation returns at most
//! `user::lists::MAX_SMART_ITEMS` verse references (never text). The `author` rule reads only
//! canon ids of the library's references.

use rusqlite::{params, Connection};
use tauri::{AppHandle, Manager};

use crate::commands::undo::undoable;
use crate::commands::user::blocking;
use crate::content::Db;
use crate::user::lists::{self, EntryRef, Heading, Rule, SmartItems, SmartList};
use crate::user::model::{Collection, CollectionItem};
use crate::user::undo::Act;
use crate::user::{Anchor, Result, UserStore};
use crate::AppState;

const AREA: &str = "collections";
const LIST_NAME: &str = "SELECT name FROM collection WHERE id = ?1";
const SMART_NAME: &str = "SELECT name FROM smart_list WHERE id = ?1";

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// Label arg: the user's own name, shortened.
fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(59).collect::<String>())
    }
}

fn name_of(store: &UserStore, sql: &str, id: i64) -> String {
    use rusqlite::OptionalExtension;
    short(&store.with(|c| Ok(c.query_row(sql, [id], |r| r.get::<_, String>(0)).optional()?)).ok().flatten().unwrap_or_default())
}

// ---- entry notes and headings ----------------------------------------------------------------------

#[tauri::command]
pub async fn list_item_note(app: AppHandle, id: i64, note: String) -> Result<CollectionItem> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.list.note");
        undoable(app, store, AREA, act, |tx| lists::set_item_note(tx, id, &note))
    })
    .await
}

#[tauri::command]
pub async fn list_headings(app: AppHandle, collection_id: i64) -> Result<Vec<Heading>> {
    on_store(app, move |_, store| store.with(|c| lists::headings(c, collection_id))).await
}

/// A heading at the end, or before the row at `before` (index in display order).
#[tauri::command]
pub async fn list_heading_add(app: AppHandle, collection_id: i64, title: String, before: Option<usize>) -> Result<Heading> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.list.heading-add").arg("title", short(&title)).arg("name", name_of(store, LIST_NAME, collection_id));
        undoable(app, store, AREA, act, |tx| lists::add_heading(tx, collection_id, &title, before))
    })
    .await
}

#[tauri::command]
pub async fn list_heading_rename(app: AppHandle, id: i64, title: String) -> Result<Heading> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.list.heading-edit").arg("title", short(&title));
        undoable(app, store, AREA, act, |tx| lists::rename_heading(tx, id, &title))
    })
    .await
}

#[tauri::command]
pub async fn list_heading_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let title = store.with(|c| lists::get_heading(c, id))?.title;
        undoable(app, store, AREA, Act::new("undo.list.heading-delete").arg("title", short(&title)), |tx| lists::delete_heading(tx, id))
    })
    .await
}

/// Entries and headings in display order.
#[tauri::command]
pub async fn list_entries(app: AppHandle, collection_id: i64) -> Result<Vec<EntryRef>> {
    on_store(app, move |_, store| store.with(|c| lists::entries(c, collection_id))).await
}

/// New order of entries and headings (drag and drop, keyboard moves): complete, each once.
#[tauri::command]
pub async fn list_entries_reorder(app: AppHandle, collection_id: i64, order: Vec<EntryRef>) -> Result<()> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.list.reorder-items").arg("name", name_of(store, LIST_NAME, collection_id));
        undoable(app, store, AREA, act, |tx| lists::reorder_entries(tx, collection_id, &order))
    })
    .await
}

// ---- smart lists ----------------------------------------------------------------------------------

#[tauri::command]
pub async fn smart_lists(app: AppHandle) -> Result<Vec<SmartList>> {
    on_store(app, move |_, store| store.with(|c| lists::smart_lists(c))).await
}

#[tauri::command]
pub async fn smart_list_create(app: AppHandle, name: String, rule: Rule) -> Result<SmartList> {
    on_store(app, move |app, store| {
        undoable(app, store, AREA, Act::new("undo.smart.create").arg("name", short(&name)), |tx| lists::create_smart(tx, &name, &rule))
    })
    .await
}

#[tauri::command]
pub async fn smart_list_update(app: AppHandle, id: i64, name: String, rule: Rule) -> Result<SmartList> {
    on_store(app, move |app, store| {
        undoable(app, store, AREA, Act::new("undo.smart.edit").arg("name", short(&name)), |tx| lists::update_smart(tx, id, &name, &rule))
    })
    .await
}

#[tauri::command]
pub async fn smart_list_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.smart.delete").arg("name", name_of(store, SMART_NAME, id));
        undoable(app, store, AREA, act, |tx| lists::delete_smart(tx, id))
    })
    .await
}

/// Freezes a smart list into a normal verse list with the passages the UI shows (one undo step).
#[tauri::command]
pub async fn smart_list_freeze(app: AppHandle, id: i64, anchors: Vec<Anchor>) -> Result<Collection> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.smart.freeze").arg("name", name_of(store, SMART_NAME, id));
        undoable(app, store, AREA, act, |tx| lists::freeze_smart(tx, id, &anchors))
    })
    .await
}

/// Passages of a rule over the user's data (`highlight`, `tag`) or the library (`author`). A
/// `search` rule runs in the UI (its parser and grammar builder live there) and is refused here.
#[tauri::command]
pub async fn smart_rule_items(app: AppHandle, rule: Rule) -> Result<SmartItems> {
    rule.validate()?;
    if let Rule::Author { author } = &rule {
        let content = app.state::<AppState>().store()?;
        let author = author.trim().to_string();
        return blocking(move || {
            let (ranges, more) = content.with(Db::Library, |c| Ok(author_ranges(c, &author)?))?;
            Ok(lists::verse_anchors(ranges, more))
        })
        .await;
    }
    on_store(app, move |_, store| store.with(|c| lists::evaluate_user(c, &rule)))
        .await?
        .ok_or_else(|| crate::user::UserError::Invalid("rule runs in the search".into()))
}

/// Verses cited (reliably) by the works of `author`, as canon ranges of single verses, at most
/// `MAX_SMART_ITEMS`; true when more exist.
pub(crate) fn author_ranges(c: &Connection, author: &str) -> rusqlite::Result<(Vec<(i64, i64)>, bool)> {
    let limit = lists::MAX_SMART_ITEMS as i64 + 1;
    let mut stmt = c.prepare_cached(
        "SELECT DISTINCT rv.canon_id FROM ref_verse rv
           JOIN ref r ON r.id = rv.ref_id JOIN work w ON w.id = r.work_id
          WHERE w.author = ?1 AND rv.source = 'work' AND r.confidence >= ?2
          ORDER BY rv.canon_id LIMIT ?3",
    )?;
    let ids = stmt
        .query_map(params![author, crate::commands::library::REF_MIN_CONFIDENCE, limit], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = ids.len() as i64 >= limit;
    Ok((ids.into_iter().take(lists::MAX_SMART_ITEMS).map(|id| (id, id)).collect(), more))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE work (id INTEGER PRIMARY KEY, author TEXT);
             CREATE TABLE ref (id INTEGER PRIMARY KEY, work_id INTEGER, confidence REAL);
             CREATE TABLE ref_verse (ref_id INTEGER, canon_id INTEGER, lang TEXT, source TEXT);
             INSERT INTO work VALUES (1, 'Faustus Socinus'), (2, 'Someone Else');
             INSERT INTO ref VALUES (10, 1, 1.0), (11, 1, 0.5), (12, 2, 1.0);
             INSERT INTO ref_verse VALUES (10, 43003016, 'la', 'work'), (10, 43003016, 'pl', 'work'), (10, 43003017, 'la', 'work'),
               (11, 45008028, 'la', 'work'), (12, 1001001, 'la', 'work');",
        )
        .unwrap();
        c
    }

    #[test]
    fn author_rule_reads_reliable_references_of_that_author_once() {
        let c = library();
        let (ranges, more) = author_ranges(&c, "Faustus Socinus").unwrap();
        assert_eq!(ranges, vec![(43_003_016, 43_003_016), (43_003_017, 43_003_017)]);
        assert!(!more);
        assert!(author_ranges(&c, "Nobody").unwrap().0.is_empty());
    }

    #[test]
    fn author_rule_is_bounded() {
        let c = library();
        for i in 0..(lists::MAX_SMART_ITEMS as i64 + 20) {
            c.execute("INSERT INTO ref_verse VALUES (10, ?1, 'la', 'work')", [2_001_001 + i]).unwrap();
        }
        let (ranges, more) = author_ranges(&c, "Faustus Socinus").unwrap();
        assert_eq!(ranges.len(), lists::MAX_SMART_ITEMS);
        assert!(more);
    }
}
