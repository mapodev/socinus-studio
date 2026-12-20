//! Personal books (F13): the "My books" shelf — compile a document (or the clipboard) into a book
//! with bibliographic data, edit that data, update a book from its changed source file, delete it.
//! Every change is one undo entry: imports and deletes as `CustomOp::ModuleImport` /
//! `ModuleDelete`, updates and data edits as `CustomOp::BookUpdate` / `BookMeta` (all replayed by
//! `commands::undo_custom::apply`).
//!
//! The books are the user's own texts: no guard applies; reading goes through the bounded module
//! queries (`module_book_toc`, `module_book_section`, `module_search`).
//!
//! The UI cannot name an arbitrary file: `books_create` and `books_update` read a path only if Rust
//! approved it in this run (`commands::approved`, ADR 0009) — chosen in the open dialog Rust shows
//! ([`books_pick`], [`books_pick_many`]), dropped onto a workspace window (Rust sees the drop,
//! `windows::on_window_event`) or written by the book builder for the library
//! (`bookbuilder::book_library_file`). A document that is not (or no longer) approved — after a
//! restart, say — is chosen again in the dialog, which opens at it (`hint`).

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::commands::approved;
use crate::commands::modules::PROGRESS_EVENT;
use crate::commands::undo::UNDO_CHANGED_EVENT;
use crate::content::{ContentError, Result};
use crate::modules::import::{Progress, ProgressFn};
use crate::modules::personal::{self, is_book_file, BookMeta, PersonalBook, BOOK_EXTENSIONS};
use crate::modules::{self, ModuleInfo};
use crate::user::undo::{self, Act, CustomOp};
use crate::user::UserStore;
use crate::AppState;

/// Event after the shelf changed (all windows reload their book lists).
pub const BOOKS_CHANGED_EVENT: &str = "books-changed";

fn me(e: modules::ModuleError) -> ContentError {
    e.into()
}

/// The approved book document `path` names (screenshot scripts of debug builds add their demo
/// documents directly, as in `commands/modules.rs`; `crate::shots`).
pub(crate) fn approved(path: &str) -> Result<PathBuf> {
    if crate::shots::enabled() {
        return Ok(PathBuf::from(path));
    }
    approved::lookup(path, is_book_file).ok_or_else(|| ContentError::Other("[module:pick] choose the document again (open it or drop it onto the window)".into()))
}

/// The open dialog for documents; `name` labels the filter, `hint` (a document or folder the UI
/// names, e.g. one to choose again) only sets where it opens.
fn dialog(app: &AppHandle, name: &str, hint: Option<&str>) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    let name: String = name.chars().filter(|c| !c.is_control()).take(80).collect();
    approved::start_at(app.dialog().file().add_filter(name, &BOOK_EXTENSIONS), hint, is_book_file)
}

/// Open dialog for one document (shown by Rust, so the chosen path is known to be the user's
/// choice), opened at `hint` with that document selected when given. Returns the path, `None` if
/// cancelled.
#[tauri::command]
pub async fn books_pick(app: AppHandle, name: String, hint: Option<String>) -> Result<Option<String>> {
    // the dialog waits for the user: on the blocking pool, never on a shared async worker
    blocking(move || books_pick_blocking(app, name, hint)).await
}

fn books_pick_blocking(app: AppHandle, name: String, hint: Option<String>) -> Result<Option<String>> {
    let Some(file) = dialog(&app, &name, hint.as_deref()).blocking_pick_file() else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| ContentError::Other(format!("[module:io] {e}")))?;
    if !is_book_file(&path) {
        return Err(ContentError::Other("[module:unknown-format] not a document".into()));
    }
    approved::approve(std::slice::from_ref(&path));
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// The same dialog for several documents (opened in `hint`'s folder): the chosen documents, `None`
/// if cancelled. Files of other kinds are left out.
#[tauri::command]
pub async fn books_pick_many(app: AppHandle, name: String, hint: Option<String>) -> Result<Option<Vec<String>>> {
    // the dialog waits for the user: on the blocking pool, never on a shared async worker
    blocking(move || books_pick_many_blocking(app, name, hint)).await
}

