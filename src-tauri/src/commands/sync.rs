//! Sync through a `.sscloud` file in a folder the user's cloud client syncs (0.4.0, plan §3.2).
//! The runtime lives in `sync::runtime`; these commands only check their bounded inputs. Commands
//! that wait for a running cycle are async, so they never block the main thread.
//!
//! Paths: a folder or file must come from the user's own pick in the native dialog (shown by Rust,
//! never automated) or be one of the cloud folders found on this computer (`sync_targets`), or a
//! `.sscloud` file in one.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, OnceLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::sync::db;
use crate::sync::runtime::{self, DeviceView, Inspect, PlaceOffer, Status, SyncState};
use crate::user::{Result, UserError, UserStore};

fn approved() -> &'static Mutex<HashSet<PathBuf>> {
    static A: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    A.get_or_init(Default::default)
}

fn invalid(msg: &str) -> UserError {
    UserError::Invalid(msg.into())
}

fn bounded(s: &str, max: usize) -> Result<&str> {
    if s.len() > max {
        return Err(invalid("sync.err.tooLong"));
    }
    Ok(s)
}

/// What a command expects at a path: the folder to create the sync file in, or a sync file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Folder,
    File,
}

/// A folder or file the user picked, or a place in a cloud folder of this computer. Compared after
/// resolving symbolic links; `..` is refused outright. Returns the resolved path that was checked,
/// so a link swapped after the check cannot redirect the command.
///
/// Without a pick, a cloud folder admits only what the UI offers from `sync_targets`: a folder
/// must be one of the cloud folders itself (never a subfolder, where a new sync file could be
/// planted), a file must be a `.sscloud` file in one (audit 2026-12 F4: no parse-error oracle on
/// other files). The extension is checked on the resolved path, so a link named `.sscloud` that
/// points elsewhere does not count.
///
/// Network paths are never resolved (ADR 0009: on Windows, merely resolving `\\server\share`
/// sends the user's credentials to that server): one counts only when the user picked exactly that
/// path in the dialog, and picked network paths are left out when a local path is compared.
fn allowed(path: &str, kind: Kind) -> Result<String> {
    allowed_in(path, kind, || crate::commands::fullbackup::cloud_folders().into_iter().map(|(_, p)| p).collect())
}

/// [`allowed`] with the cloud folders given (tests); they are asked for only when no pick matches.
fn allowed_in(path: &str, kind: Kind, clouds: impl FnOnce() -> Vec<PathBuf>) -> Result<String> {
    let p = Path::new(bounded(path, 4096)?);
    if !p.is_absolute() || p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err(invalid("sync.err.path"));
    }
    let local = crate::commands::approved::local;
    if !local(p) {
        return if approved().lock().iter().any(|a| a.as_path() == p) { Ok(path.to_string()) } else { Err(invalid("sync.err.path")) };
    }
    let real = |q: &Path| -> Option<std::path::PathBuf> {
        q.canonicalize().ok().or_else(|| Some(q.parent()?.canonicalize().ok()?.join(q.file_name()?)))
    };
    let Some(rp) = real(p) else { return Err(invalid("sync.err.path")) };
    let picked = approved().lock().iter().any(|a| a.as_path() == p || (local(a) && real(a).is_some_and(|a| a == rp)));
    let ok = picked
        || clouds().into_iter().filter(|c| local(c)).any(|path| {
            let root = real(&path).unwrap_or(path);
            match kind {
                Kind::Folder => rp == root,
                Kind::File => rp != root && rp.starts_with(&root) && is_sync_file(&rp),
            }
        });
    if !ok {
        return Err(invalid("sync.err.path"));
    }
    rp.into_os_string().into_string().map_err(|_| invalid("sync.err.path"))
}

/// A path ending in `.sscloud` (any case: providers and file systems keep the user's spelling).
fn is_sync_file(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("sscloud"))
}

#[tauri::command]
pub fn sync_status(state: State<'_, SyncState>) -> Status {
    state.status()
}

