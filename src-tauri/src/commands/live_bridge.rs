//! Commands of the bridge for studio content on air (`docs/livestream/PLAN.md` §13.3 "Channels
//! (S1)", ADR 0013). The Live Studio cannot emit events (capability `live`), so both directions go
//! through Rust; state and bounds are in `live::bridge`.
//!
//! - Workspace windows only: [`live_send`] (a message to the Live Studio, event `live:item`),
//!   [`live_state`] (its last published state) and [`live_media_put`] (a PNG/JPEG into the media
//!   library), plus the debug-only [`qa_guard_units`].
//! - The Live Studio only: [`live_take_pending`] (unacknowledged messages) and [`live_publish`]
//!   (its state, relayed as `live:state` to the workspace windows).
//!
//! Nothing here reads protected text: messages and states are the windows' own data, checked and
//! bounded; quote references stay references (PLAN §13.4).

use std::sync::atomic::Ordering;
use std::time::Instant;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Webview, WindowEvent};

use crate::content::{ContentError, Result};
use crate::live::bridge::{self, bridge, Emit, Item, State};
use crate::live::media::{self, MediaItem};
use crate::live::{LiveState, WINDOW_LABEL};

/// Event to the Live Studio: a message of a workspace window (`Item`: `seq` and `message`).
pub const EV_ITEM: &str = "live:item";
/// Event to every workspace window: the Live Studio's state (`State`), or null when it closed.
pub const EV_STATE: &str = "live:state";
/// Request header of [`live_media_put`] with the picture's name (`encodeURIComponent`).
pub const NAME_HEADER: &str = "x-media-name";

fn other(msg: impl Into<String>) -> ContentError {
    ContentError::Other(msg.into())
}

/// Workspace windows only (`main`, `win-<n>`).
pub fn require_workspace(label: &str) -> Result<()> {
    if crate::windows::is_workspace_label(label) {
        Ok(())
    } else {
        Err(other("[live] bridge: command only in a workspace window"))
    }
}

/// The Live Studio only.
pub fn require_live(label: &str) -> Result<()> {
    if label == WINDOW_LABEL {
        Ok(())
    } else {
        Err(other("[live] bridge: command only in the Live Studio window"))
    }
}

/// Answer of [`live_send`].
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    pub seq: u64,
    /// The Live Studio exists (it may still be loading: it takes the message at start then).
    pub window_open: bool,
}

/// Sends a message to the Live Studio (PLAN §13.3): checked and bounded (`bridge::check_message`),
/// numbered, kept until acknowledged, and emitted as `live:item` when the Live Studio is open. With
/// `open`, a closed Live Studio is opened first (a refused message opens nothing).
#[tauri::command]
pub async fn live_send(app: AppHandle, webview: Webview, message: Value, open: bool) -> Result<Sent> {
    require_workspace(webview.label())?;
    let (message, bytes) = bridge::check_message(message)?;
    bridge().lock().allow_send(Instant::now())?;
    if open && app.get_webview_window(WINDOW_LABEL).is_none() {
        let handle = app.clone();
        crate::commands::live::live_open(app.clone(), handle.state::<LiveState>(), None).await?;
    }
    // Numbered and emitted under one lock (never taken on the main thread), so events leave in
    // sequence order and the Live Studio can ignore what it applied already.
    let _order = bridge::ITEM_ORDER.lock();
    let item = bridge().lock().keep(message, bytes, Instant::now());
    let window_open = app.get_webview_window(WINDOW_LABEL).is_some();
    if window_open {
        if let Err(e) = app.emit_to(WINDOW_LABEL, EV_ITEM, &item) {
            // Kept anyway: the Live Studio takes it with `live_take_pending`.
            log::warn!("live: bridge item {} not emitted: {e}", item.seq);
        }
    }
    Ok(Sent { seq: item.seq, window_open })
}

