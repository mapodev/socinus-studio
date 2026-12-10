//! Quick lookup (FEATURES N44): a system-wide hotkey opens a small always-on-top popup window
//! (label `quick`, entry `quick.html`) from any app; the menu-bar/tray item (`tray.rs`) offers the
//! verse of the day, recent passages, the lookup itself, presentation controls and reading-plan status.
//!
//! - The popup is not a workspace window: it has its own capability (`capabilities/quick.json`), reads
//!   only through the bounded `quick_*` commands and never changes a workspace window's state. To open
//!   something in Studio it leaves a pending target here and signals the target window
//!   (`OPEN_EVENT`), which takes it with `quick_take_pending` (also on start, when the window was
//!   created for it).
//! - Settings live in `quick.json` in the app data folder (Rust needs them before any window runs):
//!   hotkey on/off and its accelerator, tray on/off, keep running in the menu bar.
//! - Hotkeys are checked before registration: they need a real modifier and must not be a shortcut
//!   the system reserves (Spotlight, input source switching, the Windows window menu …); a
//!   registration the OS refuses is reported as "in use" and the previous hotkey stays.

pub mod tray;

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub const POPUP_LABEL: &str = "quick";
/// Event to the popup: it was shown (focus the input, reload settings).
pub const SHOWN_EVENT: &str = "quick:shown";
/// Event to a workspace window: a lookup target is waiting (`quick_take_pending`).
pub const OPEN_EVENT: &str = "quick:open";
/// Event to all windows: the quick-lookup settings changed (tray menu toggle).
pub const SETTINGS_EVENT: &str = "quick:settings";
const SETTINGS_FILE: &str = "quick.json";
/// Logical size of the popup.
pub const POPUP_SIZE: (f64, f64) = (620.0, 420.0);
/// Longest accelerator string accepted from the settings.
const MAX_HOTKEY_LEN: usize = 64;
/// A focus loss this soon after showing the popup does not close it.
const FOCUS_GRACE: std::time::Duration = std::time::Duration::from_millis(600);
/// Longest word a lookup target may carry.
pub const MAX_WORD_CHARS: usize = 80;

/// Default hotkey: ⌥Space on macOS; Alt+Space opens the window menu on Windows (and most Linux
/// desktops), so Ctrl+Alt+Space there.
pub fn default_hotkey() -> &'static str {
    if cfg!(target_os = "macos") {
        "Alt+Space"
    } else {
        "Control+Alt+Space"
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QuickSettings {
    pub hotkey_enabled: bool,
    /// Accelerator in the global-shortcut format ("Alt+Space", "Control+Shift+KeyL").
    pub hotkey: String,
    pub tray_enabled: bool,
    /// Keep running in the menu bar / tray when the last workspace window is closed.
    pub keep_running: bool,
}

impl Default for QuickSettings {
    fn default() -> Self {
        QuickSettings { hotkey_enabled: true, hotkey: default_hotkey().into(), tray_enabled: true, keep_running: false }
    }
}

impl QuickSettings {
    pub fn load(path: &Path) -> QuickSettings {
        std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let json = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, json)?;
        std::fs::rename(tmp, path)
    }
}

// ---------------------------------------------------------------------------------------------
// Targets

/// What a lookup (or a tray entry) opens in a workspace window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum QuickTarget {
    /// Canon range (book·1 000 000 + chapter·1000 + verse; verse 0…999 for whole chapters).
    Passage { from: i64, to: i64 },
    Strong { testament: String, number: i64 },
    /// Full-text search for a word.
    Word { text: String },
    /// The reading-plans panel.
    Plans,
}

fn valid_canon(id: i64) -> bool {
    let book = id / 1_000_000;
    let chapter = (id / 1000) % 1000;
    (1..=66).contains(&book) && (1..=150).contains(&chapter)
}

