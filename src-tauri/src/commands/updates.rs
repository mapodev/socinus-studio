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

#[derive(Default)]
pub struct UpdateState {
    /// The update found by the last check, kept for `update_install`.
    pending: Mutex<Option<Update>>,
    /// Set while `update_install` runs: a second call is refused.
    installing: AtomicBool,
    /// Workspace windows that have not confirmed their flush yet (`update_flushed`).
    unflushed: Mutex<HashSet<String>>,
}

/// Clears `UpdateState::installing` however `update_install` ends.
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

/// The update mode of a build: AppImage is the only Linux format the updater replaces in place
/// (`APPIMAGE` is set by the AppImage runtime); a debug build is never replaced.
pub fn install_mode(os: &str, debug: bool, appimage: bool) -> Mode {
    match (debug, os) {
        (true, _) => Mode::Notice,
        (false, "macos" | "windows") => Mode::Install,
        (false, "linux") if appimage => Mode::Install,
        _ => Mode::Notice,
    }
}

fn current_mode() -> Mode {
    install_mode(std::env::consts::OS, cfg!(debug_assertions), std::env::var_os("APPIMAGE").is_some())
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
    // The updater is off in debug builds: never a network request, never a pending package.
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let mode = current_mode();
    let current = app.package_info().version.clone();
    let seen: Arc<Mutex<Option<RemoteRelease>>> = Arc::default();
    let seen_in = seen.clone();
    let updater = app
        .updater_builder()
        .configure_client(configure_client)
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

/// Downloads and verifies the pending update, lets every workspace window write its pending edits
/// and waits for their confirmation (at most [`FLUSH_TIMEOUT`]), saves the windows and installs. On
/// Windows the installer ends the process itself; elsewhere the frontend calls `update_restart` next.
#[tauri::command]
pub async fn update_install(app: AppHandle, state: State<'_, UpdateState>) -> Result<(), String> {
    let _guard = InstallGuard::take(&state.installing).ok_or("the update is already being installed")?;
    let update = state.pending.lock().clone().ok_or("no update to install")?;
    let mut downloaded: u64 = 0;
    let mut reported: u64 = 0;
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                // About every 1 % (at least 256 KiB) — not one event per network chunk.
                let step = total.map_or(1 << 20, |t| (t / 100).max(1 << 18));
                if downloaded - reported >= step || Some(downloaded) == total {
                    reported = downloaded;
                    let _ = app.emit(PROGRESS_EVENT, Progress { downloaded, total });
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    *state.unflushed.lock() = crate::windows::workspace_windows(&app).iter().map(|w| w.label().to_string()).collect();
    let _ = app.emit(FLUSH_EVENT, ());
    // The windows flush asynchronously (IPC + one SQLite commit each, `src/app/autosave.ts`) and
    // confirm with `update_flushed`; a window that does not answer in time is not waited for.
    let waiter = app.clone();
    let all = tauri::async_runtime::spawn_blocking(move || {
        let state = waiter.state::<UpdateState>();
        wait_flushed(&state.unflushed, |label| waiter.get_webview_window(label).is_some(), FLUSH_TIMEOUT)
    })
    .await
    .unwrap_or(false);
    if !all {
        log::warn!("update: not every window confirmed its flush within {FLUSH_TIMEOUT:?}");
    }
    crate::windows::save_all(&app);
    update.install(bytes).map_err(|e| e.to_string())?;
    *state.pending.lock() = None;
    Ok(())
}

/// A window has written its pending edits (answer to [`FLUSH_EVENT`]).
#[tauri::command]
pub fn update_flushed(window: WebviewWindow, state: State<'_, UpdateState>) {
    state.unflushed.lock().remove(window.label());
}

/// Restarts into the installed version through the normal exit path (windows are saved).
#[tauri::command]
pub fn update_restart(app: AppHandle) {
    app.request_restart();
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
        assert_eq!(install_mode("macos", false, false), Mode::Install);
        assert_eq!(install_mode("windows", false, false), Mode::Install);
        assert_eq!(install_mode("linux", false, true), Mode::Install);
        // .deb (no APPIMAGE variable) and debug builds: notice + download page.
        assert_eq!(install_mode("linux", false, false), Mode::Notice);
        assert_eq!(install_mode("macos", true, false), Mode::Notice);
        assert_eq!(install_mode("linux", true, true), Mode::Notice);
        assert_eq!(install_mode("freebsd", false, false), Mode::Notice);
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
        let client = |b| with_timeouts(b, Duration::from_secs(2), Duration::from_millis(300)).build().unwrap();
        let url = slow_server(8, Duration::from_millis(100));
        let body = client(reqwest::ClientBuilder::new()).get(url).send().await.unwrap().bytes().await.unwrap();
        assert_eq!(body.len(), 8, "800 ms in total, never 300 ms without data");
        let url = slow_server(1, Duration::from_millis(1200));
        let err = client(reqwest::ClientBuilder::new()).get(url).send().await.unwrap().bytes().await.unwrap_err();
        assert!(err.is_timeout(), "{err}");
        assert!(READ_TIMEOUT >= Duration::from_secs(30) && CONNECT_TIMEOUT >= Duration::from_secs(10));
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
        let confirm = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            other.lock().remove("main");
            std::thread::sleep(Duration::from_millis(100));
            other.lock().remove("win-2");
        });
        // win-3 was closed meanwhile: not waited for.
        let start = Instant::now();
        assert!(wait_flushed(&unflushed, |l| l != "win-3", Duration::from_secs(5)));
        assert!(start.elapsed() >= Duration::from_millis(200), "waited for both confirmations");
        confirm.join().unwrap();
        // A window that never answers: give up after the timeout.
        let stuck = Mutex::new(HashSet::from(["main".to_string()]));
        let start = Instant::now();
        assert!(!wait_flushed(&stuck, |_| true, Duration::from_millis(150)));
        assert!(start.elapsed() < Duration::from_secs(2));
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
