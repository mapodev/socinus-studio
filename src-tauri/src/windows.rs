//! Workspace windows, like a browser: one app instance, any number of windows, each a full
//! workspace with its own dock layout.
//!
//! - Labels: `main` and `win-<n>`; only these get the workspace capability
//!   (`capabilities/default.json`). The presentation window (`present`) is not a workspace.
//! - Every window is built from the `main` entry of the Tauri configuration, so all of them have
//!   the same edge-to-edge chrome (overlay title bar on macOS, undecorated on Windows and Linux).
//! - Window session (`windows.json` in the app data folder): per window its bounds and the id of
//!   the session it shows (`crate::sessions`, `sessions.json`: link groups, dock layout, name).
//!   Closing a window removes it from `windows.json` unless it is the last one and archives its
//!   session; quitting keeps all of them, and the next start reopens them (on the primary monitor
//!   when the saved one is gone). Older files kept the layout per window; it moves into a session.
//! - The native menu follows the focused window: each window reports its menu state, the menu
//!   shows the state of the focused one and menu events go to it.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent};

use crate::menu::MenuState;
use crate::sessions::{self, SessionPatch, SessionSeed, SessionStore, SessionSummary};

pub const MAIN_LABEL: &str = "main";
const PREFIX: &str = "win-";
const SESSION_FILE: &str = "windows.json";
/// Event to all windows: the list of windows (titles, focus) changed.
pub const CHANGED_EVENT: &str = "windows:changed";
/// Event to one window: panels moved into it (`{ panels, from }`).
pub const RECEIVE_EVENT: &str = "windows:receive-panels";
/// Event to one window: send all panels to the named window and close.
pub const MERGE_EVENT: &str = "windows:merge-into";
/// Event to all windows: a session was renamed, linked, created, closed or deleted.
pub const SESSIONS_EVENT: &str = "sessions:changed";
/// Largest layout or panel transfer accepted from a window (bytes of JSON).
pub const MAX_TRANSFER_BYTES: usize = 2 * 1024 * 1024;

/// `main` or `win-<digits>`: the windows that carry a workspace.
pub fn is_workspace_label(label: &str) -> bool {
    label == MAIN_LABEL || label.strip_prefix(PREFIX).is_some_and(|n| !n.is_empty() && n.len() <= 9 && n.bytes().all(|b| b.is_ascii_digit()))
}

fn label_number(label: &str) -> Option<u32> {
    label.strip_prefix(PREFIX).and_then(|n| n.parse().ok())
}

/// Window bounds in logical pixels (outer position, inner size).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
}

/// A rectangle on the desktop (monitor work area or window frame).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }
}

/// Smallest window size (as in `tauri.conf.json`).
const MIN_WIDTH: f64 = 960.0;
const MIN_HEIGHT: f64 = 600.0;

/// Saved bounds if the window's title bar is still on one of `monitors` (logical rects), with
/// the size capped to that monitor; `None` when the monitor is gone (the caller centers the
/// window on the primary monitor instead).
pub fn fit_bounds(b: Bounds, monitors: &[Rect]) -> Option<Bounds> {
    if !(b.x.is_finite() && b.y.is_finite() && b.width.is_finite() && b.height.is_finite()) {
        return None;
    }
    // A grip point on the title bar: 80 px in from the left, 12 px down.
    let (gx, gy) = (b.x + (b.width / 2.0).min(80.0), b.y + 12.0);
    let m = monitors.iter().find(|m| m.contains(gx, gy))?;
    Some(Bounds {
        width: b.width.clamp(MIN_WIDTH.min(m.width), m.width.max(MIN_WIDTH)),
        height: b.height.clamp(MIN_HEIGHT.min(m.height), m.height.max(MIN_HEIGHT)),
        ..b
    })
}

/// The next window of a series: offset like a browser's "New Window".
pub fn cascade(b: Bounds) -> Bounds {
    Bounds { x: b.x + 28.0, y: b.y + 28.0, maximized: false, ..b }
}

/// A window for a tab dropped at `cursor` (logical): the cursor lands on its tab strip.
pub fn detached_bounds(cursor: (f64, f64), width: f64, height: f64) -> Bounds {
    Bounds { x: cursor.0 - 140.0, y: cursor.1 - 52.0, width, height, maximized: false }
}

/// Where a dragged tab was released.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DropTarget {
    /// Over the window it came from (dockview handled it, or the drag was cancelled there).
    Inside,
    /// Over another workspace window.
    Window { label: String },
    /// Outside every window: open a new one there.
    Outside,
}

/// Decides the drop target from the cursor and the window frames (all physical pixels). The
/// frames come front to back; the first one under the cursor wins.
pub fn drop_target(cursor: (f64, f64), source: &str, frames: &[(String, Rect)]) -> DropTarget {
    match frames.iter().find(|(_, r)| r.contains(cursor.0, cursor.1)) {
        Some((label, _)) if label == source => DropTarget::Inside,
        Some((label, _)) => DropTarget::Window { label: label.clone() },
        None => DropTarget::Outside,
    }
}

/// What a second launch of the app asks the running instance to do.
#[derive(Debug, Clone, PartialEq)]
pub enum LaunchRoute {
    /// Plain launch (Dock, Start menu, double-click): a new window, like a browser.
    NewWindow,
    /// `socinusstudio://` links or study packs (`.sstudy`): handed to a window (`deeplink`).
    Open(Vec<crate::deeplink::Incoming>),
    /// Never handled here: `--mcp` runs as its own headless process.
    Ignore,
}

/// Routes the arguments of a second launch (`args[0]` is the executable) started in `cwd`.
pub fn route_launch(args: &[String], cwd: &Path) -> LaunchRoute {
    let rest = args.get(1..).unwrap_or(&[]);
    if rest.iter().any(|a| a == "--mcp") {
        LaunchRoute::Ignore
    } else {
        let items = crate::deeplink::from_args(args, cwd);
        if items.is_empty() {
            LaunchRoute::NewWindow
        } else {
            LaunchRoute::Open(items)
        }
    }
}

/// One window of the session.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WindowRecord {
    pub label: String,
    #[serde(default)]
    pub bounds: Option<Bounds>,
    /// The session this window shows (`sessions.json`).
    #[serde(default)]
    pub session: Option<String>,
    /// Dock layout of files written before sessions existed (moved into a session on load).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Session {
    #[serde(default)]
    pub windows: Vec<WindowRecord>,
}

impl Session {
    /// Reads the session; a missing or damaged file is an empty session (a damaged one is kept
    /// beside as `.damaged-<ms>`, `fileio::read_json_state`).
    pub fn load(path: &Path) -> Session {
        crate::fileio::read_json_state(path).ok().unwrap_or_default()
    }