impl QuickTarget {
    pub fn is_valid(&self) -> bool {
        match self {
            QuickTarget::Passage { from, to } => valid_canon(*from) && valid_canon(*to) && from <= to,
            QuickTarget::Strong { testament, number } => matches!(testament.as_str(), "OT" | "NT") && (1..=99_999).contains(number),
            QuickTarget::Word { text } => {
                let n = text.trim().chars().count();
                n > 0 && n <= MAX_WORD_CHARS && !text.chars().any(char::is_control)
            }
            QuickTarget::Plans => true,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Hotkey check

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Mac,
    Windows,
    Linux,
}

impl Os {
    pub fn current() -> Os {
        if cfg!(target_os = "macos") {
            Os::Mac
        } else if cfg!(target_os = "windows") {
            Os::Windows
        } else {
            Os::Linux
        }
    }
}

/// Why a hotkey cannot be used; `code()` is what the settings page translates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HotkeyProblem {
    /// Not a key combination the shortcut library understands.
    Invalid,
    /// Needs ⌥/Alt, ⌃/Ctrl or ⌘/Win (Shift alone is not enough), except for F-keys.
    NoModifier,
    /// Reserved by the system for something else (the name says what).
    Reserved(&'static str),
    /// The system refused the registration (another program uses it).
    InUse,
}

impl HotkeyProblem {
    pub fn code(&self) -> String {
        match self {
            HotkeyProblem::Invalid => "invalid".into(),
            HotkeyProblem::NoModifier => "no-modifier".into(),
            HotkeyProblem::Reserved(what) => format!("reserved:{what}"),
            HotkeyProblem::InUse => "in-use".into(),
        }
    }
}

const ALT: Modifiers = Modifiers::ALT;
const CTRL: Modifiers = Modifiers::CONTROL;
const SUPER: Modifiers = Modifiers::SUPER;
const SHIFT: Modifiers = Modifiers::SHIFT;

/// Shortcuts the system (or every app) already uses, per OS.
fn reserved(os: Os) -> Vec<(Modifiers, Code, &'static str)> {
    use Code::*;
    let mut list = vec![
        (CTRL, KeyC, "copy"),
        (CTRL, KeyV, "paste"),
        (CTRL, KeyX, "cut"),
        (CTRL, KeyZ, "undo"),
        (CTRL, KeyA, "select-all"),
    ];
    match os {
        Os::Mac => {
            list = vec![
                (SUPER, Space, "spotlight"),
                (SUPER.union(ALT), Space, "spotlight"),
                (CTRL, Space, "input-source"),
                (CTRL.union(ALT), Space, "input-source"),
                (CTRL.union(SUPER), Space, "emoji"),
                (SUPER, Tab, "app-switcher"),
                (SUPER, KeyQ, "quit"),
                (SUPER, KeyW, "close"),
                (SUPER, KeyH, "hide"),
                (SUPER, KeyM, "minimize"),
                (SUPER, KeyC, "copy"),
                (SUPER, KeyV, "paste"),
                (SUPER, KeyX, "cut"),
                (SUPER, KeyZ, "undo"),
                (SUPER, KeyA, "select-all"),
                (SUPER.union(ALT), Escape, "force-quit"),
                (SUPER.union(SHIFT), Digit3, "screenshot"),
                (SUPER.union(SHIFT), Digit4, "screenshot"),
                (SUPER.union(SHIFT), Digit5, "screenshot"),
            ];
        }
        Os::Windows => list.extend([
            (ALT, Space, "window-menu"),
            (ALT, Tab, "app-switcher"),
            (ALT, F4, "close"),
            (CTRL.union(ALT), Delete, "security"),
            (CTRL, Escape, "start-menu"),
            (SUPER, Space, "input-source"),
            (SUPER, KeyL, "lock"),
            (SUPER, KeyD, "desktop"),
            (SUPER, Tab, "app-switcher"),
        ]),
        Os::Linux => list.extend([
            (ALT, Space, "window-menu"),
            (ALT, Tab, "app-switcher"),
            (ALT, F4, "close"),
            (CTRL.union(ALT), Delete, "security"),
            (CTRL.union(ALT), KeyT, "terminal"),
            (SUPER, Space, "input-source"),
            (SUPER, Tab, "app-switcher"),
        ]),
    }
    list
}

fn is_function_key(code: Code) -> bool {
    use Code::*;
    matches!(code, F1 | F2 | F3 | F4 | F5 | F6 | F7 | F8 | F9 | F10 | F11 | F12 | F13 | F14 | F15 | F16 | F17 | F18 | F19 | F20)
}

/// Parses and checks an accelerator for `os`; the shortcut to register on success.
pub fn check_hotkey(accel: &str, os: Os) -> Result<Shortcut, HotkeyProblem> {
    if accel.trim().is_empty() || accel.len() > MAX_HOTKEY_LEN {
        return Err(HotkeyProblem::Invalid);
    }
    let shortcut = Shortcut::from_str(accel.trim()).map_err(|_| HotkeyProblem::Invalid)?;
    let real = shortcut.mods.intersects(ALT | CTRL | SUPER);
    if !real && !is_function_key(shortcut.key) {
        return Err(HotkeyProblem::NoModifier);
    }
    if let Some((_, _, what)) = reserved(os).into_iter().find(|(m, k, _)| *m == shortcut.mods && *k == shortcut.key) {
        return Err(HotkeyProblem::Reserved(what));
    }
    Ok(shortcut)
}

// ---------------------------------------------------------------------------------------------
// Popup geometry

/// Top-left corner of the popup on the monitor `(x, y, width, height)` (logical pixels): centred
/// horizontally, a fifth down from the top, like a system search field.
pub fn popup_origin(monitor: (f64, f64, f64, f64), size: (f64, f64)) -> (f64, f64) {
    let (mx, my, mw, mh) = monitor;
    let x = mx + ((mw - size.0) / 2.0).max(0.0);
    let y = my + ((mh - size.1) * 0.22).max(0.0);
    (x.round(), y.round())
}

// ---------------------------------------------------------------------------------------------
// State

/// Settings and runtime state of the quick lookup (managed by the app).
pub struct Quick {
    path: Option<PathBuf>,
    settings: Mutex<QuickSettings>,
    registered: Mutex<Option<Shortcut>>,
    hotkey_problem: Mutex<Option<String>>,
    tray_problem: Mutex<Option<String>>,
    pub(crate) model: Mutex<tray::TrayModel>,
    pending: Mutex<Option<QuickTarget>>,
    /// The app (any of its windows) was frontmost when the popup opened.
    app_was_active: AtomicBool,
    /// When the popup was last shown: a focus loss right after it is not the user clicking away.
    shown_at: Mutex<Option<std::time::Instant>>,
    /// macOS: the app that was frontmost before the popup opened (process id), to return to.
    previous_app: Mutex<Option<i32>>,
    /// macOS: the Dock icon is hidden (keep running in the menu bar without windows).
    dock_hidden: AtomicBool,
}

/// What the settings page shows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickStatus {
    pub settings: QuickSettings,
    pub default_hotkey: String,
    pub hotkey_active: bool,
    /// `invalid`, `no-modifier`, `reserved:<what>`, `in-use`.
    pub hotkey_problem: Option<String>,
    pub tray_active: bool,
    pub tray_problem: Option<String>,
}

impl Quick {
    pub fn new(data_dir: Option<&Path>) -> Quick {
        let path = data_dir.map(|d| d.join(SETTINGS_FILE));
        let settings = path.as_deref().map(QuickSettings::load).unwrap_or_default();
        Quick {
            path,
            settings: Mutex::new(settings),
            registered: Mutex::new(None),
            hotkey_problem: Mutex::new(None),
            tray_problem: Mutex::new(None),
            model: Mutex::new(tray::TrayModel::default()),
            pending: Mutex::new(None),
            app_was_active: AtomicBool::new(false),
            shown_at: Mutex::new(None),
            previous_app: Mutex::new(None),
            dock_hidden: AtomicBool::new(false),
        }
    }

