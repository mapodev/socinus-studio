//! Saved search commands (V030-PLAN F10, `user::searches`). Every user-initiated mutation is one
//! undoable action (`commands::undo::undoable`, area `searches`); label args carry only the
//! user's own names.

use tauri::{AppHandle, State};

use crate::commands::undo::undoable;
use crate::user::searches::{self, Saved, SavedSearch, SavedSearchInput};
use crate::user::undo::Act;
use crate::user::{Result, UserStore};

const AREA: &str = "searches";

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
pub async fn saved_searches(store: State<'_, UserStore>) -> Result<Vec<SavedSearch>> {
    store.with(|c| searches::list(c))
}

#[tauri::command]
pub async fn saved_search_create(app: AppHandle, store: State<'_, UserStore>, input: SavedSearchInput) -> Result<Saved> {
    let act = Act::new("undo.search.save").arg("name", short(&input.name));
    undoable(&app, &store, AREA, act, |tx| searches::create(tx, &input))
}

#[tauri::command]
pub async fn saved_search_rename(app: AppHandle, store: State<'_, UserStore>, id: i64, name: String) -> Result<SavedSearch> {
    let old = store.with(|c| searches::get(c, id))?.name;
    let act = Act::new("undo.search.rename").arg("name", short(&old)).arg("to", short(&name));
    undoable(&app, &store, AREA, act, |tx| searches::rename(tx, id, &name))
}

#[tauri::command]
pub async fn saved_search_delete(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    let name = store.with(|c| searches::get(c, id))?.name;
    undoable(&app, &store, AREA, Act::new("undo.search.delete").arg("name", short(&name)), |tx| searches::delete(tx, id))
}