/// The unacknowledged messages after `after` (the last sequence number the Live Studio applied;
/// 0 at start), oldest first (at most 4 MB). They stay until a `live_publish` acknowledges them.
#[tauri::command]
pub async fn live_take_pending(app: AppHandle, webview: Webview, after: Option<u64>) -> Result<Vec<Item>> {
    require_live(webview.label())?;
    watch_close(&app);
    crate::commands::blocking(move || Ok(bridge().lock().pending(after.unwrap_or(0), Instant::now()))).await
}

/// The Live Studio's state (labels only): cut and bounded (`State::clean`), its `ack` acknowledges
/// messages, kept for `live_state` and relayed as `live:state`, at most 10 events per second with
/// the last state of a burst always delivered.
#[tauri::command]
pub async fn live_publish(app: AppHandle, webview: Webview, state: State) -> Result<()> {
    require_live(webview.label())?;
    let state = state.clean()?;
    if app.get_webview_window(WINDOW_LABEL).is_none() {
        // A publish of a window that is closing: its state would outlive it.
        return Ok(());
    }
    watch_close(&app);
    let emit = bridge().lock().publish(state, Instant::now());
    match emit {
        Emit::Now => emit_state(&app),
        Emit::Later(wait) => {
            let handle = app.clone();
            let spawned = std::thread::Builder::new().name("live-state".into()).spawn(move || {
                std::thread::sleep(wait);
                bridge().lock().timer_fired(Instant::now());
                emit_state(&handle);
            });
            if spawned.is_err() {
                bridge().lock().timer_fired(Instant::now());
                emit_state(&app);
            }
        }
        Emit::Skip => {}
    }
    Ok(())
}

/// The Live Studio's last state for a panel that opens later; `None` when no Live Studio exists
/// (checked now) or it has not published yet.
#[tauri::command]
pub fn live_state(app: AppHandle, webview: Webview) -> Result<Option<State>> {
    require_workspace(webview.label())?;
    if app.get_webview_window(WINDOW_LABEL).is_none() {
        return Ok(None);
    }
    Ok(bridge().lock().state())
}

/// Puts a picture into the media library (raw body; PLAN §13.3 "Pictures", map snapshots): PNG or
/// JPEG of at most 16 MB, checked like an import and stored once. The optional header
/// `x-media-name` (URI-encoded) names it in the library. Returns the item (its id goes into a run
/// entry); a refused picture is an error with the reason.
#[tauri::command]
pub async fn live_media_put(app: AppHandle, webview: Webview, request: tauri::ipc::Request<'_>) -> Result<MediaItem> {
    require_workspace(webview.label())?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(other("[live] bridge: live_media_put expects raw bytes"));
    };
    if bytes.len() > media::MAX_PUT_BYTES {
        return Err(other(format!("[live] media: tooLarge (at most {} MB)", media::MAX_PUT_BYTES / (1024 * 1024))));
    }
    bridge().lock().allow_put(Instant::now())?;
    let name = request.headers().get(NAME_HEADER).and_then(|v| v.to_str().ok()).map(percent_decode).unwrap_or_default();
    let bytes = bytes.clone();
    let dir = app.path().app_data_dir().map_err(|e| other(e.to_string()))?.join(media::DIR_NAME);
    crate::commands::blocking(move || {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        let mut result = media::import_bytes(&dir, &name, &bytes, now)?;
        if let Some(item) = result.added.pop().or_else(|| result.existing.pop()) {
            return Ok(item);
        }
        let reason = result.failed.first().map_or_else(|| "unreadable".to_string(), |f| serde_json::to_value(f.reason).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default());
        Err(other(format!("[live] media: {reason}")))
    })
    .await
}

/// Guard counters for the acceptance checks (PLAN §13.5): units in the export, dossier-read and
/// dossier-export counters. Debug builds only; release builds refuse.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QaGuardUnits {
    pub export: u32,
    pub dossier: u32,
    pub dossier_export: u32,
}

#[tauri::command]
pub async fn qa_guard_units(webview: Webview) -> Result<QaGuardUnits> {
    require_workspace(webview.label())?;
    #[cfg(debug_assertions)]
    {
        crate::commands::blocking(|| {
            let (export, dossier, dossier_export) = crate::guard::qa_units();
            Ok(QaGuardUnits { export, dossier, dossier_export })
        })
        .await
    }
    #[cfg(not(debug_assertions))]
    {
        Err(other("[live] qa_guard_units: debug builds only"))
    }
}

