//! Global hotkeys of the Live Studio (1.0.0 package L, `live::hotkeys`): the window sends the
//! bindings it wants system-wide; they are registered on the main thread and unregistered when
//! the window is destroyed.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, Webview, WindowEvent};

use crate::content::{ContentError, Result};
use crate::live::hotkeys::{self, GlobalAnswer, GlobalBinding, MAX_GLOBAL};
use crate::live::WINDOW_LABEL;

/// The Live Studio window is watched for its end (once per window).
static WATCHED: AtomicBool = AtomicBool::new(false);

fn other(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

/// Unregisters the hotkeys when the Live Studio window is destroyed.
fn watch_close(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else { return };
    if WATCHED.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            WATCHED.store(false, Ordering::SeqCst);
            // Window events run on the main thread, where the OS APIs want it.
            hotkeys::clear(&handle);
        }
    });
}

/// Replaces the Live Studio's global hotkeys; answers per binding whether it is registered.
#[tauri::command]
pub async fn live_hotkeys_set(app: AppHandle, webview: Webview, bindings: Vec<GlobalBinding>) -> Result<Vec<GlobalAnswer>> {
    if webview.label() != WINDOW_LABEL {
        return Err(other("[live] command only in the Live Studio window"));
    }
    if bindings.len() > MAX_GLOBAL {
        return Err(other(format!("[live] hotkeys: more than {MAX_GLOBAL} global hotkeys")));
    }
    if bindings.iter().any(|b| b.key.len() > 64 || b.action.len() > 64) {
        return Err(other("[live] hotkeys: binding too long"));
    }
    watch_close(&app);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        // The window may have gone while this waited: register nothing then.
        let answer = if handle.get_webview_window(WINDOW_LABEL).is_some() { hotkeys::apply(&handle, &bindings) } else { Vec::new() };
        let _ = tx.send(answer);
    })
    .map_err(|e| other(e.to_string()))?;
    rx.await.map_err(|e| other(e.to_string()))
}
