//! Program updates from the GitHub releases of `mapodev/socinus-studio` (V030-PLAN §14,
//! `docs/UPDATER.md`). This is the app's one network exception, approved by the owner on
//! 2026-12-08: it fetches `latest.json` from the endpoint in `tauri.conf.json` and, only after the
//! user chose "Install and restart", the signed package for this platform. Nothing is sent but the
//! request itself (no ids, no usage data).
//!
//! The web view never talks to the network or to the updater plugin (no `updater:*` capability):
//! these commands are the only way in. Every package is verified against the public key compiled in
//! (`plugins.updater.pubkey`) before it is installed, and its URL must point at the release
//! downloads of the repository ([`allowed_download`]).
//!
//! Installs where the updater cannot replace the program (a `.deb` package) get a notice with the
//! download page instead ([`Mode::Notice`]). Debug builds never check (`update_check` answers `None`).
//! The Store editions (Cargo feature `store`, [`STORE_EDITION`]: the Microsoft Store MSIX and the
//! Mac App Store build, docs/STORES.md) have no updater at all: the plugin is not registered,
//! nothing is ever requested, and the UI says the Store updates it ([`Mode::Store`], `update_mode`).

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_updater::{RemoteRelease, Update, UpdaterExt};

/// Download page shown for notices and as a fallback after errors.
pub const RELEASES_PAGE: &str = "https://github.com/mapodev/socinus-studio/releases/latest";
/// Prefix every update package URL must have.
pub const DOWNLOAD_PREFIX: &str = "https://github.com/mapodev/socinus-studio/releases/download/";
/// Download progress, `{ downloaded, total }` in bytes (all windows).
pub const PROGRESS_EVENT: &str = "update-progress";
/// Sent to every window right before the installer may end the process: write pending edits, then
/// confirm with `update_flushed`.
pub const FLUSH_EVENT: &str = "update-flush";
/// Connect timeout of the update requests.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest pause between two reads. Not a total timeout: a package is about 1 GB, and reqwest's
/// `timeout` would abort any download that takes longer than it.
pub const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// How long the install waits for the windows to confirm their flush.
pub const FLUSH_TIMEOUT: Duration = Duration::from_secs(5);
/// User agent of the package download: no version, no ids (the request itself is all that is sent).
const DOWNLOAD_USER_AGENT: &str = "socinus-studio-updater";
/// The Microsoft Store edition (`--features store`, the MSIX package): the Store installs updates.
pub const STORE_EDITION: bool = cfg!(feature = "store");

#[derive(Default)]
pub struct UpdateState {
    /// The update found by the last check, kept for `update_download` and `update_install`.
    pending: Mutex<Option<Update>>,
    /// Set while `update_download` or `update_install` runs: a second call is refused.
    installing: AtomicBool,
    /// Workspace windows that have not confirmed their flush yet (`update_flushed`).
    unflushed: Mutex<HashSet<String>>,
}

/// Clears `UpdateState::installing` however the command that took it ends.
struct InstallGuard<'a>(&'a AtomicBool);

impl<'a> InstallGuard<'a> {
    fn take(flag: &'a AtomicBool) -> Option<Self> {
        flag.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).ok().map(|_| InstallGuard(flag))
    }
}

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// The HTTP client of every update request: connect and read timeouts only (see [`READ_TIMEOUT`]).
fn configure_client(client: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    with_timeouts(client, CONNECT_TIMEOUT, READ_TIMEOUT)
}

fn with_timeouts(client: reqwest::ClientBuilder, connect: Duration, read: Duration) -> reqwest::ClientBuilder {
    client.connect_timeout(connect).read_timeout(read)
}

