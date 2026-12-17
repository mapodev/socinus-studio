//! Teleprompter on a second screen (FEATURES A5, "sermon → run sheet → teleprompter"): a
//! full-screen window labelled `prompter` with `prompter.html`, opened by a workspace window on
//! the screen the presentation would use. Built like the presentation window
//! (`slides_present_open`): it only listens for frames (text blocks, current cue, run clock) and
//! reports keys and the cue under its reading line to the window that opened it (capability
//! `capabilities/prompter.json`); it calls no app commands (`WINDOW_COMMANDS`). Protected text on
//! it was resolved by the workspace window through the read throttle (`user_resolve_quotes`).

use std::sync::OnceLock;

use parking_lot::Mutex;
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use super::slides::{require_main, target_monitor, tauri_err};
use crate::content::Result;

/// Label of the teleprompter window.
pub const PROMPTER_LABEL: &str = "prompter";
/// Title of the window: the product name in every UI language.
const PROMPTER_TITLE: &str = "Socinus Studio";
/// Event to the owner when the window is gone.
const EV_CLOSED: &str = "prompter:closed";

/// The workspace window that opened the teleprompter (gets its keys and the close event).
fn owner() -> &'static Mutex<String> {
    static OWNER: OnceLock<Mutex<String>> = OnceLock::new();
    OWNER.get_or_init(|| Mutex::new(crate::windows::MAIN_LABEL.to_string()))
}

/// Address of the window's page for `owner` (a workspace label, checked by the caller).
fn page(owner: &str) -> String {
    format!("prompter.html?owner={owner}")
}

/// Opens the teleprompter full screen on `monitor` (index from `slides_monitors`); without one on
/// the first screen that is not the calling window's. Another window taking it over gets the keys
/// from then on; the previous owner hears that it closed. Returns the screen index.
#[tauri::command]
pub async fn prompter_open(app: AppHandle, webview: Webview, monitor: Option<usize>) -> Result<usize> {
    require_main(&webview)?;
    let (index, target) = target_monitor(&webview, monitor)?;
    let scale = target.scale_factor();
    let pos = target.position().to_logical::<f64>(scale);
    let size = target.size().to_logical::<f64>(scale);
    let me = webview.label().to_string();
    let previous = std::mem::replace(&mut *owner().lock(), me.clone());

    if let Some(existing) = app.get_webview_window(PROMPTER_LABEL) {
        if previous != me {
            let _ = app.emit_to(previous.as_str(), EV_CLOSED, ());
            let mut url = existing.url().map_err(tauri_err)?;
            url.set_query(Some(&format!("owner={me}")));
            existing.navigate(url).map_err(tauri_err)?;
        }
        existing.set_simple_fullscreen(false).map_err(tauri_err)?;
        existing.set_position(*target.position()).map_err(tauri_err)?;
        existing.set_size(*target.size()).map_err(tauri_err)?;
        existing.set_simple_fullscreen(true).map_err(tauri_err)?;
        return Ok(index);
    }

    let window = WebviewWindowBuilder::new(&app, PROMPTER_LABEL, WebviewUrl::App(page(&me).into()))
        .on_new_window(crate::navlock::deny_new_window)
        .title(PROMPTER_TITLE)
        .decorations(false)
        .position(pos.x, pos.y)
        .inner_size(size.width, size.height)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .focused(false)
        .build()
        .map_err(tauri_err)?;
    window.set_simple_fullscreen(true).map_err(tauri_err)?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let owner = owner().lock().clone();
            let _ = handle.emit_to(owner.as_str(), EV_CLOSED, ());
        }
    });
    Ok(index)
}

/// Closes the teleprompter window.
#[tauri::command]
pub fn prompter_close(app: AppHandle, webview: Webview) -> Result<()> {
    require_main(&webview)?;
    if let Some(window) = app.get_webview_window(PROMPTER_LABEL) {
        window.destroy().map_err(tauri_err)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::command_allowed;

    #[test]
    fn the_window_calls_no_app_commands_and_only_workspace_windows_open_it() {
        for c in ["get_chapter", "user_resolve_quotes", "slides_quotes", "prompter_open", "prompter_close", "share_protected", "user_get_document"] {
            assert!(!command_allowed(PROMPTER_LABEL, c), "{c}");
        }
        for label in ["main", "win-2"] {
            assert!(command_allowed(label, "prompter_open") && command_allowed(label, "prompter_close"));
        }
        for label in ["present", "quick", "live", "backup-quit", ""] {
            assert!(!command_allowed(label, "prompter_open"), "{label}");
        }
    }

    #[test]
    fn the_capability_only_listens_and_reports_back() {
        let caps: serde_json::Value = serde_json::from_str(include_str!("../../capabilities/prompter.json")).unwrap();
        assert_eq!(caps["windows"], serde_json::json!([PROMPTER_LABEL]));
        assert!(caps.get("remote").is_none(), "no remote origins");
        let perms: Vec<&str> = caps["permissions"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(perms, ["core:event:allow-listen", "core:event:allow-unlisten", "core:event:allow-emit-to"]);
        assert!(!crate::windows::is_workspace_label(PROMPTER_LABEL));
    }

    #[test]
    fn the_page_carries_the_product_name_and_its_owner() {
        assert!(include_str!("../../../prompter.html").contains("<title>Socinus Studio</title>"));
        assert_eq!(page("win-3"), "prompter.html?owner=win-3");
    }
}
