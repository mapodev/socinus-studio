//! Reference auditor (FEATURES N29) and scripture index (N30): thin commands over `crate::audit`.
//!
//! The manuscript is the user's own file, read locally; nothing protected is returned, so no guard
//! applies. Results are bounded (`audit::MAX_HITS`, short context excerpts).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::audit::export::{self, ExportFormat};
use crate::audit::{self, Options, Report};
use crate::content::{ContentError, Result};
use crate::modules::canon::{load_ref_editions, RefEdition};
use crate::AppState;

/// Largest pasted text (characters' bytes).
const MAX_PASTE: usize = 2 * 1024 * 1024;

/// Reference editions of the content package, loaded once.
static REFS: Mutex<Option<Arc<Vec<RefEdition>>>> = Mutex::new(None);

fn ref_editions(state: &AppState) -> Arc<Vec<RefEdition>> {
    let mut guard = REFS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = guard.as_ref() {
        return r.clone();
    }
    let Ok(store) = state.store() else { return Arc::new(Vec::new()) };
    let r = Arc::new(load_ref_editions(&store));
    *guard = Some(r.clone());
    r
}

fn err(e: String) -> ContentError {
    ContentError::Other(e)
}

async fn run(state: &AppState, path: PathBuf, options: Options, ui: String) -> Result<Report> {
    let refs = ref_editions(state);
    tauri::async_runtime::spawn_blocking(move || audit::audit_file(&path, options, &refs, audit::ui_lang(&ui)))
        .await
        .map_err(|e| err(format!("[audit:io] {e}")))?
        .map_err(err)
}

/// Scans a manuscript file (DOCX, ODT, MD, TeX, TXT, PDF).
#[tauri::command]
pub async fn audit_scan(state: State<'_, AppState>, path: String, options: Options, ui: String) -> Result<Report> {
    run(&state, PathBuf::from(path), options, ui).await
}

/// Scans pasted text (one line per line).
#[tauri::command]
pub fn audit_scan_text(state: State<'_, AppState>, text: String, options: Options, ui: String) -> Result<Report> {
    if text.len() > MAX_PASTE {
        return Err(err("[audit:too-large] text too large".into()));
    }
    let refs = ref_editions(&state);
    let doc = audit::extract::plain(&text, audit::Format::Text);
    Ok(audit::audit(&doc, "", options, &refs, audit::ui_lang(&ui)))
}

/// Re-scans the file (or the pasted text) and saves the corrected list or the scripture index
/// where the user picks. Returns the saved path, or `None` when the dialog was cancelled.
#[tauri::command]
pub async fn audit_export(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
    text: Option<String>,
    options: Options,
    ui: String,
    format: ExportFormat,
) -> Result<Option<String>> {
    let (report, stem) = match (path, text) {
        (Some(path), _) => {
            let source = PathBuf::from(&path);
            let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "manuscript".into());
            (run(&state, source, options, ui.clone()).await?, stem)
        }
        (None, Some(text)) => (audit_scan_text(state, text, options, ui.clone())?, "text".to_string()),
        (None, None) => return Err(err("[audit:io] nothing to export".into())),
    };
    let content = export::export(&report, format, audit::ui_lang(&ui));
    let suffix = match format {
        ExportFormat::Csv | ExportFormat::Markdown => "references",
        _ => "scripture-index",
    };
    let ext = format.extension();
    let name = format!("{stem}-{suffix}.{ext}");
    let Some(target) = app.dialog().file().add_filter(ext, &[ext]).set_file_name(name).blocking_save_file() else {
        return Ok(None);
    };
    let mut target: PathBuf = target.into_path().map_err(|e| err(e.to_string()))?;
    if target.extension().is_none() {
        target.set_extension(ext);
    }
    std::fs::write(&target, content).map_err(|e| err(format!("[audit:io] {e}")))?;
    Ok(Some(target.to_string_lossy().into_owned()))
}
