//! The App Sandbox of the Mac App Store edition (`crate::sandbox`, docs/STORES.md): whether the app
//! runs in it, which folders picked in an earlier run could not be restored, and which folders the
//! settings name without the access to them (restored from another edition's backup).

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::sandbox::{self, Problem, Reason};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxStatus {
    /// Runs in the App Sandbox (the UI words some choices differently, e.g. the sync file pick).
    pub active: bool,
    /// Folders of features that are in use and could not be restored at start, or that the
    /// settings name without access to them; the UI asks the user to choose them again.
    pub problems: Vec<Problem>,
}

#[tauri::command]
pub fn sandbox_status(app: AppHandle) -> SandboxStatus {
    let active = sandbox::active();
    let problems = match app.path().app_data_dir() {
        Ok(dir) if active => {
            let mut problems: Vec<Problem> = sandbox::problems().into_iter().filter(|p| in_use(&dir, &p.key)).collect();
            for (key, place) in places_in_use(&app, &dir) {
                if !problems.iter().any(|p| p.key == key) && !sandbox::granted(&dir, key, &place) {
                    problems.push(Problem { key: key.to_string(), path: place.to_string_lossy().into_owned(), reason: Reason::NotGranted, now: None });
                }
            }
            problems
        }
        _ => Vec::new(),
    };
    SandboxStatus { active, problems }
}

/// Whether the feature that keeps the place under `key` is switched on: a mirror or automatic
/// backup that is off keeps its folder for later, which is no reason for a notice.
fn in_use(data_dir: &Path, key: &str) -> bool {
    match key {
        sandbox::MIRROR => crate::user::mirror::load(data_dir).config.enabled,
        sandbox::BACKUP => crate::user::autobackup::load(data_dir).config.enabled,
        _ => true,
    }
}

/// The places the switched-on features name now: the sync file, the Markdown folder, the folder
/// of automatic backups, a chosen recording folder (the default one, in Movies, needs no grant).
fn places_in_use(app: &AppHandle, data_dir: &Path) -> Vec<(&'static str, PathBuf)> {
    let mut out = Vec::new();
    if let Some(file) = app.try_state::<crate::sync::runtime::SyncState>().and_then(|s| s.status().file) {
        out.push((sandbox::SYNC, PathBuf::from(file)));
    }
    let mirror = crate::user::mirror::load(data_dir).config;
    if let (true, Some(folder)) = (mirror.enabled, mirror.folder) {
        out.push((sandbox::MIRROR, PathBuf::from(folder)));
    }
    let auto = crate::user::autobackup::load(data_dir).config;
    if let (true, Some(folder)) = (auto.enabled, auto.folder) {
        out.push((sandbox::BACKUP, PathBuf::from(folder)));
    }
    if let (folder, false) = crate::live::record::target_folder(data_dir, Path::new("")) {
        out.push((sandbox::RECORDINGS, folder));
    }
    out
}
