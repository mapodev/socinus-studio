//! Sync through a `.sscloud` file in a folder the user's cloud client syncs (0.4.0, plan §3.2).
//! The runtime lives in `sync::runtime`; these commands only check their bounded inputs. Commands
//! that wait for a running cycle are async, so they never block the main thread.
//!
//! Paths: a folder or file must come from the user's own pick in the native dialog (shown by Rust,
//! never automated) or be one of the cloud folders found on this computer (`sync_targets`).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, State};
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

/// A folder or file the user picked, or a cloud folder of this computer (or a file in one).
/// Compared after resolving symbolic links; `..` is refused outright. Returns the resolved path
/// that was checked, so a link swapped after the check cannot redirect the command.
fn allowed(path: &str) -> Result<String> {
    let p = Path::new(bounded(path, 4096)?);
    if !p.is_absolute() || p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err(invalid("sync.err.path"));
    }
    let real = |q: &Path| -> Option<std::path::PathBuf> {
        q.canonicalize().ok().or_else(|| Some(q.parent()?.canonicalize().ok()?.join(q.file_name()?)))
    };
    let Some(rp) = real(p) else { return Err(invalid("sync.err.path")) };
    let ok = approved().lock().iter().any(|a| a.as_path() == p || real(a).is_some_and(|a| a == rp))
        || crate::commands::fullbackup::targets().into_iter().filter(|t| t.kind == "cloud").any(|t| {
            let root = real(Path::new(&t.path)).unwrap_or_else(|| Path::new(&t.path).to_path_buf());
            rp.starts_with(&root)
        });
    if !ok {
        return Err(invalid("sync.err.path"));
    }
    rp.into_os_string().into_string().map_err(|_| invalid("sync.err.path"))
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

#[tauri::command]
pub fn sync_targets() -> Vec<SyncTarget> {
    crate::commands::fullbackup::targets()
        .into_iter()
        .filter(|t| t.kind == "cloud")
        .take(20)
        .map(|t| {
            let f = Path::new(&t.path).join(runtime::FILE_NAME);
            SyncTarget { existing: f.is_file().then(|| f.to_string_lossy().into_owned()), name: t.name, path: t.path }
        })
        .collect()
}

/// The folder dialog, opened by the user's click; `None` if cancelled.
#[tauri::command]
pub async fn sync_pick_folder(app: AppHandle) -> Result<Option<String>> {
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
    let Some(file) = app.dialog().file().add_filter("Socinus Sync", &["sscloud"]).blocking_pick_file() else { return Ok(None) };
    let p = file.into_path().map_err(|_| invalid("sync.err.path"))?;
    approved().lock().insert(p.clone());
    Ok(Some(p.to_string_lossy().into_owned()))
}

/// What a file holds (devices, what joining would add or keep); reads, changes nothing.
#[tauri::command]
pub async fn sync_inspect(app: AppHandle, file: String, passphrase: Option<String>) -> Result<Inspect> {
    let file = allowed(&file)?;
    runtime::inspect(&app, &file, passphrase.as_deref().map(|p| bounded(p, 1024)).transpose()?)
}

/// Creates `Socinus Sync.sscloud` in `folder` and links this installation.
#[tauri::command]
pub async fn sync_create(app: AppHandle, folder: String, device_name: String, passphrase: Option<String>) -> Result<Status> {
    let folder = allowed(&folder)?;
    runtime::link(&app, Some(&folder), None, bounded(&device_name, 400)?, passphrase.as_deref().map(|p| bounded(p, 1024)).transpose()?, false)
}

/// Joins an existing file (merge: nothing here is lost, §8.2).
#[tauri::command]
pub async fn sync_join(app: AppHandle, file: String, device_name: String, passphrase: Option<String>) -> Result<Status> {
    let file = allowed(&file)?;
    runtime::link(&app, None, Some(&file), bounded(&device_name, 400)?, passphrase.as_deref().map(|p| bounded(p, 1024)).transpose()?, false)
}

