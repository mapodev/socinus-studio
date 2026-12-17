//! Bookmarks with categories and the list of visited places (V030-PLAN F1; model in
//! `user::bookmarks`). Every mutation is one undoable action (`commands::undo::undoable`) and
//! announces the area `bookmarks` or `history`.

use tauri::{AppHandle, State};

use crate::commands::undo::undoable;
use crate::user::bookmarks::{self, AddedBookmark, BookmarkCategory, BookmarkFilter, BookmarkSort, HistoryCursor};
use crate::user::model::{Bookmark, HistoryEntry};
use crate::user::undo::Act;
use crate::user::{Anchor, Result, UserStore};

const BOOKMARKS: &str = "bookmarks";
const HISTORY: &str = "history";

#[tauri::command]
pub fn bookmarks_list(store: State<'_, UserStore>, filter: Option<BookmarkFilter>, sort: Option<BookmarkSort>) -> Result<Vec<Bookmark>> {
    store.with(|c| bookmarks::list(c, &filter.unwrap_or_default(), sort.unwrap_or_default()))
}

/// The bookmarks of the Go › Bookmarks menu (`bookmarks::menu`): bounded, unlike a full list.
#[tauri::command]
pub fn bookmarks_menu(store: State<'_, UserStore>, per_group: usize, groups: usize) -> Result<bookmarks::MenuBookmarks> {
    store.with(|c| bookmarks::menu(c, per_group, groups))
}

/// `category_id` = into that category; `uncategorized` = explicitly without category; neither = a
/// new bookmark without category, an existing one keeps its own.
#[tauri::command]
pub fn bookmark_add_to(
    app: AppHandle,
    store: State<'_, UserStore>,
    anchor: Anchor,
    label: String,
    category_id: Option<i64>,
    uncategorized: Option<bool>,
) -> Result<AddedBookmark> {
    let category = match (category_id, uncategorized.unwrap_or(false)) {
        (Some(id), _) => Some(Some(id)),
        (None, true) => Some(None),
        (None, false) => None,
    };
    let act = Act::new("undo.bookmarks.add").anchor(&anchor);
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::add_to(tx, &anchor, &label, category))
}

#[tauri::command]
pub fn bookmark_update(app: AppHandle, store: State<'_, UserStore>, id: i64, label: String, note: String, category_id: Option<i64>) -> Result<Bookmark> {
    let anchor = store.with(|c| bookmarks::get(c, id))?.anchor;
    let act = Act::new("undo.bookmarks.edit").anchor(&anchor);
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::update(tx, id, &label, &note, category_id))
}

#[tauri::command]
pub fn bookmarks_move(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>, category_id: Option<i64>) -> Result<usize> {
    let act = Act::new("undo.bookmarks.move").arg("n", ids.len());
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::move_to(tx, &ids, category_id))
}

#[tauri::command]
pub fn bookmarks_reorder(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<()> {
    undoable(&app, &store, BOOKMARKS, Act::new("undo.bookmarks.reorder"), |tx| bookmarks::reorder(tx, &ids))
}

#[tauri::command]
pub fn bookmarks_delete(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<usize> {
    let act = Act::new("undo.bookmarks.delete").arg("n", ids.len());
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::delete(tx, &ids))
}

#[tauri::command]
pub fn bookmark_categories(store: State<'_, UserStore>) -> Result<Vec<BookmarkCategory>> {
    store.with(|c| bookmarks::categories(c))
}

#[tauri::command]
pub fn bookmark_category_create(app: AppHandle, store: State<'_, UserStore>, name: String, color: String) -> Result<BookmarkCategory> {
    let act = Act::new("undo.bookmarks.category.create").arg("name", name.trim());
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::create_category(tx, &name, &color))
}

#[tauri::command]
pub fn bookmark_category_rename(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String) -> Result<BookmarkCategory> {
    let act = Act::new("undo.bookmarks.category.rename").arg("name", name.trim());
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::rename_category(tx, id, &name))
}

#[tauri::command]
pub fn bookmark_category_recolor(app: AppHandle, store: State<'_, UserStore>, id: i64, color: String) -> Result<BookmarkCategory> {
    let name = store.with(|c| bookmarks::get_category(c, id))?.name;
    let act = Act::new("undo.bookmarks.category.recolor").arg("name", name);
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::recolor_category(tx, id, &color))
}

#[tauri::command]
pub fn bookmark_category_delete(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    let name = store.with(|c| bookmarks::get_category(c, id))?.name;
    let act = Act::new("undo.bookmarks.category.delete").arg("name", name);
    undoable(&app, &store, BOOKMARKS, act, |tx| bookmarks::delete_category(tx, id))
}

#[tauri::command]
pub fn bookmark_category_reorder(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<()> {
    undoable(&app, &store, BOOKMARKS, Act::new("undo.bookmarks.category.reorder"), |tx| bookmarks::reorder_categories(tx, &ids))
}

#[tauri::command]
pub fn history_list(store: State<'_, UserStore>, limit: Option<i64>, before: Option<HistoryCursor>) -> Result<Vec<HistoryEntry>> {
    store.with(|c| bookmarks::history(c, limit.unwrap_or(200), before))
}

#[tauri::command]
pub fn history_delete(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    undoable(&app, &store, HISTORY, Act::new("undo.history.delete"), |tx| bookmarks::delete_history(tx, id))
}
