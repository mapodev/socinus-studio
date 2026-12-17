//! Commands of the Live Studio (`docs/livestream/PLAN.md` §6.2 "IPC"). The window (label `live`)
//! may call only the `live_*` commands, the bounded Bible reads and the guarded quote
//! (`commands::WINDOW_COMMANDS`); workspace windows open it and send verses with `live_open`.
//!
//! Stream keys go one way: `live_key_set` writes them to the keychain, nothing returns them;
//! `live_start` reads them in Rust when connecting.

use std::path::PathBuf;
use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::commands::slides::{guarded_quote, QuoteText};
use crate::content::{ContentError, Result};
use crate::guard::ExportKind;
use crate::live::config::{self, LiveConfig, Preset};
use crate::live::flv::StreamMeta;
use crate::live::keys::{self, Keychain};
use crate::live::rtmp::Target;
use crate::live::session::{DestinationSpec, Hooks, OutputFormat, Session, SessionStatus};
use crate::live::{platform, LiveCue, LiveState, Platform, WINDOW_LABEL};
use crate::AppState;

/// Event to the Live Studio: verses sent from a workspace window.
pub const EV_CUE: &str = "live:cue";
/// Event to the Live Studio: a destination (re)connected and needs a key frame.
pub const EV_KEYFRAME: &str = "live:keyframe";
/// Event to the Live Studio: the user wants to close it while on air (it asks, then `live_close`).
pub const EV_CLOSE_REQUESTED: &str = "live:close-requested";

const WINDOW_TITLE: &str = "Socinus Studio – Live";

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

fn identifier(app: &AppHandle) -> String {
    app.config().identifier.clone()
}

fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    app.path().app_data_dir().map_err(|e| other(e.to_string()))
}

/// Opens (or focuses) the Live Studio; with `cue`, the verses go on its lower third.
#[tauri::command]
pub async fn live_open(app: AppHandle, state: State<'_, LiveState>, cue: Option<LiveCue>) -> Result<()> {
    let cue = cue.and_then(LiveCue::sanitize);
    if let Some(existing) = app.get_webview_window(WINDOW_LABEL) {
        if let Some(cue) = cue {
            app.emit_to(WINDOW_LABEL, EV_CUE, cue).map_err(|e| other(e.to_string()))?;
        }
        let _ = existing.unminimize();
        existing.set_focus().map_err(|e| other(e.to_string()))?;
        return Ok(());
    }
    *state.cue.lock() = cue;
    // A close confirmed for an earlier window never lets this one close unasked.
    state.close_confirmed.store(false, Ordering::SeqCst);
    let window = WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::App("live.html".into()))
        .on_new_window(crate::navlock::deny_new_window)
        .title(WINDOW_TITLE)
        .inner_size(1280.0, 820.0)
        .min_inner_size(980.0, 640.0)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        // The stream must not freeze when the window is covered or minimised (macOS 14+, PLAN §5).
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .focused(true)
        .build()
        .map_err(|e| other(e.to_string()))?;
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        // On air the window asks first (translated, in the page); quitting the app does not ask
        // (the exit stops the session, bounded, `LiveState::shutdown`).
        WindowEvent::CloseRequested { api, .. } => {
            let state = handle.state::<LiveState>();
            if state.is_active() && !state.close_confirmed.load(Ordering::SeqCst) && !crate::windows::is_quitting(&handle) {
                api.prevent_close();
                let _ = handle.emit_to(WINDOW_LABEL, EV_CLOSE_REQUESTED, ());
            }
        }
        WindowEvent::Destroyed => {
            // Closing the window ends the stream (and cancels a start under way).
            let state = handle.state::<LiveState>();
            state.close_confirmed.store(false, Ordering::SeqCst);
            state.stop_in_background();
        }
        _ => {}
    });
    Ok(())
}