#[tauri::command]
pub async fn sync_unlink(app: AppHandle) -> Result<Status> {
    runtime::unlink(&app)
}

#[tauri::command]
pub fn sync_now(state: State<'_, SyncState>) {
    state.sync_now();
}

#[tauri::command]
pub async fn sync_rename_device(app: AppHandle, name: String) -> Result<()> {
    runtime::rename_device(&app, bounded(&name, 400)?)
}

/// "Connect a phone": the join link of the linked file and its QR code (no passphrase, no path).
#[tauri::command]
pub async fn sync_phone_link(app: AppHandle) -> Result<crate::sync::phone::PhoneLink> {
    runtime::phone_link(&app)
}

#[tauri::command]
pub async fn sync_devices(app: AppHandle) -> Vec<DeviceView> {
    runtime::devices(&app)
}

/// §7.6: the place this device reads now (sent by the reader, not at start-up).
#[tauri::command]
pub async fn sync_set_place(app: AppHandle, anchor: crate::user::Anchor) -> Result<()> {
    runtime::set_place(&app, &anchor)
}

/// §7.6: where another device offers to continue reading (`null`: nothing to offer).
#[tauri::command]
pub async fn sync_place_offer(app: AppHandle) -> Option<PlaceOffer> {
    runtime::place_offer(&app)
}

/// §7.4: the synced preferences Studio applies (`null` when not linked).
#[tauri::command]
pub async fn sync_prefs(app: AppHandle) -> Option<serde_json::Map<String, serde_json::Value>> {
    runtime::prefs(&app)
}

/// §7.4: local preference values to record (at most 64 keys, 64 KiB); returns the changed count.
#[tauri::command]
pub async fn sync_put_prefs(app: AppHandle, values: serde_json::Map<String, serde_json::Value>, only_missing: bool) -> Result<usize> {
    if values.len() > 64 || serde_json::to_string(&values).map_or(true, |t| t.len() > 65_536) {
        return Err(invalid("sync.err.tooLong"));
    }
    runtime::put_prefs(&app, &values, only_missing)
}

#[tauri::command]
pub async fn sync_forget_device(app: AppHandle, device_id: String) -> Result<()> {
    runtime::forget_device(&app, bounded(&device_id, 64)?)
}

/// §5.8: keep (`true`) or remove the entries a returning device still had.
#[tauri::command]
pub async fn sync_resolve_held(app: AppHandle, keep: bool) -> Result<()> {
    runtime::resolve_held(&app, keep)
}

/// Many deletes arrived at once: apply them here too (`true`) or keep the entries everywhere.
#[tauri::command]
pub async fn sync_resolve_deletes(app: AppHandle, apply: bool) -> Result<()> {
    runtime::resolve_deletes(&app, apply)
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

#[tauri::command]
pub fn sync_conflicts(store: State<'_, UserStore>, limit: Option<usize>) -> Result<Vec<ConflictView>> {
    let limit = limit.unwrap_or(50).min(200);
    store.with(|c| {
        Ok(db::conflicts(c, limit)?
            .into_iter()
            .map(|(entity, lkey, _, created_at)| ConflictView { title: title_of(c, &entity, &lkey), entity, id: lkey, created_at })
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
    runtime::repair(&app)
}

/// §9.5 Start over: a new file beside the old one; the other devices choose it again.
#[tauri::command]
pub async fn sync_start_over(app: AppHandle, passphrase: Option<String>) -> Result<Status> {
    runtime::start_over(&app, passphrase.as_deref().map(|p| bounded(p, 1024)).transpose()?)
}

/// The passphrase of a linked encrypted set (after "passphrase needed").
#[tauri::command]
pub async fn sync_set_passphrase(app: AppHandle, passphrase: String) -> Result<()> {
    runtime::set_passphrase(&app, bounded(&passphrase, 1024)?)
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
        let got = allowed(link.to_str().unwrap()).unwrap();
        assert_eq!(PathBuf::from(got), real.canonicalize().unwrap());
        assert!(allowed("relative/path").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
