//! Own topic paths (A7, `user::topicpaths`). Every user-initiated change is one undoable action
//! (area `topicpaths`); label args carry only the user's own titles. Reads are bounded
//! (`MAX_PATHS` paths, `MAX_STATIONS` stations each).
//!
//! Share files (`.szpath`): export writes the path (references and own text only) to a file chosen
//! in the system save dialog; import reads a file chosen in the open dialog (at most
//! `MAX_FILE_BYTES`, every field checked, unknown fields refused) and adds it as a new path. Both
//! only from workspace windows; no path ever comes from the UI.

use std::path::PathBuf;

use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::commands::undo::undoable;
use crate::commands::user::blocking;
use crate::user::topicpaths::{self, PathInput, PathSummary, StationInput, StationText, TopicPath};
use crate::user::undo::Act;
use crate::user::{Result, UserError, UserStore};

const AREA: &str = "topicpaths";

async fn on_store<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle, &UserStore) -> Result<T> + Send + 'static) -> Result<T> {
    blocking(move || f(&app, &app.state::<UserStore>())).await
}

fn require_workspace(webview: &Webview) -> Result<()> {
    if crate::windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err(UserError::Invalid("only workspace windows may share topic paths".into()))
    }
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

fn title_of(store: &UserStore, id: i64) -> Result<String> {
    Ok(short(&store.with(|c| topicpaths::get(c, id))?.title))
}

fn title_of_station(store: &UserStore, station_id: i64) -> Result<String> {
    let path_id: i64 = store.with(|c| {
        use rusqlite::OptionalExtension;
        c.query_row("SELECT path_id FROM topic_station WHERE id = ?1", [station_id], |r| r.get(0)).optional()?.ok_or(UserError::NotFound)
    })?;
    title_of(store, path_id)
}

#[tauri::command]
pub async fn topicpath_list(app: AppHandle) -> Result<Vec<PathSummary>> {
    on_store(app, |_, store| store.with(|c| topicpaths::list(c))).await
}

#[tauri::command]
pub async fn topicpath_get(app: AppHandle, id: i64) -> Result<TopicPath> {
    on_store(app, move |_, store| store.with(|c| topicpaths::get(c, id))).await
}

/// A new path: from scratch, or a curated path duplicated to edit (with its stations; one undo step).
#[tauri::command]
pub async fn topicpath_create(app: AppHandle, input: PathInput) -> Result<TopicPath> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.topicpath.create").arg("title", short(&input.title));
        undoable(app, store, AREA, act, |tx| topicpaths::create(tx, &input))
    })
    .await
}

#[tauri::command]
pub async fn topicpath_update(app: AppHandle, id: i64, title: String, intro: String) -> Result<TopicPath> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.topicpath.edit").arg("title", title_of(store, id)?);
        undoable(app, store, AREA, act, |tx| topicpaths::update(tx, id, &title, &intro))
    })
    .await
}

#[tauri::command]
pub async fn topicpath_delete(app: AppHandle, id: i64) -> Result<()> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.topicpath.delete").arg("title", title_of(store, id)?);
        undoable(app, store, AREA, act, |tx| topicpaths::delete(tx, id))
    })
    .await
}

/// Adds a station at `at` (end when absent).
#[tauri::command]
pub async fn topicpath_station_add(app: AppHandle, path_id: i64, station: StationInput, at: Option<usize>) -> Result<TopicPath> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.topicpath.addStation").arg("title", title_of(store, path_id)?);
        undoable(app, store, AREA, act, |tx| topicpaths::add_station(tx, path_id, &station, at))
    })
    .await
}

/// The user's own text of a station (title, commentary, question).
#[tauri::command]
pub async fn topicpath_station_update(app: AppHandle, station_id: i64, text: StationText) -> Result<TopicPath> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.topicpath.editStation").arg("title", title_of_station(store, station_id)?);
        undoable(app, store, AREA, act, |tx| topicpaths::update_station(tx, station_id, &text))
    })
    .await
}

#[tauri::command]
pub async fn topicpath_station_delete(app: AppHandle, station_id: i64) -> Result<TopicPath> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.topicpath.removeStation").arg("title", title_of_station(store, station_id)?);
        undoable(app, store, AREA, act, |tx| topicpaths::delete_station(tx, station_id))
    })
    .await
}

/// New order of the stations (`ids` = every station of the path once).
#[tauri::command]
pub async fn topicpath_reorder(app: AppHandle, path_id: i64, ids: Vec<i64>) -> Result<TopicPath> {
    on_store(app, move |app, store| {
        let act = Act::new("undo.topicpath.reorder").arg("title", title_of(store, path_id)?);
        undoable(app, store, AREA, act, |tx| topicpaths::reorder(tx, path_id, &ids))
    })
    .await
}

fn file_name(title: &str) -> String {
    let clean: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).take(80).collect();
    let clean = clean.trim();
    format!("{}.{}", if clean.is_empty() { "Topic path" } else { clean }, topicpaths::EXTENSION)
}

/// Writes the path as a share file; returns the file path, or `None` when the dialog was cancelled.
#[tauri::command]
pub async fn topicpath_export(app: AppHandle, webview: Webview, id: i64) -> Result<Option<String>> {
    require_workspace(&webview)?;
    on_store(app, move |app, store| {
        let generator = format!("Socinus Studio {}", env!("CARGO_PKG_VERSION"));
        let (title, bytes) = store.with(|c| Ok((topicpaths::get(c, id)?.title, topicpaths::to_file(c, id, &generator)?)))?;
        let Some(path) = app.dialog().file().add_filter("Socinus Studio topic path", &[topicpaths::EXTENSION]).set_file_name(file_name(&title)).blocking_save_file() else {
            return Ok(None);
        };
        let path: PathBuf = path.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
        // Never over a file the dialog did not confirm (audit F9, `approved::write_dialog_file`).
        let path = crate::commands::approved::write_dialog_file(path, topicpaths::EXTENSION, &bytes).map_err(UserError::Invalid)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

/// Imports a share file chosen in the open dialog as a new path (one undo step); `None` = cancelled.
#[tauri::command]
pub async fn topicpath_import(app: AppHandle, webview: Webview) -> Result<Option<TopicPath>> {
    require_workspace(&webview)?;
    on_store(app, move |app, store| {
        let Some(picked) = app.dialog().file().add_filter("Socinus Studio topic path", &[topicpaths::EXTENSION]).blocking_pick_file() else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|e| UserError::Invalid(e.to_string()))?;
        let bytes = crate::fileio::read_capped(&path, topicpaths::MAX_FILE_BYTES).map_err(|e| {
            if crate::fileio::is_too_large(&e) {
                UserError::Invalid("the topic path file is too large".into())
            } else {
                UserError::Io(e)
            }
        })?;
        let input = topicpaths::parse_file(&bytes)?;
        let act = Act::new("undo.topicpath.import").arg("title", short(&input.title));
        undoable(app, store, AREA, act, |tx| topicpaths::from_file(tx, &bytes)).map(Some)
    })
    .await
}