/// Waits until every window in `unflushed` confirmed its flush or is gone, at most `timeout`.
/// Returns whether all confirmed in time.
pub fn wait_flushed(unflushed: &Mutex<HashSet<String>>, alive: impl Fn(&str) -> bool, timeout: Duration) -> bool {
    let start = Instant::now();
    loop {
        {
            let mut open = unflushed.lock();
            open.retain(|label| alive(label));
            if open.is_empty() {
                return true;
            }
        }
        if start.elapsed() >= timeout {
            return false;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// How this installation can be updated.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// The updater downloads, verifies and installs the package (macOS app, Windows NSIS, AppImage).
    Install,
    /// Only tell the user and open the download page (`.deb`, debug builds).
    Notice,
    /// The Microsoft Store edition: the Store installs updates, the app never checks.
    Store,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
    /// RFC 3339 release date, if the manifest has one.
    pub date: Option<String>,
    pub mode: Mode,
}

#[derive(Serialize, Clone, Copy)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// The update mode of a build: the Store edition is updated by the Store only; AppImage is the only
/// Linux format the updater replaces in place (`APPIMAGE` is set by the AppImage runtime); a debug
/// build is never replaced.
pub fn install_mode(os: &str, debug: bool, appimage: bool, store: bool) -> Mode {
    match (store, debug, os) {
        (true, _, _) => Mode::Store,
        (false, true, _) => Mode::Notice,
        (false, false, "macos" | "windows") => Mode::Install,
        (false, false, "linux") if appimage => Mode::Install,
        _ => Mode::Notice,
    }
}

fn current_mode() -> Mode {
    let store = STORE_EDITION || crate::sandbox::in_snap();
    install_mode(std::env::consts::OS, cfg!(debug_assertions), std::env::var_os("APPIMAGE").is_some(), store)
}

/// Whether a build asks the release endpoint at all: never a debug build, never the Store edition.
pub fn checks_releases(debug: bool, mode: Mode) -> bool {
    !debug && mode != Mode::Store
}

/// How this build is updated; the UI shows the Store notice instead of the updater for `store`.
#[tauri::command]
pub fn update_mode() -> Mode {
    current_mode()
}

/// Whether a package URL from the manifest belongs to this repository's release downloads.
pub fn allowed_download(url: &str) -> bool {
    url.starts_with(DOWNLOAD_PREFIX) && !url[DOWNLOAD_PREFIX.len()..].contains("..")
}

fn info(release: &RemoteRelease, current: &str, mode: Mode) -> UpdateInfo {
    UpdateInfo {
        version: release.version.to_string(),
        current_version: current.to_string(),
        notes: release.notes.clone(),
        date: release.pub_date.and_then(|d| d.format(&time::format_description::well_known::Rfc3339).ok()),
        mode,
    }
}

/// Asks the endpoint for a newer version. `None`: up to date. A release without a package for this
/// platform (e.g. no x86_64 AppImage) still yields a notice, so nobody misses a version.
#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, UpdateState>) -> Result<Option<UpdateInfo>, String> {
    // The updater is off in debug builds and in the Store edition (which has no updater plugin):
    // never a network request, never a pending package.
    if !checks_releases(cfg!(debug_assertions), current_mode()) {
        return Ok(None);
    }
    // A package left by an install that ended the process (Windows) or by a failed download;
    // never the one an install in progress is writing.
    if !state.installing.load(Ordering::SeqCst) {
        discard_package(&app);
    }
    let mode = current_mode();
    let current = app.package_info().version.clone();
    let seen: Arc<Mutex<Option<RemoteRelease>>> = Arc::default();
    let seen_in = seen.clone();
    let exiting = app.clone();
    let updater = app
        .updater_builder()
        .configure_client(configure_client)
        // Windows: the installer ends the process with `exit(0)`, so `RunEvent::Exit` never runs.
        // Without this the sync state would not be flushed and the next start would report a crash.
        .on_before_exit(move || crate::finish_session(&exiting))
        // Records the announced release; only install mode asks the plugin for a package.
        .version_comparator(move |current, release| {
            let newer = release.version > current;
            *seen_in.lock() = Some(release);
            newer && mode == Mode::Install
        })
        .build()
        .map_err(|e| e.to_string())?;
    let result = updater.check().await;
    let release = seen.lock().clone();
    let newer = release.as_ref().filter(|r| r.version > current);
    match (result, newer) {
        (Ok(Some(update)), Some(release)) => {
            if !allowed_download(update.download_url.as_str()) {
                return Err(format!("update package outside the release downloads: {}", update.download_url));
            }
            *state.pending.lock() = Some(update);
            Ok(Some(info(release, &current.to_string(), Mode::Install)))
        }
        // Notice mode, or install mode without a package for this platform.
        (Ok(None), Some(release)) | (Err(tauri_plugin_updater::Error::TargetNotFound(_) | tauri_plugin_updater::Error::TargetsNotFound(_)), Some(release)) => {
            *state.pending.lock() = None;
            Ok(Some(info(release, &current.to_string(), Mode::Notice)))
        }
        (Ok(_), None) => Ok(None),
        (Err(e), _) => Err(e.to_string()),
    }
}

/// The downloaded package, in the app's cache folder. A package is about 1 GB (the content ships in
/// it), so it is never collected in memory: it streams to this file and is mapped for the
/// signature check and the install. Removed after the install and before every new download (on
/// Windows the installer ends the process before the file can be removed).
pub const PACKAGE_FILE: &str = "update-package.bin";
/// Chunks in flight between the download and the file writer (each a network read, ~16–64 KiB).
const WRITE_QUEUE: usize = 64;

fn package_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(PACKAGE_FILE))
}

