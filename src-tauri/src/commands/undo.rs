//! Undo/redo commands (V030-PLAN §4.1) and [`undoable`], the helper every user-initiated mutating
//! command wraps its write in. `session` is the calling window's session id (`useSession`).
//! Events: [`UNDO_CHANGED_EVENT`] to all windows after the timeline changed, and
//! `user-data-changed {area}` after data changed.

use rusqlite::{Connection, Transaction};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, State};

use crate::commands::user::CHANGED_EVENT;
use crate::user::undo::{self, Act, EntryState, Step, UiEntry, UndoEntry, UndoState};
use crate::user::{Result, UserStore};

/// Event name after every change of the timeline (no payload); menus and toolbars refresh.
pub const UNDO_CHANGED_EVENT: &str = "undo-changed";

fn data_changed(app: &AppHandle, area: &str) {
    if let Err(e) = app.emit(CHANGED_EVENT, serde_json::json!({ "area": area })) {
        log::warn!("user-data-changed not sent: {e}");
    }
}

fn undo_changed(app: &AppHandle) {
    if let Err(e) = app.emit(UNDO_CHANGED_EVENT, ()) {
        log::warn!("undo-changed not sent: {e}");
    }
}

/// Runs `f` as one undoable action (`undo::action`) and announces the change of `area`.
pub fn undoable<T>(
    app: &AppHandle,
    store: &UserStore,
    area: &'static str,
    act: Act,
    f: impl FnOnce(&Transaction<'_>) -> Result<T>,
) -> Result<T> {
    let v = store.with(|c| undo::action(c, act, f))?;
    data_changed(app, area);
    undo_changed(app);
    Ok(v)
}

/// As [`undoable`], for model functions that open their own transaction (`undo::action_mut`).
pub fn undoable_mut<T>(
    app: &AppHandle,
    store: &UserStore,
    area: &'static str,
    act: Act,
    f: impl FnOnce(&mut Connection) -> Result<T>,
) -> Result<T> {
    let v = store.with(|c| undo::action_mut(c, act, f))?;
    data_changed(app, area);
    undo_changed(app);
    Ok(v)
}

/// After a step: data steps redraw everything, every step refreshes the undo labels.
fn stepped(app: &AppHandle, steps: &[Step]) {
    if steps.is_empty() {
        return;
    }
    if steps.iter().any(|s| s.entry.kind == undo::EntryKind::Db) {
        data_changed(app, "all");
    }
    undo_changed(app);
}

#[tauri::command]
pub fn undo_state(store: State<'_, UserStore>, session: Option<String>) -> Result<UndoState> {
    store.with(|c| undo::state(c, session.as_deref()))
}

#[tauri::command]
pub fn undo_step(app: AppHandle, store: State<'_, UserStore>, session: Option<String>) -> Result<Option<Step>> {
    let step = store.with(|c| undo::undo_step(c, session.as_deref()))?;
    stepped(&app, step.as_slice());
    Ok(step)
}

#[tauri::command]
pub fn redo_step(app: AppHandle, store: State<'_, UserStore>, session: Option<String>) -> Result<Option<Step>> {
    let step = store.with(|c| undo::redo_step(c, session.as_deref()))?;
    stepped(&app, step.as_slice());
    Ok(step)
}

#[tauri::command]
pub fn undo_list(store: State<'_, UserStore>, session: Option<String>, before: Option<i64>, limit: u32) -> Result<Vec<UndoEntry>> {
    store.with(|c| undo::list(c, session.as_deref(), before, limit.min(undo::MAX_LIST)))
}

#[tauri::command]
pub fn undo_jump(app: AppHandle, store: State<'_, UserStore>, session: Option<String>, target_id: i64) -> Result<Vec<Step>> {
    let steps = store.with(|c| undo::jump(c, session.as_deref(), target_id))?;
    stepped(&app, &steps);
    Ok(steps)
}

#[tauri::command]
pub fn undo_record_ui(app: AppHandle, store: State<'_, UserStore>, entry: UiEntry) -> Result<i64> {
    let id = store.with(|c| undo::record_ui(c, &entry))?;
    undo_changed(&app);
    Ok(id)
}

#[tauri::command]
pub fn undo_mark(app: AppHandle, store: State<'_, UserStore>, id: i64, state: EntryState) -> Result<()> {
    store.with(|c| undo::mark(c, id, state))?;
    undo_changed(&app);
    Ok(())
}

#[tauri::command]
pub fn undo_record_info(app: AppHandle, store: State<'_, UserStore>, label_key: String, args: Option<Map<String, Value>>) -> Result<i64> {
    let act = Act::new(label_key).args_map(args.unwrap_or_default());
    let id = store.with(|c| undo::record_info(c, act))?;
    undo_changed(&app);
    Ok(id)
}

#[tauri::command]
pub fn undo_clear(app: AppHandle, store: State<'_, UserStore>) -> Result<()> {
    store.with(|c| undo::clear(c))?;
    undo_changed(&app);
    Ok(())
}
