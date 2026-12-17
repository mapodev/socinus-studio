//! Bridge between the MCP server process (`sozzini-studio --mcp`) and the running app.
//!
//! The two are separate processes. They share the app data directory, so the bridge is a small
//! folder there, `mcp-bridge/`:
//!
//! - `app.lock`: the app holds an exclusive lock on this file while it runs ([`start`]). The
//!   server tries a shared lock ([`app_running`]); if that would block, the app is running. Nothing
//!   is written for this, and a crashed app releases the lock with its process.
//! - `<time>-<pid>-<n>.json`: one request per file, written by the server through a temporary file
//!   and a rename ([`send`]), so the app never reads half a request. The app polls the folder
//!   ([`POLL`]), deletes each request it reads and drops requests older than [`MAX_AGE`].
//!
//! Requests ([`Request`]):
//! - `changed {areas}`: the server changed user data. The app emits `user-data-changed {area}`
//!   per area and `undo-changed`, exactly as its own commands do, so panels, menus and the history
//!   panel refresh without a restart.
//! - `open {url}`: a `socinusstudio://` link. The app hands it to the deep-link inbox
//!   (`deeplink::deliver`), the same path as a link opened in the OS: the throttle, the frontend
//!   parser and its confirmation for protected text apply unchanged. Study-pack paths are refused.
//!
//! When the app is not running, the server sends nothing: there is no view to refresh, and a link
//! must not open by surprise at the next start (the app also clears the folder when it starts).

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Folder below the app data directory.
pub const DIR: &str = "mcp-bridge";
const LOCK: &str = "app.lock";
/// How often the app looks for requests while AI clients are at work.
pub const POLL: Duration = Duration::from_millis(400);
/// How often it looks once no request came for [`IDLE_AFTER`].
pub const POLL_IDLE: Duration = Duration::from_secs(2);
/// Quiet time after the last request before polling slows to [`POLL_IDLE`].
pub const IDLE_AFTER: Duration = Duration::from_secs(30);
/// How often the app checks the AI-access switch while it is off (no request can come then: the
/// server refuses every tool, `tools::call`).
pub const POLL_OFF: Duration = Duration::from_secs(5);
/// Requests older than this are dropped unread.
pub const MAX_AGE: Duration = Duration::from_secs(60);
/// Largest request file read.
const MAX_REQUEST_BYTES: u64 = 8 * 1024;
/// Areas per `changed` request.
const MAX_AREAS: usize = 16;
/// Requests handled per poll.
const MAX_PER_POLL: usize = 64;

/// One request from the server to the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    /// User data changed in these areas (`highlights`, `notes`, `documents`, …).
    Changed { areas: Vec<String> },
    /// Open a `socinusstudio://` link in the app.
    Open { url: String },
}

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join(DIR)
}

