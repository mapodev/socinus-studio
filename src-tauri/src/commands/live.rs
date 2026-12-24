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
/// Payload `true`: the user already chose to end the session (a program update, `live::exit`).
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

fn settings_of(app: &AppHandle, dir: &std::path::Path, config: LiveConfig, moved_keys: Vec<String>) -> LiveSettings {
    let id = identifier(app);
    let keys = stored_keys(dir, &config, &Keychain, &id);
    let presets = Preset::ALL.into_iter().map(|p| PresetInfo { preset: p, server: p.default_server() }).collect();
    LiveSettings { config, keys, presets, platform: platform(), moved_keys }
}

#[tauri::command]
pub async fn live_settings(app: AppHandle, webview: Webview) -> Result<LiveSettings> {
    require_live(&webview)?;
    let dir = data_dir(&app)?;
    crate::commands::blocking(move || {
        let cfg = config::load(&dir, &Keychain, &identifier(&app));
        Ok(settings_of(&app, &dir, cfg, Vec::new()))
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
        let (previous, cfg, moved) = config::replace(&dir, config, &Keychain, &id)?;
        sync_session(&app.state::<LiveState>(), &dir, &Keychain, &previous, &cfg, &id);
        Ok(settings_of(&app, &dir, cfg, moved))
    })
    .await
}