/// Cloud folders found on this computer (Dropbox, OneDrive, iCloud Drive, Google Drive, …).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTarget {
    pub name: String,
    pub path: String,
    /// A `.sscloud` file already in that folder (join instead of create).
    pub existing: Option<String>,
}

/// How long [`sync_targets`] waits for the cloud folders to answer.
const TARGETS_TIMEOUT: Duration = Duration::from_secs(3);
/// Probe threads of [`sync_targets`] still waiting on a folder (a hanging mount keeps one each).
static TARGET_PROBES: AtomicUsize = AtomicUsize::new(0);
/// At most this many probe threads at once; beyond it a folder is skipped, not waited for.
const MAX_TARGET_PROBES: usize = 40;

#[tauri::command]
pub async fn sync_targets() -> Vec<SyncTarget> {
    tauri::async_runtime::spawn_blocking(|| cloud_targets(TARGETS_TIMEOUT)).await.unwrap_or_default()
}

/// The cloud folders, each probed in its own thread; waits at most `limit` overall. A folder that
/// does not answer in time (an online-only folder still downloading, a hanging File Provider) is
/// left out; the others are returned in their usual order.
fn cloud_targets(limit: Duration) -> Vec<SyncTarget> {
    let deadline = Instant::now() + limit;
    let (tx, rx) = mpsc::channel::<(usize, SyncTarget)>();
    let spawned = std::thread::Builder::new().name("sync-targets".into()).spawn(move || {
        for (i, (name, path)) in crate::commands::fullbackup::cloud_folders().into_iter().take(20).enumerate() {
            if TARGET_PROBES.fetch_add(1, Ordering::AcqRel) >= MAX_TARGET_PROBES {
                TARGET_PROBES.fetch_sub(1, Ordering::AcqRel);
                continue;
            }
            let tx = tx.clone();
            let probe = std::thread::Builder::new().name("sync-targets".into()).spawn(move || {
                let f = path.join(runtime::FILE_NAME);
                let existing = f.is_file().then(|| f.to_string_lossy().into_owned());
                TARGET_PROBES.fetch_sub(1, Ordering::AcqRel);
                let _ = tx.send((i, SyncTarget { name, path: path.to_string_lossy().into_owned(), existing }));
            });
            if probe.is_err() {
                TARGET_PROBES.fetch_sub(1, Ordering::AcqRel);
            }
        }
    });
    if spawned.is_err() {
        return Vec::new();
    }
    let mut found = Vec::new();
    // Ends at the deadline, or earlier once every probe has answered (all senders dropped).
    while let Ok(t) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        found.push(t);
    }
    found.sort_by_key(|(i, _)| *i);
    found.into_iter().map(|(_, t)| t).collect()
}

/// The folder dialog, opened by the user's click; `None` if cancelled.
#[tauri::command]
pub async fn sync_pick_folder(app: AppHandle) -> Result<Option<String>> {
    // the dialog waits for the user: on the blocking pool, never on a shared async worker
    crate::commands::user::blocking(move || pick_folder(&app)).await
}

fn pick_folder(app: &AppHandle) -> Result<Option<String>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let p = folder.into_path().map_err(|_| invalid("sync.err.path"))?;
    approved().lock().insert(p.clone());
    let existing = p.join(runtime::FILE_NAME);
    if existing.is_file() {
        approved().lock().insert(existing);
    }
    Ok(Some(p.to_string_lossy().into_owned()))
}

/// The file dialog for an existing `.sscloud` file; `None` if cancelled.
#[tauri::command]
pub async fn sync_pick_file(app: AppHandle) -> Result<Option<String>> {
    crate::commands::user::blocking(move || pick_file(&app)).await
}

fn pick_file(app: &AppHandle) -> Result<Option<String>> {
    // App Sandbox (Mac App Store edition): a pick makes only the picked item reachable, and the
    // sync file needs its folder (temporary file and siblings beside it, §9.2): the user picks the
    // folder that holds the file (the UI says so, `sandbox_status`).
    if crate::sandbox::active() {
        return pick_file_in_folder(app);
    }
    let Some(file) = app.dialog().file().add_filter("Socinus Sync", &["sscloud"]).blocking_pick_file() else { return Ok(None) };
    let p = file.into_path().map_err(|_| invalid("sync.err.path"))?;
    approved().lock().insert(p.clone());
    Ok(Some(p.to_string_lossy().into_owned()))
}