fn books_pick_many_blocking(app: AppHandle, name: String, hint: Option<String>) -> Result<Option<Vec<String>>> {
    let Some(files) = dialog(&app, &name, hint.as_deref()).blocking_pick_files() else {
        return Ok(None);
    };
    let paths: Vec<PathBuf> = files.into_iter().filter_map(|f| f.into_path().ok()).filter(|p| is_book_file(p)).collect();
    approved::approve(&paths);
    Ok(Some(paths.iter().map(|p| p.to_string_lossy().into_owned()).collect()))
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
    let path = approved(&path)?;
    let store = modules::store()?;
    let content = state.store().ok();
    let progress = emitter(&app);
    let source = path.clone();
    let (info, op) = tauri::async_runtime::spawn_blocking(move || personal::create(&store, &path, &meta, &modules::canon::ref_editions_opt(content.as_deref()), progress).map_err(me))
        .await
        .map_err(|e| ContentError::Other(format!("[module:io] {e}")))??;
    remember_source(&app, &source);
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
    let content = state.store().ok();
    let progress = emitter(&app);
    let (info, op) = tauri::async_runtime::spawn_blocking(move || personal::create_from_paste(&store, &text, html.as_deref(), &fallback_title, &modules::canon::ref_editions_opt(content.as_deref()), progress).map_err(me))
        .await
        .map_err(|e| ContentError::Other(format!("[module:io] {e}")))??;
    changed(&app, &user, "undo.books.create", &info.title, Some(op));
    Ok(info)
}

/// Recompiles a book from its remembered source file, or from `path` if given (approved only).
#[tauri::command]
pub async fn books_update(app: AppHandle, state: State<'_, AppState>, user: State<'_, UserStore>, id: i64, path: Option<String>) -> Result<ModuleInfo> {
    let path = path.as_deref().map(approved).transpose()?;
    let store = modules::store()?;
    let content = state.store().ok();
    let progress = emitter(&app);
    let source = path.clone();
    let (info, op) = tauri::async_runtime::spawn_blocking(move || personal::update(&store, id, path.as_deref(), &modules::canon::ref_editions_opt(content.as_deref()), progress).map_err(me))
        .await
        .map_err(|e| ContentError::Other(format!("[module:io] {e}")))??;
    if let Some(source) = source {
        remember_source(&app, &source);
    }
    changed(&app, &user, "undo.books.update", &info.title, Some(op));
    Ok(info)
}

/// App Sandbox: the book's source file stays reachable after a restart, for its shelf state and
/// "Update from file" (`sandbox`; never reported in the UI).
fn remember_source(app: &AppHandle, source: &std::path::Path) {
    if let Ok(data) = app.path().app_data_dir() {
        crate::sandbox::remember(&data, &crate::sandbox::book_key(source), source, true);
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_approved_book_documents_are_read() {
        let dir = std::env::temp_dir().join(format!("books-approve-{}", std::process::id()));
        let doc = dir.join("Predigt.DOCX");
        let page = dir.join("notes.html");
        assert!(approved(doc.to_str().unwrap()).is_err(), "nothing approved yet");
        approved::approve(&[doc.clone(), page.clone(), dir.join("secret_key"), PathBuf::from("relative.md"), dir.join("keys.txt.png")]);
        assert_eq!(approved(doc.to_str().unwrap()).unwrap(), doc);
        assert_eq!(approved(page.to_str().unwrap()).unwrap(), page);
        // Approved, but no book document (another command may read it), or never approved.
        for other in [dir.join("secret_key"), PathBuf::from("relative.md"), dir.join("keys.txt.png"), dir.join("other.md")] {
            let e = approved(other.to_str().unwrap()).unwrap_err().to_string();
            assert!(e.contains("[module:pick]"), "{other:?}: {e}");
        }
    }

    #[test]
    fn a_dropped_document_whose_name_comes_back_composed_is_still_read() {
        use unicode_normalization::UnicodeNormalization;
        // 0.3.1 on an Intel Mac: the folder and file names as macOS stores them (decomposed).
        let dir = std::env::temp_dir().join(format!("books-nfd-{}", std::process::id())).join("ARTIEKLN UND BÜCHER/Trinität");
        let nfd: String = dir.join("Studium Trójcy Świętej – notatki do wystąpienia.docx").to_string_lossy().nfd().collect();
        approved::approve(&[PathBuf::from(&nfd)]);
        let nfc: String = nfd.nfc().collect();
        assert_eq!(approved(&nfc).unwrap(), PathBuf::from(&nfd), "the approved path is read");
    }
}
