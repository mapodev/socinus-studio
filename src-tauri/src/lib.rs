//! Sozzini Studio – Rust-Kern.

#[cfg(test)]
mod budget;
pub mod applog;
pub mod audit;
pub mod commands;
pub mod content;
pub mod deeplink;
pub mod fileio;
pub mod navlock;
pub mod guard;
pub mod keys;
pub mod mcp;
pub mod menu;
pub mod modules;
pub mod user;
pub mod pdf;
pub mod sessions;
pub mod shots;
pub mod sync;
pub mod quick;
pub mod windows;

use std::sync::Arc;

use parking_lot::RwLock;
use tauri::{Emitter, Manager};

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
    commands::perf::mark("process-main");
    // The app log of every build (Log panel, problem reports) and panics with their location.
    applog::install();
    // One instance (registered first): a second launch opens a window here and exits. `--mcp`
    // never gets this far (see `main.rs`), so the headless MCP server is never forwarded.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| windows::on_second_launch(app, &args)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(navlock::plugin())
        .plugin(tauri_plugin_opener::init())
        // Updates from the GitHub releases, driven only by `commands::updates` (no web view access).
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Quick lookup hotkey (FEATURES N44); shortcuts are registered from `quick::init`.
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, shortcut, event| quick::on_shortcut(app, shortcut, event.state)).build());
    // Native menu bar on macOS only (the frontend sends language and state at start); Windows and
    // Linux show the in-app menu bar of the same model in their undecorated windows.
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|app| menu::build(app, &menu::MenuState::initial("en")))
        .on_menu_event(|app, event| match event.id().as_ref() {
            // Works without any window, too.
            "new-window" | "window-new" if windows::menu_target(app).is_none() => windows::reopen(app),
            // The tray item handles its own menu (`quick::tray`).
            id if quick::tray::is_tray_id(id) => {}
            id => menu::forward(app, id),
        });
    // Screenshot mode (debug builds): never activate the app on launch (shared desktop).
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!shots::enabled());
    let mut app = builder
        .manage(AppState { content: RwLock::new(None), content_error: RwLock::new(None) })
        .manage(commands::modules::ModulesState::default())
        .manage(commands::updates::UpdateState::default())
        .setup(|app| {
            commands::perf::mark("setup-start");
            if let Ok(dir) = app.path().app_log_dir() {
                applog::attach_file(&dir);
            }
            let handle = app.handle().clone();
            applog::on_error(move || {
                let _ = handle.emit("app-log-error", ());
            });
            log::info!("Socinus Studio {} started ({} {})", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH);
            app.manage(windows::Windows::new(app.path().app_data_dir().ok().as_deref()));
            app.manage(quick::Quick::new(app.path().app_data_dir().ok().as_deref()));
            app.manage(sync::runtime::SyncState::new(app.path().app_data_dir().ok()));
            deeplink::install(app);
            match app.path().app_data_dir() {
                Ok(dir) => {
                    guard::init(&dir);
                    match modules::ModuleStore::open(&dir.join("modules")) {
                        Ok(store) => modules::install(Arc::new(store)),
                        Err(e) => log::warn!("modules unavailable: {e}"),
                    }
                    app.manage(user::UserStore::open(&dir.join("user.db")));
                    commands::perf::mark("user-db-ready");
                    // Undo of module files and session windows; trashed modules nobody can undo go.
                    commands::undo_custom::install(app.handle());
                    // Markdown mirror of the notes (off by default): follows every data change.
                    commands::notelinks::install(app.handle());
                    let handle = app.handle().clone();
                    std::thread::spawn(move || commands::undo_custom::purge_module_trash(&handle));
                }
                Err(e) => {
                    app.manage(user::UserStore::unavailable(e.to_string()));
                }
            }
            let state = app.state::<AppState>();
            commands::perf::mark("content-start");
            let resource_dir = app.path().resource_dir().ok();
            match content::locate_content_dir(resource_dir) {
                // Never hashes the open data package in full here (150 MB): a package not verified
                // before is checked in the background and available once it passed.
                Some(dir) => match content::ContentStore::open_deferred(&dir) {
                    Ok(store) => {
                        let store = Arc::new(store);
                        guard::attach_content(store.clone());
                        *state.content.write() = Some(store.clone());
                        if let Some(e) = store.open_data_error() {
                            log::error!("{}: {e}", content::open::FILE);
                        }
                        if store.open_data_pending() {
                            let handle = app.handle().clone();
                            std::thread::spawn(move || {
                                let started = std::time::Instant::now();
                                let available = match store.verify_open_data() {
                                    Ok(ok) => {
                                        log::info!("{}: verified in the background in {} ms (available: {ok})", content::open::FILE, started.elapsed().as_millis());
                                        ok
                                    }
                                    Err(e) => {
                                        log::error!("{}: {e}", content::open::FILE);
                                        false
                                    }
                                };
                                if let Some(e) = store.open_data_error() {
                                    log::error!("{}: {e}", content::open::FILE);
                                }
                                // Panels that asked while the check ran load again (or show why not).
                                let _ = handle.emit(commands::bible::OPEN_DATA_EVENT, available);
                            });
                        }
                    }
                    Err(e) => *state.content_error.write() = Some(e.to_string()),
                },
                None => *state.content_error.write() = Some("Inhaltspaket nicht gefunden".into()),
            }
            commands::perf::mark("content-ready");
            commands::modindex::start_pending(app.handle());
            sync::runtime::start(app.handle());
            // The windows of the last session (bounds of the main window, the other windows).
            windows::restore(app.handle());
            // Quick-lookup hotkey, menu-bar/tray item and the hidden popup.
            quick::init(app.handle());
            commands::perf::mark("setup-done");
            // Fallback: never leave the window hidden, even if the page load event is missed.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                windows::show(&handle, windows::MAIN_LABEL);
            });
            Ok(())
        })
        // Workspace windows start hidden and are shown once the page has loaded. A window that is
        // created visible but not yet frontmost can be treated as occluded by macOS, and WebKit
        // then suspends painting until the user interacts with it. Showing it explicitly also
        // avoids a blank flash on start.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished && windows::is_workspace_label(webview.label()) {
                windows::show(webview.app_handle(), webview.label());
            }
        })
        .on_window_event(windows::on_window_event)
        .invoke_handler(commands::handler())
        .build(tauri::generate_context!())
        .expect("Sozzini Studio konnte nicht starten");
    shots::prepare(&mut app);
    app.run(|app, event| match event {
        // macOS: closing the last window keeps the app running, like a browser.
        // The automatic backup "on quit" (F19) holds the exit for a bounded time, then quits.
        tauri::RunEvent::ExitRequested { code, api, .. } => {
            if !windows::on_exit_requested(app, code) || commands::fullbackup::on_quit_requested(app) {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => {
            if let Some(s) = app.try_state::<sync::runtime::SyncState>() {
                s.flush();
            }
            windows::save_all(app)
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { has_visible_windows: false, .. } => windows::focus_any(app),
        _ => {}
    });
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
