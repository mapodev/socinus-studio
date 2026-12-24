//! Live streaming (`docs/livestream/PLAN.md`): the Live Studio window composes and encodes the
//! picture with WebCodecs; this module muxes FLV and publishes over RTMP/RTMPS — no ffmpeg.
//!
//! - [`amf0`], [`flv`], [`rtmp`]: protocol building blocks (unit-tested byte for byte).
//! - [`session`]: batches from the window → FLV tags → one thread and queue per destination.
//! - [`config`]: destinations in `live.json` (without keys); [`keys`]: stream keys in the keychain.
//! - [`show`]: saved shows (scenes, sources, formats); [`media`]: the media library and its
//!   `livemedia:` protocol (`docs/livestream/SHOWS.md`).
//! - [`permission`]: only the Live Studio window may use camera and microphone (W0).
//! - [`record`]: recording of the program to fragmented MP4 ([`fmp4`]), with or without a stream
//!   (`docs/livestream/RECORDING.md`).
//! - [`exit`]: closing the window and quitting the app while a session runs.
//! - [`watchdog`]: the session ends when the window's page reloads or stops sending batches.

pub mod amf0;
pub mod config;
pub mod flv;
pub mod keys;
pub mod media;
pub mod rtmp;
pub mod session;
pub mod show;
pub mod bridge;
pub mod fmp4;
pub mod record;
pub mod exit;
pub mod hotkeys;
pub mod watchdog;

#[cfg(test)]
mod ffmpeg_tests;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::webview::{PermissionKind, PermissionResponse};

/// Window label of the Live Studio.
pub const WINDOW_LABEL: &str = "live";

#[derive(Debug, thiserror::Error)]
pub enum LiveError {
    #[error("[live] {0}")]
    Io(#[from] std::io::Error),
    #[error("[live] protocol: {0}")]
    Protocol(String),
    #[error("[live] settings: {0}")]
    Config(String),
    #[error("[live] connection: {0}")]
    Connect(String),
    #[error("[live] TLS: {0}")]
    Tls(String),
    /// A refusal that says the key is still in use ([`rtmp::in_use`]) is retried, not given up:
    /// it reads `[live] key in use: …` so the window does not tell the operator to check a correct
    /// key (QA2 Live #3).
    #[error("[live] {}", refusal_text(.0))]
    Rejected(String),
    #[error("[live] timeout waiting for {0}")]
    Timeout(String),
    #[error("[live] server closed the connection")]
    Closed,
    #[error("[live] keychain: {0}")]
    Keychain(String),
    #[error("[live] show: {0}")]
    Show(String),
    #[error("[live] media: {0}")]
    Media(String),
    #[error("[live] record: {0}")]
    Record(String),
}

/// The text of [`LiveError::Rejected`] after `[live] `: `key in use: …` or `server refused: …`.
fn refusal_text(refusal: &str) -> String {
    let kind = if rtmp::in_use(refusal) { "key in use" } else { "server refused" };
    format!("{kind}: {refusal}")
}

impl From<LiveError> for crate::content::ContentError {
    fn from(e: LiveError) -> Self {
        crate::content::ContentError::Other(e.to_string())
    }
}

/// Answer to a webview's request for camera, microphone or screen (app-wide handler, PLAN §6.3):
/// the Live Studio gets camera and microphone; screen capture keeps the platform's own flow
/// (W0 probe, PLAN §5). Workspace windows may read the clipboard (Edit › Paste of the in-app menu
/// bar, `navigator.clipboard.readText`, which WebView2 asks for); every other request of every
/// other window is refused (wry would grant camera and microphone to any page without a handler).
pub fn permission(label: &str, kind: PermissionKind) -> PermissionResponse {
    if label != WINDOW_LABEL {
        return if kind == PermissionKind::ClipboardRead && crate::windows::is_workspace_label(label) {
            PermissionResponse::Allow
        } else {
            PermissionResponse::Deny
        };
    }
    match kind {
        PermissionKind::Camera | PermissionKind::Microphone => PermissionResponse::Allow,
        PermissionKind::DisplayCapture | PermissionKind::Other => PermissionResponse::Default,
        _ => PermissionResponse::Deny,
    }
}

/// Whether this operating system can run the Live Studio (owner decisions O3, O4).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Platform {
    pub supported: bool,
    /// `macosTooOld` (before macOS 14) or `linux` (not in 0.4.2); `None` when supported.
    pub reason: Option<&'static str>,
    pub os: &'static str,
    /// Product version on macOS (`14.5`), empty elsewhere.
    pub version: String,
}

