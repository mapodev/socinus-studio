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

#[cfg(test)]
mod ffmpeg_tests;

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
    #[error("[live] server refused: {0}")]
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
/// second start is refused; `live_stop` or closing the window meanwhile marks it cancelled.
#[derive(Default)]
pub enum Slot {
    #[default]
    Idle,
    Starting {
        cancelled: bool,
    },
    Live(session::Session),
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
}

/// A reserved start ([`LiveState::begin_start`]). Dropped without [`StartGuard::finish`] (an
/// error before the session existed), it frees the slot again.
pub struct StartGuard<'a> {
    state: &'a LiveState,
    done: bool,
}

impl StartGuard<'_> {
    /// Installs the started session. If the start was cancelled meanwhile, the session is stopped
    /// and the start fails.
    pub fn finish(mut self, session: session::Session) -> Result<(), LiveError> {
        self.done = true;
        let mut slot = self.state.session.lock();
        if matches!(*slot, Slot::Starting { cancelled: false }) {
            *slot = Slot::Live(session);
            return Ok(());
        }
        *slot = Slot::Idle;
        drop(slot);
        session.stop();
        Err(LiveError::Config("start cancelled".into()))
    }
}

impl Drop for StartGuard<'_> {
    fn drop(&mut self) {
        if !self.done {
            let mut slot = self.state.session.lock();
            if matches!(*slot, Slot::Starting { .. }) {
                *slot = Slot::Idle;
            }
        }
    }
}

impl LiveState {
    /// Reserves the slot for a start; fails when a session runs or another start is under way.
    pub fn begin_start(&self) -> Result<StartGuard<'_>, LiveError> {
        let mut slot = self.session.lock();
        match *slot {
            Slot::Idle => {
                *slot = Slot::Starting { cancelled: false };
                Ok(StartGuard { state: self, done: false })
            }
            Slot::Starting { .. } | Slot::Live(_) => Err(LiveError::Config("already live".into())),
        }
    }

    /// Takes the running session to stop it; a start under way is cancelled instead.
    pub fn take(&self) -> Option<session::Session> {
        let mut slot = self.session.lock();
        match std::mem::take(&mut *slot) {
            Slot::Live(s) => Some(s),
            Slot::Starting { .. } => {
                *slot = Slot::Starting { cancelled: true };
                None
            }
            Slot::Idle => None,
        }
    }

    /// A session runs or a start is under way.
    pub fn is_active(&self) -> bool {
        !matches!(*self.session.lock(), Slot::Idle)
    }

    /// Stops the running session on a background thread (the window closed); a start under way
    /// is cancelled. [`LiveState::shutdown`] waits for such stops when the app exits.
    pub fn stop_in_background(&self) {
        if let Some(session) = self.take() {
            match std::thread::Builder::new().name("live-stop".into()).spawn(move || session.stop()) {
                Ok(handle) => self.stopping.lock().push(handle),
                Err(e) => log::warn!("live: no thread to stop the session: {e}"),
            }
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
            Slot::Live(s) => Some(f(s)),
            _ => None,
        }
    }

    /// Takes the running session to stop it when `f` says so, under one lock (package K: a stop
    /// keeps a session that still records). A start under way is cancelled as by [`LiveState::take`].
    pub fn take_if(&self, f: impl FnOnce(&mut session::Session) -> bool) -> Option<session::Session> {
        let mut slot = self.session.lock();
        match &mut *slot {
            Slot::Live(s) => {
                if !f(s) {
                    return None;
                }
                match std::mem::take(&mut *slot) {
                    Slot::Live(s) => Some(s),
                    _ => None,
                }
            }
            Slot::Starting { .. } => {
                *slot = Slot::Starting { cancelled: true };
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

    fn idle_session() -> session::Session {
        use session::{DestinationSpec, Hooks, OutputFormat, OutputSpec, TRACK_VIDEO_LANDSCAPE};
        let meta = flv::StreamMeta { width: 1280, height: 720, fps: 30.0, video_kbps: 4500, audio_kbps: 160, sample_rate: 48_000, channels: 2 };
        let target = rtmp::Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        let hooks = Hooks { connect: Box::new(|_| Err(LiveError::Closed)), request_key: Box::new(|| {}) };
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

    #[test]
    fn cues_are_bounded() {
        let cue = LiveCue { version: "LUT1912".into(), canon_ids: vec![43_003_017, 43_003_016, 43_003_016, 5] }.sanitize().unwrap();
        assert_eq!(cue.canon_ids, vec![43_003_016, 43_003_017]);
        assert!(LiveCue { version: "../x".into(), canon_ids: vec![43_003_016] }.sanitize().is_none());
        assert!(LiveCue { version: "KJV".into(), canon_ids: vec![] }.sanitize().is_none());
        assert!(LiveCue { version: "KJV".into(), canon_ids: (0..201).map(|i| 43_001_001 + i).collect() }.sanitize().is_none());
    }
}