/// An area name as the app's own events use it: `a-z` and `-`, at most 24 bytes.
fn valid_area(a: &str) -> bool {
    !a.is_empty() && a.len() <= 24 && a.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

// ---------------------------------------------------------------------------------------------
// Server side

/// Whether the app runs on this data directory (it holds the lock on `app.lock`).
pub fn app_running(data_dir: &Path) -> bool {
    let Ok(f) = File::open(dir(data_dir).join(LOCK)) else { return false };
    match f.try_lock_shared() {
        Ok(()) => {
            let _ = f.unlock();
            false
        }
        Err(fs::TryLockError::WouldBlock) => true,
        Err(fs::TryLockError::Error(_)) => false,
    }
}

static SEQ: AtomicU64 = AtomicU64::new(0);

/// Hands `req` to the running app; `Ok(false)` if the app is not running (nothing is written).
pub fn send(data_dir: &Path, req: &Request) -> std::io::Result<bool> {
    if !app_running(data_dir) {
        return Ok(false);
    }
    let d = dir(data_dir);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|t| t.as_nanos()).unwrap_or(0);
    let stem = format!("{nanos:024}-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
    let tmp = d.join(format!("{stem}.tmp"));
    fs::write(&tmp, serde_json::to_vec(req).map_err(std::io::Error::other)?)?;
    fs::rename(&tmp, d.join(format!("{stem}.json")))?;
    Ok(true)
}

/// Tells the running app that user data changed; returns whether it was told.
pub fn notify_changed(data_dir: &Path, areas: &[&str]) -> bool {
    let areas: Vec<String> = areas.iter().filter(|a| valid_area(a)).take(MAX_AREAS).map(|a| a.to_string()).collect();
    if areas.is_empty() {
        return false;
    }
    match send(data_dir, &Request::Changed { areas }) {
        Ok(sent) => sent,
        Err(e) => {
            log::warn!("mcp bridge: change not announced: {e}");
            false
        }
    }
}

// ---------------------------------------------------------------------------------------------
// App side

/// Requests waiting in the folder, oldest first; each file is removed once read. Stale, oversized
/// or unreadable files are removed unread.
pub fn take_requests(data_dir: &Path) -> Vec<Request> {
    let d = dir(data_dir);
    let Ok(entries) = fs::read_dir(&d) else { return Vec::new() };
    let mut files: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json")).collect();
    files.sort();
    let now = SystemTime::now();
    let mut out = Vec::new();
    for path in files.into_iter().take(MAX_PER_POLL) {
        let meta = fs::metadata(&path).ok();
        let fresh = meta.as_ref().and_then(|m| m.modified().ok()).and_then(|t| now.duration_since(t).ok()).is_none_or(|age| age <= MAX_AGE);
        let small = meta.as_ref().is_some_and(|m| m.len() <= MAX_REQUEST_BYTES);
        let req = if fresh && small { fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Request>(&b).ok()) } else { None };
        let _ = fs::remove_file(&path);
        if let Some(r) = req {
            out.push(r);
        }
    }
    out
}

/// Removes every request and temporary file (start of the app: nothing old may act now).
fn clear(d: &Path) {
    let Ok(entries) = fs::read_dir(d) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if matches!(p.extension().and_then(|e| e.to_str()), Some("json" | "tmp")) {
            let _ = fs::remove_file(p);
        }
    }
}

/// Areas to announce and links to open, from a batch of requests (areas once each, in order).
pub fn plan(requests: Vec<Request>) -> (Vec<String>, Vec<String>) {
    let mut areas: Vec<String> = Vec::new();
    let mut links = Vec::new();
    for r in requests {
        match r {
            Request::Changed { areas: list } => {
                for a in list.into_iter().take(MAX_AREAS).filter(|a| valid_area(a)) {
                    if !areas.contains(&a) {
                        areas.push(a);
                    }
                }
            }
            Request::Open { url } => {
                if let Some(crate::deeplink::Incoming::Link { url }) = crate::deeplink::classify(&url) {
                    links.push(url);
                }
            }
        }
    }
    (areas, links)
}

/// The pause before the next look: fast while requests come, slower when idle, and only a check
/// of the switch while AI access is off. A laptop running the app idle is not woken 2.5 times a
/// second for a folder that stays empty.
pub fn poll_delay(enabled: bool, since_request: Duration) -> Duration {
    match (enabled, since_request < IDLE_AFTER) {
        (false, _) => POLL_OFF,
        (true, true) => POLL,
        (true, false) => POLL_IDLE,
    }
}

