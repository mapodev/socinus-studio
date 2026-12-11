//! Prayer list commands (V030-PLAN F6, `user::prayer`). Every user-initiated mutation is one
//! undoable action (`commands::undo::undoable`, area `prayer`). Not reachable through MCP.
//!
//! Privacy: undo labels carry no titles, names or texts of the prayer list (they show in the Edit
//! menu and the History panel, e.g. while the screen is shared) – only generic labels.

use tauri::{AppHandle, State};

use crate::commands::undo::undoable;
use crate::user::prayer::{self, ItemInput, PrayerItem, PrayerList, TodayItem};
use crate::user::undo::Act;
use crate::user::{Result, UserStore};

const AREA: &str = "prayer";

#[tauri::command]
pub fn prayer_lists(store: State<'_, UserStore>) -> Result<Vec<PrayerList>> {
    store.with(|c| prayer::lists(c))
}

#[tauri::command]
pub fn prayer_list_create(app: AppHandle, store: State<'_, UserStore>, name: String) -> Result<PrayerList> {
    undoable(&app, &store, AREA, Act::new("undo.prayer.list-create"), |tx| prayer::create_list(tx, &name))
}

#[tauri::command]
pub fn prayer_list_rename(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String) -> Result<PrayerList> {
    undoable(&app, &store, AREA, Act::new("undo.prayer.list-rename"), |tx| prayer::rename_list(tx, id, &name))
}

#[tauri::command]
pub fn prayer_list_delete(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    undoable(&app, &store, AREA, Act::new("undo.prayer.list-delete"), |tx| prayer::delete_list(tx, id))
}

#[tauri::command]
pub fn prayer_lists_reorder(app: AppHandle, store: State<'_, UserStore>, ids: Vec<i64>) -> Result<()> {
    undoable(&app, &store, AREA, Act::new("undo.prayer.list-reorder"), |tx| prayer::reorder_lists(tx, &ids))
}

#[tauri::command]
pub fn prayer_items(store: State<'_, UserStore>, list_id: i64) -> Result<Vec<PrayerItem>> {
    store.with(|c| prayer::items(c, list_id))
}

#[tauri::command]
pub fn prayer_item_create(app: AppHandle, store: State<'_, UserStore>, list_id: i64, input: ItemInput) -> Result<PrayerItem> {
    undoable(&app, &store, AREA, Act::new("undo.prayer.add"), |tx| prayer::create_item(tx, list_id, &input))
}

#[tauri::command]
pub fn prayer_item_update(app: AppHandle, store: State<'_, UserStore>, id: i64, input: ItemInput, base: Option<i64>) -> Result<PrayerItem> {
    let act = Act::new("undo.prayer.edit").coalesce(format!("prayer-item:{id}"));
    undoable(&app, &store, AREA, act, |tx| prayer::update_item_from(tx, id, &input, base))
}

/// Status `open` | `answered` | `archived`; `note` is the answer note (answered only).
#[tauri::command]
pub fn prayer_item_status(app: AppHandle, store: State<'_, UserStore>, id: i64, status: String, note: Option<String>) -> Result<PrayerItem> {
    let key = match status.as_str() {
        "answered" => "undo.prayer.answer",
        "archived" => "undo.prayer.archive",
        _ => "undo.prayer.reopen",
    };
    undoable(&app, &store, AREA, Act::new(key), |tx| prayer::set_status(tx, id, &status, note.as_deref()))
}

#[tauri::command]
pub fn prayer_item_delete(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    undoable(&app, &store, AREA, Act::new("undo.prayer.delete"), |tx| prayer::delete_item(tx, id))
}

#[tauri::command]
pub fn prayer_items_reorder(app: AppHandle, store: State<'_, UserStore>, list_id: i64, ids: Vec<i64>) -> Result<()> {
    undoable(&app, &store, AREA, Act::new("undo.prayer.reorder"), |tx| prayer::reorder_items(tx, list_id, &ids))
}

/// "Pray today": open items due on `day` (calendar day since 1970-01-01, from the local date).
#[tauri::command]
pub fn prayer_today(store: State<'_, UserStore>, day: i64) -> Result<Vec<TodayItem>> {
    store.with(|c| prayer::today(c, day))
}

/// Logs an item as prayed (or not) on `day`. All marks of one day form one undo entry
/// (coalesced), so praying through a list does not flood the history.
#[tauri::command]
pub fn prayer_log(app: AppHandle, store: State<'_, UserStore>, item_id: i64, day: i64, prayed: bool) -> Result<PrayerItem> {
    let act = Act::new("undo.prayer.prayed").coalesce(format!("prayer-log:{day}"));
    undoable(&app, &store, AREA, act, |tx| prayer::log(tx, item_id, day, prayed))
}