    pub fn settings(&self) -> QuickSettings {
        self.settings.lock().clone()
    }

    pub fn take_pending(&self) -> Option<QuickTarget> {
        self.pending.lock().take()
    }
}

fn state<R: Runtime>(app: &AppHandle<R>) -> Option<tauri::State<'_, Quick>> {
    app.try_state::<Quick>()
}

/// The handler of the global-shortcut plugin: the quick hotkey toggles the popup.
pub fn on_shortcut<R: Runtime>(app: &AppHandle<R>, shortcut: &Shortcut, pressed: ShortcutState) {
    if pressed != ShortcutState::Pressed {
        return;
    }
    let ours = state(app).is_some_and(|q| q.registered.lock().as_ref().is_some_and(|s| s.id() == shortcut.id()));
    if ours {
        toggle_popup(app);
    }
}

/// Starts the quick lookup (in `setup`): hotkey, tray and a hidden popup so it opens at once.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let settings = match state(app) {
        Some(q) => q.settings(),
        None => return,
    };
    // Screenshot mode: no system-wide hotkey and no menu-bar item on the shared desktop.
    if !crate::shots::enabled() {
        apply_hotkey(app, &settings);
        tray::apply(app, settings.tray_enabled);
    }
    // Development only: `SOZZINI_QUICK_DEMO=<query>` opens the popup with a query after start, so the
    // popup can be checked without pressing the global hotkey on a shared desktop.
    #[cfg(debug_assertions)]
    if let Ok(query) = std::env::var("SOZZINI_QUICK_DEMO") {
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(7));
            let inner = handle.clone();
            let _ = handle.run_on_main_thread(move || show_popup_with(&inner, Some(query)));
        });
    }
    if settings.hotkey_enabled || settings.tray_enabled {
        // Created a moment after start so the workspace windows load first.
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(2500));
            let inner = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if let Err(e) = ensure_popup(&inner) {
                    log::warn!("quick popup not created: {e}");
                }
            });
        });
    }
}