#[cfg(target_os = "macos")]
fn macos_version() -> String {
    let name = c"kern.osproductversion";
    let mut buf = [0u8; 32];
    let mut len = buf.len();
    // SAFETY: `buf`/`len` describe a writable buffer; the name is NUL-terminated.
    let rc = unsafe { libc::sysctlbyname(name.as_ptr(), buf.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) };
    if rc != 0 {
        return String::new();
    }
    String::from_utf8_lossy(&buf[..len]).trim_end_matches('\0').trim().to_string()
}

/// Major version of a macOS product version string (`"14.5.1"` → 14).
pub fn major_version(version: &str) -> Option<u32> {
    version.split('.').next()?.trim().parse().ok()
}

/// Minimum macOS for live streaming: 14 (WebKit of Safari 26 with `AudioEncoder`, O4).
pub const MIN_MACOS: u32 = 14;

pub fn platform() -> Platform {
    #[cfg(target_os = "macos")]
    {
        let version = macos_version();
        let ok = major_version(&version).is_some_and(|v| v >= MIN_MACOS);
        Platform { supported: ok, reason: (!ok).then_some("macosTooOld"), os: "macos", version }
    }
    #[cfg(target_os = "linux")]
    {
        Platform { supported: false, reason: Some("linux"), os: "linux", version: String::new() }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Platform { supported: true, reason: None, os: std::env::consts::OS, version: String::new() }
    }
}

/// Verses sent to the Live Studio from a workspace window ("Show on stream").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCue {
    pub version: String,
    pub canon_ids: Vec<i64>,
}

const MAX_CUE_VERSES: usize = 200;

impl LiveCue {
    /// Bounded and plausible: an edition code and up to 200 canon ids (`BBCCCVVV`).
    pub fn sanitize(mut self) -> Option<LiveCue> {
        let code_ok = !self.version.is_empty() && self.version.len() <= 32 && self.version.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        self.canon_ids.retain(|id| (1_001_001..=99_999_999).contains(id));
        self.canon_ids.sort_unstable();
        self.canon_ids.dedup();
        (code_ok && !self.canon_ids.is_empty() && self.canon_ids.len() <= MAX_CUE_VERSES).then_some(self)
    }
}

/// Where the session stands. `Starting` is set under the lock before `live_start` connects, so a
/// second start is refused; `live_stop`, closing the window or a reload meanwhile marks it
/// cancelled, and a new start may take a cancelled slot over (the old start can hang in a keychain
/// dialog). `token` names the start that holds the slot ([`StartGuard`]). A running session
/// carries its pushes for the [`watchdog`].
#[derive(Default)]
pub enum Slot {
    #[default]
    Idle,
    Starting {
        cancelled: bool,
        token: u64,
    },
    Live(session::Session, watchdog::PushClock),
}