/// Removes a package left over from an earlier download (an install that ended the process, a
/// failed download).
fn discard_package(app: &AppHandle) {
    if let Ok(dir) = app.path().app_cache_dir() {
        let _ = std::fs::remove_file(dir.join(PACKAGE_FILE));
    }
}

/// Writes the chunks of `rx` to `file` until the sender is dropped, then makes them durable.
fn write_chunks<B: AsRef<[u8]>>(file: std::fs::File, rx: &mut tokio::sync::mpsc::Receiver<B>) -> std::io::Result<()> {
    use std::io::Write;
    let mut out = std::io::BufWriter::with_capacity(1 << 20, file);
    while let Some(chunk) = rx.blocking_recv() {
        out.write_all(chunk.as_ref())?;
    }
    out.flush()?;
    out.get_ref().sync_all()
}

/// Streams the body of `response` into `path` (created or replaced); the file writes run on a
/// blocking thread, so the async worker only moves chunks. `on_chunk(downloaded, total)` reports
/// progress. Fails when the body is shorter or longer than its `Content-Length`.
pub async fn download_to(mut response: reqwest::Response, path: &std::path::Path, mut on_chunk: impl FnMut(u64, Option<u64>)) -> Result<u64, String> {
    if !response.status().is_success() {
        return Err(format!("download request failed with status {}", response.status()));
    }
    let total = response.content_length();
    let file = std::fs::File::create(path).map_err(|e| e.to_string())?;
    let (tx, mut rx) = tokio::sync::mpsc::channel(WRITE_QUEUE);
    let writer = tauri::async_runtime::spawn_blocking(move || write_chunks(file, &mut rx));
    let mut downloaded: u64 = 0;
    let mut read_error = None;
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                downloaded += chunk.len() as u64;
                on_chunk(downloaded, total);
                // A closed queue means the writer failed; its error is reported below.
                if tx.send(chunk).await.is_err() {
                    break;
                }
            }
            Ok(None) => break,
            Err(e) => {
                read_error = Some(e.to_string());
                break;
            }
        }
    }
    drop(tx);
    let written = writer.await.map_err(|e| e.to_string())?;
    if let Some(e) = read_error {
        return Err(e);
    }
    written.map_err(|e| format!("update package not written: {e}"))?;
    if total.is_some_and(|t| t != downloaded) {
        return Err(format!("update package incomplete: {downloaded} of {} bytes", total.unwrap_or_default()));
    }
    Ok(downloaded)
}

/// Verifies and installs the package in `path` (the plugin checks the signature against the
/// compiled-in key before it installs). Blocking: run it on a blocking thread.
fn install_from(update: &Update, path: &std::path::Path) -> Result<(), String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    // SAFETY: the file is private to this process (app cache folder, written above and closed);
    // nothing writes to it while the map lives. The pages are file-backed, so the system can drop
    // them under memory pressure instead of holding the whole package in RAM.
    let map = unsafe { memmap2::Mmap::map(&file) }.map_err(|e| e.to_string())?;
    update.install(&map[..]).map_err(|e| e.to_string())
}

