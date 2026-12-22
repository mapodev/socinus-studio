//! Shows and the media library of the Live Studio (`docs/livestream/SHOWS.md`). Only the Live
//! Studio window calls these (`commands::WINDOW_COMMANDS` and [`require_live`]).
//!
//! - Shows: list, load (the last one when no id is given), save (checked like `checkShow`; files
//!   of newer apps are never overwritten), rename, delete.
//! - Media: import through the system file dialog opened here (the window never names a path),
//!   list, delete (refused while saved shows use the item, unless forced). The window reads the
//!   files through the `livemedia:` protocol (`live::media::protocol`), by id.

use std::path::PathBuf;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::content::{ContentError, Result};
use crate::live::media::{self, ImportResult, Library, MediaKind};
use crate::live::show::{self, LoadedShow, ShowMeta, ShowRef};
use crate::live::WINDOW_LABEL;

fn other(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

fn require_live(webview: &Webview) -> Result<()> {
    if webview.label() == WINDOW_LABEL {
        Ok(())
    } else {
        Err(other("[live] command only in the Live Studio window"))
    }
}

fn data_dir(app: &AppHandle, name: &str) -> Result<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| other(e.to_string()))?.join(name))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

#[tauri::command]
pub async fn live_show_list(app: AppHandle, webview: Webview) -> Result<Vec<ShowMeta>> {
    require_live(&webview)?;
    let dir = data_dir(&app, show::DIR_NAME)?;
    crate::commands::blocking(move || Ok(show::list(&dir))).await
}

/// Loads a show; without `id` the one opened last (`None` when there is none yet).
#[tauri::command]
pub async fn live_show_load(app: AppHandle, webview: Webview, id: Option<String>) -> Result<Option<LoadedShow>> {
    require_live(&webview)?;
    let dir = data_dir(&app, show::DIR_NAME)?;
    crate::commands::blocking(move || {
        let Some(id) = id.or_else(|| show::last_id(&dir)) else { return Ok(None) };
        let loaded = show::load(&dir, &id)?;
        if !loaded.meta.read_only {
            show::set_last(&dir, &id);
        }
        Ok(Some(loaded))
    })
    .await
}

/// Saves (autosave: `name` `None` keeps the saved name).
#[tauri::command]
pub async fn live_show_save(app: AppHandle, webview: Webview, id: String, name: Option<String>, show: Value) -> Result<ShowMeta> {
    require_live(&webview)?;
    let dir = data_dir(&app, show::DIR_NAME)?;
    crate::commands::blocking(move || Ok(show::save(&dir, &id, name.as_deref(), &show, now_ms())?)).await
}

#[tauri::command]
pub async fn live_show_rename(app: AppHandle, webview: Webview, id: String, name: String) -> Result<ShowMeta> {
    require_live(&webview)?;
    let dir = data_dir(&app, show::DIR_NAME)?;
    crate::commands::blocking(move || Ok(show::rename(&dir, &id, &name, now_ms())?)).await
}

#[tauri::command]
pub async fn live_show_delete(app: AppHandle, webview: Webview, id: String) -> Result<()> {
    require_live(&webview)?;
    let dir = data_dir(&app, show::DIR_NAME)?;
    crate::commands::blocking(move || Ok(show::delete(&dir, &id)?)).await
}

/// Writes the current show to a file the user chooses ("Export show …", package N); false when the
/// dialog was cancelled.
#[tauri::command]
pub async fn live_show_export(app: AppHandle, webview: Webview, name: String, show: Value) -> Result<bool> {
    require_live(&webview)?;
    let window = webview.window();
    crate::commands::blocking(move || {
        #[cfg(debug_assertions)]
        let picked = show::qa_file_override();
        #[cfg(not(debug_assertions))]
        let picked: Option<PathBuf> = None;
        let file_name = format!("{}.json", sanitize_filename(&name));
        let picked = picked.or_else(|| app.dialog().file().set_parent(&window).set_file_name(&file_name).add_filter("Socinus Studio", &["json"]).blocking_save_file().and_then(|p| p.into_path().ok()));
        let Some(path) = picked else { return Ok(false) };
        show::export_file(&path, &name, &show, now_ms())?;
        Ok(true)
    })
    .await
}

