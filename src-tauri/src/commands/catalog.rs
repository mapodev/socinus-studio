//! Module catalogue (V040 F6, ADR 0007, `modules::catalog`). `catalog_list` never touches the
//! network; `catalog_refresh` and `catalog_download` are the only commands that do, and the UI calls
//! them only from the user's click in Module Manager › Catalogue. One network operation at a time.
//! The UI names a catalogue id only; addresses are built and checked in Rust.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{Emitter, State};

use crate::commands::modules::{ModulesState, PROGRESS_EVENT};
use crate::content::{ContentError, Result};
use crate::modules::catalog::{self, net::Http, CatalogView};
use crate::modules::import::{self, Progress, StageResult};
use crate::modules::{self, ModuleError};
use crate::AppState;

/// Event of a running download (payload [`DownloadProgress`]).
pub const DOWNLOAD_EVENT: &str = "catalog://progress";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub id: String,
    pub received: u64,
    pub total: Option<u64>,
}

static BUSY: AtomicBool = AtomicBool::new(false);

/// Held while a refresh or download runs; a second one is refused.
struct Busy;

impl Busy {
    fn take() -> Result<Busy> {
        if BUSY.swap(true, Ordering::SeqCst) {
            return Err(ModuleError::new("busy", "a catalogue download is already running").into());
        }
        Ok(Busy)
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ContentError::Other(format!("[module:io] {e}")))?
}

/// The current catalogue (last refresh or the bundled snapshot). Offline; read and parsed on the
/// blocking pool (a refreshed cache holds every source's index).
#[tauri::command]
pub async fn catalog_list() -> Result<CatalogView> {
    let dir = modules::store()?.dir.clone();
    blocking(move || Ok(catalog::view(&dir))).await
}

/// Fetches the source indexes again (user click).
#[tauri::command]
pub async fn catalog_refresh() -> Result<CatalogView> {
    let busy = Busy::take()?;
    let dir = modules::store()?.dir.clone();
    blocking(move || {
        let _busy = busy;
        let http = Http::new()?;
        Ok(catalog::refresh(&dir, &http, modules::now_ms())?)
    })
    .await
}

/// Downloads one catalogue module and stages it (user click); the UI installs the preview with
/// `modules_commit` like a manual import.
#[tauri::command]
pub async fn catalog_download(app: tauri::AppHandle, state: State<'_, AppState>, modules_state: State<'_, ModulesState>, id: String) -> Result<StageResult> {
    if id.len() > 100 {
        return Err(ModuleError::new("not-found", "not in the catalogue").into());
    }
    let busy = Busy::take()?;
    let store = modules::store()?;
    let content = state.store().ok();
    let pending = modules_state.pending.clone();
    blocking(move || {
        let _busy = busy;
        let http = Http::new()?;
        let stage_app = app.clone();
        let emit: import::ProgressFn = Arc::new(move |p: Progress| {
            let _ = stage_app.emit(PROGRESS_EVENT, p);
        });
        let mut last = 0u64;
        let mut progress = |received: u64, total: Option<u64>| {
            // About every 256 KB, and at the end.
            if received - last >= 256 * 1024 || total == Some(received) {
                last = received;
                let _ = app.emit(DOWNLOAD_EVENT, DownloadProgress { id: id.clone(), received, total });
            }
        };
        let refs = modules::canon::ref_editions_opt(content.as_deref());
        Ok(catalog::download(&store, &pending, &http, &id, &refs, &mut progress, emit)?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_network_operation_at_a_time() {
        let first = Busy::take().expect("free");
        assert!(Busy::take().is_err(), "second refused");
        drop(first);
        assert!(Busy::take().is_ok(), "free again (also after errors)");
    }

    #[test]
    fn the_web_view_gets_no_network_permission() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let csp = conf["app"]["security"]["csp"].as_str().unwrap();
        let connect = csp.split(';').find(|d| d.trim().starts_with("connect-src")).unwrap();
        assert!(!connect.contains("https:") && !connect.contains("crosswire") && !connect.contains("ebible"), "{connect}");
        let caps = include_str!("../../capabilities/default.json");
        assert!(!caps.contains("http:") && !caps.contains("crosswire") && !caps.contains("ebible"));
    }
}