/// State of the live feature: the running session and a cue waiting for the window to start.
#[derive(Default)]
pub struct LiveState {
    session: Mutex<Slot>,
    pub cue: Mutex<Option<LiveCue>>,
    /// Stops started in the background (window closed); [`LiveState::shutdown`] waits for them.
    stopping: Mutex<Vec<std::thread::JoinHandle<()>>>,
    /// The user confirmed closing the Live Studio while on air: the next close goes through.
    pub close_confirmed: std::sync::atomic::AtomicBool,
    /// The page's answers to close requests while on air; a hung page is closed by Rust ([`exit`]).
    pub close_watch: exit::CloseWatch,
    /// The exit held while the window hands over its last encoded seconds ([`exit`]).
    pub quit: exit::QuitHold,
    /// Numbers the installed sessions ([`watchdog::PushClock::generation`]).
    generations: AtomicU64,
    /// Numbers the starts ([`Slot::Starting`]).
    starts: AtomicU64,
    /// Starts the watchdog of each installed session, with its generation (set when the Live
    /// Studio's page first loads, [`watchdog::on_page_load`]; unset in unit tests).
    watchdog: OnceLock<Box<dyn Fn(u64) + Send + Sync>>,
    /// Why the last session ended without the window, until the Live Studio takes it (its page
    /// missed the event while it loaded); a new session clears it. Locked after `session`.
    ended: Mutex<Option<watchdog::EndReason>>,
}

/// A reserved start ([`LiveState::begin_start`]). Dropped without [`StartGuard::finish`] (an
/// error before the session existed), it frees the slot again, unless a newer start took it over.
pub struct StartGuard<'a> {
    state: &'a LiveState,
    token: u64,
    done: bool,
}

impl StartGuard<'_> {
    /// The start was cancelled meanwhile (a stop, a reload) or taken over: it connects nothing.
    pub fn cancelled(&self) -> bool {
        self.cancelled_in(&self.state.session.lock())
    }

    /// Installs the started session. If the start was cancelled meanwhile, the session is stopped
    /// and the start fails; a slot a newer start took over stays that start's.
    pub fn finish(mut self, session: session::Session) -> Result<(), LiveError> {
        self.done = true;
        let mut slot = self.state.session.lock();
        if !self.cancelled_in(&slot) {
            let generation = self.state.generations.fetch_add(1, Ordering::SeqCst) + 1;
            *slot = Slot::Live(session, watchdog::PushClock::new(generation, Instant::now()));
            *self.state.ended.lock() = None;
            drop(slot);
            if let Some(arm) = self.state.watchdog.get() {
                arm(generation);
            }
            return Ok(());
        }
        if self.holds(&slot) {
            *slot = Slot::Idle;
        }
        drop(slot);
        session.stop();
        Err(LiveError::Config("start cancelled".into()))
    }

    fn cancelled_in(&self, slot: &Slot) -> bool {
        !matches!(*slot, Slot::Starting { cancelled: false, token } if token == self.token)
    }

    /// The slot is still this start's (cancelled or not).
    fn holds(&self, slot: &Slot) -> bool {
        matches!(*slot, Slot::Starting { token, .. } if token == self.token)
    }
}

impl Drop for StartGuard<'_> {
    fn drop(&mut self) {
        if !self.done {
            let mut slot = self.state.session.lock();
            if self.holds(&slot) {
                *slot = Slot::Idle;
            }
        }
    }
}