    /// Writes atomically and durably (`fileio::write_durable`).
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        crate::fileio::check_held(path)?;
        crate::fileio::write_durable(path, &serde_json::to_vec(self)?)
    }

    /// The session prepared for a start: invalid and duplicate labels dropped, a session shown in
    /// two windows only kept in the first; the `main` record (or, if the main window was closed
    /// earlier, the first one) belongs to the main window, which is listed first.
    pub fn for_start(self) -> Session {
        let mut seen = HashSet::new();
        let mut shown = HashSet::new();
        let mut windows: Vec<WindowRecord> = self.windows.into_iter().filter(|w| is_workspace_label(&w.label) && seen.insert(w.label.clone())).collect();
        for w in &mut windows {
            if w.session.as_ref().is_some_and(|id| !shown.insert(id.clone())) {
                w.session = None;
            }
        }
        if let Some(i) = windows.iter().position(|w| w.label == MAIN_LABEL) {
            let main = windows.remove(i);
            windows.insert(0, main);
        } else if let Some(first) = windows.first_mut() {
            first.label = MAIN_LABEL.to_string();
        }
        Session { windows }
    }

    pub fn get(&self, label: &str) -> Option<&WindowRecord> {
        self.windows.iter().find(|w| w.label == label)
    }

    pub fn entry(&mut self, label: &str) -> &mut WindowRecord {
        if let Some(i) = self.windows.iter().position(|w| w.label == label) {
            return &mut self.windows[i];
        }
        self.windows.push(WindowRecord { label: label.to_string(), ..Default::default() });
        self.windows.last_mut().expect("just pushed")
    }

    pub fn remove(&mut self, label: &str) {
        self.windows.retain(|w| w.label != label);
    }

    /// Moves layouts of an older `windows.json` into sessions and drops references to sessions
    /// that no longer exist. Returns true when anything changed.
    pub fn migrate(&mut self, store: &mut SessionStore, now: i64) -> bool {
        let mut changed = false;
        for w in &mut self.windows {
            if w.session.as_ref().is_some_and(|id| store.get(id).is_none()) {
                w.session = None;
                changed = true;
            }
            if let Some(layout) = w.layout.take() {
                changed = true;
                match w.session.as_ref() {
                    Some(id) => store.save_layout(id, layout, now),
                    None => w.session = Some(store.create(SessionSeed { layout: Some(layout), ..Default::default() }, now)),
                }
            }
        }
        changed
    }

    /// Session id → window label of the windows in this session file.
    pub fn shown(&self) -> HashMap<String, String> {
        self.windows.iter().filter_map(|w| w.session.clone().map(|s| (s, w.label.clone()))).collect()
    }

    /// The first free `win-<n>` number.
    pub fn next_number(&self) -> u32 {
        self.windows.iter().filter_map(|w| label_number(&w.label)).max().map_or(2, |n| n + 1)
    }
}

/// Runtime state of the windows (managed by Tauri).
pub struct Windows {
    path: Option<PathBuf>,
    session: Mutex<Session>,
    sessions_path: Option<PathBuf>,
    /// The sessions (lock after `session` when both are needed).
    store: Mutex<SessionStore>,
    /// Panels a new window takes on start (`window_start`).
    pending: Mutex<HashMap<String, Vec<Value>>>,
    /// Windows the user closed (close button, ⌘W, `close()`), as opposed to windows torn down on quit.
    closing: Mutex<HashSet<String>>,
    /// Windows closing because their panels moved elsewhere (merge, last panel moved out) or
    /// because of undo/redo: their close is not recorded as an undoable step.
    quiet: Mutex<HashSet<String>>,
    /// Windows whose page wrote its pending edits before the close (`quitsave::save_window_then`):
    /// their next close request goes through.
    close_saved: Mutex<HashSet<String>>,
    quitting: AtomicBool,
    next: AtomicU32,
    focused: Mutex<Option<String>>,
    menus: Mutex<HashMap<String, MenuState>>,
    /// Held while the session files are written: one writer at a time ([`Windows::flush`]); what
    /// the last writes left on disk.
    writing: Mutex<WriteLog>,
    /// When the pending background write is due ([`flush_soon`]).
    timer: WriteTimer,
}

/// What the last write of one session file left on disk.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Written {
    hash: u64,
    /// Whether these bytes were synced to disk.
    synced: bool,
    /// When the file was last synced (`None`: never in this run).
    synced_at: Option<std::time::Instant>,
}

#[derive(Debug, Default)]
struct WriteLog {
    session: Option<Written>,
    store: Option<Written>,
}

/// How a background write is made at most this long after the last durable one is durable too, so
/// a power loss during a long session loses at most this span (a crash of the app loses nothing:
/// the system holds what was written).
const DURABLE_EVERY: std::time::Duration = std::time::Duration::from_secs(60);

/// How a session file is written: `None` = not at all (the disk already holds these bytes, as
/// durably as asked), `Some(true)` = synced to disk, `Some(false)` = atomically, without a sync.
/// Quitting and starting write durably (`durable`); background writes sync at most every
/// [`DURABLE_EVERY`].
fn write_mode(last: Option<Written>, hash: u64, durable: bool, now: std::time::Instant) -> Option<bool> {
    let sync = durable || !last.and_then(|w| w.synced_at).is_some_and(|t| now.duration_since(t) < DURABLE_EVERY);
    match last {
        Some(w) if w.hash == hash && (w.synced || !sync) => None,
        _ => Some(sync),
    }
}

fn hash_bytes(bytes: &[u8]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut h);
    h.finish()
}

/// Writes one session file as [`write_mode`] says and records it in `last`. Returns whether it
/// was written.
fn write_state(path: &Path, bytes: &[u8], last: &mut Option<Written>, durable: bool) -> std::io::Result<bool> {
    let hash = hash_bytes(bytes);
    let now = std::time::Instant::now();
    let Some(sync) = write_mode(*last, hash, durable, now) else { return Ok(false) };
    // A file that could not be read at start is never replaced while it is still in place.
    crate::fileio::check_held(path)?;
    if sync {
        crate::fileio::write_durable(path, bytes)?;
    } else {
        crate::fileio::write_atomic(path, bytes)?;
    }
    let synced_at = if sync { Some(now) } else { last.and_then(|w| w.synced_at) };
    *last = Some(Written { hash, synced: sync, synced_at });
    Ok(true)
}

/// The deadline of the pending background write. A later change with a shorter delay brings it
/// forward; a longer delay never pushes it back.
#[derive(Default)]
struct WriteTimer {
    due: Mutex<Option<std::time::Instant>>,
    changed: Condvar,
}

impl WriteTimer {
    /// Sets the deadline to `at` unless an earlier one is pending. Returns true when no write was
    /// pending: the caller starts the thread that [`WriteTimer::wait`]s.
    fn schedule(&self, at: std::time::Instant) -> bool {
        let mut due = self.due.lock();
        match *due {
            Some(d) if d <= at => false,
            Some(_) => {
                *due = Some(at);
                self.changed.notify_all();
                false
            }
            None => {
                *due = Some(at);
                true
            }
        }
    }

    /// Waits until the deadline and clears it (before the write: a change during the write
    /// schedules the next one).
    fn wait(&self) {
        let mut due = self.due.lock();
        while let Some(d) = *due {
            if std::time::Instant::now() >= d {
                *due = None;
                return;
            }
            self.changed.wait_until(&mut due, d);
        }
    }