/// Ends a stream or recording the user chose to end (`end_live`) before the app goes away; false:
/// one runs and the user has to be asked first (`live::exit::before_restart`).
async fn end_live_session(app: &AppHandle, end_live: bool) -> Result<bool, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::live::exit::before_restart(&app, end_live)).await.map_err(|e| e.to_string())
}

/// Downloads the pending update to a file; `update_install` installs it. False: nothing was
/// downloaded, a stream or recording runs that the restart would end, and the user has to be asked
/// first (`end_live`: the user was).
#[tauri::command]
pub async fn update_download(app: AppHandle, state: State<'_, UpdateState>, live: State<'_, crate::live::LiveState>, end_live: bool) -> Result<bool, String> {
    if crate::live::exit::restart_asks(&live, end_live) {
        return Ok(false);
    }
    let _guard = InstallGuard::take(&state.installing).ok_or("the update is already being installed")?;
    let update = state.pending.lock().clone().ok_or("no update to install")?;
    let path = package_path(&app)?;
    let _ = std::fs::remove_file(&path);
    let mut request = configure_client(reqwest::Client::builder().user_agent(DOWNLOAD_USER_AGENT));
    if let Some(timeout) = update.timeout {
        request = request.timeout(timeout);
    }
    if update.no_proxy {
        request = request.no_proxy();
    } else if let Some(proxy) = &update.proxy {
        request = request.proxy(reqwest::Proxy::all(proxy.as_str()).map_err(|e| e.to_string())?);
    }
    let mut headers = update.headers.clone();
    headers.entry(reqwest::header::ACCEPT).or_insert(reqwest::header::HeaderValue::from_static("application/octet-stream"));
    let response = request
        .build()
        .map_err(|e| e.to_string())?
        .get(update.download_url.clone())
        .headers(headers)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let mut reported: u64 = 0;
    let downloaded = download_to(response, &path, |downloaded, total| {
        // About every 1 % (at least 256 KiB) — not one event per network chunk.
        let step = total.map_or(1 << 20, |t| (t / 100).max(1 << 18));
        if downloaded - reported >= step || Some(downloaded) == total {
            reported = downloaded;
            let _ = app.emit(PROGRESS_EVENT, Progress { downloaded, total });
        }
    })
    .await;
    if let Err(e) = downloaded {
        let _ = std::fs::remove_file(&path);
        return Err(e);
    }
    Ok(true)
}

/// Installs the downloaded update: lets every workspace window write its pending edits and waits
/// for their confirmation (at most [`FLUSH_TIMEOUT`]), saves the windows, then verifies and
/// installs on a blocking thread. On Windows the installer ends the process itself; elsewhere the
/// frontend calls `update_restart` next. False: nothing was installed, a stream or recording
/// (perhaps started during the download) runs and the user has to be asked first.
#[tauri::command]
pub async fn update_install(app: AppHandle, state: State<'_, UpdateState>, end_live: bool) -> Result<bool, String> {
    let _guard = InstallGuard::take(&state.installing).ok_or("the update is already being installed")?;
    let update = state.pending.lock().clone().ok_or("no update to install")?;
    let path = package_path(&app)?;
    if !end_live_session(&app, end_live).await? {
        return Ok(false);
    }
    *state.unflushed.lock() = crate::windows::workspace_windows(&app).iter().map(|w| w.label().to_string()).collect();
    let _ = app.emit(FLUSH_EVENT, ());
    // The windows flush asynchronously (IPC + one SQLite commit each, `src/app/autosave.ts`) and
    // confirm with `update_flushed`; a window that does not answer in time is not waited for.
    let worker = app.clone();
    let installed = tauri::async_runtime::spawn_blocking(move || {
        let state = worker.state::<UpdateState>();
        if !wait_flushed(&state.unflushed, |label| worker.get_webview_window(label).is_some(), FLUSH_TIMEOUT) {
            log::warn!("update: not every window confirmed its flush within {FLUSH_TIMEOUT:?}");
        }
        crate::windows::save_all(&worker);
        let result = install_from(&update, &path);
        let _ = std::fs::remove_file(&path);
        result
    })
    .await
    .map_err(|e| e.to_string())?;
    installed?;
    *state.pending.lock() = None;
    Ok(true)
}

