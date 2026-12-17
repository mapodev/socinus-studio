//! Preaching log and session log commands (FEATURES N20, A4; `user::preaching`). Every
//! user-initiated change is one undoable action (area `preaching`); label args carry only the
//! user's own titles. Reads are bounded (`MAX_LIST`, `MAX_EARLIER`).
//!
//! The Live Studio window may call `preaching_save`, `preaching_update`, `preaching_verse_list` and
//! `preaching_earlier` (`commands::WINDOW_COMMANDS`): it saves the session after Stop, lets the
//! user name it, turns it into a verse list and warns when a loaded passage was used before.

use tauri::{AppHandle, Manager};

use crate::commands::undo::undoable;
use crate::commands::user::blocking;
use crate::user::model::Collection;
use crate::user::preaching::{self, EarlierUse, Entry, EntryEdit, EntryInput, Page};
use crate::user::undo::Act;
use crate::user::{Result, UserStore};

const AREA: &str = "preaching";

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// Label arg: the user's own title, shortened.
fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(59).collect::<String>())
    }
}

/// Entries, newest first; with `ranges` only those using an overlapping passage.
#[tauri::command]
pub async fn preaching_list(app: AppHandle, ranges: Vec<[i64; 2]>, limit: u32, offset: u32) -> Result<Page> {
    on_store(app, move |_, store| store.with(|c| preaching::list(c, &ranges, limit, offset))).await
}

#[tauri::command]
pub async fn preaching_get(app: AppHandle, id: i64) -> Result<Entry> {
    on_store(app, move |_, store| store.with(|c| preaching::get(c, id))).await
}

/// Saves a session or a manual entry (one undo step).
#[tauri::command]
pub async fn preaching_save(app: AppHandle, input: EntryInput) -> Result<Entry> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.preaching.save").arg("title", short(&input.title));
        undoable(app, store, AREA, act, |tx| preaching::create(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn preaching_update(app: AppHandle, id: i64, edit: EntryEdit) -> Result<Entry> {
    on_store(app, move |app, store| {
        let old = store.with(|c| preaching::get(c, id))?.title;
        let act = Act::new("undo.preaching.edit").arg("title", short(&old));
        undoable(app, store, AREA, act, |tx| preaching::update(tx, id, &edit))
    })
    .await
}

#[tauri::command]
pub async fn preaching_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let title = store.with(|c| preaching::get(c, id))?.title;
        undoable(app, store, AREA, Act::new("undo.preaching.delete").arg("title", short(&title)), |tx| preaching::delete(tx, id))
    })
    .await
}

/// A new verse list with the passages of an entry (one undo step, like any new verse list).
#[tauri::command]
pub async fn preaching_verse_list(app: AppHandle, id: i64, name: String) -> Result<Collection> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.list.create").arg("name", short(&name));
        undoable(app, store, "collections", act, |tx| preaching::verse_list(tx, id, &name))
    })
    .await
}

/// Earlier entries that used a passage overlapping `ranges` (duplicate warning).
#[tauri::command]
pub async fn preaching_earlier(app: AppHandle, ranges: Vec<[i64; 2]>, exclude: Option<i64>, limit: u32) -> Result<Vec<EarlierUse>> {
    on_store(app, move |_, store| store.with(|c| preaching::earlier(c, &ranges, exclude, limit))).await
}