    /// Drops the pending deadline (the write runs in place instead).
    fn cancel(&self) {
        *self.due.lock() = None;
    }
}

impl Windows {
    pub fn new(data_dir: Option<&Path>) -> Windows {
        let path = data_dir.map(|d| d.join(SESSION_FILE));
        let sessions_path = data_dir.map(|d| d.join(sessions::SESSIONS_FILE));
        let mut session = path.as_deref().map(Session::load).unwrap_or_default().for_start();
        let mut store = sessions_path.as_deref().map(SessionStore::load).unwrap_or_default();
        let migrated = session.migrate(&mut store, crate::user::now_ms());
        let next = session.next_number();
        let windows = Windows {
            path,
            session: Mutex::new(session),
            sessions_path,
            store: Mutex::new(store),
            pending: Mutex::new(HashMap::new()),
            closing: Mutex::new(HashSet::new()),
            quiet: Mutex::new(HashSet::new()),
            close_saved: Mutex::new(HashSet::new()),
            quitting: AtomicBool::new(false),
            next: AtomicU32::new(next),
            focused: Mutex::new(None),
            menus: Mutex::new(HashMap::new()),
            writing: Mutex::new(WriteLog::default()),
            timer: WriteTimer::default(),
        };
        if migrated {
            windows.flush(true);
        }
        windows
    }

    /// Writes `windows.json` and `sessions.json` now. The files are written from a snapshot, outside
    /// the state locks (commands on the main thread never wait for the disk); writers take turns
    /// and each snapshots under its turn, so the last write always holds the newest state.
    /// A file whose content did not change is not written again (a link change leaves
    /// `windows.json` alone); `durable` syncs to disk (quit, start), else see [`write_mode`].
    /// Returns how many files were written.
    fn flush(&self, durable: bool) -> usize {
        let mut log = self.writing.lock();
        let (session, store) = {
            let session = self.session.lock();
            let shown = session.shown();
            let mut store = self.store.lock();
            store.prune(&|id| shown.contains_key(id));
            (session.clone(), store.clone())
        };
        let mut written = 0;
        if let Some(path) = &self.path {
            match serde_json::to_vec(&session).map_err(std::io::Error::from).and_then(|b| write_state(path, &b, &mut log.session, durable)) {
                Ok(w) => written += usize::from(w),
                Err(e) => log::warn!("window session not saved: {e}"),
            }
        }
        if let Some(path) = &self.sessions_path {
            match serde_json::to_vec(&store).map_err(std::io::Error::from).and_then(|b| write_state(path, &b, &mut log.store, durable)) {
                Ok(w) => written += usize::from(w),
                Err(e) => log::warn!("sessions not saved: {e}"),
            }
        }
        written
    }

    /// The session of a window, created when it has none (first start, damaged file).
    fn session_of(&self, label: &str) -> String {
        let mut session = self.session.lock();
        let mut store = self.store.lock();
        let rec = session.entry(label);
        match rec.session.clone().filter(|id| store.get(id).is_some()) {
            Some(id) => id,
            None => {
                let id = store.create(SessionSeed::default(), crate::user::now_ms());
                rec.session = Some(id.clone());
                id
            }
        }
    }

    /// Refreshes the stored bounds of window `label` with `capture`, which gets the previous bounds.
    /// `capture` runs with no state lock held: off the main thread the window getters wait for the
    /// event loop, and a main-thread handler waiting on `session` meanwhile would never answer them
    /// (the update install's `save_all` runs on an async worker). Only a window still in the
    /// session is updated, so a window closed during the capture does not come back.
    fn update_bounds(&self, label: &str, capture: impl FnOnce(Option<Bounds>) -> Option<Bounds>) {
        let Some(previous) = self.session.lock().get(label).map(|r| r.bounds) else { return };
        let bounds = capture(previous);
        if let Some(rec) = self.session.lock().windows.iter_mut().find(|w| w.label == label) {
            rec.bounds = bounds;
        }
    }

    fn new_label(&self) -> String {
        format!("{PREFIX}{}", self.next.fetch_add(1, Ordering::SeqCst))
    }

    pub fn focused(&self) -> Option<String> {
        self.focused.lock().clone()
    }
}

/// Workspace windows that exist right now, main first, then by number.
pub fn workspace_windows<R: Runtime>(app: &AppHandle<R>) -> Vec<WebviewWindow<R>> {
    let mut list: Vec<WebviewWindow<R>> = app.webview_windows().into_values().filter(|w| is_workspace_label(w.label())).collect();
    list.sort_by_key(|w| label_number(w.label()).unwrap_or(0));
    list
}

/// Current bounds of a window in logical pixels; `None` while minimized. A maximized window
/// keeps its last normal bounds (from `previous`) and only sets the flag.
fn capture<R: Runtime>(window: &Window<R>, previous: Option<Bounds>) -> Option<Bounds> {
    if window.is_minimized().unwrap_or(false) {
        return previous;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        return previous.map(|b| Bounds { maximized: true, ..b });
    }
    let scale = window.scale_factor().ok()?;
    let pos = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some(Bounds { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized: false })
}

fn record_bounds<R: Runtime>(app: &AppHandle<R>, window: &Window<R>) {
    app.state::<Windows>().update_bounds(window.label(), |previous| capture(window, previous));
}

fn monitor_rects<R: Runtime>(app: &AppHandle<R>) -> Vec<Rect> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let s = m.scale_factor();
            let p = m.position().to_logical::<f64>(s);
            let z = m.size().to_logical::<f64>(s);
            Rect { x: p.x, y: p.y, width: z.width, height: z.height }
        })
        .collect()
}

/// Creates a workspace window (hidden until its page has loaded, see `show`). `bounds` that no
/// longer fit any monitor are dropped and the window is centered.
pub fn open<R: Runtime>(app: &AppHandle<R>, label: Option<String>, bounds: Option<Bounds>, panels: Vec<Value>, session: SessionChoice) -> tauri::Result<String> {
    let state = app.state::<Windows>();
    let label = label.filter(|l| is_workspace_label(l) && app.get_webview_window(l).is_none()).unwrap_or_else(|| state.new_label());
    crate::quick::on_workspace_opened(app);
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_LABEL)
        .cloned()
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    config.label = label.clone();
    config.visible = false;
    config.create = false;
    let fitted = bounds.and_then(|b| fit_bounds(b, &monitor_rects(app)));
    match fitted {
        Some(b) => {
            config.x = Some(b.x);
            config.y = Some(b.y);
            config.width = b.width;
            config.height = b.height;
            config.center = false;
        }
        None => config.center = true,
    }
    if !panels.is_empty() {
        state.pending.lock().insert(label.clone(), panels);
    }
    {
        let mut windows = state.session.lock();
        let mut store = state.store.lock();
        let now = crate::user::now_ms();
        let shown = windows.shown();
        let id = match session {
            SessionChoice::Existing(id) if store.get(&id).is_some() && shown.get(&id).is_none_or(|l| *l == label) => {
                store.touch(&id, now);
                id
            }
            SessionChoice::Existing(_) => store.create(SessionSeed::default(), now),
            SessionChoice::New(seed) => store.create(seed, now),
        };
        let rec = windows.entry(&label);
        rec.bounds = fitted;
        rec.session = Some(id);
    }
    // QA builds (debug, `SOZZINI_QA_DIR`, `qahook.rs`): the release-test flows drive the window while
    // the screen may be locked; WebKit would throttle the hidden page's timers more and more (macOS 14+)
    // until a flow's waits time out. Release builds keep the default policy.
    #[cfg(debug_assertions)]
    if std::env::var_os("SOZZINI_QA_DIR").is_some_and(|v| !v.is_empty()) {
        config.background_throttling = Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    let window = WebviewWindowBuilder::from_config(app, &config)?.on_new_window(crate::navlock::deny_new_window).build()?;
    // In-app drags (tabs, list rows) reach the page; files keep the Tauri drop path (ADR 0009).
    crate::dragroute::install(&window);
    if fitted.is_some_and(|b| b.maximized) {
        let _ = window.maximize();
    }
    // Never leave a window hidden, even if its page load event is missed.
    let handle = app.clone();
    let shown = label.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        show(&handle, &shown);
    });
    let _ = app.emit(CHANGED_EVENT, ());
    let _ = app.emit(SESSIONS_EVENT, ());
    Ok(label)
}