/// Starts the bridge in the app (called once from `deeplink::install` during setup): takes the
/// lock, clears old requests and polls for new ones on a background thread.
pub fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::{Emitter, Manager};
    let Ok(data_dir) = app.path().app_data_dir() else { return };
    let d = dir(&data_dir);
    if let Err(e) = fs::create_dir_all(&d) {
        log::warn!("mcp bridge unavailable: {e}");
        return;
    }
    let lock = match File::options().create(true).truncate(false).write(true).open(d.join(LOCK)) {
        Ok(f) => f,
        Err(e) => {
            log::warn!("mcp bridge unavailable: {e}");
            return;
        }
    };
    if let Err(e) = lock.try_lock() {
        log::warn!("mcp bridge: lock held elsewhere ({e:?}); AI changes will not refresh this instance");
        return;
    }
    clear(&d);
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("mcp-bridge".into()).spawn(move || {
        // The lock lives as long as this thread, i.e. as long as the app.
        let _lock = lock;
        // A request in the first seconds after the start is answered at full speed.
        let mut last_request = std::time::Instant::now();
        loop {
            let enabled = super::settings::load(&data_dir).enabled;
            std::thread::sleep(poll_delay(enabled, last_request.elapsed()));
            if !enabled {
                continue;
            }
            let (areas, links) = plan(take_requests(&data_dir));
            if !areas.is_empty() || !links.is_empty() {
                last_request = std::time::Instant::now();
            }
            if !areas.is_empty() {
                for area in &areas {
                    if let Err(e) = app.emit(crate::commands::user::CHANGED_EVENT, serde_json::json!({ "area": area })) {
                        log::warn!("user-data-changed not sent: {e}");
                    }
                }
                let _ = app.emit(crate::commands::undo::UNDO_CHANGED_EVENT, ());
            }
            if !links.is_empty() {
                let items = links.into_iter().map(|url| crate::deeplink::Incoming::Link { url }).collect();
                crate::deeplink::deliver(&app, items);
            }
        }
    });
    if let Err(e) = spawned {
        log::warn!("mcp bridge not started: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-bridge-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// What `start` does without Tauri: the folder and the held lock.
    fn fake_app(data: &Path) -> File {
        fs::create_dir_all(dir(data)).unwrap();
        let f = File::options().create(true).truncate(false).write(true).open(dir(data).join(LOCK)).unwrap();
        f.try_lock().unwrap();
        f
    }

    /// With AI access off the folder is not read at all, only the switch every few seconds; when
    /// on, polling is fast after a request and slows down when nothing comes.
    #[test]
    fn polling_follows_the_switch_and_slows_down_when_idle() {
        assert_eq!(poll_delay(false, Duration::ZERO), POLL_OFF);
        assert_eq!(poll_delay(true, Duration::from_secs(1)), POLL);
        assert_eq!(poll_delay(true, IDLE_AFTER), POLL_IDLE);
        assert!(POLL_OFF >= Duration::from_secs(5) && POLL_IDLE > POLL);
        let src = include_str!("bridge.rs");
        let body = &src[src.find("let _lock = lock;").unwrap()..src.find("if let Err(e) = spawned").unwrap()];
        assert!(body.find("if !enabled").unwrap() < body.find("take_requests").unwrap(), "the folder is read while access is off");
        assert!(!body.contains("sleep(POLL)"), "a fixed poll interval is back");
    }

    #[test]
    fn nothing_is_sent_while_the_app_is_closed() {
        let data = tmpdir("closed");
        assert!(!app_running(&data));
        assert!(!notify_changed(&data, &["highlights"]));
        assert!(take_requests(&data).is_empty());
    }

    #[test]
    fn requests_reach_a_running_app_once_and_in_order() {
        let data = tmpdir("running");
        let lock = fake_app(&data);
        assert!(app_running(&data));
        assert!(notify_changed(&data, &["highlights", "Bad Area!"]));
        assert!(send(&data, &Request::Open { url: "socinusstudio://ref/John.3.16".into() }).unwrap());
        assert!(send(&data, &Request::Open { url: "/Users/a/Kurs.sstudy".into() }).unwrap());
        assert!(notify_changed(&data, &["notes", "highlights"]));
        let (areas, links) = plan(take_requests(&data));
        assert_eq!(areas, vec!["highlights".to_string(), "notes".to_string()]);
        assert_eq!(links, vec!["socinusstudio://ref/John.3.16".to_string()], "only links of our scheme, never files");
        assert!(take_requests(&data).is_empty(), "each request is read once");
        drop(lock);
        assert!(!app_running(&data), "a closed app releases the lock");
    }

    #[test]
    fn stale_and_oversized_requests_are_dropped() {
        let data = tmpdir("stale");
        let _lock = fake_app(&data);
        fs::write(dir(&data).join("0-big.json"), vec![b' '; (MAX_REQUEST_BYTES + 1) as usize]).unwrap();
        fs::write(dir(&data).join("1-junk.json"), b"{not json").unwrap();
        assert!(take_requests(&data).is_empty());
        assert_eq!(fs::read_dir(dir(&data)).unwrap().count(), 1, "only the lock file is left");
    }
}
