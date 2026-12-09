//! User modules: import (stage → preview → commit), management, and the read queries the panels
//! use (commentaries, dictionaries, cross references, devotionals, personal books). Imported
//! Bibles need no own commands: their `U_…` codes work in every Bible command.
//!
//! Modules are the user's own data, so no guard applies; every result is still bounded.
//!
//! The UI cannot name an arbitrary file or folder: `modules_stage` reads a path only if the user
//! chose it in a dialog Rust shows ([`modules_pick_files`], [`modules_pick_folder`]) or dropped it
//! onto a workspace window (`windows::on_window_event` → [`approve_paths`]) in this run.

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{Emitter, State};
use tauri_plugin_dialog::DialogExt;

use crate::commands::approved::Approved;
use crate::content::{ContentError, Result};
use crate::modules::import::{self, Pending, Progress, StageResult};
use crate::modules::query::{self, CommentaryGroup, DevotionOut, DictEntryOut, DictHit, EntryHit, SectionOut, TocOut, XrefOut};
use crate::commands::undo_custom;
use crate::modules::{self, ModuleInfo, ModuleKind};
use crate::user::undo::ModuleLabel;
use crate::AppState;

/// Staged imports waiting for the user's decision.
#[derive(Default)]
pub struct ModulesState {
    pub pending: Arc<Pending>,
}

fn me(e: modules::ModuleError) -> ContentError {
    e.into()
}

/// Runs a store write off the main thread (it may wait for the module write lock).
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(format!("[module:io] {e}")))?
}

#[tauri::command]
pub fn modules_list() -> Result<Vec<ModuleInfo>> {
    Ok(modules::store()?.list())
}

/// Event name of import progress (payload [`Progress`]).
pub const PROGRESS_EVENT: &str = "modules://progress";

/// Files and folders the user chose or dropped in this run (a drop may carry many files).
static APPROVED: Approved = Approved::new(256);

/// Records module files or folders the user picked or dropped (any absolute path: the content
/// decides the format).
pub fn approve_paths(paths: &[PathBuf]) {
    APPROVED.approve(paths, |_| true);
}

/// The path, if the user chose or dropped it in this run (screenshot scripts of debug builds
/// import their demo modules directly, `crate::shots`).
fn approved(path: &str) -> Result<PathBuf> {
    if crate::shots::enabled() {
        return Ok(PathBuf::from(path));
    }
    APPROVED.get(path).ok_or_else(|| ContentError::Other("[module:pick] choose the file again (open it or drop it onto the window)".into()))
}