/// Which session a new window shows.
#[derive(Debug, Clone)]
pub enum SessionChoice {
    /// A saved session (reopened from "Recent sessions" or the window session); a new one if it
    /// is gone or already shown in another window.
    Existing(String),
    /// A new session, clean or seeded (duplicate, "open in new session").
    New(SessionSeed),
}

impl SessionChoice {
    fn of(rec: &WindowRecord) -> SessionChoice {
        rec.session.clone().map_or_else(|| SessionChoice::New(SessionSeed::default()), SessionChoice::Existing)
    }
}

/// Shows and focuses a window that is still hidden.
pub fn show<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        if !window.is_visible().unwrap_or(false) {
            if crate::shots::enabled() {
                crate::shots::present(&window);
                return;
            }
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// A new window next to the focused one (or centered when there is none).
pub fn open_new<R: Runtime>(app: &AppHandle<R>, session: SessionChoice) -> tauri::Result<String> {
    let from = app.state::<Windows>().focused().and_then(|l| app.get_webview_window(&l)).or_else(|| workspace_windows(app).into_iter().next());
    let bounds = from.and_then(|w| capture(&w.as_ref().window(), None)).map(cascade);
    open(app, None, bounds, Vec::new(), session)
}

/// Brings the app to the front: the focused (or first) workspace window; a new one if none exists.
pub fn focus_any<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<Windows>();
    let target = state.focused().and_then(|l| app.get_webview_window(&l)).or_else(|| workspace_windows(app).into_iter().next());
    match target {
        Some(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        None => reopen(app),
    }
}

/// No workspace window left (start, macOS Dock click): reopen the last session's windows, or a
/// fresh one. The main window is created here like every other (`"create": false` in the
/// configuration), so it gets the same new-window lock (`navlock::deny_new_window`) and bounds.
pub fn reopen<R: Runtime>(app: &AppHandle<R>) {
    if !workspace_windows(app).is_empty() {
        return;
    }
    let records = {
        let state = app.state::<Windows>();
        let mut session = state.session.lock();
        *session = std::mem::take(&mut *session).for_start();
        session.windows.clone()
    };
    if records.is_empty() {
        let _ = open(app, Some(MAIN_LABEL.into()), None, Vec::new(), SessionChoice::New(SessionSeed::default()));
    }
    for rec in records {
        if let Err(e) = open(app, Some(rec.label.clone()), rec.bounds, Vec::new(), SessionChoice::of(&rec)) {
            log::warn!("window {} not reopened: {e}", rec.label);
        }
    }
}

/// Handles a second launch of the app (single-instance plugin); `cwd` is that process's working
/// directory, against which relative study pack paths resolve.
pub fn on_second_launch<R: Runtime>(app: &AppHandle<R>, args: &[String], cwd: &str) {
    match route_launch(args, Path::new(cwd)) {
        LaunchRoute::NewWindow => {
            if workspace_windows(app).is_empty() {
                reopen(app);
            } else if let Err(e) = open_new(app, SessionChoice::New(SessionSeed::default())) {
                log::warn!("new window failed: {e}");
            }
        }
        LaunchRoute::Open(items) => crate::deeplink::deliver(app, items),
        LaunchRoute::Ignore => {}
    }
}

/// Window events of every window (registered on the builder).
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let label = window.label().to_string();
    if !is_workspace_label(&label) {
        return;
    }
    let app = window.app_handle();
    let state = app.state::<Windows>();
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => record_bounds(app, window),
        // Files dropped here may be compiled into personal books, imported as modules or a study
        // pack, or read by the reference auditor: one approval for all (`commands::approved`,
        // ADR 0009). Tauri emits the drop to the web view and calls this listener in the same
        // main-thread step; the web view's IPC requests are taken on the main thread as well, so a
        // command about the drop always finds it approved.
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            crate::commands::approved::approve(paths);
            log::info!("{} file(s) dropped onto {label}", paths.len());
        }
        WindowEvent::Focused(true) => {
            if let Some(s) = app.try_state::<crate::sync::runtime::SyncState>() {
                s.focused();
            }
            *state.focused.lock() = Some(label.clone());
            if let Some(menu) = state.menus.lock().get(&label) {
                apply_menu(app, menu);
            }
            let _ = app.emit(CHANGED_EVENT, ());
        }
        WindowEvent::CloseRequested { api, .. } => {
            // Closing a window (⌘W, close button, the last window on Windows/Linux) first lets the
            // page write the edits still waiting in an editor's autosave debounce: the close is
            // held until the page answered or `quitsave::WINDOW_WAIT` passed, then made again.
            // Quitting runs its own round for every window (`quitsave::hold_exit`).
            if !state.close_saved.lock().remove(&label) && !state.quitting.load(Ordering::SeqCst) {
                let handle = app.clone();
                let target = label.clone();
                let held = crate::commands::quitsave::save_window_then(app, &label, move || {
                    let Some(w) = handle.get_webview_window(&target) else { return };
                    handle.state::<Windows>().close_saved.lock().insert(target.clone());
                    if let Err(e) = w.close() {
                        handle.state::<Windows>().close_saved.lock().remove(&target);
                        log::warn!("window {target} not closed after its save: {e}");
                    }
                });
                if held {
                    api.prevent_close();
                    return;
                }
            }
            record_bounds(app, window);
            state.closing.lock().insert(label);
        }
        WindowEvent::Destroyed => {
            state.close_saved.lock().remove(&label);
            state.menus.lock().remove(&label);
            state.pending.lock().remove(&label);
            {
                let mut focused = state.focused.lock();
                if focused.as_deref() == Some(label.as_str()) {
                    *focused = None;
                }
            }
            let user_closed = state.closing.lock().remove(&label);
            let quiet = state.quiet.lock().remove(&label);
            let others = workspace_windows(app).into_iter().any(|w| w.label() != label);
            if user_closed && others && !state.quitting.load(Ordering::SeqCst) {
                let mut session = state.session.lock();
                // Its session is archived (or dropped if nothing happened in it).
                if let Some(id) = session.get(&label).and_then(|r| r.session.clone()) {
                    let mut store = state.store.lock();
                    let before = store.get(&id).cloned();
                    store.close(&id, crate::user::now_ms());
                    if !quiet {
                        // Undo reopens the window; a dropped session travels with the entry.
                        let record = if store.get(&id).is_some() { None } else { before.clone() };
                        let name = before.map(|r| r.name).unwrap_or_default();
                        crate::commands::undo_custom::record_session_close(app, id, name, record);
                    }
                }
                session.remove(&label);
            }
            // Written in the background like every other change: closing a window never waits for
            // the disk (or for a write already running); quitting writes synchronously (`save_all`).
            flush_soon(app, FLUSH_DELAY);
            let _ = app.emit(CHANGED_EVENT, ());
            let _ = app.emit(SESSIONS_EVENT, ());
            if !others {
                crate::quick::on_last_workspace_closed(app);
            }
            // Windows and Linux quit with their last window, even if a presentation is still open,
            // unless the user keeps the app running in the tray.
            if !others && !cfg!(target_os = "macos") && !crate::quick::keeps_running(app) {
                state.quitting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
        }
        _ => {}
    }
}