/// Registers the hotkey of `settings` (or none); keeps the previous one when the new one fails.
fn apply_hotkey<R: Runtime>(app: &AppHandle<R>, settings: &QuickSettings) -> Option<HotkeyProblem> {
    let Some(q) = state(app) else { return None };
    let gs = app.global_shortcut();
    let previous = *q.registered.lock();
    let wanted = if settings.hotkey_enabled { Some(check_hotkey(&settings.hotkey, Os::current())) } else { None };
    let problem = match wanted {
        None => {
            if let Some(p) = previous {
                let _ = gs.unregister(p);
            }
            *q.registered.lock() = None;
            None
        }
        Some(Err(problem)) => Some(problem),
        Some(Ok(shortcut)) if previous.is_some_and(|p| p.id() == shortcut.id()) => None,
        Some(Ok(shortcut)) => {
            if let Some(p) = previous {
                let _ = gs.unregister(p);
            }
            match gs.register(shortcut) {
                Ok(()) => {
                    *q.registered.lock() = Some(shortcut);
                    None
                }
                Err(e) => {
                    log::warn!("quick hotkey {} not registered: {e}", settings.hotkey);
                    if let Some(p) = previous {
                        if gs.register(p).is_err() {
                            *q.registered.lock() = None;
                        }
                    }
                    Some(HotkeyProblem::InUse)
                }
            }
        }
    };
    *q.hotkey_problem.lock() = problem.as_ref().map(HotkeyProblem::code);
    problem
}

pub fn status<R: Runtime>(app: &AppHandle<R>) -> QuickStatus {
    let q = app.state::<Quick>();
    let hotkey_active = q.registered.lock().is_some();
    let hotkey_problem = q.hotkey_problem.lock().clone();
    let tray_problem = q.tray_problem.lock().clone();
    QuickStatus {
        settings: q.settings(),
        default_hotkey: default_hotkey().into(),
        hotkey_active,
        hotkey_problem,
        tray_active: app.tray_by_id(tray::TRAY_ID).is_some(),
        tray_problem,
    }
}

/// Applies and saves new settings. A hotkey that cannot be used is not saved (the previous one
/// stays active); the status says why.
pub fn update<R: Runtime>(app: &AppHandle<R>, mut next: QuickSettings) -> QuickStatus {
    let q = app.state::<Quick>();
    next.hotkey = next.hotkey.trim().chars().take(MAX_HOTKEY_LEN).collect();
    let previous = q.settings();
    if apply_hotkey(app, &next).is_some() {
        // `apply_hotkey` left the previous registration in place; the problem stays in the status.
        next.hotkey = previous.hotkey;
        next.hotkey_enabled = previous.hotkey_enabled;
    }
    *q.settings.lock() = next.clone();
    if let Some(path) = &q.path {
        if let Err(e) = next.save(path) {
            log::warn!("quick settings not saved: {e}");
        }
    }
    tray::apply(app, next.tray_enabled);
    if (next.hotkey_enabled || next.tray_enabled) && app.get_webview_window(POPUP_LABEL).is_none() {
        let _ = ensure_popup(app);
    }
    status(app)
}

