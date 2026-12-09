//! Personal books (F13): the "My books" shelf — compile a document (or the clipboard) into a book
//! with bibliographic data, edit that data, update a book from its changed source file, delete it.
//! Every change is one undo entry: imports and deletes as `CustomOp::ModuleImport` /
//! `ModuleDelete`, updates and data edits as `CustomOp::BookUpdate` / `BookMeta` (all replayed by
//! `commands::undo_custom::apply`).
//!
//! The books are the user's own texts: no guard applies; reading goes through the bounded module
//! queries (`module_book_toc`, `module_book_section`, `module_search`).

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::commands::modules::PROGRESS_EVENT;
use crate::commands::undo::UNDO_CHANGED_EVENT;
use crate::content::{ContentError, Result};
use crate::modules::import::{Progress, ProgressFn};
use crate::modules::personal::{self, BookMeta, PersonalBook};
use crate::modules::{self, ModuleInfo};
use crate::user::undo::{self, Act, CustomOp};
use crate::user::UserStore;
use crate::AppState;

/// Event after the shelf changed (all windows reload their book lists).
pub const BOOKS_CHANGED_EVENT: &str = "books-changed";

fn me(e: modules::ModuleError) -> ContentError {
    e.into()
}

/// Progress of a book compile, with a `book-` token so the shelf shows only its own jobs (and
/// the module manager ignores them).
fn emitter(app: &AppHandle) -> ProgressFn {
    let app = app.clone();
    Arc::new(move |mut p: Progress| {
        if !p.token.starts_with("book-") {
            p.token = format!("book-{}", p.token);
        }
        let _ = app.emit(PROGRESS_EVENT, p);
    })
}

/// Runs file and database work on a blocking thread (stat of source files, module files).
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(format!("[module:io] {e}")))?
}

/// Records the undo entry (a failure to record never undoes the change) and tells all windows.
/// Returns the entry id (a toast's "Undo" undoes exactly this entry).
fn changed(app: &AppHandle, user: &UserStore, label: &'static str, title: &str, op: Option<CustomOp>) -> Option<i64> {
    let mut entry = None;
    if let Some(op) = op {
        match user.with(|c| undo::record_custom(c, Act::new(label).arg("title", title), op)) {
            Ok(id) => entry = Some(id),
            Err(e) => log::warn!("personal book: undo entry not recorded: {e}"),
        }
        let _ = app.emit(UNDO_CHANGED_EVENT, ());
    }
    let _ = app.emit(BOOKS_CHANGED_EVENT, ());
    entry
}

#[tauri::command]
pub async fn books_list() -> Result<Vec<PersonalBook>> {
    let store = modules::store()?;
    blocking(move || Ok(personal::list(&store))).await
}

#[tauri::command]
pub async fn books_meta(id: i64) -> Result<BookMeta> {
    let store = modules::store()?;
    blocking(move || personal::meta(&store, id).map_err(me)).await
}

/// Compiles `path` into a new book with the bibliographic data `meta`.
#[tauri::command]
pub async fn books_create(app: AppHandle, state: State<'_, AppState>, user: State<'_, UserStore>, path: String, meta: BookMeta) -> Result<ModuleInfo> {
    let store = modules::store()?;
    let refs = state.store().map(|s| modules::canon::load_ref_editions(&s)).unwrap_or_default();
    let progress = emitter(&app);
    let (info, op) = tauri::async_runtime::spawn_blocking(move || personal::create(&store, &PathBuf::from(path), &meta, &refs, progress).map_err(me))
        .await
        .map_err(|e| ContentError::Other(format!("[module:io] {e}")))??;
    changed(&app, &user, "undo.books.create", &info.title, Some(op));
    Ok(info)
}

/// Compiles the clipboard into a new book: the HTML flavour of a copied web page or document when
/// there is one, else the plain text. `fallback_title` (localised) names a book without a first line.
#[tauri::command]
pub async fn books_from_clipboard(app: AppHandle, state: State<'_, AppState>, user: State<'_, UserStore>, fallback_title: String) -> Result<ModuleInfo> {
    let (text, html) = {
        let mut board = arboard::Clipboard::new().map_err(|e| ContentError::Other(format!("[module:io] {e}")))?;
        let html = board.get().html().ok();
        (board.get_text().unwrap_or_default(), html)
    };
    let store = modules::store()?;
    let refs = state.store().map(|s| modules::canon::load_ref_editions(&s)).unwrap_or_default();
    let progress = emitter(&app);
    let (info, op) = tauri::async_runtime::spawn_blocking(move || personal::create_from_paste(&store, &text, html.as_deref(), &fallback_title, &refs, progress).map_err(me))
        .await
        .map_err(|e| ContentError::Other(format!("[module:io] {e}")))??;
    changed(&app, &user, "undo.books.create", &info.title, Some(op));
    Ok(info)
}

/// Recompiles a book from its remembered source file, or from `path` if given.
#[tauri::command]
pub async fn books_update(app: AppHandle, state: State<'_, AppState>, user: State<'_, UserStore>, id: i64, path: Option<String>) -> Result<ModuleInfo> {
    let store = modules::store()?;
    let refs = state.store().map(|s| modules::canon::load_ref_editions(&s)).unwrap_or_default();
    let progress = emitter(&app);
    let (info, op) = tauri::async_runtime::spawn_blocking(move || personal::update(&store, id, path.map(PathBuf::from).as_deref(), &refs, progress).map_err(me))
        .await
        .map_err(|e| ContentError::Other(format!("[module:io] {e}")))??;
    changed(&app, &user, "undo.books.update", &info.title, Some(op));
    Ok(info)
}

#[tauri::command]
pub async fn books_set_meta(app: AppHandle, user: State<'_, UserStore>, id: i64, meta: BookMeta) -> Result<ModuleInfo> {
    let store = modules::store()?;
    let (info, op) = blocking(move || personal::set_meta(&store, id, &meta).map_err(me)).await?;
    changed(&app, &user, "undo.books.edit", &info.title, op);
    Ok(info)
}

/// Deletes a book; returns its undo entry id (for the toast's "Undo").
#[tauri::command]
pub async fn books_delete(app: AppHandle, user: State<'_, UserStore>, id: i64) -> Result<Option<i64>> {
    let store = modules::store()?;
    let title = store.info(id).map(|m| m.title).unwrap_or_default();
    let op = blocking(move || personal::delete(&store, id).map_err(me)).await?;
    Ok(changed(&app, &user, "undo.books.delete", &title, Some(op)))
}