/// Quit requested (⌘Q, last window on Windows/Linux …): keep every open window in the session.
/// Returns false when the app should keep running (macOS without windows, like a browser).
/// The app is quitting (windows close without asking).
pub fn is_quitting<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Windows>().is_some_and(|s| s.quitting.load(Ordering::SeqCst))
}

pub fn on_exit_requested<R: Runtime>(app: &AppHandle<R>, code: Option<i32>) -> bool {
    let state = app.state::<Windows>();
    if code.is_none() && (cfg!(target_os = "macos") || crate::quick::keeps_running(app)) && !state.quitting.load(Ordering::SeqCst) {
        return false;
    }
    state.quitting.store(true, Ordering::SeqCst);
    save_all(app);
    true
}

/// A held quit was cancelled (a window kept unsaved changes, `quitsave`): closing windows saves
/// per window again, and the next quit request is a new one.
pub fn quit_cancelled<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<Windows>() {
        state.quitting.store(false, Ordering::SeqCst);
    }
}

/// How long [`flush_soon`] gathers changes before it writes.
const FLUSH_DELAY: std::time::Duration = std::time::Duration::from_millis(400);
/// How long it gathers changes nobody sees elsewhere (link groups of a session, sent on every
/// navigation): reading through chapters writes about every few seconds, not every second.
const IDLE_DELAY: std::time::Duration = std::time::Duration::from_secs(5);

/// Writes the session files on a background thread after `delay`; changes in the meantime share
/// one write, and a shorter delay brings a pending write forward. Every change made on the main
/// thread (layouts, session patches, window close, session rename/delete/import/restore) goes this
/// way, so no main-thread step waits for the disk or for a write in progress. Quitting writes
/// synchronously and durably ([`save_all`] from the exit events), so a pending write is never
/// needed for safety.
fn flush_soon<R: Runtime>(app: &AppHandle<R>, delay: std::time::Duration) {
    let state = app.state::<Windows>();
    if !state.timer.schedule(std::time::Instant::now() + delay) {
        return;
    }
    let handle = app.clone();
    let spawned = std::thread::Builder::new().name("windows-save".into()).spawn(move || {
        let state = handle.state::<Windows>();
        state.timer.wait();
        state.flush(false);
    });
    if spawned.is_err() {
        state.timer.cancel();
        state.flush(false);
    }
}

/// Records the bounds of every open window and writes the session.
pub fn save_all<R: Runtime>(app: &AppHandle<R>) {
    for w in workspace_windows(app) {
        record_bounds(app, &w.as_ref().window());
    }
    app.state::<Windows>().flush(true);
}

/// Quits the app on purpose (menu "Exit" on Windows/Linux, `app_quit`).
pub fn quit<R: Runtime>(app: &AppHandle<R>) {
    app.state::<Windows>().quitting.store(true, Ordering::SeqCst);
    save_all(app);
    app.exit(0);
}

fn apply_menu<R: Runtime>(app: &AppHandle<R>, state: &MenuState) {
    if !cfg!(target_os = "macos") {
        return;
    }
    if let Err(e) = crate::menu::show(app, state) {
        log::warn!("menu not shown: {e}");
    }
}

/// Stores a window's menu state; the native menu shows it while that window has the focus.
pub fn update_menu<R: Runtime>(app: &AppHandle<R>, label: &str, menu: MenuState) {
    let state = app.state::<Windows>();
    let focused = state.focused();
    let current = focused.as_deref().is_none_or(|f| f == label || app.get_webview_window(f).is_none());
    if current {
        apply_menu(app, &menu);
    }
    state.menus.lock().insert(label.to_string(), menu);
}

/// The window menu events go to: the focused workspace window, else the first one.
pub fn menu_target<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let focused = app.state::<Windows>().focused().filter(|l| app.get_webview_window(l).is_some());
    focused.or_else(|| workspace_windows(app).first().map(|w| w.label().to_string()))
}

// ---------------------------------------------------------------------------------------------
// Used by the commands (`commands/windows.rs`)

/// Layout, panels and session a window starts with.
#[derive(Debug, Serialize)]
pub struct WindowStart {
    pub label: String,
    pub layout: Option<Value>,
    pub panels: Vec<Value>,
    pub session: SessionStart,
}

/// The session a window shows, as the frontend needs it at start.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStart {
    pub id: String,
    pub name: String,
    pub renamed: bool,
    pub created: i64,
    pub last_used: i64,
    pub links: Option<Value>,
    pub linked_to: Option<String>,
    pub meta: Option<Value>,
}

pub fn start<R: Runtime>(app: &AppHandle<R>, label: &str) -> WindowStart {
    let state = app.state::<Windows>();
    let panels = state.pending.lock().remove(label).unwrap_or_default();
    let id = state.session_of(label);
    let rec = state.store.lock().get(&id).cloned().unwrap_or_default();
    // A window opened for moved panels starts with them only.
    let layout = if panels.is_empty() { rec.layout } else { None };
    let session = SessionStart {
        id,
        name: rec.name,
        renamed: rec.renamed,
        created: rec.created,
        last_used: rec.last_used,
        links: rec.links,
        linked_to: rec.linked_to,
        meta: rec.meta,
    };
    WindowStart { label: label.to_string(), layout, panels, session }
}

pub fn save_layout<R: Runtime>(app: &AppHandle<R>, window: &Window<R>, layout: Value) {
    let state = app.state::<Windows>();
    // A last save from a window that is closing must not bring it back into the session.
    if state.closing.lock().contains(window.label()) || app.get_webview_window(window.label()).is_none() {
        return;
    }
    // Bounds first, without a lock held across the window getters (`Windows::update_bounds`).
    record_bounds(app, window);
    if let Some(id) = session_id(app, window.label()) {
        state.store.lock().save_layout(&id, layout, crate::user::now_ms());
    }
    flush_soon(app, FLUSH_DELAY);
}

