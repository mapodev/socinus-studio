//! Workspace templates (PLAN-1.0.0 §4, PT2): the open dialog of "Import template…". Templates live in
//! the frontend (local storage of the workspace windows); Rust only shows the dialog and reads the
//! chosen file — capped, as UTF-8 text — so the path is known to be the user's choice. The frontend
//! checks the text against the strict template schema (`src/app/templates/file.ts`); nothing here is
//! stored, run or interpreted. Exports go through the save tickets (`save_target` + `save_text_file`).

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::commands::approved;

/// Largest template file read (the frontend's `MAX_TEMPLATE_FILE_BYTES`).
pub const MAX_TEMPLATE_FILE_BYTES: u64 = 64 * 1024;

/// A template file the user chose: its path (for the next dialog) and its text.
#[derive(Serialize, Debug, PartialEq)]
pub struct PickedTemplate {
    pub path: String,
    pub text: String,
}

fn is_template_file(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("json"))
}

/// Reads a chosen template file: a regular file of at most [`MAX_TEMPLATE_FILE_BYTES`], UTF-8.
fn read_template(path: &Path) -> Result<String, String> {
    let bytes = crate::fileio::read_capped(path, MAX_TEMPLATE_FILE_BYTES).map_err(|e| {
        if crate::fileio::is_too_large(&e) {
            "[template-size] the template file is too large".to_string()
        } else {
            format!("[template-io] {e}")
        }
    })?;
    String::from_utf8(bytes).map_err(|_| "[template-json] the template file is not a text file".to_string())
}

/// Shows the open dialog for a template file (`.json`), opened at `hint` (a file or folder the UI
/// names: the file last exported or imported; only sets where the dialog opens). Returns the file's
/// path and text, `None` if cancelled. Only workspace windows may call it.
#[tauri::command]
pub async fn template_pick(app: AppHandle, webview: Webview, hint: Option<String>) -> Result<Option<PickedTemplate>, String> {
    if !crate::windows::is_workspace_label(webview.label()) {
        return Err("command only allowed in a workspace window".into());
    }
    // The dialog waits for the user: on the blocking pool, never on a shared async worker.
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = approved::start_at(app.dialog().file().add_filter("JSON", &["json"]), hint.as_deref(), is_template_file);
        let Some(picked) = dialog.blocking_pick_file() else {
            return Ok(None);
        };
        let path: PathBuf = picked.into_path().map_err(|e| format!("[template-io] {e}"))?;
        let text = read_template(&path)?;
        Ok(Some(PickedTemplate { path: path.to_string_lossy().into_owned(), text }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str, bytes: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sozzini-templates-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn reads_a_small_utf8_template_file() {
        let path = temp("mine.json", "{\"format\":\"socinus-studio-template\",\"name\":\"Römer\"}".as_bytes());
        assert_eq!(read_template(&path).unwrap(), "{\"format\":\"socinus-studio-template\",\"name\":\"Römer\"}");
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn refuses_large_binary_and_missing_files() {
        let big = temp("big.json", &vec![b' '; MAX_TEMPLATE_FILE_BYTES as usize + 1]);
        assert!(read_template(&big).unwrap_err().starts_with("[template-size]"));
        let at_cap = temp("cap.json", &vec![b' '; MAX_TEMPLATE_FILE_BYTES as usize]);
        assert!(read_template(&at_cap).is_ok(), "exactly the cap is read");
        let binary = temp("bin.json", &[0xff, 0xfe, 0x00, 0x7b]);
        assert!(read_template(&binary).unwrap_err().starts_with("[template-json]"));
        assert!(read_template(&std::env::temp_dir().join("sozzini-no-such-template.json")).unwrap_err().starts_with("[template-io]"));
        // A folder is no template file.
        assert!(read_template(&std::env::temp_dir()).is_err());
        for p in [big, at_cap, binary] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn the_dialog_preselects_json_files_only() {
        assert!(is_template_file(Path::new("/x/Exegesis.json")));
        assert!(is_template_file(Path::new("/x/A.JSON")));
        assert!(!is_template_file(Path::new("/x/secret.txt")));
        assert!(!is_template_file(Path::new("/x/json")));
    }

    #[test]
    fn the_cap_matches_the_frontend() {
        let ts = include_str!("../../../src/app/templates/file.ts");
        assert!(ts.contains("MAX_TEMPLATE_FILE_BYTES = 64 * 1024;"), "keep the caps in step");
        assert_eq!(MAX_TEMPLATE_FILE_BYTES, 64 * 1024);
    }
}
