//! Saved search commands (V030-PLAN F10, `user::searches`). Every user-initiated mutation is one
//! undoable action (`commands::undo::undoable`, area `searches`); label args carry only the
//! user's own names.

use tauri::{AppHandle, Manager};

use crate::commands::undo::undoable;
use crate::commands::user::blocking;
use crate::user::searches::{self, Saved, SavedSearch, SavedSearchInput};
use crate::user::undo::Act;
use crate::user::{Result, UserStore};

const AREA: &str = "searches";

/// Runs `f` with the user store on the blocking pool: the store waits for its mutex (a sync cycle
/// may hold it for a while), which must never stall a tokio worker other async commands share.
async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

/// Label arg: the user's own name of the search, shortened.
fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 60 {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(59).collect::<String>())
    }
}

#[tauri::command]
pub async fn saved_searches(app: AppHandle) -> Result<Vec<SavedSearch>> {
    on_store(app, |_, store| store.with(|c| searches::list(c))).await
}

#[tauri::command]
pub async fn saved_search_create(app: AppHandle, input: SavedSearchInput) -> Result<Saved> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.search.save").arg("name", short(&input.name));
        undoable(app, store, AREA, act, |tx| searches::create(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn saved_search_rename(app: AppHandle, id: i64, name: String) -> Result<SavedSearch> {
    on_store(app, move |app, store| {
        let old = store.with(|c| searches::get(c, id))?.name;
        let act = Act::new("undo.search.rename").arg("name", short(&old)).arg("to", short(&name));
        undoable(app, store, AREA, act, |tx| searches::rename(tx, id, &name))
    })
    .await
}

#[tauri::command]
pub async fn saved_search_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let name = store.with(|c| searches::get(c, id))?.name;
        undoable(app, store, AREA, Act::new("undo.search.delete").arg("name", short(&name)), |tx| searches::delete(tx, id))
    })
    .await
}

// --- Named search ranges (0.4.0, V040-ACCORDANCE #4) ---------------------------------------

use crate::user::ranges::{self, SearchRange, SearchRangeInput};

#[tauri::command]
pub async fn search_ranges(app: AppHandle) -> Result<Vec<SearchRange>> {
    on_store(app, |_, store| store.with(|c| ranges::list(c))).await
}

#[tauri::command]
pub async fn search_range_create(app: AppHandle, input: SearchRangeInput) -> Result<SearchRange> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.range.save").arg("name", short(&input.name));
        undoable(app, store, AREA, act, |tx| ranges::create(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn search_range_update(app: AppHandle, id: i64, input: SearchRangeInput) -> Result<SearchRange> {
    on_store(app, move |app, store| {
        let old = store.with(|c| ranges::get(c, id))?.name;
        let act = Act::new("undo.range.edit").arg("name", short(&old));
        undoable(app, store, AREA, act, |tx| ranges::update(tx, id, &input))
    })
    .await
}

#[tauri::command]
pub async fn search_range_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let name = store.with(|c| ranges::get(c, id))?.name;
        undoable(app, store, AREA, Act::new("undo.range.delete").arg("name", short(&name)), |tx| ranges::delete(tx, id))
    })
    .await
}
