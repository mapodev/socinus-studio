//! Sozzini Studio – Rust-Kern.

pub mod commands;
pub mod content;
pub mod guard;
pub mod keys;
pub mod menu;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .menu(|app| menu::build(app, "en"))
        .on_menu_event(|app, event| menu::forward(app, event.id().as_ref()))
        .manage(AppState { content: RwLock::new(None), content_error: RwLock::new(None) })
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            match app.path().app_data_dir() {
                Ok(dir) => {
                    guard::init(&dir);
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
            Ok(())
        })
        .invoke_handler(commands::handler())
        .run(tauri::generate_context!())
        .expect("Sozzini Studio konnte nicht starten");
}
