//! Reference auditor (FEATURES N29) and scripture index (N30): thin commands over `crate::audit`.
//!
//! The manuscript is the user's own file, read locally; nothing protected is returned, so no guard
//! applies. Results are bounded (`audit::MAX_HITS`, short context excerpts).
//!
//! The UI cannot name an arbitrary file: a path is read only if the user chose it in the open
//! dialog Rust shows ([`audit_pick`]) or dropped it onto a workspace window (Rust sees the drop,
//! `windows::on_window_event` → [`approve_paths`]). A restored session asks for the file again.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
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

/// Files the user chose or dropped in this run (most recent last).
static APPROVED: Mutex<VecDeque<PathBuf>> = Mutex::new(VecDeque::new());
/// Approved files kept.
const MAX_APPROVED: usize = 32;

fn is_manuscript(path: &Path) -> bool {
    audit::extract::format_of(path).is_some()
}

/// Extensions offered in the open dialog (`src/ipc/audit.ts` › `AUDIT_EXTENSIONS`).
const PICK_EXTENSIONS: [&str; 7] = ["docx", "odt", "md", "markdown", "tex", "txt", "pdf"];

/// Records files the user picked or dropped; only manuscripts (by extension) are kept.
pub fn approve_paths(paths: &[PathBuf]) {
    let mut list = APPROVED.lock().unwrap_or_else(|e| e.into_inner());
    for p in paths.iter().filter(|p| p.is_absolute() && is_manuscript(p)) {
        list.retain(|q| q != p);
        if list.len() >= MAX_APPROVED {
            list.pop_front();
        }
        list.push_back(p.clone());
    }
}

/// The path, if the user chose or dropped it in this run.
fn approved(path: &str) -> Result<PathBuf> {
    let p = PathBuf::from(path);
    let list = APPROVED.lock().unwrap_or_else(|e| e.into_inner());
    if list.contains(&p) {
        Ok(p)
    } else {
        Err(err("[audit:pick] choose the manuscript again (open it or drop it onto the window)".into()))
    }
}

/// Open dialog for one manuscript (shown by Rust, so the chosen path is known to be the user's
/// choice). Returns the path, `None` if cancelled.
#[tauri::command]
pub async fn audit_pick(app: AppHandle, name: String) -> Result<Option<String>> {
    let name: String = name.chars().filter(|c| !c.is_control()).take(80).collect();
    let Some(file) = app.dialog().file().add_filter(name, &PICK_EXTENSIONS).blocking_pick_file() else {
        return Ok(None);
    };
    let path: PathBuf = file.into_path().map_err(|e| err(e.to_string()))?;
    if !is_manuscript(&path) {
        return Err(err("[audit:format] not a manuscript".into()));
    }
    approve_paths(std::slice::from_ref(&path));
    Ok(Some(path.to_string_lossy().into_owned()))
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
    run(&state, approved(&path)?, options, ui).await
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
            let source = approved(&path)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_picked_or_dropped_manuscripts_are_read() {
        let dir = std::env::temp_dir().join(format!("audit-approve-{}", std::process::id()));
        let doc = dir.join("Predigt.docx");
        assert!(approved(doc.to_str().unwrap()).unwrap_err().to_string().contains("[audit:pick]"));
        approve_paths(&[doc.clone(), dir.join("id_rsa"), PathBuf::from("relative.docx"), dir.join("keys.txt.png")]);
        assert_eq!(approved(doc.to_str().unwrap()).unwrap(), doc);
        assert!(approved(dir.join("id_rsa").to_str().unwrap()).is_err(), "not a manuscript type");
        assert!(approved("relative.docx").is_err());
        assert!(approved("/etc/passwd").is_err());
        // The list is bounded; the oldest choice drops out.
        let many: Vec<PathBuf> = (0..MAX_APPROVED).map(|i| dir.join(format!("m{i}.md"))).collect();
        approve_paths(&many);
        assert!(approved(doc.to_str().unwrap()).is_err());
        assert!(approved(many[MAX_APPROVED - 1].to_str().unwrap()).is_ok());
    }
}