/// The verses sent before the window was ready (once).
#[tauri::command]
pub fn live_take_cue(webview: Webview, state: State<'_, LiveState>) -> Result<Option<LiveCue>> {
    require_live(&webview)?;
    Ok(state.cue.lock().take())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetInfo {
    pub preset: Preset,
    pub server: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSettings {
    pub config: LiveConfig,
    /// Destinations with a stored key (the keys themselves never leave Rust).
    pub keys: Vec<String>,
    pub presets: Vec<PresetInfo>,
    pub platform: Platform,
    /// Destinations whose server URL carried the stream key: it went to the keychain, the URL
    /// was saved without it (the UI says so once).
    pub moved_keys: Vec<String>,
}

fn settings_of(app: &AppHandle, config: LiveConfig, moved_keys: Vec<String>) -> LiveSettings {
    let id = identifier(app);
    let keys = config.destinations.iter().filter(|d| keys::has_key(&Keychain, &id, &d.id)).map(|d| d.id.clone()).collect();
    let presets = [Preset::Youtube, Preset::Tiktok, Preset::Custom].into_iter().map(|p| PresetInfo { preset: p, server: p.default_server() }).collect();
    LiveSettings { config, keys, presets, platform: platform(), moved_keys }
}

#[tauri::command]
pub async fn live_settings(app: AppHandle, webview: Webview) -> Result<LiveSettings> {
    require_live(&webview)?;
    let dir = data_dir(&app)?;
    crate::commands::blocking(move || {
        let cfg = config::load(&dir, &Keychain, &identifier(&app));
        Ok(settings_of(&app, cfg, Vec::new()))
    })
    .await
}

/// Saves the destinations; a key pasted into a server URL moves to the keychain, and the key of
/// a destination that is gone is deleted.
#[tauri::command]
pub async fn live_settings_set(app: AppHandle, webview: Webview, config: LiveConfig) -> Result<LiveSettings> {
    require_live(&webview)?;
    let dir = data_dir(&app)?;
    crate::commands::blocking(move || {
        let id = identifier(&app);
        let previous = config::load(&dir, &Keychain, &id);
        let (cfg, moved) = config::store(&dir, config, &previous, &Keychain, &id)?;
        Ok(settings_of(&app, cfg, moved))
    })
    .await
}

/// Stores the stream key of a destination in the keychain (write-only).
#[tauri::command]
pub async fn live_key_set(app: AppHandle, webview: Webview, destination: String, key: String) -> Result<()> {
    require_live(&webview)?;
    let id = identifier(&app);
    crate::commands::blocking(move || Ok(keys::store_key(&Keychain, &id, &destination, &key)?)).await
}

#[tauri::command]
pub async fn live_key_delete(app: AppHandle, webview: Webview, destination: String) -> Result<()> {
    require_live(&webview)?;
    let id = identifier(&app);
    crate::commands::blocking(move || Ok(keys::delete_key(&Keychain, &id, &destination)?)).await
}

/// One encoded picture format of the session.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputRequest {
    pub format: OutputFormat,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_kbps: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub outputs: Vec<OutputRequest>,
    pub audio_kbps: u32,
    pub sample_rate: u32,
    pub channels: u32,
    /// Destination ids to stream to (enabled destinations of `live.json`).
    pub destinations: Vec<String>,
}

/// Checks the encoder settings the window announces (they end up in `onMetaData`).
pub fn check_start(request: &StartRequest) -> Result<Vec<(OutputFormat, StreamMeta)>> {
    if request.outputs.is_empty() || request.outputs.len() > 2 {
        return Err(other("[live] one or two outputs"));
    }
    if !matches!(request.sample_rate, 44_100 | 48_000) || !matches!(request.channels, 1 | 2) || !(32..=512).contains(&request.audio_kbps) {
        return Err(other("[live] unsupported audio settings"));
    }
    let mut out = Vec::new();
    for o in &request.outputs {
        let size_ok = (160..=3840).contains(&o.width) && (160..=3840).contains(&o.height) && o.width % 2 == 0 && o.height % 2 == 0;
        if !size_ok || !(1.0..=60.0).contains(&o.fps) || !(300..=51_000).contains(&o.video_kbps) {
            return Err(other("[live] unsupported video settings"));
        }
        if out.iter().any(|(f, _)| *f == o.format) {
            return Err(other("[live] duplicate output"));
        }
        out.push((
            o.format,
            StreamMeta { width: o.width, height: o.height, fps: o.fps, video_kbps: o.video_kbps, audio_kbps: request.audio_kbps, sample_rate: request.sample_rate, channels: request.channels },
        ));
    }
    Ok(out)
}

/// Starts streaming: destinations connect at once and wait for the first key frame.
#[tauri::command]
pub async fn live_start(app: AppHandle, webview: Webview, request: StartRequest) -> Result<()> {
    require_live(&webview)?;
    let outputs = check_start(&request)?;
    let dir = data_dir(&app)?;
    let id = identifier(&app);
    let handle = app.clone();
    crate::commands::blocking(move || {
        let state = handle.state::<LiveState>();
        // Reserved under the lock until the session is installed (or the start fails).
        let start = state.begin_start()?;
        let cfg = config::load(&dir, &Keychain, &id);
        let mut specs = Vec::new();
        for d in cfg.destinations.iter().filter(|d| d.enabled && request.destinations.contains(&d.id)) {
            if d.server.is_empty() {
                return Err(other(format!("[live] {}: no server URL", d.name)));
            }
            let key = keys::load_key(&Keychain, &id, &d.id).ok_or_else(|| other(format!("[live] {}: no stream key", d.name)))?;
            specs.push(DestinationSpec { id: d.id.clone(), output: d.output, target: Target::new(&d.server, &key)? });
        }
        if specs.is_empty() {
            return Err(other("[live] no destination selected"));
        }
        let emitter = handle.clone();
        let hooks = Hooks::network(Box::new(move || {
            let _ = emitter.emit_to(WINDOW_LABEL, EV_KEYFRAME, ());
        }));
        let session = Session::start(&outputs, specs, hooks)?;
        Ok(start.finish(session)?)
    })
    .await
}

/// Takes one batch of encoded chunks (raw body, format of `src/live/batch.ts`).
#[tauri::command]
pub async fn live_push(webview: Webview, state: State<'_, LiveState>, request: tauri::ipc::Request<'_>) -> Result<()> {
    require_live(&webview)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(other("[live] live_push expects raw bytes"));
    };
    state.with_session(|session| session.push_batch(bytes)).ok_or_else(|| other("[live] not live"))??;
    Ok(())
}