fn pick_file_in_folder(app: &AppHandle) -> Result<Option<String>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let dir = folder.into_path().map_err(|_| invalid("sync.err.path"))?;
    let file = sync_file_in(&dir).ok_or_else(|| invalid("sync.err.noFileInFolder"))?;
    approved().lock().insert(dir);
    approved().lock().insert(file.clone());
    Ok(Some(file.to_string_lossy().into_owned()))
}

/// The sync file of a folder: `Socinus Sync.sscloud`, else the first `.sscloud` file by name
/// (a provider may have renamed it); `None` if there is none.
fn sync_file_in(dir: &Path) -> Option<PathBuf> {
    let main = dir.join(runtime::FILE_NAME);
    if main.is_file() {
        return Some(main);
    }
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| is_sync_file(p) && p.is_file() && !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.')))
        .collect();
    found.sort();
    found.into_iter().next()
}

/// App Sandbox: keeps the folder of the linked sync file reachable after a restart (`sandbox`).
fn remember_folder(app: &AppHandle, file_or_folder: &Path, is_file: bool) {
    let folder = if is_file { file_or_folder.parent() } else { Some(file_or_folder) };
    if let (Some(folder), Ok(data)) = (folder, app.path().app_data_dir()) {
        crate::sandbox::remember(&data, crate::sandbox::SYNC, folder, false);
    }
}

/// What a file holds (devices, what joining would add or keep); reads, changes nothing.
#[tauri::command]
pub async fn sync_inspect(app: AppHandle, file: String, passphrase: Option<String>) -> Result<Inspect> {
    crate::commands::user::blocking(move || {
        let file = allowed(&file, Kind::File)?;
        runtime::inspect(&app, &file, passphrase.as_deref().map(|p| bounded(p, 1024)).transpose()?)
    })
    .await
}

/// Creates `Socinus Sync.sscloud` in `folder` and links this installation. Encrypted unless the
/// user chose plaintext explicitly (`plaintext: true`, audit F7).
#[tauri::command]
pub async fn sync_create(app: AppHandle, folder: String, device_name: String, passphrase: Option<String>, plaintext: Option<bool>) -> Result<Status> {
    crate::commands::user::blocking(move || {
        let passphrase = new_set_passphrase(passphrase.as_deref(), plaintext.unwrap_or(false))?;
        let folder = allowed(&folder, Kind::Folder)?;
        let status = runtime::link(&app, Some(&folder), None, bounded(&device_name, 400)?, passphrase, false)?;
        remember_folder(&app, Path::new(&folder), false);
        Ok(status)
    })
    .await
}

/// The passphrase of a new sync set: one is required unless the user chose plaintext explicitly,
/// so a caller that forgets it never makes an unencrypted file (audit F7).
fn new_set_passphrase(passphrase: Option<&str>, plaintext: bool) -> Result<Option<&str>> {
    match passphrase {
        Some(p) => Ok(Some(bounded(p, 1024)?)),
        None if plaintext => Ok(None),
        None => Err(invalid("sync.err.plainNotChosen")),
    }
}

