//! Commands of the workspace windows (`crate::windows`): start state, layout saving, new windows,
//! moving panels between windows, the window list and quitting. Only workspace windows (`main`,
//! `win-<n>`) may call them; panel transfers are bounded in size.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Webview};

use crate::windows::{self, DropTarget, WindowStart, MAX_TRANSFER_BYTES};

fn require_workspace(webview: &Webview) -> Result<(), String> {
    if windows::is_workspace_label(webview.label()) {
        Ok(())
    } else {
        Err("command only allowed in a workspace window".into())
    }
}

fn check_size(value: &impl Serialize) -> Result<(), String> {
    let n = serde_json::to_vec(value).map_err(|e| e.to_string())?.len();
    if n > MAX_TRANSFER_BYTES {
        return Err(format!("transfer too large ({n} bytes)"));
    }
    Ok(())
}

fn check_panels(panels: &[Value]) -> Result<(), String> {
    if panels.len() > 200 || panels.iter().any(|p| !p.is_object()) {
        return Err("invalid panel transfer".into());
    }
    check_size(&panels)
}

/// Layout (saved session) and moved-in panels of the calling window.
#[tauri::command]
pub fn window_start(app: AppHandle, webview: Webview) -> Result<WindowStart, String> {
    require_workspace(&webview)?;
    Ok(windows::start(&app, webview.label()))
}

/// Saves the dock layout of the calling window (and its bounds) in the session.
#[tauri::command]
pub fn window_save_layout(app: AppHandle, webview: Webview, layout: Value) -> Result<(), String> {
    require_workspace(&webview)?;
    if !layout.is_object() {
        return Err("layout must be an object".into());
    }
    check_size(&layout)?;
    windows::save_layout(&app, &webview.window(), layout);
    Ok(())
}

/// Opens a new workspace window: empty (home page) next to the caller, or with moved panels,
/// optionally at the cursor (a tab dropped outside every window). Returns its label.
#[tauri::command]
pub async fn window_new(app: AppHandle, webview: Webview, panels: Option<Vec<Value>>, at_cursor: Option<bool>) -> Result<String, String> {
    require_workspace(&webview)?;
    let panels = panels.unwrap_or_default();
    check_panels(&panels)?;
    if panels.is_empty() {
        return windows::open_new(&app).map_err(|e| e.to_string());
    }
    windows::open_with_panels(&app, &webview.window(), panels, at_cursor.unwrap_or(false)).map_err(|e| e.to_string())
}

#[derive(Clone, Serialize)]
struct Received {
    panels: Vec<Value>,
    from: String,
}

/// Moves panels into another workspace window (which adds them and comes to the front).
#[tauri::command]
pub fn window_send_panels(app: AppHandle, webview: Webview, target: String, panels: Vec<Value>) -> Result<(), String> {
    require_workspace(&webview)?;
    check_panels(&panels)?;
    if target == webview.label() || !windows::is_workspace_label(&target) {
        return Err("invalid target window".into());
    }
    let window = app.get_webview_window(&target).ok_or("target window not found")?;
    app.emit_to(target.as_str(), windows::RECEIVE_EVENT, Received { panels, from: webview.label().to_string() }).map_err(|e| e.to_string())?;
    let _ = window.unminimize();
    let _ = window.set_focus();
    Ok(())
}

/// Where the cursor is after a tab drag ended: over the source, another window or outside.
#[tauri::command]
pub fn window_drop_target(app: AppHandle, webview: Webview) -> Result<DropTarget, String> {
    require_workspace(&webview)?;
    windows::current_drop_target(&app, webview.label()).map_err(|e| e.to_string())
}

/// Asks every other workspace window to move its panels into the calling one and close.
#[tauri::command]
pub fn window_merge_all(app: AppHandle, webview: Webview) -> Result<usize, String> {
    require_workspace(&webview)?;
    let me = webview.label().to_string();
    let others: Vec<String> = windows::workspace_windows(&app).iter().map(|w| w.label().to_string()).filter(|l| *l != me).collect();
    for label in &others {
        app.emit_to(label.as_str(), windows::MERGE_EVENT, me.clone()).map_err(|e| e.to_string())?;
    }
    Ok(others.len())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub label: String,
    pub title: String,
    pub focused: bool,
}

/// The open workspace windows (main first) with their titles.
#[tauri::command]
pub fn window_list(app: AppHandle, webview: Webview) -> Result<Vec<WindowInfo>, String> {
    require_workspace(&webview)?;
    let focused = app.state::<windows::Windows>().focused();
    Ok(windows::workspace_windows(&app)
        .iter()
        .map(|w| WindowInfo { label: w.label().to_string(), title: w.title().unwrap_or_default(), focused: focused.as_deref() == Some(w.label()) })
        .collect())
}

/// Brings a workspace window to the front.
#[tauri::command]
pub fn window_focus(app: AppHandle, webview: Webview, label: String) -> Result<(), String> {
    require_workspace(&webview)?;
    if !windows::is_workspace_label(&label) {
        return Err("invalid window".into());
    }
    let window = app.get_webview_window(&label).ok_or("window not found")?;
    let _ = window.unminimize();
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}

/// Sets the title of the calling window (Window menu, Dock, taskbar, Mission Control).
#[tauri::command]
pub fn window_set_title(app: AppHandle, webview: Webview, title: String) -> Result<(), String> {
    require_workspace(&webview)?;
    let title: String = title.chars().filter(|c| !c.is_control()).take(160).collect();
    let window = webview.window();
    if window.title().ok().as_deref() != Some(title.as_str()) {
        window.set_title(&title).map_err(|e| e.to_string())?;
    }
    // Also when unchanged: a window that just (re)loaded may have missed the earlier notice.
    let _ = app.emit(windows::CHANGED_EVENT, ());
    Ok(())
}

/// Quits the app and keeps every open window for the next start.
#[tauri::command]
pub fn app_quit(app: AppHandle, webview: Webview) -> Result<(), String> {
    require_workspace(&webview)?;
    windows::quit(&app);
    Ok(())
}