/// Stops streaming (clean unpublish on every destination).
#[tauri::command]
pub async fn live_stop(webview: Webview, state: State<'_, LiveState>) -> Result<()> {
    require_live(&webview)?;
    let session = state.take();
    if let Some(session) = session {
        crate::commands::blocking(move || {
            session.stop();
            Ok(())
        })
        .await?;
    }
    Ok(())
}

/// Closes the Live Studio after the user confirmed it while on air: the stream is stopped first
/// (clean unpublish, bounded), then the window closes without asking again.
#[tauri::command]
pub async fn live_close(webview: Webview, state: State<'_, LiveState>) -> Result<()> {
    require_live(&webview)?;
    // Set before the stop: a second close during the stop finds it set too, and the window's
    // `Destroyed` clears it after whichever close came last (a new window clears it as well).
    state.close_confirmed.store(true, Ordering::SeqCst);
    if let Some(session) = state.take() {
        crate::commands::blocking(move || {
            session.stop();
            Ok(())
        })
        .await?;
    }
    webview.window().close().map_err(|e| other(e.to_string()))
}

/// Health of the running session (`None` when not live).
#[tauri::command]
pub fn live_status(webview: Webview, state: State<'_, LiveState>) -> Result<Option<SessionStatus>> {
    require_live(&webview)?;
    Ok(state.with_session(|s| s.status()))
}

/// A work quote put on air: through the export rule as `ExportKind::Stream` (PLAN §3).
#[tauri::command]
pub async fn live_quote(app_state: State<'_, AppState>, webview: Webview, work_id: i64, block_id: i64, start: Option<u32>, end: Option<u32>) -> Result<QuoteText> {
    require_live(&webview)?;
    let store = app_state.store()?;
    crate::commands::blocking(move || guarded_quote(&store, ExportKind::Stream, work_id, block_id, start, end)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> StartRequest {
        StartRequest {
            outputs: vec![OutputRequest { format: OutputFormat::Landscape, width: 1280, height: 720, fps: 30.0, video_kbps: 4500 }],
            audio_kbps: 160,
            sample_rate: 48_000,
            channels: 2,
            destinations: vec!["youtube".into()],
        }
    }

    #[test]
    fn start_settings_are_checked() {
        let meta = check_start(&request()).unwrap();
        assert_eq!(meta[0].1.width, 1280);
        assert_eq!(meta[0].1.audio_kbps, 160);
        let mut r = request();
        r.outputs.push(OutputRequest { format: OutputFormat::Portrait, width: 1080, height: 1920, fps: 30.0, video_kbps: 8000 });
        assert_eq!(check_start(&r).unwrap().len(), 2, "dual output fits the request");
        let mut r = request();
        r.outputs[0].width = 1281;
        assert!(check_start(&r).is_err());
        let mut r = request();
        r.outputs[0].fps = 120.0;
        assert!(check_start(&r).is_err());
        let mut r = request();
        r.sample_rate = 22_050;
        assert!(check_start(&r).is_err());
        let mut r = request();
        r.outputs.push(OutputRequest { format: OutputFormat::Landscape, width: 1280, height: 720, fps: 30.0, video_kbps: 4500 });
        assert!(check_start(&r).is_err(), "two landscape outputs");
        let mut r = request();
        r.outputs.clear();
        assert!(check_start(&r).is_err());
    }
}
