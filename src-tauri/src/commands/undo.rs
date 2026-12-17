//! Undo/redo commands (V030-PLAN §4.1) and [`undoable`], the helper every user-initiated mutating
//! command wraps its write in. `session` is the calling window's session id (`useSession`).
//! Events: [`UNDO_CHANGED_EVENT`] to all windows after the timeline changed, and
//! `user-data-changed {area}` after data changed.

use rusqlite::{Connection, Transaction};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, State};

use crate::commands::user::CHANGED_EVENT;
use crate::user::undo::{self, Act, EntryState, Jump, Recorded, Step, UiEntry, UndoEntry, UndoState};
use crate::user::{Result, UserStore};

/// Event name after every change of the timeline (no payload); menus and toolbars refresh.
pub const UNDO_CHANGED_EVENT: &str = "undo-changed";
/// An action was too large to undo (kept as an info entry); the UI names the safety snapshot.
pub const UNDO_TOO_LARGE_EVENT: &str = "undo-too-large";

/// Payload of `user-data-changed`: the area; for document commands also the documents touched
/// (`ids`), whether it was only an edit of their title, body or tags (`edit`: no document came
/// or went, none moved) and which of them a delete removed (`deleted`: an editor showing one
/// must not ask for it again, the request could only fail). Windows use them to skip reloads that cannot be affected (an autosave
/// in one editor no longer refetches every other open document, the folder list or the backlinks
/// of the document being typed).
#[derive(Clone, Debug, serde::Serialize)]
pub struct Change {
    pub area: &'static str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ids: Vec<i64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub edit: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub deleted: Vec<i64>,
}

impl Change {
    pub fn area(area: &'static str) -> Change {
        Change { area, ids: Vec::new(), edit: false, deleted: Vec::new() }
    }

    /// Documents created, moved or deleted (`edit` false), or only edited (`edit` true).
    pub fn documents(ids: Vec<i64>, edit: bool) -> Change {
        Change { area: "documents", ids, edit, deleted: Vec::new() }
    }

    /// Documents deleted: named in `ids` and in `deleted`.
    pub fn deleted_documents(ids: Vec<i64>) -> Change {
        Change { area: "documents", ids: ids.clone(), edit: false, deleted: ids }
    }
}

pub fn emit_change(app: &AppHandle, change: &Change) {
    if let Err(e) = app.emit(CHANGED_EVENT, change) {
        log::warn!("user-data-changed not sent: {e}");
    }
}

fn data_changed(app: &AppHandle, area: &'static str) {
    emit_change(app, &Change::area(area));
}

fn undo_changed(app: &AppHandle) {
    if let Err(e) = app.emit(UNDO_CHANGED_EVENT, ()) {
        log::warn!("undo-changed not sent: {e}");
    }
}

fn recorded(app: &AppHandle, change: &Change, rec: Option<Recorded>) {
    emit_change(app, change);
    undo_changed(app);
    if rec.is_some_and(|r| r.too_large) {
        too_large(app);
    }
}