/// Emits the latest state to every workspace window (in order: the last event is the latest);
/// null when no Live Studio exists. Never called on the main thread.
fn emit_state(app: &AppHandle) {
    let _order = bridge::STATE_ORDER.lock();
    let state = if app.get_webview_window(WINDOW_LABEL).is_some() { bridge().lock().state() } else { None };
    for label in app.webview_windows().into_keys().filter(|l| crate::windows::is_workspace_label(l)) {
        let _ = app.emit_to(tauri::EventTarget::webview_window(label), EV_STATE, &state);
    }
}

/// Watches the current Live Studio window once (from its first take or publish; `live.rs` builds
/// the window and is not this package's file). Starting to watch drops a state an earlier window
/// left; when the window is gone, its state is dropped and the workspace windows get `live:state`
/// null (emitted off the main thread, where window events run).
fn watch_close(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else { return };
    if bridge::WATCHED.swap(true, Ordering::SeqCst) {
        return;
    }
    bridge().lock().closed();
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            bridge::WATCHED.store(false, Ordering::SeqCst);
            bridge().lock().closed();
            let handle = handle.clone();
            tauri::async_runtime::spawn_blocking(move || emit_state(&handle));
        }
    });
    // Gone before the watcher was in place: watch the next window instead.
    if app.get_webview_window(WINDOW_LABEL).is_none() {
        bridge::WATCHED.store(false, Ordering::SeqCst);
    }
}

/// Decodes `%XX` escapes (`encodeURIComponent`); invalid UTF-8 becomes U+FFFD.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        match (b[i], b.get(i + 1).copied().and_then(hex), b.get(i + 2).copied().and_then(hex)) {
            (b'%', Some(h), Some(l)) => {
                out.push((h * 16 + l) as u8);
                i += 3;
            }
            (c, _, _) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::command_allowed;

    /// PLAN §13.5 S1 no. 5: the Live Studio may call `live_take_pending`, `live_publish`,
    /// `slides_list` and `slides_load`, and nothing else new; workspace windows the rest. The
    /// handler's allow-list and the commands' own window checks agree.
    #[test]
    fn bridge_commands_check_the_window() {
        for c in ["live_take_pending", "live_publish", "slides_list", "slides_load"] {
            assert!(command_allowed("live", c), "{c}");
        }
        for c in ["live_send", "live_state", "live_media_put", "qa_guard_units", "slides_save", "slides_delete", "slides_quotes", "slides_headings", "slides_export_write"] {
            assert!(!command_allowed("live", c), "{c}");
        }
        for label in ["main", "win-2"] {
            assert!(require_workspace(label).is_ok());
            assert!(require_live(label).is_err(), "{label} may not take or publish");
        }
        assert!(require_live("live").is_ok());
        for label in ["live", "present", "prompter", "quick", "backup-quit", "Live", "win-x", ""] {
            assert!(require_workspace(label).is_err(), "{label}");
        }
        for label in ["present", "prompter", "quick", "backup-quit", "Live", ""] {
            for c in ["live_send", "live_take_pending", "live_publish", "live_state", "live_media_put", "qa_guard_units", "slides_load"] {
                assert!(!command_allowed(label, c), "{label} {c}");
            }
        }
    }

    #[test]
    fn media_names_are_percent_decoded() {
        assert_eq!(percent_decode("Atlas%20%E2%80%93%20Rak%C3%B3w"), "Atlas – Raków");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz%4"), "%zz%4");
        assert_eq!(percent_decode("%FF"), "\u{FFFD}");
    }

    #[cfg(debug_assertions)]
    #[test]
    fn qa_guard_units_reads_the_counters_in_debug_builds() {
        let (export, _, _) = crate::guard::qa_units();
        crate::guard::PendingExport::for_test(3).commit().unwrap();
        assert_eq!(crate::guard::qa_units().0, export + 3);
    }
}