/// Joins an existing file (merge: nothing here is lost, §8.2).
#[tauri::command]
pub async fn sync_join(app: AppHandle, file: String, device_name: String, passphrase: Option<String>) -> Result<Status> {
    crate::commands::user::blocking(move || {
        let file = allowed(&file, Kind::File)?;
        let status = runtime::link(&app, None, Some(&file), bounded(&device_name, 400)?, passphrase.as_deref().map(|p| bounded(p, 1024)).transpose()?, false)?;
        remember_folder(&app, Path::new(&file), true);
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn sync_unlink(app: AppHandle) -> Result<Status> {
    crate::commands::user::blocking(move || {
        let status = runtime::unlink(&app)?;
        if let Ok(data) = app.path().app_data_dir() {
            crate::sandbox::forget(&data, crate::sandbox::SYNC);
        }
        Ok(status)
    })
    .await
}

#[tauri::command]
pub fn sync_now(state: State<'_, SyncState>) {
    state.sync_now();
}

/// Pauses (`true`) or resumes sync (kept across restarts); resuming runs a cycle at once.
#[tauri::command]
pub async fn sync_pause(app: AppHandle, paused: bool) -> Result<Status> {
    crate::commands::user::blocking(move || runtime::set_user_paused(&app, paused)).await
}

#[tauri::command]
pub async fn sync_rename_device(app: AppHandle, name: String) -> Result<()> {
    crate::commands::user::blocking(move || runtime::rename_device(&app, bounded(&name, 400)?)).await
}

/// "Connect a phone": the join link of the linked file and its QR code (no passphrase, no path).
#[tauri::command]
pub async fn sync_phone_link(app: AppHandle) -> Result<crate::sync::phone::PhoneLink> {
    crate::commands::user::blocking(move || runtime::phone_link(&app)).await
}

#[tauri::command]
pub async fn sync_devices(app: AppHandle) -> Vec<DeviceView> {
    tauri::async_runtime::spawn_blocking(move || runtime::devices(&app)).await.unwrap_or_default()
}

/// §7.6: the place this device reads now (sent by the reader, not at start-up).
#[tauri::command]
pub async fn sync_set_place(app: AppHandle, anchor: crate::user::Anchor) -> Result<()> {
    crate::commands::user::blocking(move || runtime::set_place(&app, &anchor)).await
}

/// §7.6: where another device offers to continue reading (`null`: nothing to offer).
#[tauri::command]
pub async fn sync_place_offer(app: AppHandle) -> Option<PlaceOffer> {
    tauri::async_runtime::spawn_blocking(move || runtime::place_offer(&app)).await.unwrap_or_default()
}

/// §7.4: the synced preferences Studio applies (`null` when not linked).
#[tauri::command]
pub async fn sync_prefs(app: AppHandle) -> Option<serde_json::Map<String, serde_json::Value>> {
    tauri::async_runtime::spawn_blocking(move || runtime::prefs(&app)).await.unwrap_or_default()
}

/// §7.4: local preference values to record (at most 64 keys, 64 KiB); returns the changed count.
#[tauri::command]
pub async fn sync_put_prefs(app: AppHandle, values: serde_json::Map<String, serde_json::Value>, only_missing: bool) -> Result<usize> {
    if values.len() > 64 || serde_json::to_string(&values).map_or(true, |t| t.len() > 65_536) {
        return Err(invalid("sync.err.tooLong"));
    }
    crate::commands::user::blocking(move || runtime::put_prefs(&app, &values, only_missing)).await
}

#[tauri::command]
pub async fn sync_forget_device(app: AppHandle, device_id: String) -> Result<()> {
    crate::commands::user::blocking(move || runtime::forget_device(&app, bounded(&device_id, 64)?)).await
}

/// §5.8: keep (`true`) or remove the entries a returning device still had.
#[tauri::command]
pub async fn sync_resolve_held(app: AppHandle, keep: bool) -> Result<()> {
    crate::commands::user::blocking(move || runtime::resolve_held(&app, keep)).await
}

/// Many deletes arrived at once: apply them here too (`true`) or keep the entries everywhere.
#[tauri::command]
pub async fn sync_resolve_deletes(app: AppHandle, apply: bool) -> Result<()> {
    crate::commands::user::blocking(move || runtime::resolve_deletes(&app, apply)).await
}

/// A conflict copy (§5.5) as listed in Settings › Sync.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictView {
    pub entity: String,
    pub id: String,
    /// The note's or document's own title or first words (≤ 80 characters).
    pub title: String,
    pub created_at: i64,
}

fn title_of(c: &rusqlite::Connection, entity: &str, lkey: &str) -> String {
    let sql = match entity {
        "note" => "SELECT body FROM note WHERE id = ?1",
        "document" => "SELECT CASE WHEN title <> '' THEN title ELSE plain_text END FROM note_document WHERE id = ?1",
        "bookProject" => "SELECT title FROM book_project WHERE id = ?1",
        "savedSearch" => "SELECT name FROM saved_search WHERE id = ?1",
        "prayerItem" => "SELECT title FROM prayer_item WHERE id = ?1",
        _ => return String::new(),
    };
    let t: String = c.query_row(sql, [lkey], |r| r.get(0)).unwrap_or_default();
    t.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect()
}

/// The marked conflict copies. `titles: false` leaves the titles empty: a list that only marks its
/// own entries (the notes panel, reloaded while the user types) skips a read of every copy's text.
#[tauri::command]
pub fn sync_conflicts(store: State<'_, UserStore>, limit: Option<usize>, titles: Option<bool>) -> Result<Vec<ConflictView>> {
    let limit = limit.unwrap_or(50).min(200);
    let titles = titles.unwrap_or(true);
    store.with(|c| {
        Ok(db::conflicts(c, limit)?
            .into_iter()
            .map(|(entity, lkey, _, created_at)| ConflictView { title: if titles { title_of(c, &entity, &lkey) } else { String::new() }, entity, id: lkey, created_at })
            .collect())
    })
}

/// Keeps a conflict copy as a normal item (the marker goes, on every device).
#[tauri::command]
pub fn sync_conflict_dismiss(app: AppHandle, store: State<'_, UserStore>, entity: String, id: String) -> Result<bool> {
    let done = store.with(|c| Ok(db::dismiss_conflict(c, bounded(&entity, 40)?, bounded(&id, 64)?)?))?;
    runtime::changed(&app);
    Ok(done)
}

/// §9.6: keeps the unreadable file beside and writes this device's state as the new file.
#[tauri::command]
pub async fn sync_repair(app: AppHandle) -> Result<Status> {
    crate::commands::user::blocking(move || runtime::repair(&app)).await
}

/// §9.5 Start over: a new file beside the old one; the other devices choose it again.
#[tauri::command]
pub async fn sync_start_over(app: AppHandle, passphrase: Option<String>) -> Result<Status> {
    crate::commands::user::blocking(move || runtime::start_over(&app, passphrase.as_deref().map(|p| bounded(p, 1024)).transpose()?)).await
}

/// The passphrase of a linked encrypted set (after "passphrase needed").
#[tauri::command]
pub async fn sync_set_passphrase(app: AppHandle, passphrase: String) -> Result<()> {
    crate::commands::user::blocking(move || runtime::set_passphrase(&app, bounded(&passphrase, 1024)?)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn an_approved_path_is_used_in_its_checked_resolved_form() {
        let d = std::env::temp_dir().join(format!("sscloud-allowed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let real = d.join("real");
        std::fs::create_dir_all(&real).unwrap();
        let link = d.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        approved().lock().insert(link.clone());
        // the checked path is the one used: swapping the link afterwards changes nothing
        let got = allowed(link.to_str().unwrap(), Kind::Folder).unwrap();
        assert_eq!(PathBuf::from(got), real.canonicalize().unwrap());
        assert!(allowed("relative/path", Kind::Folder).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// App Sandbox: the folder pick of "Choose file…" finds the sync file in it.
    #[test]
    fn the_sync_file_of_a_folder_is_found() {
        let d = std::env::temp_dir().join(format!("sscloud-in-folder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(sync_file_in(&d), None);
        std::fs::write(d.join(".Socinus Sync.sscloud.tmp-0123456789ab"), b"").unwrap();
        std::fs::write(d.join(".hidden.sscloud"), b"").unwrap();
        std::fs::write(d.join("notes.txt"), b"").unwrap();
        assert_eq!(sync_file_in(&d), None, "temporary and hidden files are no sync file");
        std::fs::write(d.join("Socinus Sync (2).SSCLOUD"), b"").unwrap();
        std::fs::write(d.join("B.sscloud"), b"").unwrap();
        assert_eq!(sync_file_in(&d), Some(d.join("B.sscloud")), "first by name");
        std::fs::write(d.join(runtime::FILE_NAME), b"").unwrap();
        assert_eq!(sync_file_in(&d), Some(d.join(runtime::FILE_NAME)), "the usual name first");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Audit F7: a new set without a passphrase only by the user's explicit choice.
    #[test]
    fn a_new_set_is_plaintext_only_when_chosen() {
        let err = |r: Result<Option<&str>>| r.unwrap_err().to_string();
        assert!(err(new_set_passphrase(None, false)).contains("sync.err.plainNotChosen"));
        assert_eq!(new_set_passphrase(None, true).unwrap(), None);
        assert_eq!(new_set_passphrase(Some("eine lange Passphrase"), false).unwrap(), Some("eine lange Passphrase"));
        // a passphrase always wins: never a plaintext file when one was given
        assert_eq!(new_set_passphrase(Some("eine lange Passphrase"), true).unwrap(), Some("eine lange Passphrase"));
        assert!(err(new_set_passphrase(Some(&"x".repeat(1025)), false)).contains("sync.err.tooLong"));
    }

    /// Audit F4: without a pick, a cloud folder admits only itself (to create the sync file in)
    /// and `.sscloud` files in it (to inspect or join, also one renamed or in a subfolder).
    #[test]
    fn a_cloud_folder_admits_only_itself_and_sync_files() {
        let d = std::env::temp_dir().join(format!("sscloud-cloud-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let cloud = d.join("Dropbox");
        let sub = cloud.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        for f in [cloud.join("Socinus Sync.sscloud"), sub.join("Renamed.SSCLOUD"), cloud.join("notes.txt"), d.join("Socinus Sync.sscloud")] {
            std::fs::write(f, b"x").unwrap();
        }
        let roots = || vec![cloud.clone()];
        let s = |p: &Path| p.to_str().unwrap().to_string();
        // the folder `sync_targets` lists: a new sync file may be created there
        assert!(allowed_in(&s(&cloud), Kind::Folder, roots).is_ok());
        // sync files in it, wherever the user keeps them there
        for f in [cloud.join("Socinus Sync.sscloud"), sub.join("Renamed.SSCLOUD"), cloud.join("not yet there.sscloud")] {
            assert!(allowed_in(&s(&f), Kind::File, roots).is_ok(), "{f:?}");
        }
        // a subfolder (a planted sync file), other files, the folder as a file, a file as a folder
        assert!(allowed_in(&s(&sub), Kind::Folder, roots).is_err());
        assert!(allowed_in(&s(&cloud.join("notes.txt")), Kind::File, roots).is_err());
        assert!(allowed_in(&s(&cloud), Kind::File, roots).is_err());
        assert!(allowed_in(&s(&cloud.join("Socinus Sync.sscloud")), Kind::Folder, roots).is_err());
        // outside every cloud folder
        assert!(allowed_in(&s(&d.join("Socinus Sync.sscloud")), Kind::File, roots).is_err());
        assert!(allowed_in(&s(&d), Kind::Folder, roots).is_err());
        #[cfg(unix)]
        {
            // the extension counts on the resolved path: a `.sscloud` link to another file is refused
            let link = cloud.join("bait.sscloud");
            std::os::unix::fs::symlink(cloud.join("notes.txt"), &link).unwrap();
            assert!(allowed_in(&s(&link), Kind::File, roots).is_err());
        }
        // a folder the user picked in the dialog still counts, subfolder or not
        approved().lock().insert(sub.clone());
        assert!(allowed_in(&s(&sub), Kind::Folder, roots).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Network paths are never resolved: one the user picked counts exactly as picked (resolving
    /// `//server/…` would fail or change it), any other is refused. Only `//` paths here: on
    /// Windows they are UNC paths, on Unix absolute paths that are still not local.
    #[test]
    fn network_paths_count_only_as_picked() {
        let picked = "//nas/share/Socinus Sync.sscloud";
        approved().lock().insert(PathBuf::from(picked));
        assert_eq!(allowed(picked, Kind::File).unwrap(), picked);
        assert!(allowed("//nas/share/other.sscloud", Kind::File).is_err());
        assert!(allowed("//attacker/share/Socinus Sync.sscloud", Kind::File).is_err());
        assert!(allowed("//nas/share/../share/Socinus Sync.sscloud", Kind::File).is_err());
    }
}
