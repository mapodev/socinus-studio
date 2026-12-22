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
    let handle = app.clone();
    watch_once(
        &WATCHED,
        || app.get_webview_window(WINDOW_LABEL).is_some(),
        || {
            window.on_window_event(move |event| {
                if matches!(event, WindowEvent::Destroyed) {
                    WATCHED.store(false, Ordering::SeqCst);
                    // Window events run on the main thread, where the OS APIs want it.
                    hotkeys::clear(&handle);
                }
            });
        },
    );
}

/// Installs the watcher of the current window unless one is in place (`watched`). A window gone
/// before its watcher was in place never reports its end: the flag is dropped again, so the next
/// window gets a watcher (QA1 #15; as `live_bridge::watch_close`).
fn watch_once(watched: &AtomicBool, exists: impl Fn() -> bool, watch: impl FnOnce()) {
    if watched.swap(true, Ordering::SeqCst) {
        return;
    }
    watch();
    if !exists() {
        watched.store(false, Ordering::SeqCst);
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_gone_before_its_watcher_leaves_the_next_one_watched() {
        let watched = AtomicBool::new(false);
        let mut installed = 0;
        // Destroyed between the lookup and the listener: its end is never reported.
        watch_once(&watched, || false, || installed += 1);
        assert!(!watched.load(Ordering::SeqCst), "the next window must get a watcher");
        watch_once(&watched, || true, || installed += 1);
        assert!(watched.load(Ordering::SeqCst));
        watch_once(&watched, || true, || installed += 1);
        assert_eq!(installed, 2, "one watcher per window");
    }
}
