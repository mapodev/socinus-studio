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
use crate::live::session::{DestState, DestinationSpec, Hooks, OutputFormat, OutputSpec, Session, SessionStatus};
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
        .focused(!crate::shots::enabled())
        .visible(!crate::shots::enabled())
        // Screenshot mode: no title bar, so the page fills the web view the snapshot is taken of.
        .decorations(!crate::shots::enabled())
        .build()
        .map_err(|e| other(e.to_string()))?;
    // Screenshot mode (debug builds): shown the quiet way, like the workspace windows.
    if crate::shots::enabled() {
        crate::shots::present(&window);
    }
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        // On air the window asks first (translated, in the page); quitting the app does not ask
        // (the exit stops the session, bounded, `LiveState::shutdown`).
        WindowEvent::CloseRequested { api, .. } => {
            let state = handle.state::<LiveState>();
            if state.is_active() && !state.close_confirmed.load(Ordering::SeqCst) && !crate::windows::is_quitting(&handle) {
                api.prevent_close();
                log::info!("live: close held while a session runs; asking the Live Studio");
                let _ = handle.emit_to(WINDOW_LABEL, EV_CLOSE_REQUESTED, ());
                // A page that does not answer is hung: Rust closes it after a bound.
                crate::live::exit::watch_close(&handle);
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
    let keys = stored_keys(&config, &Keychain, &id);
    let presets = Preset::ALL.into_iter().map(|p| PresetInfo { preset: p, server: p.default_server() }).collect();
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
/// a destination that is gone is deleted. While live, the running session follows: destinations
/// turned on, added or changed (re)start, those turned off or removed stop ([`session_changes`]).
#[tauri::command]
pub async fn live_settings_set(app: AppHandle, webview: Webview, config: LiveConfig) -> Result<LiveSettings> {
    require_live(&webview)?;
    let dir = data_dir(&app)?;
    crate::commands::blocking(move || {
        let id = identifier(&app);
        let previous = config::load(&dir, &Keychain, &id);
        let (cfg, moved) = config::store(&dir, config, &previous, &Keychain, &id)?;
        sync_session(&app.state::<LiveState>(), &previous, &cfg, &id);
        Ok(settings_of(&app, cfg, moved))
    })
    .await
}

/// Stores the stream key of a destination in the keychain (write-only). While live, an enabled
/// destination of the session that is not turned off reconnects with the new key (a refused key
/// is fixed without ending the stream).
#[tauri::command]
pub async fn live_key_set(app: AppHandle, webview: Webview, destination: String, key: String) -> Result<()> {
    require_live(&webview)?;
    let dir = data_dir(&app)?;
    let id = identifier(&app);
    crate::commands::blocking(move || {
        keys::store_key(&Keychain, &id, &destination, &key)?;
        let state = app.state::<LiveState>();
        let in_session = state.with_session(|s| s.destination_states().iter().any(|(d, st)| *d == destination && *st != DestState::Off));
        if in_session == Some(true) {
            let cfg = config::load(&dir, &Keychain, &id);
            if let Some(d) = cfg.destinations.iter().find(|d| d.id == destination && d.enabled) {
                start_in_session(&state, d, &id);
            }
        }
        Ok(())
    })
    .await
}

/// What saving the destinations changes in a running session (PLAN W9: on and off while live).
#[derive(Debug, PartialEq, Eq)]
pub enum SessionChange {
    /// Start the destination, or restart it with its new settings.
    Start(String),
    /// Turn it off; the others go on.
    Stop(String),
}

/// Compares the saved destinations with the ones before. A destination of the session that is
/// disabled or removed stops; an enabled one starts when it was turned on, added, or got a new
/// server or output, or when it is in the session but turned off. One that gave up is left alone
/// until one of those happens (turning it off and on again retries it).
pub fn session_changes(previous: &LiveConfig, next: &LiveConfig, running: &[(String, DestState)]) -> Vec<SessionChange> {
    let mut out = Vec::new();
    for (id, state) in running {
        let on = next.destinations.iter().any(|d| d.id == *id && d.enabled);
        if !on && *state != DestState::Off {
            out.push(SessionChange::Stop(id.clone()));
        }
    }
    for d in next.destinations.iter().filter(|d| d.enabled) {
        let changed = previous.destinations.iter().find(|p| p.id == d.id).is_none_or(|p| !p.enabled || p.server != d.server || p.output != d.output);
        let off = running.iter().any(|(id, state)| *id == d.id && *state == DestState::Off);
        if changed || off {
            out.push(SessionChange::Start(d.id.clone()));
        }
    }
    out
}

/// The destinations with a stored key. Only existence is checked (no dialog on macOS, also for
/// keys another build wrote); a keychain that cannot tell counts as "no key" (logged).
fn stored_keys(config: &LiveConfig, secrets: &dyn keys::SecretStore, id: &str) -> Vec<String> {
    let has = |d: &config::Destination| match keys::has_key(secrets, id, &d.id) {
        Ok(has) => has,
        Err(e) => {
            log::warn!("live: the keychain did not say whether {} has a key: {e}", d.id);
            false
        }
    };
    config.destinations.iter().filter(|d| has(d)).map(|d| d.id.clone()).collect()
}

/// The key of destination `d` for connecting: none stored and a keychain that did not give it
/// (refused or cancelled dialog, locked) are different errors for the UI.
fn key_for(secrets: &dyn keys::SecretStore, id: &str, d: &config::Destination) -> Result<String> {
    match keys::load_key(secrets, id, &d.id) {
        Ok(Some(key)) => Ok(key),
        Ok(None) => Err(other(format!("[live] {}: no stream key", d.name))),
        Err(e) => {
            log::warn!("live: the keychain did not give the stream key of {}: {e}", d.id);
            // macOS: a read that fails for an existing entry is a refused or cancelled access
            // dialog. Elsewhere (Secret Service, Credential Manager) the store itself failed.
            if cfg!(target_os = "macos") {
                Err(other(format!("[live] keychain: access refused: {}", d.name)))
            } else {
                Err(other(format!("[live] keychain: {}: {e}", d.name)))
            }
        }
    }
}

/// (Re)starts one destination in the running session. Its key is read before the session is
/// locked; without a server or key, or when its format is not on air, it stays out (logged; the
/// Live Studio shows why from the settings).
fn start_in_session(state: &LiveState, d: &config::Destination, identifier: &str) {
    if d.server.is_empty() {
        log::warn!("live: destination {} not started: no server URL", d.id);
        return;
    }
    let key = match key_for(&Keychain, identifier, d) {
        Ok(key) => key,
        Err(e) => return log::warn!("live: destination {} not started: {e}", d.id),
    };
    let target = match Target::new(&d.server, &key) {
        Ok(t) => t,
        Err(e) => return log::warn!("live: destination {} not started: {}", d.id, crate::live::rtmp::redact(&e.to_string(), &key)),
    };
    let spec = DestinationSpec { id: d.id.clone(), output: d.output.clone(), target };
    if let Some(Err(e)) = state.with_session(|s| s.start_destination(spec)) {
        log::warn!("live: destination {} not started: {e}", d.id);
    }
}

/// Applies [`session_changes`] to the running session (nothing when not live; a session that only
/// records stays off air).
fn sync_session(state: &LiveState, previous: &LiveConfig, next: &LiveConfig, identifier: &str) {
    let Some(running) = state.with_session(|s| s.streaming().then(|| s.destination_states())).flatten() else { return };
    for change in session_changes(previous, next, &running) {
        match change {
            SessionChange::Stop(id) => {
                state.with_session(|s| s.stop_destination(&id));
            }
            SessionChange::Start(id) => {
                if let Some(d) = next.destinations.iter().find(|d| d.id == id) {
                    start_in_session(state, d, identifier);
                }
            }
        }
    }
}

#[tauri::command]
pub async fn live_key_delete(app: AppHandle, webview: Webview, destination: String) -> Result<()> {
    require_live(&webview)?;
    let id = identifier(&app);
    crate::commands::blocking(move || Ok(keys::delete_key(&Keychain, &id, &destination)?)).await
}

/// One encoded picture format of the session (an active canvas format of the show).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputRequest {
    pub format: OutputFormat,
    /// Batch track of its video (`assignTracks`).
    pub track: u8,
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

/// Outputs encoded at once (`MAX_ACTIVE_FORMATS` of the show model): two 1080p encoders keep up
/// on the Macs and PCs the Live Studio supports (PLAN §12.2), more are not offered.
pub const MAX_OUTPUTS: usize = 2;

/// Checks the encoder settings the window announces (they end up in `onMetaData`).
pub fn check_start(request: &StartRequest) -> Result<Vec<OutputSpec>> {
    check_outputs(&request.outputs, request.audio_kbps, request.sample_rate, request.channels)
}

/// [`check_start`] of outputs and audio settings (also for a recording, `live_record_start`).
pub fn check_outputs(outputs: &[OutputRequest], audio_kbps: u32, sample_rate: u32, channels: u32) -> Result<Vec<OutputSpec>> {
    if outputs.is_empty() || outputs.len() > MAX_OUTPUTS {
        return Err(other("[live] one or two outputs"));
    }
    if !matches!(sample_rate, 44_100 | 48_000) || !matches!(channels, 1 | 2) || !(32..=512).contains(&audio_kbps) {
        return Err(other("[live] unsupported audio settings"));
    }
    let mut out = Vec::new();
    for o in outputs {
        let size_ok = (160..=3840).contains(&o.width) && (160..=3840).contains(&o.height) && o.width % 2 == 0 && o.height % 2 == 0;
        if !size_ok || !(1.0..=60.0).contains(&o.fps) || !(300..=51_000).contains(&o.video_kbps) {
            return Err(other("[live] unsupported video settings"));
        }
        if !OutputSpec::video_track(o.track) {
            return Err(other("[live] unsupported video track"));
        }
        if out.iter().any(|p: &OutputSpec| p.format == o.format || p.track == o.track) {
            return Err(other("[live] duplicate output"));
        }
        out.push(OutputSpec {
            format: o.format.clone(),
            track: o.track,
            meta: StreamMeta { width: o.width, height: o.height, fps: o.fps, video_kbps: o.video_kbps, audio_kbps, sample_rate, channels },
        });
    }
    Ok(out)
}

/// Puts a session that only records on air (package K): the stream must carry exactly the outputs
/// the recording encodes.
fn join_recording(session: &mut Session, outputs: &[OutputSpec], specs: Vec<DestinationSpec>) -> Result<()> {
    if session.streaming() {
        return Err(other("[live] settings: already live"));
    }
    let have = session.outputs();
    let same = have.len() == outputs.len() && outputs.iter().all(|o| have.contains(&(o.format.clone(), o.track)));
    if !same {
        return Err(other("[live] settings: the stream's formats are not the ones being recorded"));
    }
    Ok(session.join_stream(specs)?)
}

/// Starts streaming: destinations connect at once and wait for the first key frame. While a
/// recording runs without a stream, the destinations join its session (the encoder runs already).
#[tauri::command]
pub async fn live_start(app: AppHandle, webview: Webview, request: StartRequest) -> Result<()> {
    require_live(&webview)?;
    let outputs = check_start(&request)?;
    let dir = data_dir(&app)?;
    let id = identifier(&app);
    let handle = app.clone();
    crate::commands::blocking(move || {
        let state = handle.state::<LiveState>();
        if state.with_session(|s| s.recording() && !s.streaming()) == Some(true) {
            let specs = destination_specs(&dir, &id, &request.destinations)?;
            return state.with_session(|s| join_recording(s, &outputs, specs)).unwrap_or_else(|| Err(other("[live] record: stopped")));
        }
        // Reserved under the lock until the session is installed (or the start fails).
        let start = state.begin_start()?;
        let specs = destination_specs(&dir, &id, &request.destinations)?;
        let emitter = handle.clone();
        let hooks = Hooks::network(Box::new(move || {
            let _ = emitter.emit_to(WINDOW_LABEL, EV_KEYFRAME, ());
        }));
        let session = Session::start(&outputs, specs, hooks)?;
        Ok(start.finish(session)?)
    })
    .await
}

/// The enabled destinations of `ids` with their keys (read from the keychain here, in Rust).
fn destination_specs(dir: &std::path::Path, id: &str, ids: &[String]) -> Result<Vec<DestinationSpec>> {
    destination_specs_in(dir, &Keychain, id, ids)
}

fn destination_specs_in(dir: &std::path::Path, secrets: &dyn keys::SecretStore, id: &str, ids: &[String]) -> Result<Vec<DestinationSpec>> {
    let cfg = config::load(dir, secrets, id);
    let mut specs = Vec::new();
    for d in cfg.destinations.iter().filter(|d| d.enabled && ids.contains(&d.id)) {
        if d.server.is_empty() {
            return Err(other(format!("[live] {}: no server URL", d.name)));
        }
        let key = key_for(secrets, id, d)?;
        specs.push(DestinationSpec { id: d.id.clone(), output: d.output.clone(), target: Target::new(&d.server, &key)? });
    }
    if specs.is_empty() {
        return Err(other("[live] no destination selected"));
    }
    Ok(specs)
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

/// Stops streaming (clean unpublish on every destination). While recording, only the stream ends:
/// the session goes on encoding for the recording (package K).
#[tauri::command]
pub async fn live_stop(webview: Webview, state: State<'_, LiveState>) -> Result<()> {
    require_live(&webview)?;
    let session = state.take_if(|s| {
        if s.recording() {
            s.end_stream();
            false
        } else {
            true
        }
    });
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

/// The page got `live:close-requested` (it answers at once, before it asks the user): it is not
/// hung, so the close waits for the user's choice (`live::exit`).
#[tauri::command]
pub fn live_close_ack(webview: Webview, state: State<'_, LiveState>) -> Result<()> {
    require_live(&webview)?;
    state.close_watch.ack();
    Ok(())
}

/// The window flushed its encoders and handed over its last batches after `live:quit-requested`:
/// the held quit goes on (`live::exit`).
#[tauri::command]
pub fn live_quit_ready(webview: Webview, state: State<'_, LiveState>) -> Result<()> {
    require_live(&webview)?;
    state.quit.ready();
    Ok(())
}

/// Health of the running session (`None` when not live). Async, so off the main thread: it
/// takes the session lock, which a recording that closes its files may hold for a moment, and the
/// window polls it every second (QA 2026-12-19).
#[tauri::command]
pub async fn live_status(webview: Webview, state: State<'_, LiveState>) -> Result<Option<SessionStatus>> {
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
            outputs: vec![OutputRequest { format: OutputFormat::Landscape, track: 0, width: 1280, height: 720, fps: 30.0, video_kbps: 4500 }],
            audio_kbps: 160,
            sample_rate: 48_000,
            channels: 2,
            destinations: vec!["youtube".into()],
        }
    }

    #[test]
    fn start_settings_are_checked() {
        let outputs = check_start(&request()).unwrap();
        assert_eq!((outputs[0].meta.width, outputs[0].meta.audio_kbps, outputs[0].track), (1280, 160, 0));
        let mut r = request();
        r.outputs.push(OutputRequest { format: OutputFormat::Portrait, track: 2, width: 1080, height: 1920, fps: 30.0, video_kbps: 8000 });
        assert_eq!(check_start(&r).unwrap().len(), 2, "dual output fits the request");
        r.outputs[1].format = OutputFormat::new("square").unwrap();
        r.outputs[1].track = 3;
        let outputs = check_start(&r).unwrap();
        assert_eq!((outputs[1].format.as_str(), outputs[1].track), ("square", 3), "any canvas format on its own track");
        r.outputs.push(OutputRequest { format: OutputFormat::Portrait, track: 2, width: 1080, height: 1920, fps: 30.0, video_kbps: 8000 });
        assert!(check_start(&r).is_err(), "at most two outputs");
        let mut r = request();
        r.outputs[0].track = 1;
        assert!(check_start(&r).is_err(), "video on the audio track");
        let mut r = request();
        r.outputs.push(OutputRequest { format: OutputFormat::Portrait, track: 0, width: 1080, height: 1920, fps: 30.0, video_kbps: 8000 });
        assert!(check_start(&r).is_err(), "two outputs on one track");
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
        r.outputs.push(OutputRequest { format: OutputFormat::Landscape, track: 2, width: 1280, height: 720, fps: 30.0, video_kbps: 4500 });
        assert!(check_start(&r).is_err(), "two landscape outputs");
        let mut r = request();
        r.outputs.clear();
        assert!(check_start(&r).is_err());
    }

    fn dest(id: &str, server: &str, enabled: bool) -> config::Destination {
        config::Destination { id: id.into(), name: id.into(), preset: Preset::Custom, server: server.into(), output: OutputFormat::Landscape, enabled }
    }

    fn cfg(destinations: Vec<config::Destination>) -> LiveConfig {
        LiveConfig { destinations, video: config::VideoPreset::P720p30 }
    }

    fn running(list: &[(&str, DestState)]) -> Vec<(String, DestState)> {
        list.iter().map(|(id, s)| (id.to_string(), *s)).collect()
    }

    #[test]
    fn saving_destinations_while_live_turns_them_on_and_off() {
        use SessionChange::{Start, Stop};
        let before = cfg(vec![dest("yt", "rtmps://a/live2", true), dest("tw", "rtmps://b/app", true), dest("fb", "rtmps://c/rtmp", false)]);
        let live = running(&[("yt", DestState::Live), ("tw", DestState::Live)]);
        assert_eq!(session_changes(&before, &before, &live), vec![], "nothing changed, nothing restarts");
        // A rename or another platform name restarts nothing.
        let mut renamed = cfg(before.destinations.clone());
        renamed.destinations[0].name = "Main".into();
        renamed.destinations[0].preset = Preset::Youtube;
        assert_eq!(session_changes(&before, &renamed, &live), vec![]);

        let off = cfg(vec![dest("yt", "rtmps://a/live2", true), dest("tw", "rtmps://b/app", false), dest("fb", "rtmps://c/rtmp", true)]);
        assert_eq!(session_changes(&before, &off, &live), vec![Stop("tw".into()), Start("fb".into())]);
        let removed = cfg(vec![dest("tw", "rtmps://b/app", true)]);
        assert_eq!(session_changes(&before, &removed, &live), vec![Stop("yt".into())]);
        let moved = cfg(vec![dest("yt", "rtmps://a2/live2", true), dest("tw", "rtmps://b/app", true)]);
        assert_eq!(session_changes(&before, &moved, &live), vec![Start("yt".into())], "a new server restarts it");
        let mut portrait = cfg(before.destinations.clone());
        portrait.destinations[1].output = OutputFormat::Portrait;
        assert_eq!(session_changes(&before, &portrait, &live), vec![Start("tw".into())], "a new route restarts it");
        let added = cfg([before.destinations.clone(), vec![dest("new", "rtmp://d/x", true)]].concat());
        assert_eq!(session_changes(&before, &added, &live), vec![Start("new".into())]);
    }

    #[test]
    fn destinations_already_off_or_given_up_are_handled_once() {
        use SessionChange::{Start, Stop};
        let before = cfg(vec![dest("yt", "rtmps://a/live2", true), dest("tw", "rtmps://b/app", false)]);
        // Turned off earlier: disabling it again does nothing, enabling it starts it.
        let states = running(&[("yt", DestState::Stopped), ("tw", DestState::Off)]);
        assert_eq!(session_changes(&before, &before, &states), vec![], "a destination that gave up waits for the user");
        let on = cfg(vec![dest("yt", "rtmps://a/live2", true), dest("tw", "rtmps://b/app", true)]);
        assert_eq!(session_changes(&before, &on, &states), vec![Start("tw".into())]);
        // Off in the session but enabled in the file (its start failed earlier): tried again.
        assert_eq!(session_changes(&on, &on, &states), vec![Start("tw".into())]);
        let none = cfg(vec![]);
        assert_eq!(session_changes(&before, &none, &states), vec![Stop("yt".into())]);
    }

    /// A keychain that knows the entry but whose read was refused or cancelled (macOS asks when
    /// another build wrote it), next to one without the entry.
    struct Keychainish {
        refuse: bool,
    }
    impl keys::SecretStore for Keychainish {
        fn get(&self, _: &str) -> std::result::Result<Option<String>, crate::live::LiveError> {
            if self.refuse { Err(crate::live::LiveError::Keychain("User canceled the operation.".into())) } else { Ok(None) }
        }
        fn set(&self, _: &str, _: &str) -> std::result::Result<(), crate::live::LiveError> {
            Ok(())
        }
        fn delete(&self, _: &str) -> std::result::Result<(), crate::live::LiveError> {
            Ok(())
        }
        fn exists(&self, _: &str) -> std::result::Result<bool, crate::live::LiveError> {
            Ok(self.refuse)
        }
    }

    #[test]
    fn a_refused_keychain_read_says_so_instead_of_no_stream_key() {
        let dir = std::env::temp_dir().join(format!("socinus-live-keyref-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let c = cfg(vec![dest("yt", "rtmps://a/live2", true)]);
        std::fs::write(dir.join(config::FILE_NAME), serde_json::to_vec(&c).unwrap()).unwrap();
        let ids = vec!["yt".to_string()];
        let Err(refused) = destination_specs_in(&dir, &Keychainish { refuse: true }, "app", &ids) else { panic!("a refused read must fail") };
        let refused = refused.to_string();
        let expected = if cfg!(target_os = "macos") { "[live] keychain: access refused: yt" } else { "[live] keychain: yt: " };
        assert!(refused.contains(expected), "{refused}");
        let Err(missing) = destination_specs_in(&dir, &Keychainish { refuse: false }, "app", &ids) else { panic!("a missing key must fail") };
        let missing = missing.to_string();
        assert!(missing.contains("[live] yt: no stream key"), "{missing}");
        // The settings show the refused key as stored: entering it again is not what is needed.
        assert_eq!(stored_keys(&c, &Keychainish { refuse: true }, "app"), vec!["yt".to_string()]);
        assert!(stored_keys(&c, &Keychainish { refuse: false }, "app").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
