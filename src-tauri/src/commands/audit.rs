//! Reference auditor (FEATURES N29) and scripture index (N30): thin commands over `crate::audit`.
//!
//! The manuscript is the user's own file, read locally; nothing protected is returned, so no guard
//! applies. Results are bounded (`audit::MAX_HITS`, short context excerpts).
//!
//! The UI cannot name an arbitrary file: a path is read only if the user chose it in the open
//! dialog Rust shows ([`audit_pick`]) or dropped it onto a workspace window (Rust sees the drop,
//! `windows::on_window_event`) in this run (`commands::approved`, ADR 0009). A restored session
//! asks for the file again: the dialog opens at it (`hint`).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::audit::export::{self, ExportFormat};
use crate::audit::{self, Options, Report};
use crate::content::{ContentError, ContentStore, Result};
use crate::modules::canon::RefEdition;
use crate::AppState;

/// Largest pasted text (characters' bytes).
const MAX_PASTE: usize = 2 * 1024 * 1024;

/// Reference editions of the content package (shared cache; blocking on first use, so call it
/// inside the blocking task).
fn ref_editions(content: Option<&ContentStore>) -> Arc<Vec<RefEdition>> {
    crate::modules::canon::ref_editions_opt(content)
}

fn err(e: String) -> ContentError {
    ContentError::Other(e)
}

fn is_manuscript(path: &Path) -> bool {
    audit::extract::format_of(path).is_some()
}

/// Extensions offered in the open dialog (`src/ipc/audit.ts` › `AUDIT_EXTENSIONS`).
const PICK_EXTENSIONS: [&str; 7] = ["docx", "odt", "md", "markdown", "tex", "txt", "pdf"];

/// The approved manuscript `path` names.
fn approved(path: &str) -> Result<PathBuf> {
    crate::commands::approved::lookup(path, is_manuscript).ok_or_else(|| err("[audit:pick] choose the manuscript again (open it or drop it onto the window)".into()))
}

/// Open dialog for one manuscript (shown by Rust, so the chosen path is known to be the user's
/// choice), opened at `hint` with that file selected when given. Returns the path, `None` if
/// cancelled.
#[tauri::command]
pub async fn audit_pick(app: AppHandle, name: String, hint: Option<String>) -> Result<Option<String>> {
    // the dialog waits for the user: on the blocking pool, never on a shared async worker
    crate::commands::blocking(move || audit_pick_blocking(app, name, hint)).await
}

fn audit_pick_blocking(app: AppHandle, name: String, hint: Option<String>) -> Result<Option<String>> {
    let name: String = name.chars().filter(|c| !c.is_control()).take(80).collect();
    let dialog = crate::commands::approved::start_at(app.dialog().file().add_filter(name, &PICK_EXTENSIONS), hint.as_deref(), is_manuscript);
    let Some(file) = dialog.blocking_pick_file() else {
        return Ok(None);
    };
    let path: PathBuf = file.into_path().map_err(|e| err(e.to_string()))?;
    if !is_manuscript(&path) {
        return Err(err("[audit:format] not a manuscript".into()));
    }
    crate::commands::approved::approve(std::slice::from_ref(&path));
    Ok(Some(path.to_string_lossy().into_owned()))
}

async fn run(state: &AppState, path: PathBuf, options: Options, ui: String) -> Result<Report> {
    let content = state.store().ok();
    tauri::async_runtime::spawn_blocking(move || audit::audit_file(&path, options, &ref_editions(content.as_deref()), audit::ui_lang(&ui)))
        .await
        .map_err(|e| err(format!("[audit:io] {e}")))?
        .map_err(err)
}

/// Scans a manuscript file (DOCX, ODT, MD, TeX, TXT, PDF).
#[tauri::command]
pub async fn audit_scan(state: State<'_, AppState>, path: String, options: Options, ui: String) -> Result<Report> {
    run(&state, approved(&path)?, options, ui).await
}

/// Scans pasted text (one line per line).
#[tauri::command]
pub async fn audit_scan_text(state: State<'_, AppState>, text: String, options: Options, ui: String) -> Result<Report> {
    if text.len() > MAX_PASTE {
        return Err(err("[audit:too-large] text too large".into()));
    }
    let content = state.store().ok();
    crate::commands::blocking(move || {
        let refs = ref_editions(content.as_deref());
        let doc = audit::extract::plain(&text, audit::Format::Text);
        Ok(audit::audit(&doc, "", options, &refs, audit::ui_lang(&ui)))
    })
    .await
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
            let source = approved(&path)?;
            let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "manuscript".into());
            (run(&state, source, options, ui.clone()).await?, stem)
        }
        (None, Some(text)) => (audit_scan_text(state, text, options, ui.clone()).await?, "text".to_string()),
        (None, None) => return Err(err("[audit:io] nothing to export".into())),
    };
    let content = export::export(&report, format, audit::ui_lang(&ui));
    let suffix = match format {
        ExportFormat::Csv | ExportFormat::Markdown => "references",
        _ => "scripture-index",
    };
    let ext = format.extension();
    let name = format!("{stem}-{suffix}.{ext}");
    // the save dialog waits for the user: on the blocking pool, never on a shared async worker
    crate::commands::blocking(move || {
        let Some(target) = app.dialog().file().add_filter(ext, &[ext]).set_file_name(name).blocking_save_file() else {
            return Ok(None);
        };
        let target: PathBuf = target.into_path().map_err(|e| err(e.to_string()))?;
        // Never over a file the dialog did not confirm (`approved::write_dialog_file`).
        let target = crate::commands::approved::write_dialog_file(target, ext, content.as_bytes()).map_err(|e| err(if e.starts_with('[') { e } else { format!("[audit:io] {e}") }))?;
        Ok(Some(target.to_string_lossy().into_owned()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_picked_or_dropped_manuscripts_are_read() {
        let dir = std::env::temp_dir().join(format!("audit-approve-{}", std::process::id()));
        let doc = dir.join("Predigt.docx");
        assert!(approved(doc.to_str().unwrap()).unwrap_err().to_string().contains("[audit:pick]"));
        crate::commands::approved::approve(&[doc.clone(), dir.join("id_rsa"), PathBuf::from("relative.docx"), dir.join("keys.txt.png")]);
        assert_eq!(approved(doc.to_str().unwrap()).unwrap(), doc);
        assert!(approved(dir.join("id_rsa").to_str().unwrap()).is_err(), "not a manuscript type");
        assert!(approved("relative.docx").is_err());
        assert!(approved("/etc/passwd").is_err());
    }
}