/// A window has written its pending edits (answer to [`FLUSH_EVENT`]).
#[tauri::command]
pub fn update_flushed(window: WebviewWindow, state: State<'_, UpdateState>) {
    state.unflushed.lock().remove(window.label());
}

/// Restarts into the installed version through the normal exit path (windows are saved). A
/// restart cannot be held on `ExitRequested`, so the quit round runs first: edits typed since the
/// install's flush are written and the user-db lane drained (`quitsave::save_then`). While a quit
/// round already runs, that quit ends the app (the update is used at the next start). False: no
/// restart, a stream or recording runs and the user has to be asked first.
#[tauri::command]
pub async fn update_restart(app: AppHandle, end_live: bool) -> Result<bool, String> {
    if !end_live_session(&app, end_live).await? {
        return Ok(false);
    }
    let restart = app.clone();
    if crate::commands::quitsave::save_then(&app, move || restart.request_restart()) == crate::commands::quitsave::Begin::Through {
        app.request_restart();
    }
    Ok(true)
}

/// Opens the release download page in the system browser.
#[tauri::command]
pub fn update_open_page(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(RELEASES_PAGE, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn installs_in_place_only_where_the_updater_can_replace_the_program() {
        assert_eq!(install_mode("macos", false, false, false), Mode::Install);
        assert_eq!(install_mode("windows", false, false, false), Mode::Install);
        assert_eq!(install_mode("linux", false, true, false), Mode::Install);
        // .deb (no APPIMAGE variable) and debug builds: notice + download page.
        assert_eq!(install_mode("linux", false, false, false), Mode::Notice);
        assert_eq!(install_mode("macos", true, false, false), Mode::Notice);
        assert_eq!(install_mode("linux", true, true, false), Mode::Notice);
        assert_eq!(install_mode("freebsd", false, false, false), Mode::Notice);
    }

    /// The Store edition never asks GitHub, on any OS and in any profile; the website builds keep
    /// their updater (release builds check, debug builds do not).
    #[test]
    fn the_store_edition_never_checks_for_updates() {
        for (os, debug, appimage) in [("windows", false, false), ("windows", true, false), ("macos", false, false), ("linux", false, true)] {
            assert_eq!(install_mode(os, debug, appimage, true), Mode::Store, "{os} debug={debug}");
            assert!(!checks_releases(debug, Mode::Store));
        }
        assert!(checks_releases(false, Mode::Install));
        assert!(checks_releases(false, Mode::Notice), "a .deb still hears about new versions");
        assert!(!checks_releases(true, Mode::Install));
        assert_eq!(serde_json::to_value(Mode::Store).unwrap(), "store");
        assert_eq!(update_mode() == Mode::Store, cfg!(feature = "store"));
        assert_eq!(STORE_EDITION, cfg!(feature = "store"));
    }

    /// `update_check` returns before it builds the updater (the only network path) when the build
    /// does not check, and the Store edition does not even register the updater plugin.
    #[test]
    fn the_store_edition_has_no_updater_plugin() {
        let source = include_str!("updates.rs");
        let check = &source[source.find("pub async fn update_check").unwrap()..source.find("pub const PACKAGE_FILE").unwrap()];
        let guard = check.find("if !checks_releases(cfg!(debug_assertions), current_mode()) {\n        return Ok(None);").expect("guard first");
        assert!(guard < check.find(".updater_builder()").unwrap(), "the guard runs before any request");
        let lib = include_str!("../lib.rs");
        let plugin = lib.find(".plugin(tauri_plugin_updater::Builder::new().build())").expect("updater plugin");
        let before = &lib[..plugin];
        let cfg = before.rfind("#[cfg(not(feature = \"store\"))]").expect("updater plugin behind cfg(not(feature = \"store\"))");
        assert!(!lib[cfg..plugin].contains(';'), "the cfg attribute belongs to the statement that registers the updater");
        assert_eq!(lib.matches("tauri_plugin_updater::").count(), 1, "registered in one place only");
    }

    #[test]
    fn downloads_only_from_the_release_assets_of_the_repository() {
        assert!(allowed_download("https://github.com/mapodev/socinus-studio/releases/download/v0.3.0/Socinus-Studio-0.3.0-macOS-aarch64.app.tar.gz"));
        for url in [
            "http://github.com/mapodev/socinus-studio/releases/download/v0.3.0/x.tar.gz",
            "https://github.com/mapodev/other/releases/download/v0.3.0/x.tar.gz",
            "https://example.com/mapodev/socinus-studio/releases/download/v0.3.0/x.tar.gz",
            "https://github.com/mapodev/socinus-studio/releases/download/../../evil/x.tar.gz",
            "https://github.com.evil.com/mapodev/socinus-studio/releases/download/v1/x",
        ] {
            assert!(!allowed_download(url), "{url}");
        }
    }

    /// Serves one response whose body arrives in `chunks` pieces, `gap` apart.
    fn slow_server(chunks: usize, gap: Duration) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = s.read(&mut buf);
            let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Length: {chunks}\r\n\r\n");
            for _ in 0..chunks {
                std::thread::sleep(gap);
                let _ = s.write_all(b"x");
            }
        });
        format!("http://{addr}/latest.json")
    }

    /// A download may take longer than the read timeout as long as data keeps coming; only a
    /// stall aborts it (reqwest's `timeout` would end every ~1 GB download after a fixed time).
    #[tokio::test]
    async fn only_a_stalled_download_times_out() {
        // As the plugin does before its first request (the same, deprecated, provider).
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        // Timeout and stall scale together (a busy runner may pause the serving thread).
        let read = crate::budget::scaled(Duration::from_millis(300));
        let client = |b| with_timeouts(b, crate::budget::scaled(Duration::from_secs(2)), read).build().unwrap();
        let url = slow_server(8, Duration::from_millis(100));
        let body = client(reqwest::ClientBuilder::new()).get(url).send().await.unwrap().bytes().await.unwrap();
        assert_eq!(body.len(), 8, "800 ms in total, never the read timeout without data");
        let url = slow_server(1, read * 4);
        let err = client(reqwest::ClientBuilder::new()).get(url).send().await.unwrap().bytes().await.unwrap_err();
        assert!(err.is_timeout(), "{err}");
        assert!(READ_TIMEOUT >= Duration::from_secs(30) && CONNECT_TIMEOUT >= Duration::from_secs(10));
    }

    /// Serves one response: `declared` as Content-Length, then `body`, then closes.
    fn body_server(declared: usize, body: Vec<u8>) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = s.read(&mut buf);
            let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n");
            for piece in body.chunks(7919) {
                let _ = s.write_all(piece);
            }
        });
        format!("http://{addr}/package")
    }

    /// The package streams to a file (never one buffer in memory), progress counts up to the
    /// total, and a body cut short is an error, not a package.
    #[tokio::test]
    async fn package_streams_to_a_file_and_must_be_complete() {
        let dir = std::env::temp_dir().join(format!("sozzini-update-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(PACKAGE_FILE);
        let body: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let response = reqwest::get(body_server(body.len(), body.clone())).await.unwrap();
        let mut seen = Vec::new();
        let n = download_to(response, &path, |done, total| seen.push((done, total))).await.unwrap();
        assert_eq!(n, body.len() as u64);
        assert_eq!(std::fs::read(&path).unwrap(), body);
        assert!(seen.windows(2).all(|w| w[0].0 < w[1].0), "progress only grows");
        assert_eq!(seen.last(), Some(&(body.len() as u64, Some(body.len() as u64))));

        let response = reqwest::get(body_server(body.len() + 10, body.clone())).await.unwrap();
        assert!(download_to(response, &path, |_, _| {}).await.is_err(), "short body refused");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn install_runs_once_at_a_time() {
        let flag = AtomicBool::new(false);
        let first = InstallGuard::take(&flag).expect("first install");
        assert!(InstallGuard::take(&flag).is_none(), "second concurrent install refused");
        drop(first);
        assert!(InstallGuard::take(&flag).is_some(), "free again after the first ended (also on errors)");
    }

    #[test]
    fn install_waits_for_every_open_window_to_confirm_its_flush() {
        let unflushed = Arc::new(Mutex::new(HashSet::from(["main".to_string(), "win-2".to_string(), "win-3".to_string()])));
        let other = unflushed.clone();
        // Before the confirming thread starts: its last confirmation comes 200 ms after `start`
        // at the earliest.
        let start = Instant::now();
        let confirm = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            other.lock().remove("main");
            std::thread::sleep(Duration::from_millis(100));
            other.lock().remove("win-2");
        });
        // win-3 was closed meanwhile: not waited for.
        assert!(wait_flushed(&unflushed, |l| l != "win-3", crate::budget::scaled(Duration::from_secs(5))));
        assert!(start.elapsed() >= Duration::from_millis(200), "waited for both confirmations");
        confirm.join().unwrap();
        // A window that never answers: give up after the timeout.
        let stuck = Mutex::new(HashSet::from(["main".to_string()]));
        let start = Instant::now();
        assert!(!wait_flushed(&stuck, |_| true, Duration::from_millis(150)));
        assert!(start.elapsed() < crate::budget::scaled(Duration::from_secs(2)));
    }

    #[test]
    fn notice_info_is_camel_case_on_the_wire() {
        let v = serde_json::to_value(UpdateInfo {
            version: "0.3.0".into(),
            current_version: "0.2.0".into(),
            notes: Some("n".into()),
            date: None,
            mode: Mode::Notice,
        })
        .unwrap();
        assert_eq!(v["currentVersion"], "0.2.0");
        assert_eq!(v["mode"], "notice");
    }

    /// The updater is configured for GitHub releases with the maintainer's public key and only
    /// accepts packages whose signature names the announced version. Updater artifacts are opt-in
    /// (the release scripts sign after the build), so builds without the key still work.
    #[test]
    fn config_points_at_github_with_a_public_key() {
        let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let updater = &conf["plugins"]["updater"];
        assert_eq!(updater["endpoints"], serde_json::json!(["https://github.com/mapodev/socinus-studio/releases/latest/download/latest.json"]));
        let key = updater["pubkey"].as_str().unwrap();
        let decoded = String::from_utf8(base64_decode(key)).unwrap();
        assert!(decoded.starts_with("untrusted comment: minisign public key: "), "{decoded}");
        assert!(!decoded.contains("secret"), "never the private key");
        assert_eq!(updater["requireSignedVersion"], true);
        assert_ne!(conf["bundle"]["createUpdaterArtifacts"], true);
        // The web view gets no updater permission: only the commands above reach the network.
        let caps = include_str!("../../capabilities/default.json");
        assert!(!caps.contains("updater"));
    }

    /// On Windows the installer ends the process without `RunEvent::Exit`: the updater that
    /// installs runs the same end-of-session steps right before, and the normal exit path uses
    /// the very same function (so the two cannot drift apart).
    #[test]
    fn the_windows_installer_exit_finishes_the_session() {
        let source = include_str!("updates.rs");
        let check = &source[source.find("pub async fn update_check").unwrap()..source.find("pub const PACKAGE_FILE").unwrap()];
        assert!(check.contains(".on_before_exit(move || crate::finish_session(&exiting))"), "update_check builds the updater without the exit hook");
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("tauri::RunEvent::Exit => finish_session(app),"));
        let finish = &lib[lib.find("pub(crate) fn finish_session").unwrap()..];
        let finish = &finish[..finish.find("\n}\n").unwrap()];
        for step in ["s.flush()", "windows::save_all(app)", "applog::crash::clean_exit()"] {
            assert!(finish.contains(step), "finish_session misses {step}");
        }
    }

    fn base64_decode(s: &str) -> Vec<u8> {
        const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = Vec::new();
        let (mut buf, mut bits) = (0u32, 0);
        for c in s.bytes().filter(|&c| c != b'=') {
            buf = (buf << 6) | T.iter().position(|&t| t == c).unwrap() as u32;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((buf >> bits) as u8);
            }
        }
        out
    }
}