/// Tells the windows that an action could not be made undoable (too large).
pub fn too_large(app: &AppHandle) {
    if let Err(e) = app.emit(UNDO_TOO_LARGE_EVENT, ()) {
        log::warn!("undo-too-large not sent: {e}");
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
    undoable_as(app, store, act, f, |_| Change::area(area))
}

/// [`undoable`] announcing the [`Change`] made from the result.
pub fn undoable_as<T>(
    app: &AppHandle,
    store: &UserStore,
    act: Act,
    f: impl FnOnce(&Transaction<'_>) -> Result<T>,
    change: impl FnOnce(&T) -> Change,
) -> Result<T> {
    let (v, rec) = store.with(|c| undo::action(c, act, f).map(|v| (v, undo::take_recorded())))?;
    recorded(app, &change(&v), rec);
    Ok(v)
}

/// As [`undoable`] for a command without a result: returns the id of the undo entry, so a toast
/// can undo exactly this action (`undo_entry`); `None` if nothing changed.
pub fn undoable_entry(app: &AppHandle, store: &UserStore, area: &'static str, act: Act, f: impl FnOnce(&Transaction<'_>) -> Result<()>) -> Result<Option<i64>> {
    undoable_entry_as(app, store, Change::area(area), act, f)
}

/// [`undoable_entry`] announcing `change`.
pub fn undoable_entry_as(app: &AppHandle, store: &UserStore, change: Change, act: Act, f: impl FnOnce(&Transaction<'_>) -> Result<()>) -> Result<Option<i64>> {
    let rec = store.with(|c| undo::action(c, act, f).map(|()| undo::take_recorded()))?;
    recorded(app, &change, rec);
    Ok(rec.filter(|r| !r.too_large).map(|r| r.id))
}

/// As [`undoable`], for model functions that open their own transaction (`undo::action_mut`).
pub fn undoable_mut<T>(
    app: &AppHandle,
    store: &UserStore,
    area: &'static str,
    act: Act,
    f: impl FnOnce(&mut Connection) -> Result<T>,
) -> Result<T> {
    undoable_mut_as(app, store, act, f, |_| Change::area(area))
}

/// [`undoable_mut`] announcing the [`Change`] made from the result.
pub fn undoable_mut_as<T>(
    app: &AppHandle,
    store: &UserStore,
    act: Act,
    f: impl FnOnce(&mut Connection) -> Result<T>,
    change: impl FnOnce(&T) -> Change,
) -> Result<T> {
    let (v, rec) = store.with(|c| undo::action_mut(c, act, f).map(|v| (v, undo::take_recorded())))?;
    recorded(app, &change(&v), rec);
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

/// History jump; `failed` names the entry the jump stopped at (the UI offers to skip it).
#[tauri::command]
pub fn undo_jump(app: AppHandle, store: State<'_, UserStore>, session: Option<String>, target_id: i64) -> Result<Jump> {
    let jump = store.with(|c| undo::jump(c, session.as_deref(), target_id))?;
    stepped(&app, &jump.steps);
    if jump.failed.is_some() && jump.steps.is_empty() {
        undo_changed(&app);
    }
    Ok(jump)
}

/// Undoes entry `id` only if it is still what ⌘Z would undo in this window (toast "Undo");
/// `null` if other changes came first.
#[tauri::command]
pub fn undo_entry(app: AppHandle, store: State<'_, UserStore>, session: Option<String>, id: i64) -> Result<Option<Step>> {
    let step = store.with(|c| undo::undo_entry(c, session.as_deref(), id))?;
    stepped(&app, step.as_slice());
    Ok(step)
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

/// "Skip this entry" after a conflict: it stays in History but is no longer undoable.
#[tauri::command]
pub fn undo_skip(app: AppHandle, store: State<'_, UserStore>, id: i64) -> Result<()> {
    store.with(|c| undo::skip(c, id))?;
    undo_changed(&app);
    Ok(())
}

/// An editor lost focus: its next edit starts a new entry (no coalescing across focus changes).
#[tauri::command]
pub fn undo_seal(store: State<'_, UserStore>) -> Result<()> {
    store.with(|c| undo::seal(c))
}

#[tauri::command]
pub fn undo_clear(app: AppHandle, store: State<'_, UserStore>) -> Result<()> {
    store.with(|c| undo::clear(c))?;
    undo_changed(&app);
    // U2: trashed module files that only the history still needed go now.
    super::undo_custom::purge_module_trash(&app);
    Ok(())
}

#[cfg(test)]
mod change_tests {
    use super::Change;
    use serde_json::json;

    #[test]
    fn a_delete_names_the_deleted_documents_an_edit_does_not() {
        assert_eq!(serde_json::to_value(Change::deleted_documents(vec![7])).unwrap(), json!({ "area": "documents", "ids": [7], "deleted": [7] }));
        assert_eq!(serde_json::to_value(Change::documents(vec![7], true)).unwrap(), json!({ "area": "documents", "ids": [7], "edit": true }));
        assert_eq!(serde_json::to_value(Change::documents(vec![7], false)).unwrap(), json!({ "area": "documents", "ids": [7] }));
        assert_eq!(serde_json::to_value(Change::area("notes")).unwrap(), json!({ "area": "notes" }));
    }
}
