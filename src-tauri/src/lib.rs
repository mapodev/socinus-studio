//! Socinus Studio – Rust core.

#[cfg(test)]
mod budget;
#[cfg(test)]
pub(crate) mod release_tests;
pub mod applog;
pub mod audit;
pub mod commands;
pub mod content;
pub mod deeplink;
pub mod dragroute;
pub mod fileio;
pub mod navlock;
pub mod guard;
pub mod keys;
pub mod live;
pub mod mcp;
pub mod menu;
pub mod modules;
pub mod user;
pub mod pdf;
pub mod rntedition;
pub mod sandbox;
pub mod sessions;
pub mod shots;
#[cfg(debug_assertions)]
pub mod qahook;
pub mod sync;
pub mod quick;
pub mod windows;
// 1.0.0 features
pub mod audiobooks;

use std::sync::Arc;

use parking_lot::RwLock;
use tauri::{Emitter, Manager};

/// Identifier of release builds (`tauri.conf.json`): their data lives in `<data dir>/<this>`.
pub const RELEASE_IDENTIFIER: &str = "de.mapodev.socinusstudio";
/// Appended to the release identifier by debug builds.
pub const DEV_SUFFIX: &str = ".dev";

/// The identifier a build runs under. Tauri derives the app data, log and cache directories from
/// it, and so do the keychain service (`sync::machine`) and the single-instance id. A debug build
/// never runs under the release identifier: a dev build once migrated the owner's real `user.db`
/// to a newer schema (2026-12-10). Other identifiers (`--config`, e.g. `.p1420`, `.shots`) are
/// already separate and stay as they are. Web storage is apart anyway: dev builds load from the dev
/// server's origin, release builds from `tauri://localhost`.
pub fn run_identifier(configured: &str, debug: bool) -> String {
    if debug && configured == RELEASE_IDENTIFIER {
        format!("{configured}{DEV_SUFFIX}")
    } else {
        configured.to_string()
    }
}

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

