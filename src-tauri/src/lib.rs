//! Sozzini Studio – Rust-Kern.

pub mod commands;
pub mod content;
pub mod guard;
pub mod keys;
pub mod mcp;
pub mod menu;
pub mod modules;
pub mod user;
pub mod pdf;

use std::sync::Arc;

use parking_lot::RwLock;
use tauri::Manager;

/// Zustand des Programms: geöffnete Inhaltspakete oder der Grund, warum sie fehlen.
pub struct AppState {
    pub content: RwLock<Option<Arc<content::ContentStore>>>,
    pub content_error: RwLock<Option<String>>,
}

impl AppState {
    pub fn store(&self) -> Result<Arc<content::ContentStore>, content::ContentError> {
        self.content
            .read()
            .clone()
            .ok_or_else(|| content::ContentError::Other(self.content_error.read().clone().unwrap_or_else(|| "Inhalte nicht geladen".into())))
    }
}

fn show_main<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if !window.is_visible().unwrap_or(false) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_opener::init());
    // Native menu bar on macOS only (the frontend sends language and state at start); Windows and
    // Linux show the in-app menu bar of the same model in their undecorated windows.
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|app| menu::build(app, &menu::MenuState::initial("en")))
        .on_menu_event(|app, event| menu::forward(app, event.id().as_ref()));
    builder
        .manage(AppState { content: RwLock::new(None), content_error: RwLock::new(None) })
        .manage(commands::modules::ModulesState::default())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            match app.path().app_data_dir() {
                Ok(dir) => {
                    guard::init(&dir);
                    match modules::ModuleStore::open(&dir.join("modules")) {
                        Ok(store) => modules::install(Arc::new(store)),
                        Err(e) => log::warn!("modules unavailable: {e}"),
                    }
                    app.manage(user::UserStore::open(&dir.join("user.db")));
                }
                Err(e) => {
                    app.manage(user::UserStore::unavailable(e.to_string()));
                }
            }
            let state = app.state::<AppState>();
            let resource_dir = app.path().resource_dir().ok();
            match content::locate_content_dir(resource_dir) {
                Some(dir) => match content::ContentStore::open(&dir) {
                    Ok(store) => {
                        let store = Arc::new(store);
                        guard::attach_content(store.clone());
                        *state.content.write() = Some(store);
                    }
                    Err(e) => *state.content_error.write() = Some(e.to_string()),
                },
                None => *state.content_error.write() = Some("Inhaltspaket nicht gefunden".into()),
            }
            // Fallback: never leave the window hidden, even if the page load event is missed.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                show_main(&handle);
            });
            Ok(())
        })
        // The main window starts hidden and is shown once the page has loaded. A window that is
        // created visible but not yet frontmost can be treated as occluded by macOS, and WebKit
        // then suspends painting until the user interacts with it. Showing it explicitly also
        // avoids a blank flash on start.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished && webview.label() == "main" {
                show_main(webview.app_handle());
            }
        })
        .invoke_handler(commands::handler())
        .run(tauri::generate_context!())
        .expect("Sozzini Studio konnte nicht starten");
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    fn main_window(config: &str) -> Value {
        let config: Value = serde_json::from_str(config).unwrap();
        config["app"]["windows"][0].clone()
    }

    /// Edge-to-edge window: macOS overlays its traffic lights on our top bar; Windows and Linux run
    /// undecorated (own controls). The platform files replace the window list, so geometry must match.
    #[test]
    fn main_window_has_custom_chrome_on_every_platform() {
        let mac = main_window(include_str!("../tauri.conf.json"));
        assert_eq!(mac["label"], "main");
        assert_eq!(mac["titleBarStyle"], "Overlay");
        assert_eq!(mac["hiddenTitle"], true);
        for other in [include_str!("../tauri.windows.conf.json"), include_str!("../tauri.linux.conf.json")] {
            let win = main_window(other);
            assert_eq!(win["decorations"], false);
            for key in ["label", "title", "width", "height", "minWidth", "minHeight", "resizable"] {
                assert_eq!(win[key], mac[key], "{key} differs from tauri.conf.json");
            }
        }
    }
}