/// Approves what a dialog returned; the paths as strings.
fn picked(paths: Vec<tauri_plugin_dialog::FilePath>) -> Result<Vec<String>> {
    let paths = paths.into_iter().map(|f| f.into_path().map_err(|e| ContentError::Other(format!("[module:io] {e}")))).collect::<Result<Vec<_>>>()?;
    approve_paths(&paths);
    Ok(paths.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Open dialog for module files (several allowed), shown by Rust; `None` if cancelled.
#[tauri::command]
pub async fn modules_pick_files(app: tauri::AppHandle) -> Result<Option<Vec<String>>> {
    let Some(files) = app.dialog().file().blocking_pick_files() else { return Ok(None) };
    picked(files).map(Some)
}

/// Folder dialog (USFM folders, unpacked SWORD modules), shown by Rust; `None` if cancelled.
#[tauri::command]
pub async fn modules_pick_folder(app: tauri::AppHandle) -> Result<Option<String>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    Ok(picked(vec![folder])?.pop())
}

/// Detects and converts a file, archive or folder the user chose or dropped; returns the preview
/// of every module found.
#[tauri::command]
pub async fn modules_stage(app: tauri::AppHandle, state: State<'_, AppState>, modules_state: State<'_, ModulesState>, path: String) -> Result<StageResult> {
    let path = approved(&path)?;
    let store = modules::store()?;
    let refs = state.store().map(|s| modules::canon::load_ref_editions(&s)).unwrap_or_default();
    let pending = modules_state.pending.clone();
    let emit: import::ProgressFn = Arc::new(move |p: Progress| {
        let _ = app.emit(PROGRESS_EVENT, p);
    });
    tauri::async_runtime::spawn_blocking(move || import::stage(&store, &pending, &path, &refs, emit).map_err(me))
        .await
        .map_err(|e| ContentError::Other(format!("[module:io] {e}")))?
}

#[tauri::command]
pub async fn modules_commit(app: tauri::AppHandle, modules_state: State<'_, ModulesState>, token: String, index: usize, title: Option<String>, short: Option<String>) -> Result<ModuleInfo> {
    let store = modules::store()?;
    let pending = modules_state.pending.clone();
    blocking(move || {
        let info = import::commit(&store, &pending, &token, index, title.as_deref(), short.as_deref()).map_err(me)?;
        if let Ok(record) = store.record(info.id) {
            undo_custom::record_module_import(&app, record);
        }
        Ok(info)
    })
    .await
}

#[tauri::command]
pub fn modules_discard(modules_state: State<'_, ModulesState>, token: String) {
    import::discard(&modules_state.pending, &token);
}

#[tauri::command]
pub fn modules_set_enabled(app: tauri::AppHandle, id: i64, enabled: bool) -> Result<ModuleInfo> {
    let store = modules::store()?;
    let old = store.info(id).map(|m| m.enabled);
    let info = store.set_enabled(id, enabled).map_err(me)?;
    if let Some(old) = old {
        undo_custom::record_module_enable(&app, id, info.title.clone(), old, info.enabled);
    }
    Ok(info)
}

#[tauri::command]
pub async fn modules_rename(app: tauri::AppHandle, id: i64, title: String, short: String) -> Result<ModuleInfo> {
    let store = modules::store()?;
    blocking(move || {
        let old = store.info(id).map(|m| ModuleLabel { title: m.title, short: m.short });
        let info = store.rename(id, &title, &short).map_err(me)?;
        if let Some(old) = old {
            undo_custom::record_module_rename(&app, id, old, ModuleLabel { title: info.title.clone(), short: info.short.clone() });
        }
        Ok(info)
    })
    .await
}

/// Deletes a module; its file waits in the trash, so the deletion can be undone.
#[tauri::command]
pub async fn modules_delete(app: tauri::AppHandle, id: i64) -> Result<()> {
    let store = modules::store()?;
    blocking(move || {
        let record = store.delete(id).map_err(me)?;
        undo_custom::record_module_delete(&app, record);
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn modules_reorder(ids: Vec<i64>) -> Result<()> {
    if ids.len() > modules::MAX_MODULES {
        return Err(ContentError::Other("[module:limit] too many ids".into()));
    }
    modules::store()?.reorder(&ids).map_err(me)
}

// ---------------------------------------------------------------------------------------------
// Reading

#[tauri::command]
pub fn module_commentary_verse(canon_id: i64) -> Result<Vec<CommentaryGroup>> {
    Ok(query::commentary_for_verse(&*modules::store()?, canon_id))
}

#[tauri::command]
pub fn module_commentary_chapter(id: i64, book: i64, chapter: i64) -> Result<CommentaryGroup> {
    query::commentary_chapter(&*modules::store()?, id, book, chapter)
}

#[tauri::command]
pub fn module_commentary_marks(book: i64, chapter: i64) -> Result<Vec<i64>> {
    Ok(query::commentary_marks(&*modules::store()?, book, chapter))
}

#[tauri::command]
pub fn module_dict_search(query: String, id: Option<i64>, limit: Option<usize>) -> Result<Vec<DictHit>> {
    if query.chars().count() > 200 {
        return Ok(vec![]);
    }
    Ok(query::dict_search(&*modules::store()?, &query, id, limit.unwrap_or(50)))
}

#[tauri::command]
pub fn module_dict_entry(id: i64, entry: i64) -> Result<Option<DictEntryOut>> {
    query::dict_entry(&*modules::store()?, id, entry)
}

#[tauri::command]
pub fn module_dict_strong(testament: String, number: i64) -> Result<Vec<DictEntryOut>> {
    if testament != "OT" && testament != "NT" {
        return Ok(vec![]);
    }
    Ok(query::dict_by_strong(&*modules::store()?, &testament, number))
}

#[tauri::command]
pub fn module_dict_lookup(word: String) -> Result<Vec<DictEntryOut>> {
    Ok(query::dict_lookup(&*modules::store()?, &word))
}

#[tauri::command]
pub fn module_xrefs(canon_id: i64) -> Result<Vec<XrefOut>> {
    Ok(query::xrefs_for(&*modules::store()?, canon_id, 120))
}

#[tauri::command]
pub fn module_devotions(day: i64) -> Result<Vec<DevotionOut>> {
    Ok(query::devotions_for_day(&*modules::store()?, day))
}

#[tauri::command]
pub fn module_book_toc(id: i64) -> Result<Vec<TocOut>> {
    query::book_toc(&*modules::store()?, id)
}

#[tauri::command]
pub fn module_book_section(id: i64, section: Option<i64>, anchor: Option<String>) -> Result<Option<SectionOut>> {
    query::book_section(&*modules::store()?, id, section, anchor.as_deref())
}

#[tauri::command]
pub fn module_search(query: String, id: Option<i64>, kinds: Option<Vec<String>>, limit: Option<usize>) -> Result<Vec<EntryHit>> {
    if query.chars().count() > 200 {
        return Ok(vec![]);
    }
    let kinds: Vec<ModuleKind> = kinds.unwrap_or_default().iter().filter_map(|k| ModuleKind::parse(k)).collect();
    Ok(query::search_entries(&*modules::store()?, &query, id, &kinds, limit.unwrap_or(60)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_chosen_or_dropped_paths_are_staged() {
        let dir = std::env::temp_dir().join(format!("modules-approve-{}", std::process::id()));
        let (file, folder) = (dir.join("Bibel.SQLite3"), dir.join("sword"));
        let e = approved(file.to_str().unwrap()).unwrap_err().to_string();
        assert!(e.contains("[module:pick]"), "{e}");
        approve_paths(&[file.clone(), folder.clone(), PathBuf::from("relative.zip")]);
        assert_eq!(approved(file.to_str().unwrap()).unwrap(), file);
        assert_eq!(approved(folder.to_str().unwrap()).unwrap(), folder);
        assert!(approved("relative.zip").is_err());
        assert!(approved(dir.join("other.zip").to_str().unwrap()).is_err());
    }
}