impl LiveState {
    /// Reserves the slot for a start; fails when a session runs or another start is under way. A
    /// cancelled start's slot is taken over: that start may still hang (a keychain dialog), and
    /// when it ends it stops its session and leaves this start's slot alone.
    pub fn begin_start(&self) -> Result<StartGuard<'_>, LiveError> {
        let mut slot = self.session.lock();
        match *slot {
            Slot::Idle | Slot::Starting { cancelled: true, .. } => {
                let token = self.starts.fetch_add(1, Ordering::SeqCst) + 1;
                *slot = Slot::Starting { cancelled: false, token };
                Ok(StartGuard { state: self, token, done: false })
            }
            Slot::Starting { cancelled: false, .. } | Slot::Live(..) => Err(LiveError::Config("already live".into())),
        }
    }

    /// Takes the running session to stop it; a start under way is cancelled instead.
    pub fn take(&self) -> Option<session::Session> {
        let mut slot = self.session.lock();
        match std::mem::take(&mut *slot) {
            Slot::Live(s, _) => Some(s),
            Slot::Starting { token, .. } => {
                *slot = Slot::Starting { cancelled: true, token };
                None
            }
            Slot::Idle => None,
        }
    }

    /// A session runs or a start is under way. A cancelled start (it may still hang in a keychain
    /// dialog) counts as off, as the window shows it: closing and quitting do not ask or wait.
    pub fn is_active(&self) -> bool {
        !matches!(*self.session.lock(), Slot::Idle | Slot::Starting { cancelled: true, .. })
    }

    /// Stops the running session on a background thread (the window closed); a start under way
    /// is cancelled. [`LiveState::shutdown`] waits for such stops when the app exits.
    pub fn stop_in_background(&self) {
        if let Some(session) = self.take() {
            self.stop_taken(session);
        }
    }

    /// Stops a session taken from the slot on a background thread ([`LiveState::shutdown`] waits).
    fn stop_taken(&self, session: session::Session) {
        match std::thread::Builder::new().name("live-stop".into()).spawn(move || session.stop()) {
            Ok(handle) => self.stopping.lock().push(handle),
            Err(e) => log::warn!("live: no thread to stop the session: {e}"),
        }
    }

    /// Ends a session just taken from the slot without the window: notes `reason` while the slot
    /// is still locked (so a newer session's clearing comes after it), then stops it in the
    /// background (stream and recording, as when the window closes).
    fn end_taken(&self, slot: parking_lot::MutexGuard<'_, Slot>, session: session::Session, reason: watchdog::EndReason) {
        *self.ended.lock() = Some(reason);
        drop(slot);
        self.stop_taken(session);
    }

    /// The Live Studio's page starts loading ([`watchdog`]): the old page will never stop its
    /// session, so it ends now (in the background); a start under way is cancelled. True when a
    /// session ended.
    pub fn end_for_reload(&self) -> bool {
        let mut slot = self.session.lock();
        match std::mem::take(&mut *slot) {
            Slot::Live(session, _) => {
                self.end_taken(slot, session, watchdog::EndReason::Reload);
                true
            }
            Slot::Starting { token, .. } => {
                *slot = Slot::Starting { cancelled: true, token };
                false
            }
            Slot::Idle => false,
        }
    }

    /// One look of the watchdog of session `generation` at `now`, under the session lock (a push
    /// or a new start in between counts): another or no session is [`watchdog::Tick::Gone`]; a
    /// silent one ends as with a reload, for [`watchdog::EndReason::NoFrames`].
    pub fn watchdog_tick(&self, generation: u64, awake_since: Instant, now: Instant) -> watchdog::Tick {
        let mut slot = self.session.lock();
        let Slot::Live(_, clock) = &*slot else { return watchdog::Tick::Gone };
        if clock.generation != generation {
            return watchdog::Tick::Gone;
        }
        if !watchdog::silent(clock, awake_since, now) {
            return watchdog::Tick::Keep;
        }
        if let Slot::Live(session, _) = std::mem::take(&mut *slot) {
            self.end_taken(slot, session, watchdog::EndReason::NoFrames);
        }
        watchdog::Tick::Silent
    }

    /// Sets how the watchdog of each installed session starts (once; later calls change nothing).
    pub fn connect_watchdog(&self, arm: Box<dyn Fn(u64) + Send + Sync>) {
        let _ = self.watchdog.set(arm);
    }

    /// Why the last session ended without the window, once (`live_take_ended`).
    pub fn take_ended(&self) -> Option<watchdog::EndReason> {
        self.ended.lock().take()
    }

    /// Hands one batch from the window to the running session (`None` when not live) and notes the
    /// push for the watchdog: a batch the session refuses still shows the page is alive.
    pub fn push(&self, bytes: &[u8]) -> Option<Result<(), LiveError>> {
        match &mut *self.session.lock() {
            Slot::Live(session, clock) => {
                clock.last_push = Some(Instant::now());
                Some(session.push_batch(bytes))
            }
            _ => None,
        }
    }

    /// App exit: stops a running session (clean unpublish, bounded by `session::STOP_WAIT`) and
    /// waits up to `wait` in all for stops still under way, so the process does not end mid-unpublish.
    pub fn shutdown(&self, wait: std::time::Duration) {
        let until = std::time::Instant::now() + wait;
        if let Some(session) = self.take() {
            session.stop();
        }
        let handles = std::mem::take(&mut *self.stopping.lock());
        for handle in handles {
            while !handle.is_finished() && std::time::Instant::now() < until {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            if handle.is_finished() {
                let _ = handle.join();
            }
        }
    }

    /// Runs `f` on the running session (`None` when not live).
    pub fn with_session<R>(&self, f: impl FnOnce(&mut session::Session) -> R) -> Option<R> {
        match &mut *self.session.lock() {
            Slot::Live(s, _) => Some(f(s)),
            _ => None,
        }
    }

    /// Takes the running session to stop it when `f` says so, under one lock (package K: a stop
    /// keeps a session that still records). A start under way is cancelled as by [`LiveState::take`].
    pub fn take_if(&self, f: impl FnOnce(&mut session::Session) -> bool) -> Option<session::Session> {
        let mut slot = self.session.lock();
        match &mut *slot {
            Slot::Live(s, _) => {
                if !f(s) {
                    return None;
                }
                match std::mem::take(&mut *slot) {
                    Slot::Live(s, _) => Some(s),
                    _ => None,
                }
            }
            Slot::Starting { cancelled, .. } => {
                *cancelled = true;
                None
            }
            Slot::Idle => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_live_window_gets_camera_and_microphone() {
        assert_eq!(permission("live", PermissionKind::Camera), PermissionResponse::Allow);
        assert_eq!(permission("live", PermissionKind::Microphone), PermissionResponse::Allow);
        assert_eq!(permission("live", PermissionKind::DisplayCapture), PermissionResponse::Default);
        assert_eq!(permission("live", PermissionKind::Geolocation), PermissionResponse::Deny);
        for label in ["main", "win-2", "present", "quick", "backup-quit", "Live", ""] {
            for kind in [PermissionKind::Camera, PermissionKind::Microphone, PermissionKind::DisplayCapture, PermissionKind::Other] {
                assert_eq!(permission(label, kind), PermissionResponse::Deny, "{label} {kind:?}");
            }
        }
    }

    /// Edit › Paste in the in-app menu bar (Windows) reads the clipboard: workspace windows only.
    #[test]
    fn only_workspace_windows_read_the_clipboard() {
        for label in ["main", "win-2"] {
            assert_eq!(permission(label, PermissionKind::ClipboardRead), PermissionResponse::Allow, "{label}");
        }
        for label in ["present", "quick", "backup-quit", "live", "Live", ""] {
            assert_eq!(permission(label, PermissionKind::ClipboardRead), PermissionResponse::Deny, "{label}");
        }
    }

    #[test]
    fn macos_major_versions() {
        assert_eq!(major_version("14.5.1"), Some(14));
        assert_eq!(major_version("26.7"), Some(26));
        assert_eq!(major_version("13"), Some(13));
        assert_eq!(major_version(""), None);
        let p = platform();
        #[cfg(target_os = "macos")]
        assert_eq!(p.supported, major_version(&p.version).is_some_and(|v| v >= MIN_MACOS));
        #[cfg(target_os = "linux")]
        assert!(!p.supported);
        let _ = p;
    }

    pub(super) fn idle_session() -> session::Session {
        use session::{DestinationSpec, Hooks, OutputFormat, OutputSpec, TRACK_VIDEO_LANDSCAPE};
        let meta = flv::StreamMeta { width: 1280, height: 720, fps: 30.0, video_kbps: 4500, audio_kbps: 160, sample_rate: 48_000, channels: 2 };
        let target = rtmp::Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        let hooks = Hooks { connect: Box::new(|_, _| Err(LiveError::Closed)), request_key: Box::new(|| {}) };
        session::Session::start(&[OutputSpec { format: OutputFormat::Landscape, track: TRACK_VIDEO_LANDSCAPE, meta }], vec![DestinationSpec { id: "d".into(), output: OutputFormat::Landscape, target }], hooks).unwrap()
    }

    #[test]
    fn a_second_start_is_refused_while_the_first_connects() {
        let state = LiveState::default();
        let guard = state.begin_start().unwrap();
        assert!(state.begin_start().is_err(), "second start during the first");
        assert!(state.with_session(|_| ()).is_none());
        guard.finish(idle_session()).unwrap();
        assert!(state.begin_start().is_err(), "start while live");
        assert!(state.with_session(|_| ()).is_some());
        state.take().unwrap().stop();
        assert!(state.begin_start().is_ok());
    }

    #[test]
    fn a_failed_start_frees_the_slot_and_a_cancelled_start_stops_its_session() {
        let state = LiveState::default();
        drop(state.begin_start().unwrap());
        let guard = state.begin_start().expect("slot free after an early error");
        assert!(state.take().is_none(), "stop during the start cancels it");
        assert!(guard.finish(idle_session()).is_err());
        assert!(state.with_session(|_| ()).is_none(), "the cancelled session is not installed");
        assert!(state.begin_start().is_ok());
    }

    /// Audit B12: closing the window right after "Cancel" asked whether to end a broadcast.
    #[test]
    fn a_cancelled_start_is_not_active() {
        let state = LiveState::default();
        let guard = state.begin_start().unwrap();
        assert!(state.is_active(), "a start under way");
        assert!(state.take().is_none(), "stop cancels it");
        assert!(!state.is_active());
        assert!(guard.finish(idle_session()).is_err(), "it still installs nothing");
        assert!(!state.is_active());
    }

    #[test]
    fn shutdown_stops_the_session_and_waits_for_background_stops() {
        let state = LiveState::default();
        state.begin_start().unwrap().finish(idle_session()).unwrap();
        assert!(state.is_active());
        state.stop_in_background();
        assert!(!state.is_active(), "the session left the slot at once");
        state.begin_start().unwrap().finish(idle_session()).unwrap();
        // As at app exit, with the stop wait of the tests (× the timing scale).
        let wait = crate::budget::scaled(session::STOP_WAIT + std::time::Duration::from_millis(500));
        let t = std::time::Instant::now();
        state.shutdown(wait);
        assert!(t.elapsed() < wait + crate::budget::scaled(std::time::Duration::from_millis(500)), "bounded: {:?}", t.elapsed());
        assert!(!state.is_active());
        assert!(state.stopping.lock().is_empty());
    }

    /// QA1 #1: the Live Studio's page reloads (or its web content restarts) while on air.
    #[test]
    fn a_page_load_ends_the_running_session_and_cancels_a_start() {
        let state = LiveState::default();
        assert!(!state.end_for_reload(), "nothing runs on a first load");
        state.begin_start().unwrap().finish(idle_session()).unwrap();
        assert!(state.end_for_reload());
        assert!(!state.is_active(), "the slot is free for the reloaded page");
        assert_eq!(state.take_ended(), Some(watchdog::EndReason::Reload));
        assert_eq!(state.take_ended(), None, "taken once");
        let guard = state.begin_start().unwrap();
        assert!(!state.end_for_reload(), "a start under way is cancelled, not reported");
        assert!(guard.finish(idle_session()).is_err());
        assert!(!state.is_active());
        state.shutdown(crate::budget::scaled(session::STOP_WAIT + std::time::Duration::from_millis(500)));
        assert!(state.stopping.lock().is_empty(), "the stop ran in the background and was waited for");
    }

    /// QA2 #1: the old start may hang (a keychain dialog) after a reload cancelled it; the
    /// reloaded page's start takes the slot over, and the old start, when it ends, neither
    /// installs its session nor frees the new start's slot.
    #[test]
    fn a_start_after_a_cancelled_one_takes_the_slot_over() {
        let state = LiveState::default();
        let old = state.begin_start().unwrap();
        assert!(!state.end_for_reload(), "the start under way is cancelled");
        let new = state.begin_start().expect("a cancelled start does not lock the reloaded page out");
        assert!(state.begin_start().is_err(), "a start that is not cancelled still holds the slot");
        assert!(old.finish(idle_session()).is_err(), "the old start's session is stopped");
        assert!(state.is_active(), "the new start keeps its slot");
        assert!(state.begin_start().is_err());
        new.finish(idle_session()).unwrap();
        assert!(state.with_session(|_| ()).is_some(), "the new session is installed");
        state.take().unwrap().stop();
        // An old start that fails early (dropped) frees nothing of a newer start either.
        let old = state.begin_start().unwrap();
        assert!(state.take().is_none(), "a stop cancels the start under way");
        let new = state.begin_start().unwrap();
        drop(old);
        assert!(state.is_active(), "the newer start still holds the slot");
        drop(new);
        assert!(!state.is_active());
    }

    #[test]
    fn each_installed_session_arms_its_own_watchdog() {
        let state = LiveState::default();
        let armed = std::sync::Arc::new(Mutex::new(Vec::new()));
        let seen = armed.clone();
        state.connect_watchdog(Box::new(move |g| seen.lock().push(g)));
        state.connect_watchdog(Box::new(|_| panic!("connected once")));
        state.begin_start().unwrap().finish(idle_session()).unwrap();
        assert!(state.end_for_reload());
        state.begin_start().unwrap().finish(idle_session()).unwrap();
        assert_eq!(state.take_ended(), None, "a new session clears an earlier end");
        assert_eq!(*armed.lock(), vec![1, 2]);
        drop(state.begin_start());
        assert_eq!(*armed.lock(), vec![1, 2], "a refused start arms nothing");
        state.shutdown(crate::budget::scaled(session::STOP_WAIT + std::time::Duration::from_millis(500)));
    }

    #[test]
    fn every_push_is_stamped_for_the_watchdog() {
        let state = LiveState::default();
        assert!(state.push(b"x").is_none(), "not live");
        state.begin_start().unwrap().finish(idle_session()).unwrap();
        let before = Instant::now();
        assert!(state.push(b"not a batch").unwrap().is_err());
        match &*state.session.lock() {
            Slot::Live(_, clock) => assert!(clock.last_push.is_some_and(|t| t >= before), "a refused batch still shows the page is alive"),
            _ => panic!("not live"),
        }
        state.take().unwrap().stop();
    }

    #[test]
    fn cues_are_bounded() {
        let cue = LiveCue { version: "LUT1912".into(), canon_ids: vec![43_003_017, 43_003_016, 43_003_016, 5] }.sanitize().unwrap();
        assert_eq!(cue.canon_ids, vec![43_003_016, 43_003_017]);
        assert!(LiveCue { version: "../x".into(), canon_ids: vec![43_003_016] }.sanitize().is_none());
        assert!(LiveCue { version: "KJV".into(), canon_ids: vec![] }.sanitize().is_none());
        assert!(LiveCue { version: "KJV".into(), canon_ids: (0..201).map(|i| 43_001_001 + i).collect() }.sanitize().is_none());
    }

    #[test]
    fn a_key_still_in_use_is_not_reported_as_a_refusal() {
        // QA2 Live #3: the session retries these; the window must not say "check the stream key".
        for text in ["NetStream.Publish.BadName: Already publishing", "NetStream.Publish.Denied: Stream name is already in use", "NetStream.Publish.BadName"] {
            assert_eq!(LiveError::Rejected(text.into()).to_string(), format!("[live] key in use: {text}"));
        }
        for text in ["NetStream.Publish.BadName: You are not allowed to publish the stream.", "NetStream.Publish.Rejected: Authentication failed for \u{2022}\u{2022}\u{2022}"] {
            assert_eq!(LiveError::Rejected(text.into()).to_string(), format!("[live] server refused: {text}"));
        }
    }
}