/// The session shown in a window.
pub fn session_id<R: Runtime>(app: &AppHandle<R>, label: &str) -> Option<String> {
    app.state::<Windows>().session.lock().get(label).and_then(|r| r.session.clone())
}

/// A change of the calling window's session (link groups, automatic title, link channel).
pub fn update_session<R: Runtime>(app: &AppHandle<R>, label: &str, patch: SessionPatch) {
    let state = app.state::<Windows>();
    if state.closing.lock().contains(label) {
        return;
    }
    let Some(id) = session_id(app, label) else { return };
    let visible = state.store.lock().apply(&id, patch, crate::user::now_ms());
    // Link groups change on every navigation and show nowhere else: written when idle.
    flush_soon(app, if visible { FLUSH_DELAY } else { IDLE_DELAY });
    if visible {
        let _ = app.emit(SESSIONS_EVENT, ());
    }
}

/// Every session, most recently used first, with the window showing it.
pub fn list_sessions<R: Runtime>(app: &AppHandle<R>) -> Vec<SessionSummary> {
    let state = app.state::<Windows>();
    // Only windows that exist (the record of a closed last window on macOS stays in the file).
    let shown: HashMap<String, String> = state.session.lock().shown().into_iter().filter(|(_, l)| app.get_webview_window(l).is_some()).collect();
    let list = state.store.lock().list(&shown);
    list
}

/// The user's name for a session (open or archived); empty = automatic title again.
pub fn rename_session<R: Runtime>(app: &AppHandle<R>, id: &str, name: &str) -> bool {
    let state = app.state::<Windows>();
    let ok = state.store.lock().rename(id, name);
    if ok {
        flush_soon(app, FLUSH_DELAY);
        let _ = app.emit(SESSIONS_EVENT, ());
    }
    ok
}

/// Deletes an archived session (an open one must be closed first). False if it is open or gone.
pub fn delete_session<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let state = app.state::<Windows>();
    let open = list_sessions(app).iter().any(|s| s.id == id && s.window.is_some());
    if open || !state.store.lock().delete(id) {
        return false;
    }
    flush_soon(app, FLUSH_DELAY);
    let _ = app.emit(SESSIONS_EVENT, ());
    true
}

// ---- full backup (FEATURES F19) ---------------------------------------------------------------

/// All sessions (open and archived), for a full backup.
pub fn sessions_snapshot<R: Runtime>(app: &AppHandle<R>) -> SessionStore {
    app.state::<Windows>().store.lock().clone()
}

/// Adds the sessions of a full backup as archived sessions (ids already present are kept).
/// Returns how many were added.
pub fn import_sessions<R: Runtime>(app: &AppHandle<R>, incoming: SessionStore) -> usize {
    let state = app.state::<Windows>();
    let n = crate::user::fullbackup::merge_sessions(&mut state.store.lock(), incoming, crate::user::now_ms());
    if n > 0 {
        flush_soon(app, FLUSH_DELAY);
        let _ = app.emit(SESSIONS_EVENT, ());
    }
    n
}

/// A stored session (open or archived).
pub fn session_record<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<sessions::SessionRecord> {
    app.state::<Windows>().store.lock().get(id).cloned()
}

/// Puts a deleted session back (undo). True if it is there afterwards.
pub fn restore_session<R: Runtime>(app: &AppHandle<R>, record: sessions::SessionRecord) -> bool {
    let state = app.state::<Windows>();
    let id = record.id.clone();
    let restored = state.store.lock().restore(record);
    if restored {
        flush_soon(app, FLUSH_DELAY);
        let _ = app.emit(SESSIONS_EVENT, ());
    }
    restored || state.store.lock().get(&id).is_some()
}

/// Closes the window that shows session `id` without recording an undo step (redo of a
/// window close). False if no window shows it.
pub fn close_session_window<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let Some(label) = list_sessions(app).into_iter().find(|s| s.id == id).and_then(|s| s.window) else { return false };
    let Some(window) = app.get_webview_window(&label) else { return false };
    close_quietly(app, &window.as_ref().window());
    true
}

/// Closes a window without recording an undo step (its panels moved elsewhere, or undo/redo).
pub fn close_quietly<R: Runtime>(app: &AppHandle<R>, window: &Window<R>) {
    app.state::<Windows>().quiet.lock().insert(window.label().to_string());
    if let Err(e) = window.close() {
        app.state::<Windows>().quiet.lock().remove(window.label());
        log::warn!("window {} not closed: {e}", window.label());
    }
}

/// Opens a saved session: focuses its window if it is open, else a new window shows it.
pub fn open_session<R: Runtime>(app: &AppHandle<R>, id: &str) -> tauri::Result<String> {
    let open = list_sessions(app).into_iter().find(|s| s.id == id).and_then(|s| s.window);
    if let Some(window) = open.as_deref().and_then(|l| app.get_webview_window(l)) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(window.label().to_string());
    }
    open_new(app, SessionChoice::Existing(id.to_string()))
}

/// Opens a window for panels moved out of `source`: at the cursor (tab dropped outside every
/// window) or next to the source window.
pub fn open_with_panels<R: Runtime>(app: &AppHandle<R>, source: &Window<R>, panels: Vec<Value>, at_cursor: bool, seed: SessionSeed) -> tauri::Result<String> {
    let scale = source.scale_factor().unwrap_or(1.0);
    let size = source.inner_size().map(|s| s.to_logical::<f64>(scale)).ok();
    let (width, height) = size.map_or((1200.0, 800.0), |s| (s.width, s.height));
    let bounds = if at_cursor {
        let c = app.cursor_position()?.to_logical::<f64>(scale);
        detached_bounds((c.x, c.y), width, height)
    } else {
        capture(source, None).map(cascade).unwrap_or(Bounds { x: 80.0, y: 80.0, width, height, maximized: false })
    };
    open(app, None, Some(bounds), panels, SessionChoice::New(seed))
}