/// Reads a show from a file the user chooses ("Import show …", package N); `None` when the dialog
/// was cancelled. The window saves it as a new show.
#[tauri::command]
pub async fn live_show_import(app: AppHandle, webview: Webview) -> Result<Option<show::ImportedShow>> {
    require_live(&webview)?;
    let window = webview.window();
    crate::commands::blocking(move || {
        #[cfg(debug_assertions)]
        let picked = show::qa_file_override();
        #[cfg(not(debug_assertions))]
        let picked: Option<PathBuf> = None;
        let picked = picked.or_else(|| app.dialog().file().set_parent(&window).add_filter("Socinus Studio", &["json"]).blocking_pick_file().and_then(|p| p.into_path().ok()));
        let Some(path) = picked else { return Ok(None) };
        Ok(Some(show::import_file(&path)?))
    })
    .await
}

/// A file name from a show name: no path separators or characters the systems refuse.
fn sanitize_filename(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || r#"/\:*?"<>|"#.contains(c) { '-' } else { c }).collect::<String>().trim().trim_matches('.').to_string();
    if clean.is_empty() { "Show".into() } else { clean.chars().take(80).collect() }
}

#[tauri::command]
pub async fn live_media_list(app: AppHandle, webview: Webview) -> Result<Library> {
    require_live(&webview)?;
    let dir = data_dir(&app, media::DIR_NAME)?;
    crate::commands::blocking(move || Ok(media::list(&dir))).await
}

/// Opens the system file dialog (several files; `kind` narrows the filter) and imports what the
/// user picked. Cancelled: an empty result.
#[tauri::command]
pub async fn live_media_import(app: AppHandle, webview: Webview, kind: Option<MediaKind>) -> Result<ImportResult> {
    require_live(&webview)?;
    let dir = data_dir(&app, media::DIR_NAME)?;
    let window = webview.window();
    crate::commands::blocking(move || {
        const LABELS: [(&str, MediaKind); 4] = [("Images", MediaKind::Image), ("Videos", MediaKind::Video), ("Audio", MediaKind::Audio), ("Colour LUTs (.cube)", MediaKind::Lut)];
        let kinds = kind.map_or(LABELS.iter().map(|(_, k)| *k).collect(), |k| vec![k]);
        let all: Vec<&str> = kinds.iter().flat_map(|k| k.dialog_extensions().iter().copied()).collect();
        let label = match kind {
            Some(k) => LABELS.iter().find(|(_, x)| *x == k).map_or("Media", |(l, _)| l),
            None => "Images, videos, audio, LUTs",
        };
        let mut dialog = app.dialog().file().set_parent(&window).add_filter(label, &all);
        if kinds.len() > 1 {
            for (label, k) in LABELS {
                dialog = dialog.add_filter(label, k.dialog_extensions());
            }
        }
        #[cfg(debug_assertions)]
        if let Some(hint) = qa_dialog_hint() {
            dialog = dialog.set_directory(hint);
        }
        let Some(picked) = dialog.blocking_pick_files() else { return Ok(ImportResult::default()) };
        let files: Vec<PathBuf> = picked.into_iter().filter_map(|p| p.into_path().ok()).collect();
        Ok(media::import(&dir, &files, now_ms())?)
    })
    .await
}

/// Debug builds with the QA hook (`qahook.rs`, `SOZZINI_QA_DIR`): `live-media-hint.txt` there
/// names a file the next import dialog opens at, preselected (macOS), so the hook's `panel.txt`
/// (`ok`) can choose it; agents may not operate native dialogs. Read once, then removed.
#[cfg(debug_assertions)]
fn qa_dialog_hint() -> Option<PathBuf> {
    let file = PathBuf::from(std::env::var_os("SOZZINI_QA_DIR")?).join("live-media-hint.txt");
    let hint = std::fs::read_to_string(&file).ok()?;
    let _ = std::fs::remove_file(&file);
    Some(PathBuf::from(hint.trim())).filter(|p| p.is_absolute())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDelete {
    pub deleted: bool,
    /// Saved shows that use the item (it stays unless `force`).
    pub used_by: Vec<ShowRef>,
}

/// Deletes a media item; refused while saved shows use it, unless `force` (their sources then
/// show nothing until another file is chosen).
#[tauri::command]
pub async fn live_media_delete(app: AppHandle, webview: Webview, id: String, force: bool) -> Result<MediaDelete> {
    require_live(&webview)?;
    let shows = data_dir(&app, show::DIR_NAME)?;
    let dir = data_dir(&app, media::DIR_NAME)?;
    crate::commands::blocking(move || {
        if !media::valid_media_id(&id) {
            return Err(other("[live] media: invalid media id"));
        }
        let used_by = show::media_users(&shows, &id);
        if !used_by.is_empty() && !force {
            return Ok(MediaDelete { deleted: false, used_by });
        }
        Ok(MediaDelete { deleted: media::delete(&dir, &id)?, used_by })
    })
    .await
}