pub(crate) fn set_tray_problem<R: Runtime>(app: &AppHandle<R>, problem: Option<String>) {
    if let Some(q) = state(app) {
        *q.tray_problem.lock() = problem;
    }
}

/// The app keeps running without workspace windows (menu bar / tray item on purpose).
pub fn keeps_running<R: Runtime>(app: &AppHandle<R>) -> bool {
    state(app).is_some_and(|q| {
        let s = q.settings.lock();
        s.keep_running && s.tray_enabled
    }) && app.tray_by_id(tray::TRAY_ID).is_some()
}

/// The last workspace window closed. macOS, keep running: the app leaves the Dock and lives in
/// the menu bar only.
pub fn on_last_workspace_closed<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    if keeps_running(app) {
        if let Some(q) = state(app) {
            q.dock_hidden.store(true, Ordering::SeqCst);
        }
        let _ = app.set_dock_visibility(false);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// A workspace window is being opened: back in the Dock if the app had left it.
pub fn on_workspace_opened<R: Runtime>(app: &AppHandle<R>) {
    if let Some(q) = state(app) {
        if q.dock_hidden.swap(false, Ordering::SeqCst) {
            #[cfg(target_os = "macos")]
            let _ = app.set_dock_visibility(true);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Popup window

/// The popup window, created hidden on first use.
pub fn ensure_popup<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    if let Some(w) = app.get_webview_window(POPUP_LABEL) {
        return Ok(w);
    }
    let window = WebviewWindowBuilder::new(app, POPUP_LABEL, WebviewUrl::App("quick.html".into()))
        .on_new_window(crate::navlock::deny_new_window)
        .title("Socinus Studio")
        .inner_size(POPUP_SIZE.0, POPUP_SIZE.1)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .shadow(true)
        .visible(false)
        .focused(false)
        .build()?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        // Clicking elsewhere closes it, like a system search field. A focus loss in the first
        // moments after showing (another window of the app taking the key status back while the
        // app activates) is answered by focusing the popup again.
        if matches!(event, WindowEvent::Focused(false)) {
            let Some(w) = handle.get_webview_window(POPUP_LABEL) else { return };
            if !w.is_visible().unwrap_or(false) {
                return;
            }
            let fresh = state(&handle).and_then(|q| *q.shown_at.lock()).is_some_and(|t| t.elapsed() < FOCUS_GRACE);
            if fresh {
                let _ = w.set_focus();
            } else {
                let _ = w.hide();
            }
        }
    });
    Ok(window)
}

/// Monitor under the cursor (logical x, y, width, height), else the primary one.
fn cursor_monitor<R: Runtime>(app: &AppHandle<R>) -> Option<(f64, f64, f64, f64)> {
    let monitors = app.available_monitors().ok()?;
    let cursor = app.cursor_position().ok();
    let pick = cursor
        .and_then(|c| {
            monitors.iter().find(|m| {
                let (p, s) = (m.position(), m.size());
                c.x >= p.x as f64 && c.y >= p.y as f64 && c.x < (p.x + s.width as i32) as f64 && c.y < (p.y + s.height as i32) as f64
            })
        })
        .cloned()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let scale = pick.scale_factor();
    let p = pick.position().to_logical::<f64>(scale);
    let s = pick.size().to_logical::<f64>(scale);
    Some((p.x, p.y, s.width, s.height))
}

pub fn toggle_popup<R: Runtime>(app: &AppHandle<R>) {
    let visible = app.get_webview_window(POPUP_LABEL).is_some_and(|w| w.is_visible().unwrap_or(false));
    if visible {
        hide_popup(app, true);
    } else {
        show_popup(app);
    }
}

pub fn show_popup<R: Runtime>(app: &AppHandle<R>) {
    show_popup_with(app, None);
}

/// Shows the popup, optionally with a query typed in.
pub fn show_popup_with<R: Runtime>(app: &AppHandle<R>, query: Option<String>) {
    let window = match ensure_popup(app) {
        Ok(w) => w,
        Err(e) => {
            log::warn!("quick popup not available: {e}");
            return;
        }
    };
    if let Some(q) = state(app) {
        let active = crate::windows::workspace_windows(app).iter().any(|w| w.is_focused().unwrap_or(false));
        q.app_was_active.store(active, Ordering::SeqCst);
        *q.shown_at.lock() = Some(std::time::Instant::now());
        *q.previous_app.lock() = if active { None } else { frontmost_other_app() };
    }
    if let Some(monitor) = cursor_monitor(app) {
        let (x, y) = popup_origin(monitor, POPUP_SIZE);
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
    if crate::shots::enabled() {
        // Screenshot mode: on screen the quiet way, never focused (shared desktop).
        crate::shots::present(&window);
    } else {
        let _ = window.show();
        let _ = window.set_focus();
    }
    let _ = app.emit_to(POPUP_LABEL, SHOWN_EVENT, query);
}

/// Hides the popup. With `give_back`, the app that was in front before it opened gets the focus
/// again (copy and Esc go back to where the user was typing).
pub fn hide_popup<R: Runtime>(app: &AppHandle<R>, give_back: bool) {
    if let Some(w) = app.get_webview_window(POPUP_LABEL) {
        let _ = w.hide();
    }
    let Some(q) = state(app) else { return };
    let previous = q.previous_app.lock().take();
    if give_back && !q.app_was_active.load(Ordering::SeqCst) {
        if let Some(pid) = previous {
            activate_app(pid);
        }
    }
}

/// Leaves `target` for a workspace window and brings one to the front (a new one if none is open).
pub fn open_target<R: Runtime>(app: &AppHandle<R>, target: QuickTarget) {
    if !target.is_valid() {
        return;
    }
    if let Some(q) = state(app) {
        *q.pending.lock() = Some(target);
        if let Some(w) = app.get_webview_window(POPUP_LABEL) {
            let _ = w.hide();
        }
        q.previous_app.lock().take();
    }
    on_workspace_opened(app);
    #[cfg(target_os = "macos")]
    let _ = app.show();
    crate::windows::focus_any(app);
    if let Some(label) = crate::windows::menu_target(app) {
        let _ = app.emit_to(label.as_str(), OPEN_EVENT, ());
    }
}

// ---------------------------------------------------------------------------------------------
// macOS: return to the app the user came from

#[cfg(target_os = "macos")]
fn frontmost_other_app() -> Option<i32> {
    use objc2_app_kit::NSWorkspace;
    let front = NSWorkspace::sharedWorkspace().frontmostApplication()?;
    let pid = front.processIdentifier();
    (pid != std::process::id() as i32).then_some(pid)
}

#[cfg(not(target_os = "macos"))]
fn frontmost_other_app() -> Option<i32> {
    None
}

#[cfg(target_os = "macos")]
fn activate_app(pid: i32) {
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
    if let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
        app.activateWithOptions(NSApplicationActivationOptions::empty());
    }
}

#[cfg(not(target_os = "macos"))]
fn activate_app(_pid: i32) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_hotkeys_pass_their_own_check() {
        assert!(check_hotkey("Alt+Space", Os::Mac).is_ok());
        assert!(check_hotkey("Control+Alt+Space", Os::Windows).is_ok());
        assert!(check_hotkey("Control+Alt+Space", Os::Linux).is_ok());
        assert!(check_hotkey(default_hotkey(), Os::current()).is_ok());
    }

    #[test]
    fn reserved_and_invalid_hotkeys_are_refused() {
        assert_eq!(check_hotkey("Alt+Space", Os::Windows), Err(HotkeyProblem::Reserved("window-menu")));
        assert_eq!(check_hotkey("Alt+Space", Os::Linux), Err(HotkeyProblem::Reserved("window-menu")));
        assert_eq!(check_hotkey("Super+Space", Os::Mac), Err(HotkeyProblem::Reserved("spotlight")));
        assert_eq!(check_hotkey("Control+Space", Os::Mac), Err(HotkeyProblem::Reserved("input-source")));
        assert_eq!(check_hotkey("Super+KeyC", Os::Mac), Err(HotkeyProblem::Reserved("copy")));
        assert_eq!(check_hotkey("Control+KeyV", Os::Windows), Err(HotkeyProblem::Reserved("paste")));
        assert_eq!(check_hotkey("Shift+KeyK", Os::Mac), Err(HotkeyProblem::NoModifier));
        assert_eq!(check_hotkey("KeyK", Os::Windows), Err(HotkeyProblem::NoModifier));
        assert_eq!(check_hotkey("", Os::Mac), Err(HotkeyProblem::Invalid));
        assert_eq!(check_hotkey("Alt+Nonsense", Os::Mac), Err(HotkeyProblem::Invalid));
        assert_eq!(check_hotkey(&"Alt+".repeat(40), Os::Mac), Err(HotkeyProblem::Invalid));
        // Function keys may stand alone; other combinations are fine.
        assert!(check_hotkey("F9", Os::Mac).is_ok());
        assert!(check_hotkey("Super+Shift+KeyL", Os::Mac).is_ok());
        assert!(check_hotkey("Control+Alt+Space", Os::Mac).is_err(), "input source switching on macOS");
        assert_eq!(HotkeyProblem::Reserved("spotlight").code(), "reserved:spotlight");
        assert_eq!(HotkeyProblem::InUse.code(), "in-use");
    }

    #[test]
    fn settings_roundtrip_and_defaults() {
        let dir = std::env::temp_dir().join(format!("quick-settings-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(SETTINGS_FILE);
        assert_eq!(QuickSettings::load(&path), QuickSettings::default(), "missing file → defaults");
        let s = QuickSettings { hotkey_enabled: false, hotkey: "Super+Shift+KeyL".into(), tray_enabled: true, keep_running: true };
        s.save(&path).unwrap();
        assert_eq!(QuickSettings::load(&path), s);
        // Older or partial files keep the defaults for missing fields; broken files fall back.
        std::fs::write(&path, br#"{"keepRunning":true}"#).unwrap();
        let partial = QuickSettings::load(&path);
        assert!(partial.keep_running && partial.hotkey_enabled && partial.tray_enabled);
        assert_eq!(partial.hotkey, default_hotkey());
        std::fs::write(&path, b"{nope").unwrap();
        assert_eq!(QuickSettings::load(&path), QuickSettings::default());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn targets_are_validated() {
        assert!(QuickTarget::Passage { from: 43_003_016, to: 43_003_016 }.is_valid());
        assert!(QuickTarget::Passage { from: 45_008_000, to: 45_008_999 }.is_valid());
        assert!(!QuickTarget::Passage { from: 43_003_017, to: 43_003_016 }.is_valid());
        assert!(!QuickTarget::Passage { from: 67_001_001, to: 67_001_001 }.is_valid());
        assert!(!QuickTarget::Passage { from: 43_000_001, to: 43_000_001 }.is_valid());
        assert!(QuickTarget::Strong { testament: "NT".into(), number: 26 }.is_valid());
        assert!(!QuickTarget::Strong { testament: "XX".into(), number: 26 }.is_valid());
        assert!(!QuickTarget::Strong { testament: "OT".into(), number: 0 }.is_valid());
        assert!(QuickTarget::Word { text: "Gnade".into() }.is_valid());
        assert!(!QuickTarget::Word { text: "  ".into() }.is_valid());
        assert!(!QuickTarget::Word { text: "x".repeat(MAX_WORD_CHARS + 1) }.is_valid());
        assert!(!QuickTarget::Word { text: "a\u{0}b".into() }.is_valid());
        let json = serde_json::to_string(&QuickTarget::Strong { testament: "NT".into(), number: 26 }).unwrap();
        assert_eq!(json, r#"{"kind":"strong","testament":"NT","number":26}"#);
    }

    #[test]
    fn popup_sits_centred_in_the_upper_part() {
        assert_eq!(popup_origin((0.0, 0.0, 1440.0, 900.0), (620.0, 420.0)), (410.0, 106.0));
        // Second monitor to the left, with an offset.
        assert_eq!(popup_origin((-1920.0, 100.0, 1920.0, 1080.0), (620.0, 420.0)), (-1270.0, 245.0));
        // Tiny screens never push it off the top-left corner.
        assert_eq!(popup_origin((0.0, 0.0, 500.0, 300.0), (620.0, 420.0)), (0.0, 0.0));
    }
}