/// Where the cursor is now, relative to the workspace windows (for a tab drag that ended).
pub fn current_drop_target<R: Runtime>(app: &AppHandle<R>, source: &str) -> tauri::Result<DropTarget> {
    let cursor = app.cursor_position()?;
    let focused = app.state::<Windows>().focused();
    let mut frames: Vec<(String, Rect)> = Vec::new();
    for w in workspace_windows(app) {
        if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
            continue;
        }
        let (Ok(p), Ok(s)) = (w.outer_position(), w.outer_size()) else { continue };
        frames.push((w.label().to_string(), Rect { x: p.x as f64, y: p.y as f64, width: s.width as f64, height: s.height as f64 }));
    }
    // Front to back as far as we know: the source (it had the drag) and the focused window first.
    frames.sort_by_key(|(l, _)| if l == source { 0 } else if Some(l) == focused.as_ref() { 1 } else { 2 });
    Ok(drop_target((cursor.x, cursor.y), source, &frames))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_labels_are_main_and_numbered_windows() {
        for ok in ["main", "win-2", "win-42"] {
            assert!(is_workspace_label(ok), "{ok}");
        }
        for bad in ["present", "win-", "win-x", "win-2a", "Main", "main2", "win-1234567890", ""] {
            assert!(!is_workspace_label(bad), "{bad}");
        }
    }

    #[test]
    fn second_launch_opens_a_window_but_never_touches_mcp() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let dir = std::env::temp_dir().join(format!("sozzini-second-launch-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Kurs.sstudy"), b"pack").unwrap();
        let cwd = dir.as_path();
        assert_eq!(route_launch(&args(&["/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio"]), cwd), LaunchRoute::NewWindow);
        assert_eq!(route_launch(&args(&["studio.exe", "--some-flag"]), cwd), LaunchRoute::NewWindow);
        assert_eq!(route_launch(&args(&["studio", "--mcp"]), cwd), LaunchRoute::Ignore);
        let link = crate::deeplink::Incoming::Link { url: "SocinusStudio://ref/John.3.16".into() };
        assert_eq!(route_launch(&args(&["studio", "SocinusStudio://ref/John.3.16"]), cwd), LaunchRoute::Open(vec![link]));
        let full = dir.join("Kurs.sstudy").to_string_lossy().into_owned();
        let pack = crate::deeplink::Incoming::Pack { path: full.clone() };
        assert_eq!(route_launch(&args(&["studio", &full]), cwd), LaunchRoute::Open(vec![pack.clone()]));
        // `studio Kurs.sstudy` typed in a terminal: resolved against that terminal's directory.
        assert_eq!(route_launch(&args(&["studio", "Kurs.sstudy"]), cwd), LaunchRoute::Open(vec![pack]));
        assert_eq!(route_launch(&[], cwd), LaunchRoute::NewWindow);
        // The executable's own path never counts as an argument.
        assert_eq!(route_launch(&args(&["--mcp"]), cwd), LaunchRoute::NewWindow);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn drop_target_by_cursor() {
        let frames = vec![
            ("main".to_string(), Rect { x: 0.0, y: 0.0, width: 1000.0, height: 800.0 }),
            ("win-2".to_string(), Rect { x: 900.0, y: 100.0, width: 800.0, height: 600.0 }),
        ];
        assert_eq!(drop_target((500.0, 400.0), "main", &frames), DropTarget::Inside);
        // Overlap: the source is listed first and wins.
        assert_eq!(drop_target((950.0, 400.0), "main", &frames), DropTarget::Inside);
        assert_eq!(drop_target((1200.0, 400.0), "main", &frames), DropTarget::Window { label: "win-2".into() });
        assert_eq!(drop_target((500.0, 400.0), "win-2", &frames), DropTarget::Window { label: "main".into() });
        assert_eq!(drop_target((2000.0, 50.0), "main", &frames), DropTarget::Outside);
        assert_eq!(serde_json::to_value(DropTarget::Window { label: "win-2".into() }).unwrap(), serde_json::json!({ "kind": "window", "label": "win-2" }));
        assert_eq!(serde_json::to_value(DropTarget::Outside).unwrap(), serde_json::json!({ "kind": "outside" }));
    }

    #[test]
    fn saved_bounds_need_their_monitor() {
        let monitors = [Rect { x: 0.0, y: 0.0, width: 1512.0, height: 982.0 }, Rect { x: 1512.0, y: -200.0, width: 2560.0, height: 1440.0 }];
        let on_second = Bounds { x: 1800.0, y: 0.0, width: 1400.0, height: 900.0, maximized: false };
        assert_eq!(fit_bounds(on_second, &monitors), Some(on_second));
        // The second monitor is gone: no bounds, the window is centered on the primary one.
        assert_eq!(fit_bounds(on_second, &monitors[..1]), None);
        // Too large for the monitor: capped.
        let huge = Bounds { x: 10.0, y: 10.0, width: 3000.0, height: 2000.0, maximized: true };
        assert_eq!(fit_bounds(huge, &monitors[..1]), Some(Bounds { width: 1512.0, height: 982.0, ..huge }));
        assert_eq!(fit_bounds(Bounds { x: f64::NAN, ..huge }, &monitors), None);
        // Cascade and detach.
        assert_eq!(cascade(on_second).x, 1828.0);
        assert!(!cascade(huge).maximized);
        let d = detached_bounds((700.0, 300.0), 1200.0, 800.0);
        assert!(d.x < 700.0 && d.y < 300.0 && d.width == 1200.0);
    }

    #[test]
    fn session_for_start_gives_main_the_first_window() {
        let rec = |label: &str| WindowRecord { label: label.into(), bounds: None, session: None, layout: Some(serde_json::json!({ "of": label })) };
        // Main was closed earlier: the first remaining window becomes main.
        let s = Session { windows: vec![rec("win-3"), rec("win-5"), rec("present"), rec("win-5")] }.for_start();
        assert_eq!(s.windows.iter().map(|w| w.label.as_str()).collect::<Vec<_>>(), ["main", "win-5"]);
        assert_eq!(s.windows[0].layout, Some(serde_json::json!({ "of": "win-3" })));
        assert_eq!(s.next_number(), 6);
        // Main exists: it is listed first.
        let s = Session { windows: vec![rec("win-2"), rec("main")] }.for_start();
        assert_eq!(s.windows.iter().map(|w| w.label.as_str()).collect::<Vec<_>>(), ["main", "win-2"]);
        assert_eq!(Session::default().next_number(), 2);
    }

    #[test]
    fn old_window_layouts_move_into_sessions() {
        use serde_json::json;
        let layout = json!({ "grid": {}, "panels": { "reader-main": {} } });
        let mut s = Session {
            windows: vec![
                WindowRecord { label: "main".into(), layout: Some(layout.clone()), ..Default::default() },
                WindowRecord { label: "win-2".into(), session: Some("s-gone".into()), ..Default::default() },
            ],
        };
        let mut store = SessionStore::default();
        assert!(s.migrate(&mut store, 5));
        let id = s.windows[0].session.clone().expect("main got a session");
        assert_eq!(store.get(&id).unwrap().layout, Some(layout));
        assert!(s.windows[0].layout.is_none());
        // A reference to a session that no longer exists is dropped (a new one is made at start).
        assert_eq!(s.windows[1].session, None);
        assert!(!s.migrate(&mut store, 6));
        assert!(serde_json::to_value(&s).unwrap()["windows"][0].get("layout").is_none());
        assert_eq!(s.shown().get(&id).map(String::as_str), Some("main"));

        // One session never shows in two windows.
        let twice = Session {
            windows: vec![
                WindowRecord { label: "main".into(), session: Some(id.clone()), ..Default::default() },
                WindowRecord { label: "win-2".into(), session: Some(id.clone()), ..Default::default() },
            ],
        }
        .for_start();
        assert_eq!(twice.windows[0].session.as_deref(), Some(id.as_str()));
        assert_eq!(twice.windows[1].session, None);
    }

    /// Workspace windows get the core calls the frontend makes, not all of `core:default`: no image
    /// decoding by path, no tray, no app-menu replacement, no path resolution.
    #[test]
    fn workspace_capability_lists_only_the_core_calls_in_use() {
        let caps: Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let perms: Vec<&str> = caps["permissions"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        for p in &perms {
            assert!(!p.ends_with(":default") || *p == "core:event:default", "{p}: list the calls, not a default set");
            assert!(!p.starts_with("core:image") && !p.starts_with("core:tray") && !p.starts_with("core:path") && !p.starts_with("core:app"), "{p}");
            assert!(!p.contains("set-as-app-menu") && !p.contains("set-as-window-menu"), "{p}");
        }
        // Native context menus (`src/app/contextmenu/native.ts`) need these, closing included.
        for p in ["core:menu:allow-new", "core:menu:allow-popup", "core:resources:allow-close", "core:webview:allow-set-webview-zoom"] {
            assert!(perms.contains(&p), "{p}");
        }
    }

    #[test]
    fn bounds_are_captured_without_the_session_lock() {
        let state = Windows::new(None);
        let old = Bounds { x: 1.0, y: 2.0, width: 800.0, height: 600.0, maximized: false };
        let new = Bounds { x: 10.0, y: 20.0, width: 900.0, height: 700.0, maximized: false };
        state.session.lock().entry("win-2").bounds = Some(old);
        // The capture runs the window getters; a main-thread handler must be able to take the
        // session meanwhile, or the getters (answered by the main thread) never return.
        state.update_bounds("win-2", |previous| {
            assert_eq!(previous, Some(old));
            assert!(state.session.try_lock().is_some(), "session lock held across the window getters");
            assert!(state.store.try_lock().is_some(), "store lock held across the window getters");
            Some(new)
        });
        assert_eq!(state.session.lock().get("win-2").and_then(|r| r.bounds), Some(new));

        // A window removed while its bounds were captured is not brought back.
        state.update_bounds("win-2", |_| {
            state.session.lock().remove("win-2");
            Some(old)
        });
        assert!(state.session.lock().get("win-2").is_none());
        // A window without a record gets none.
        state.update_bounds("win-3", |_| Some(new));
        assert!(state.session.lock().get("win-3").is_none());
    }

    /// Background writes skip unchanged files and sync at most every `DURABLE_EVERY`; quitting
    /// always leaves the newest bytes synced, without rewriting a file that already is.
    #[test]
    fn session_writes_skip_unchanged_files_and_sync_rarely() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        // first write of a run: synced
        assert_eq!(write_mode(None, 1, false, t0), Some(true));
        let synced = Written { hash: 1, synced: true, synced_at: Some(t0) };
        // unchanged: never written again, background or quit
        assert_eq!(write_mode(Some(synced), 1, false, t0 + Duration::from_secs(1)), None);
        assert_eq!(write_mode(Some(synced), 1, true, t0 + Duration::from_secs(1)), None);
        // changed soon after a sync: atomic only
        assert_eq!(write_mode(Some(synced), 2, false, t0 + Duration::from_secs(1)), Some(false));
        let unsynced = Written { hash: 2, synced: false, synced_at: Some(t0) };
        // quitting syncs the unsynced bytes even when they did not change
        assert_eq!(write_mode(Some(unsynced), 2, true, t0 + Duration::from_secs(2)), Some(true));
        assert_eq!(write_mode(Some(unsynced), 2, false, t0 + Duration::from_secs(2)), None);
        // a background write long after the last sync syncs
        assert_eq!(write_mode(Some(unsynced), 3, false, t0 + DURABLE_EVERY), Some(true));
    }

    #[test]
    fn flush_writes_only_changed_session_files() {
        let dir = std::env::temp_dir().join(format!("sozzini-windows-flush-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = Windows::new(Some(&dir));
        state.session_of(MAIN_LABEL);
        assert_eq!(state.flush(false), 2, "first write of both files");
        assert_eq!(state.flush(false), 0, "nothing changed");
        // a link change (the store only) rewrites sessions.json alone
        let id = state.session.lock().get(MAIN_LABEL).and_then(|r| r.session.clone()).unwrap();
        let patch: SessionPatch = serde_json::from_value(serde_json::json!({"links": {"A": {"passage": "John 1:1"}}})).unwrap();
        state.store.lock().apply(&id, patch, 1);
        assert_eq!(state.flush(false), 1);
        // quitting syncs what the background write left unsynced, and only that
        assert_eq!(state.flush(true), 1);
        assert_eq!(state.flush(true), 0);
        let reloaded = Windows::new(Some(&dir));
        assert!(reloaded.store.lock().get(&id).and_then(|s| s.links.clone()).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A pending idle write is brought forward by a change that must be written soon, and never
    /// pushed back by a later idle change. No race with the clock: the pending deadline is checked
    /// before the writer runs, and the later deadlines lie an hour ahead, so a writer that kept
    /// waiting for one of them shows as a missing wake-up (after a minute), never as a slow machine.
    #[test]
    fn write_timer_takes_the_earliest_deadline() {
        use std::time::{Duration, Instant};
        const HOUR: Duration = Duration::from_secs(3600);
        let timer = std::sync::Arc::new(WriteTimer::default());
        let idle = Instant::now() + HOUR;
        assert!(timer.schedule(idle), "first change starts the writer");
        assert!(!timer.schedule(idle + HOUR), "a later change: no second writer");
        assert_eq!(*timer.due.lock(), Some(idle), "and the pending write is not pushed back");
        let (woke_tx, woke_rx) = std::sync::mpsc::channel();
        let waiter = {
            let timer = timer.clone();
            std::thread::spawn(move || {
                timer.wait();
                let _ = woke_tx.send(Instant::now());
            })
        };
        // Mostly the writer waits for `idle` by now and is woken; a writer that starts later finds
        // the earlier deadline itself. Either way it must write at `soon`, not in an hour.
        std::thread::sleep(Duration::from_millis(50));
        let soon = Instant::now() + Duration::from_millis(50);
        assert!(!timer.schedule(soon), "an earlier change: no second writer");
        let woke = woke_rx.recv_timeout(Duration::from_secs_f64(60.0 * crate::budget::timing_scale())).expect("the writer kept waiting for the later deadline");
        assert!(woke >= soon, "the writer ran before its deadline");
        waiter.join().unwrap();
        assert_eq!(*timer.due.lock(), None, "the deadline is cleared before the write");
        assert!(timer.schedule(Instant::now() + HOUR), "after the write the next change starts a new writer");
    }

    #[test]
    fn session_round_trip_and_damaged_file() {
        let dir = std::env::temp_dir().join(format!("sozzini-windows-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(SESSION_FILE);
        let mut s = Session::default();
        s.entry("main").bounds = Some(Bounds { x: 1.0, y: 2.0, width: 1300.0, height: 850.0, maximized: false });
        s.entry("win-2").layout = Some(serde_json::json!({ "grid": {} }));
        s.save(&path).unwrap();
        assert_eq!(Session::load(&path), s);
        s.remove("win-2");
        assert!(s.get("win-2").is_none());
        std::fs::write(&path, b"{ not json").unwrap();
        assert_eq!(Session::load(&path), Session::default());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