/// The generated context with the identifier of this build ([`run_identifier`]).
fn context() -> tauri::Context {
    let mut context = tauri::generate_context!();
    let identifier = run_identifier(&context.config().identifier, cfg!(debug_assertions));
    context.config_mut().identifier = identifier;
    context
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    commands::perf::mark("process-main");
    // The app log of every build (Log panel, problem reports) and panics with their location.
    applog::install();
    // One instance (registered first): a second launch opens a window here and exits. `--mcp`
    // never gets this far (see `main.rs`), so the headless MCP server is never forwarded.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| windows::on_second_launch(app, &args, &cwd)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(navlock::plugin())
        .plugin(tauri_plugin_opener::init())
        // Quick lookup hotkey (FEATURES N44); shortcuts are registered from `quick::init`. The
        // Live Studio's global hotkeys (package L) are registered from its window (`live::hotkeys`).
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    quick::on_shortcut(app, shortcut, event.state);
                    live::hotkeys::on_shortcut(app, shortcut, event.state);
                })
                .build(),
        );
    // Updates from the GitHub releases, driven only by `commands::updates` (no web view access).
    // The Microsoft Store edition has no updater: the Store installs new versions.
    #[cfg(not(feature = "store"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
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
        .manage(live::LiveState::default())
        .manage(audiobooks::player::Player::default())
        // Camera and microphone only for the Live Studio window; every other window is refused
        // (without a handler wry grants them to any page, livestream PLAN §5/§6.3).
        .on_permission_request(|webview, kind| live::permission(webview.label(), kind))
        // Media of the Live Studio's library, by id, for that window only (`live::media`).
        .register_asynchronous_uri_scheme_protocol(live::media::SCHEME, live::media::protocol)
        .setup(|app| {
            commands::perf::mark("setup-start");
            if let Ok(dir) = app.path().app_log_dir() {
                applog::attach_file(&dir);
                applog::crash::start(&dir);
            }
            let handle = app.handle().clone();
            applog::on_error(move || {
                let _ = handle.emit("app-log-error", ());
            });
            let edition = match (commands::updates::STORE_EDITION, cfg!(target_os = "macos")) {
                (false, _) if sandbox::in_snap() => ", Snap Store edition",
                (false, _) => "",
                (true, true) => ", Mac App Store edition",
                (true, false) => ", Microsoft Store edition",
            };
            let sandboxed = if sandbox::active() { ", App Sandbox" } else { "" };
            log::info!("Socinus Studio {} started ({} {}{edition}{sandboxed})", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH);
            app.manage(windows::Windows::new(app.path().app_data_dir().ok().as_deref()));
            app.manage(quick::Quick::new(app.path().app_data_dir().ok().as_deref()));
            app.manage(sync::runtime::SyncState::new(app.path().app_data_dir().ok()));
            deeplink::install(app);
            // 1.0.0 features: the audiobooks' Downloads watch, started only when turned on (AB5).
            audiobooks::watch::install(app.handle());
            match app.path().app_data_dir() {
                Ok(dir) => {
                    // App Sandbox (Mac App Store edition): the folders the user picked in earlier
                    // runs, before sync, mirror and backups touch them (`sandbox`).
                    sandbox::restore(&dir);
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
                    // Print copies and library files of earlier runs (exported text, fonts).
                    let handle = app.handle().clone();
                    std::thread::spawn(move || commands::pdf::prune_print_caches(&handle));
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
            // The windows of the last session, the main window included (or a fresh main window).
            windows::reopen(app.handle());
            // Quick-lookup hotkey, menu-bar/tray item and the hidden popup.
            quick::init(app.handle());
            // Debug builds: in-process QA requests (drops, UI scripts, snapshots), only with SOZZINI_QA_DIR.
            #[cfg(debug_assertions)]
            qahook::install(app.handle());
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
            live::watchdog::on_page_load(webview, payload.event());
        })
        .on_window_event(windows::on_window_event)
        .invoke_handler(commands::handler())
        .build(context())
        .expect("Socinus Studio could not start");
    shots::prepare(&mut app);
    app.run(|app, event| match event {
        // macOS: closing the last window keeps the app running, like a browser.
        // The automatic backup "on quit" (F19) holds the exit for a bounded time, then quits.
        tauri::RunEvent::ExitRequested { code, api, .. } => {
            // The windows write their pending edits and the user-db lane runs what is queued
            // before the app ends (`quitsave`); it then exits itself. The backup on quit comes
            // after that round, so it holds the last edits too. A restart cannot be held (Tauri
            // ignores `prevent_exit` then; `update_restart` runs the round first).
            let restart = code == Some(tauri::RESTART_EXIT_CODE);
            // Last, once quitting is decided: a Live Studio session hands over its last encoded
            // seconds (`live::exit`).
            if !windows::on_exit_requested(app, code) || (!restart && (commands::quitsave::hold_exit(app, code) || commands::fullbackup::on_quit_requested(app) || live::exit::hold_exit(app, code))) {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => finish_session(app),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { has_visible_windows: false, .. } => windows::focus_any(app),
        _ => {}
    });
}

/// The last steps of every orderly end of the process: pending sync changes are written, the
/// windows saved and the session marked as ended cleanly (no crash notice on the next start).
/// Runs on `RunEvent::Exit` and, on Windows, right before the updater's installer ends the process
/// without one (`updates::update_check` hooks it in).
pub(crate) fn finish_session(app: &tauri::AppHandle) {
    // A broadcast still on air unpublishes cleanly before the process ends (bounded). A stop
    // already under way (its own thread) may still be closing recordings: those get their
    // `CLOSE_WAIT` too, or the files would end without their index (QA 2026-12-19).
    if let Some(live) = app.try_state::<live::LiveState>() {
        live.shutdown(live::session::STOP_WAIT + live::record::CLOSE_WAIT + std::time::Duration::from_millis(500));
    }
    audiobooks::player::shutdown(app);
    // saves queued on the user-db lane are written before the process ends (bounded)
    if !commands::userlane::drain(commands::quitsave::LANE_WAIT) {
        log::warn!("exit: the user-db lane did not finish in time");
    }
    if let Some(s) = app.try_state::<sync::runtime::SyncState>() {
        s.flush();
    }
    windows::save_all(app);
    applog::crash::clean_exit();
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
        // Built in `windows::open` (new-window lock), never created by Tauri from the config.
        assert_eq!(mac["create"], false);
        for other in [include_str!("../tauri.windows.conf.json"), include_str!("../tauri.linux.conf.json")] {
            let win = main_window(other);
            assert_eq!(win["decorations"], false);
            for key in ["label", "create", "title", "width", "height", "minWidth", "minHeight", "resizable"] {
                assert_eq!(win[key], mac[key], "{key} differs from tauri.conf.json");
            }
        }
    }

    /// Dev builds never touch the owner's real data (incident 2026-12-10): the identifier, and so the
    /// data, log and cache directories, keychain service and single-instance id, differ in debug.
    #[test]
    fn debug_builds_never_use_the_release_data_dir() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let configured = conf["identifier"].as_str().unwrap();
        assert_eq!(configured, super::RELEASE_IDENTIFIER, "keep RELEASE_IDENTIFIER in step with tauri.conf.json");
        let base = dirs::data_dir().unwrap();
        let real = base.join(super::RELEASE_IDENTIFIER);
        // Release builds keep the directory existing users have.
        assert_eq!(base.join(super::run_identifier(configured, false)), real);
        let dev = base.join(super::run_identifier(configured, true));
        assert_ne!(dev, real);
        assert_eq!(dev, base.join("de.mapodev.socinusstudio.dev"));
        // What this test binary resolves: never the real directory in a debug build; the real one in
        // the release profile (`cargo test --lib --release`, the release preflight).
        let this = base.join(super::run_identifier(configured, cfg!(debug_assertions)));
        if cfg!(debug_assertions) {
            assert_ne!(this, real);
        } else {
            assert_eq!(this, real);
        }
        // Identifiers given with `--config` (dev ports, screenshot and budget runs) stay as they are.
        assert_eq!(super::run_identifier("de.mapodev.socinusstudio.p1420", true), "de.mapodev.socinusstudio.p1420");
        assert_eq!(crate::sync::machine::keyring_service(&super::run_identifier(configured, true)), "de.mapodev.socinusstudio.dev.sync");
        // The headless MCP server resolves the same directory as the app (the separate one in debug).
        if std::env::var_os("SOZZINI_DATA_DIR").is_none() {
            assert_eq!(crate::mcp::settings::app_data_dir().unwrap(), this);
        }
    }
}