/// Stores the stream key of a destination in the keychain (write-only), bound to the server and
/// preset the destination has now (`keys::KeyBinding`). While live, an enabled destination of the
/// session that is not turned off reconnects with the new key (a refused key is fixed without
/// ending the stream).
#[tauri::command]
pub async fn live_key_set(app: AppHandle, webview: Webview, destination: String, key: String) -> Result<()> {
    require_live(&webview)?;
    let dir = data_dir(&app)?;
    let id = identifier(&app);
    crate::commands::blocking(move || {
        let cfg = config::load(&dir, &Keychain, &id);
        let d = cfg.destinations.iter().find(|d| d.id == destination).ok_or_else(|| other("[live] settings: no such destination"))?;
        keys::store_bound_key(&Keychain, &dir, &id, d, &key)?;
        let state = app.state::<LiveState>();
        let in_session = state.with_session(|s| s.destination_states().iter().any(|(d, st)| *d == destination && *st != DestState::Off));
        if in_session == Some(true) && d.enabled {
            start_in_session(&state, &dir, &Keychain, d, &id);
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

/// The destinations with a usable stored key. Only existence is checked (no dialog on macOS, also
/// for keys another build wrote); a keychain that cannot tell counts as "no key" (logged). A key
/// entered for another server or preset is left out too (`keys::binding_holds`): the Live Studio
/// shows "no key" and asks for it again.
fn stored_keys(dir: &std::path::Path, config: &LiveConfig, secrets: &dyn keys::SecretStore, id: &str) -> Vec<String> {
    let has = |d: &config::Destination| match keys::has_key(secrets, id, &d.id).and_then(|has| Ok(has && keys::binding_holds(dir, d)?)) {
        Ok(has) => has,
        Err(e) => {
            log::warn!("live: the keychain did not say whether {} has a key: {e}", d.id);
            false
        }
    };
    config.destinations.iter().filter(|d| has(d)).map(|d| d.id.clone()).collect()
}

/// The key of destination `d` for connecting: none stored and a keychain that did not give it
/// (refused or cancelled dialog, locked) are different errors for the UI. A key entered for
/// another server endpoint or preset is never read, let alone sent (`keys::binding_holds`).
fn key_for(dir: &std::path::Path, secrets: &dyn keys::SecretStore, id: &str, d: &config::Destination) -> Result<String> {
    if !keys::binding_holds(dir, d)? {
        return Err(other(format!("[live] {}: the stream key was entered for another server; enter it again", d.name)));
    }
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
/// Live Studio shows why from the settings). A destination of the session that cannot restart
/// with its new settings (no key for its new server, no server, a format that is not on air)
/// stops instead of going on with the old ones; its status carries the error.
fn start_in_session(state: &LiveState, dir: &std::path::Path, secrets: &dyn keys::SecretStore, d: &config::Destination, identifier: &str) {
    let halt = |e: &str| {
        log::warn!("live: destination {} not started: {e}", d.id);
        state.with_session(|s| s.halt_destination(&d.id, e));
    };
    if d.server.is_empty() {
        return halt(&format!("[live] {}: no server URL", d.name));
    }
    let key = match key_for(dir, secrets, identifier, d) {
        Ok(key) => key,
        Err(e) => return halt(&e.to_string()),
    };
    let target = match Target::new(&d.server, &key) {
        Ok(t) => t,
        Err(e) => return halt(&crate::live::rtmp::redact(&e.to_string(), &key)),
    };
    let spec = DestinationSpec { id: d.id.clone(), output: d.output.clone(), target };
    if let Some(Err(e)) = state.with_session(|s| s.start_destination(spec)) {
        log::warn!("live: destination {} not started: {e}", d.id);
    }
}

/// Applies [`session_changes`] to the running session (nothing when not live; a session that only
/// records stays off air).
fn sync_session(state: &LiveState, dir: &std::path::Path, secrets: &dyn keys::SecretStore, previous: &LiveConfig, next: &LiveConfig, identifier: &str) {
    let Some(running) = state.with_session(|s| s.streaming().then(|| s.destination_states())).flatten() else { return };
    for change in session_changes(previous, next, &running) {
        match change {
            SessionChange::Stop(id) => {
                state.with_session(|s| s.stop_destination(&id));
            }
            SessionChange::Start(id) => {
                if let Some(d) = next.destinations.iter().find(|d| d.id == id) {
                    start_in_session(state, dir, secrets, d, identifier);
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
        // Cancelled while the keychain was asked (a stop, a reload whose page may already have
        // started again): connect nothing.
        if start.cancelled() {
            return Err(crate::live::LiveError::Config("start cancelled".into()).into());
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
        let key = key_for(dir, secrets, id, d)?;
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
    // Also stamps the push for the session's watchdog (`live::watchdog`).
    state.push(bytes).ok_or_else(|| other("[live] not live"))??;
    Ok(())
}

/// Why the last session ended without the window (`live::watchdog`: page reloaded, no batches),
/// once: the reloaded Live Studio missed `live://session-ended` while it loaded.
#[tauri::command]
pub fn live_take_ended(webview: Webview, state: State<'_, LiveState>) -> Result<Option<crate::live::watchdog::SessionEnded>> {
    require_live(&webview)?;
    Ok(state.take_ended().map(|reason| crate::live::watchdog::SessionEnded { reason }))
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

/// Longest excerpt of a dossier's answer on air (owner decision O9: "a short excerpt"; well within
/// the 1,200 characters of a work quote on air).
pub const DOSSIER_EXCERPT_CHARS: usize = 600;

/// A dispute dossier on air (owner decision O9, livestream PLAN §13.8): the free index fields and,
/// when the dossier package is installed, a short excerpt of the Socinian answer.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LiveDossier {
    pub id: String,
    pub lang: String,
    pub label: String,
    pub title: String,
    pub question: String,
    pub canon_from: i64,
    pub canon_to: i64,
    /// `None` without the dossier package (the card shows the index fields only).
    pub excerpt: Option<String>,
    /// The answer goes on after the excerpt.
    pub truncated: bool,
}

/// The first `max` characters of `text` at a sentence end (at a word when no sentence ends in the
/// last third), and whether text was left out.
pub fn excerpt_of(text: &str, max: usize) -> (String, bool) {
    let text = text.trim();
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        return (text.to_string(), false);
    }
    let head = &chars[..max];
    // A sentence end is followed by white space in the full text (the cut is no end: "Joh." or "3." at the cut).
    let sentence = (0..head.len()).rev().find(|&i| matches!(head[i], '.' | '!' | '?' | ';') && chars.get(i + 1).is_some_and(|c| c.is_whitespace()));
    let end = match sentence {
        Some(i) if i + 1 >= max * 2 / 3 => i + 1,
        _ => (0..head.len()).rev().find(|&i| head[i].is_whitespace()).filter(|&i| i >= max / 2).unwrap_or(max),
    };
    (head[..end].iter().collect::<String>().trim_end().to_string(), true)
}

/// A dossier for the Live Studio. The excerpt goes through the guard as one export action
/// (`ExportKind::Stream` in spirit): the dossier read throttle (distinct dossiers), the export rule's
/// hourly and daily units and the dossier export pot, each for the excerpt's characters. The window
/// keeps the answer for its session, so a re-take or paging costs nothing more. Without the dossier
/// package only the free index fields come back, and nothing is counted.
pub(crate) fn dossier_on_air(store: &crate::content::ContentStore, id: &str, lang: &str) -> Result<LiveDossier> {
    use crate::commands::{context, dossier};
    use crate::content::Db;
    let lang = match lang {
        "de" | "pl" => lang,
        _ => "en",
    };
    let link = context::all_dossiers(lang).into_iter().find(|d| d.id == id).ok_or_else(|| other(format!("[live] no dossier {id}")))?;
    let mut out = LiveDossier {
        id: link.id,
        lang: lang.to_string(),
        label: link.label,
        title: link.title,
        question: link.question,
        canon_from: link.canon_from,
        canon_to: link.canon_to,
        excerpt: None,
        truncated: false,
    };
    if !store.has(Db::Dossiers) {
        return Ok(out);
    }
    let doc = store.with(Db::Dossiers, |c| dossier::doc_in(c, id, lang))?.ok_or_else(|| other(format!("[live] no dossier {id}")))?;
    let (excerpt, truncated) = excerpt_of(&doc.socinian.summary, DOSSIER_EXCERPT_CHARS);
    if excerpt.is_empty() {
        return Ok(out);
    }
    // All three checked before any is counted: a refusal by one leaves the others alone.
    crate::guard::check_dossier_on_air(id, lang, excerpt.chars().count())?;
    out.excerpt = Some(excerpt);
    out.truncated = truncated;
    Ok(out)
}

/// A dispute dossier put on air (`dossier_on_air`); the Live Studio only.
#[tauri::command]
pub async fn live_dossier(app_state: State<'_, AppState>, webview: Webview, id: String, lang: String) -> Result<LiveDossier> {
    require_live(&webview)?;
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(other("[live] no such dossier"));
    }
    let store = app_state.store()?;
    crate::commands::blocking(move || dossier_on_air(&store, &id, &lang)).await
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
        assert_eq!(stored_keys(&dir, &c, &Keychainish { refuse: true }, "app"), vec!["yt".to_string()]);
        assert!(stored_keys(&dir, &c, &Keychainish { refuse: false }, "app").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QA1 L4: connecting checks the key's binding itself, also when the settings were changed
    /// behind the key's back (a `live.json` pointing elsewhere than the key was entered for).
    #[test]
    fn connecting_refuses_a_key_entered_for_another_server() {
        let dir = std::env::temp_dir().join(format!("socinus-live-keybind-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let secrets = keys::MemoryStore::default();
        let youtube = cfg(vec![dest("yt", "rtmps://a.rtmps.youtube.com/live2", true)]);
        config::save(&dir, &youtube).unwrap();
        keys::store_bound_key(&secrets, &dir, "app", &youtube.destinations[0], "yt-key").unwrap();
        let ids = vec!["yt".to_string()];
        let specs = destination_specs_in(&dir, &secrets, "app", &ids).unwrap();
        assert_eq!((specs[0].target.host.as_str(), specs[0].target.stream.as_str()), ("a.rtmps.youtube.com", "yt-key"));
        assert_eq!(stored_keys(&dir, &youtube, &secrets, "app"), vec!["yt".to_string()]);
        let evil = cfg(vec![dest("yt", "rtmp://ingest.example.net/live", true)]);
        config::save(&dir, &evil).unwrap();
        let Err(refused) = destination_specs_in(&dir, &secrets, "app", &ids) else { panic!("the key must not go to another host") };
        assert!(refused.to_string().contains("entered for another server"), "{refused}");
        assert!(stored_keys(&dir, &evil, &secrets, "app").is_empty(), "the settings ask for the key again");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A destination on air that cannot restart with its saved settings (its key was entered for
    /// the old server, or it has none) does not stream on to the old server: its run stops and
    /// its status says why, as stopped (the Live Studio shows the error and a retry).
    #[test]
    fn a_destination_that_cannot_restart_after_a_settings_change_stops_with_its_error() {
        let dir = std::env::temp_dir().join(format!("socinus-live-halt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let secrets = keys::MemoryStore::default();
        let before = cfg(vec![dest("yt", "rtmp://127.0.0.1:1/live", true), dest("b", "rtmp://127.0.0.1:1/live", true)]);
        config::save(&dir, &before).unwrap();
        keys::store_bound_key(&secrets, &dir, "app", &before.destinations[0], "yt-key").unwrap();
        let state = LiveState::default();
        let meta = StreamMeta { width: 1280, height: 720, fps: 30.0, video_kbps: 4500, audio_kbps: 160, sample_rate: 48_000, channels: 2 };
        let outputs = [OutputSpec { format: OutputFormat::Landscape, track: 0, meta }];
        let spec = |id: &str| DestinationSpec { id: id.into(), output: OutputFormat::Landscape, target: Target::new("rtmp://127.0.0.1:1/live", "old-key").unwrap() };
        let hooks = Hooks { connect: Box::new(|_, _| Err(crate::live::LiveError::Closed)), request_key: Box::new(|| {}) };
        state.begin_start().unwrap().finish(Session::start(&outputs, vec![spec("yt"), spec("b")], hooks).unwrap()).unwrap();
        // "yt" points elsewhere than its key was entered for; "b" gets a new server and has no key.
        let after = cfg(vec![dest("yt", "rtmp://ingest.example.net/live", true), dest("b", "rtmp://127.0.0.2:1/live", true)]);
        sync_session(&state, &dir, &secrets, &before, &after, "app");
        let until = std::time::Instant::now() + crate::budget::scaled(std::time::Duration::from_secs(5));
        let status = loop {
            let s = state.with_session(|s| s.status()).unwrap();
            if s.destinations.iter().all(|d| d.state == DestState::Stopped) || std::time::Instant::now() > until {
                break s;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        };
        let of = |id: &str| status.destinations.iter().find(|d| d.id == id).cloned().unwrap();
        assert_eq!(of("yt").state, DestState::Stopped, "the old run to the old server ends");
        assert!(of("yt").error.as_deref().is_some_and(|e| e.contains("entered for another server")), "{:?}", of("yt").error);
        assert_eq!(of("b").state, DestState::Stopped);
        assert!(of("b").error.as_deref().is_some_and(|e| e.contains("no stream key")), "{:?}", of("b").error);
        assert!(status.destinations.iter().all(|d| d.error.as_deref().is_some_and(|e| !e.contains("old-key"))), "no key in an error");
        state.take().unwrap().stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dossier_excerpts_end_at_a_sentence() {
        assert_eq!(excerpt_of("  Short answer.  ", 600), ("Short answer.".to_string(), false));
        let long = "First sentence here. Second sentence follows; third part. ".repeat(20);
        let (e, cut) = excerpt_of(&long, 100);
        assert!(cut && e.chars().count() <= 100 && (e.ends_with('.') || e.ends_with(';')), "{e}");
        // No sentence end in the last third: at a word.
        let words = "word ".repeat(60);
        let (e, cut) = excerpt_of(&words, 100);
        assert!(cut && e.chars().count() <= 100 && e.ends_with("word"), "{e}");
        // One long word: cut at the limit.
        let (e, _) = excerpt_of(&"x".repeat(300), 100);
        assert_eq!(e.chars().count(), 100);
        // A dot right at the cut ("3." of "3.16") is no sentence end: back to the last real one.
        let at_cut = format!("{} siehe Joh 3.16 und mehr", "Satz eins ist hier zu Ende. Noch mehr Worte".repeat(2));
        let (e, cut) = excerpt_of(&at_cut, at_cut.find("3.16").unwrap() + 2);
        assert!(cut && e.ends_with("Ende."), "{e}");
    }

    /// The excerpt is counted once per call against the dossier read throttle, the export units and
    /// the dossier export pot; an unknown id is refused; without text nothing is charged.
    #[test]
    fn a_dossier_on_air_goes_through_the_guard() {
        let Some(dir) = crate::content::locate_content_dir(Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."))) else { return };
        let Ok(store) = crate::content::ContentStore::open(&dir) else { return };
        if !store.has(crate::content::Db::Dossiers) {
            return;
        }
        assert!(dossier_on_air(&store, "no-such-dossier", "de").is_err());
        let before = crate::guard::qa_units();
        let d = dossier_on_air(&store, "joh-1-1", "pl").unwrap();
        let excerpt = d.excerpt.as_deref().expect("an excerpt with the package");
        assert!(!excerpt.is_empty() && excerpt.chars().count() <= DOSSIER_EXCERPT_CHARS);
        assert!(!d.title.is_empty() && !d.question.is_empty() && d.canon_from > 0);
        let after = crate::guard::qa_units();
        assert!(after.0 > before.0, "export units: {before:?} -> {after:?}");
        assert_eq!(after.1, before.1 + 1, "one distinct dossier read");
        assert!(after.2 > before.2, "dossier export pot");
        // An unknown language falls back to English.
        assert_eq!(dossier_on_air(&store, "joh-1-1", "xx").unwrap().lang, "en");
    }
}
