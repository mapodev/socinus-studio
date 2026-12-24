//! Complete backup and move to a new computer (FEATURES F19): plan with sizes, targets (USB sticks,
//! cloud folders) with free space, writing with progress, cancel and a verifying read, choosing and
//! previewing a backup (full, version 1 or Socinus Bible), restoring, and automatic backups to a
//! folder. The container is `user::fullbackup`; the schedule `user::autobackup`.
//!
//! Paths come only from native dialogs (or the target list the dialog opens at); one job runs at a
//! time, off the async runtime (`spawn_blocking`). Events: `backup-progress {phase, done, total}`,
//! `backup-auto-changed`, and after a restore `user-data-changed {area: "all"}` + `backup-restored`
//! (every window reloads).
//!
//! A backup is written to `<name>.part`, read back completely and only then renamed, so a failed
//! run never replaces the last good file of that name. The backup on quit is bounded: the exit is
//! held for at most 20 s (then cancelled), without modules and without the second read.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::user::autobackup::{self, AutoStatus};
use crate::user::backup::{self, Counts, ImportMode};
use crate::live::show;
use crate::user::fullbackup::{self, FileKind, ModuleSource, ShowRestored, Sources, Want};
use crate::user::undo::Act;
use crate::user::{mobile, now_ms, Result, UserError, UserStore};
use zeroize::Zeroizing;
use crate::AppState;

pub const PROGRESS_EVENT: &str = "backup-progress";
pub const AUTO_EVENT: &str = "backup-auto-changed";
pub const RESTORED_EVENT: &str = "backup-restored";
const STAGING_DIR: &str = "restore-staging";
/// What a restore overwrote (slide decks, settings), one folder per restore; the last few kept.
const UNDO_DIR: &str = "restore-undo";
const UNDO_KEEP: usize = 3;
const BUSY: &str = "[backup:busy]";
/// Recorded when the backup on quit ran out of time.
const QUIT_TIMEOUT: &str = "[backup:quit-timeout]";
/// The small window shown while the backup on quit runs (no app commands, events only).
pub const QUIT_WINDOW: &str = "backup-quit";
const QUIT_LIMIT: Duration = Duration::from_secs(20);
/// After the cancel, the app quits even if the target does not answer (an unplugged stick).
const QUIT_GRACE: Duration = Duration::from_secs(5);
static QUIT_STARTED: AtomicBool = AtomicBool::new(false);
static STAGING_CLEANED: AtomicBool = AtomicBool::new(false);

struct Jobs {
    busy: AtomicBool,
    cancel: AtomicBool,
    /// The file chosen for restoring (only this one can be restored).
    picked: Mutex<Option<PathBuf>>,
    /// The UI settings last handed over (for automatic backups, also on quit).
    settings: Mutex<Option<Map<String, Value>>>,
}

static JOBS: LazyLock<Jobs> =
    LazyLock::new(|| Jobs { busy: AtomicBool::new(false), cancel: AtomicBool::new(false), picked: Mutex::new(None), settings: Mutex::new(None) });

/// One job at a time (export, restore, automatic backup); released on drop.
struct Busy;

impl Busy {
    fn take() -> Result<Busy> {
        if JOBS.busy.swap(true, Ordering::SeqCst) {
            return Err(UserError::Invalid(BUSY.into()));
        }
        JOBS.cancel.store(false, Ordering::SeqCst);
        Ok(Busy)
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        JOBS.busy.store(false, Ordering::SeqCst);
    }
}

#[derive(Clone, Serialize)]
struct ProgressPayload {
    phase: &'static str,
    done: u64,
    total: u64,
}

/// Progress callback that emits at most every 120 ms and reports a cancel request.
fn reporter<'a, R: Runtime>(app: &'a AppHandle<R>, phase: &'static str, cancellable: bool) -> impl FnMut(u64, u64) -> bool + 'a {
    let mut last: Option<Instant> = None;
    move |done, total| {
        if last.is_none_or(|t| t.elapsed() >= Duration::from_millis(120)) || done == total {
            last = Some(Instant::now());
            let _ = app.emit(PROGRESS_EVENT, ProgressPayload { phase, done, total });
        }
        !(cancellable && JOBS.cancel.load(Ordering::SeqCst))
    }
}

/// Runs blocking file work off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| UserError::Unavailable(e.to_string()))?
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    app.path().app_data_dir().map_err(|e| UserError::Unavailable(e.to_string()))
}

fn into_path(p: tauri_plugin_dialog::FilePath) -> Result<PathBuf> {
    p.into_path().map_err(|e| UserError::Invalid(e.to_string()))
}

// ---- targets and free space --------------------------------------------------------------------

/// Free and total bytes of the volume holding `path`.
#[cfg(unix)]
pub fn space(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: `statvfs` only writes into the zeroed struct we pass; `c` is a valid C string.
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 {
        return None;
    }
    let unit = s.f_frsize as u64;
    Some((s.f_bavail as u64 * unit, s.f_blocks as u64 * unit))
}

#[cfg(not(unix))]
pub fn space(_path: &Path) -> Option<(u64, u64)> {
    None
}

/// A place offered for backups: a removable volume (USB stick) or a synced cloud folder.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    /// `removable` or `cloud`.
    pub kind: &'static str,
    pub name: String,
    pub path: String,
    pub free: Option<u64>,
    pub total: Option<u64>,
}

fn target(kind: &'static str, name: String, path: PathBuf) -> Target {
    let sp = space(&path);
    Target { kind, name, path: path.to_string_lossy().into_owned(), free: sp.map(|s| s.0), total: sp.map(|s| s.1) }
}

fn subdirs(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut out: Vec<(String, PathBuf)> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
                .filter(|(n, _)| !n.starts_with('.') && !n.starts_with("com.apple"))
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

/// Readable name of a cloud folder (`GoogleDrive-name@example.com` → `Google Drive`).
pub fn cloud_name(dir: &str) -> String {
    let base = dir.split('-').next().unwrap_or(dir);
    match base {
        "GoogleDrive" | "Google Drive" => "Google Drive".into(),
        "OneDrive" => "OneDrive".into(),
        "Dropbox" => "Dropbox".into(),
        "Box" => "Box".into(),
        "iCloudDrive" | "iCloud Drive" => "iCloud Drive".into(),
        _ => base.to_string(),
    }
}

/// USB sticks and other removable volumes, then cloud folders, found on this computer.
pub fn targets() -> Vec<Target> {
    // The screenshots are public: they show example places, not the volumes of the machine.
    if crate::shots::enabled() {
        let shown = |kind, name: &str, free, total| Target { kind, name: name.into(), path: format!("/Volumes/{name}"), free: Some(free), total: Some(total) };
        return vec![shown("removable", "USB stick", 58_000_000_000, 64_000_000_000), shown("cloud", "iCloud Drive", 142_000_000_000, 200_000_000_000)];
    }
    let mut out = Vec::new();
    // Removable volumes.
    #[cfg(target_os = "macos")]
    for (name, path) in subdirs(Path::new("/Volumes")) {
        // The start volume is a symlink to `/`.
        if std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
            continue;
        }
        out.push(target("removable", name, path));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Ok(user) = std::env::var("USER") {
        for root in [format!("/media/{user}"), format!("/run/media/{user}")] {
            for (name, path) in subdirs(Path::new(&root)) {
                out.push(target("removable", name, path));
            }
        }
    }
    #[cfg(windows)]
    for letter in b'D'..=b'Z' {
        let root = PathBuf::from(format!("{}:\\", letter as char));
        if root.is_dir() {
            out.push(target("removable", format!("{}:", letter as char), root));
        }
    }
    // Cloud folders (sync clients).
    for (name, path) in cloud_folders() {
        out.push(target("cloud", name, path));
    }
    out
}

/// Cloud folders of sync clients found on this computer (name, folder). Touches only the home
/// folder's cloud locations (no free-space query), so callers can bound it with a timeout.
pub fn cloud_folders() -> Vec<(String, PathBuf)> {
    let Some(home) = dirs::home_dir() else { return Vec::new() };
    let mut clouds: Vec<(String, PathBuf)> = Vec::new();
    let icloud = home.join("Library/Mobile Documents/com~apple~CloudDocs");
    if icloud.is_dir() {
        clouds.push(("iCloud Drive".into(), icloud));
    }
    for (dir, path) in subdirs(&home.join("Library/CloudStorage")) {
        // Google Drive keeps the files one level down ("My Drive").
        let path = if dir.starts_with("GoogleDrive") {
            ["My Drive", "Meine Ablage", "Mój dysk"].iter().map(|d| path.join(d)).find(|p| p.is_dir()).unwrap_or(path)
        } else {
            path
        };
        clouds.push((cloud_name(&dir), path));
    }
    for dir in ["Dropbox", "OneDrive", "Google Drive", "iCloudDrive"] {
        let p = home.join(dir);
        if p.is_dir() && !clouds.iter().any(|(_, c)| c == &p) {
            clouds.push((cloud_name(dir), p));
        }
    }
    clouds
}

fn default_dir(dir: Option<&str>) -> Option<PathBuf> {
    match dir.map(PathBuf::from).filter(|p| p.is_dir()) {
        Some(p) => Some(p),
        None => targets().into_iter().find(|t| t.kind == "removable").map(|t| PathBuf::from(t.path)),
    }
}

// ---- what goes in ------------------------------------------------------------------------------

/// Parts of a full backup the user chose (user data is always included).
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Include {
    pub settings: bool,
    pub sessions: bool,
    pub slides: bool,
    /// Shows of the Live Studio (without the files of its media library).
    pub shows: bool,
    pub books: bool,
    pub modules: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    pub title: String,
    pub kind: String,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub counts: Value,
    pub user_bytes: u64,
    pub sessions: usize,
    pub slides: usize,
    pub slides_bytes: u64,
    pub shows: usize,
    pub shows_bytes: u64,
    pub books: Vec<PlanItem>,
    pub modules: Vec<PlanItem>,
    pub targets: Vec<Target>,
}

/// The `<id>.json` files of a folder of the app data (slide decks, shows: the same ids).
fn json_files<R: Runtime>(app: &AppHandle<R>, folder: &str) -> Vec<(String, PathBuf)> {
    let Ok(dir) = data_dir(app).map(|d| d.join(folder)) else { return Vec::new() };
    let mut out: Vec<(String, PathBuf)> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let p = e.path();
                    let id = p.file_stem()?.to_str()?.to_string();
                    (p.extension().is_some_and(|x| x == "json") && fullbackup::valid_slide_id(&id) && p.is_file()).then_some((id, p))
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

fn module_sources(books: bool, others: bool) -> Vec<ModuleSource> {
    let Some(ms) = crate::modules::global() else { return Vec::new() };
    ms.backup_rows()
        .unwrap_or_default()
        .into_iter()
        .filter(|(info, _, _)| if info.kind == crate::modules::ModuleKind::Book { books } else { others })
        .map(|(info, path, sha)| ModuleSource { info, sha, path })
        .collect()
}

fn plan_item(m: &ModuleSource) -> PlanItem {
    PlanItem { title: m.info.title.clone(), kind: m.info.kind.as_str().into(), size: std::fs::metadata(&m.path).map_or(0, |md| md.len()) }
}

/// Only `sozzini.*` keys with string values.
fn clean_settings(map: Map<String, Value>) -> Map<String, Value> {
    map.into_iter().filter(|(k, v)| fullbackup::settings_key_ok(k) && v.is_string()).collect()
}

fn sources<R: Runtime>(app: &AppHandle<R>, store: &UserStore, inc: Include, settings: Option<Map<String, Value>>) -> Result<Sources> {
    Ok(Sources {
        user: store.with(|c| backup::collect(c))?,
        settings: if inc.settings { settings.map(clean_settings) } else { None },
        sessions: inc.sessions.then(|| crate::windows::sessions_snapshot(app)),
        slides: if inc.slides { json_files(app, "slides") } else { Vec::new() },
        shows: if inc.shows { json_files(app, show::DIR_NAME) } else { Vec::new() },
        modules: module_sources(inc.books, inc.modules),
    })
}

/// What a full backup would hold, with sizes, and where it could go.
#[tauri::command]
pub async fn backup_plan(app: AppHandle) -> Result<Plan> {
    blocking(move || plan(&app)).await
}

fn plan(app: &AppHandle) -> Result<Plan> {
    let store = app.state::<UserStore>();
    let data = store.with(|c| backup::collect(c))?;
    let bytes = |files: &[(String, PathBuf)]| files.iter().map(|(_, p)| std::fs::metadata(p).map_or(0, |m| m.len())).sum();
    let slides = json_files(app, "slides");
    let shows = json_files(app, show::DIR_NAME);
    let all = module_sources(true, true);
    Ok(Plan {
        counts: serde_json::to_value(data.counts()).unwrap_or(Value::Null),
        user_bytes: serde_json::to_vec(&data).map_or(0, |v| v.len() as u64),
        sessions: crate::windows::sessions_snapshot(app).sessions.len(),
        slides_bytes: bytes(&slides),
        slides: slides.len(),
        shows_bytes: bytes(&shows),
        shows: shows.len(),
        books: all.iter().filter(|m| m.info.kind == crate::modules::ModuleKind::Book).map(plan_item).collect(),
        modules: all.iter().filter(|m| m.info.kind != crate::modules::ModuleKind::Book).map(plan_item).collect(),
        targets: targets(),
    })
}

/// The places offered for backups (USB sticks, cloud folders) with free space.
#[tauri::command]
pub async fn backup_targets() -> Result<Vec<Target>> {
    blocking(|| Ok(targets())).await
}

// ---- writing -----------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub include: Include,
    /// Local storage keys `sozzini.*` of this window.
    #[serde(default)]
    pub settings: Option<Map<String, Value>>,
    #[serde(default)]
    pub password: Option<String>,
    /// Folder the save dialog opens in (a target); default: the first USB stick.
    #[serde(default)]
    pub directory: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub bytes: u64,
    /// Free space left on the target.
    pub free: Option<u64>,
}

/// How a backup is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    /// By the user: cancellable, read back.
    Manual,
    /// Automatically while the app runs: read back.
    Auto,
    /// On quit: cancelled by the time limit, not read back (the exit must not wait for it).
    Quit,
}

/// Writes one full backup to `<target>.part`, reads it back completely (not on quit) and only then
/// gives it the name `target` (an older file of that name stays until the new one checked out).
fn write_and_verify<R: Runtime>(app: &AppHandle<R>, store: &UserStore, target: &Path, inc: Include, settings: Option<Map<String, Value>>, password: Option<&str>, mode: Mode) -> Result<u64> {
    let (phase, cancellable) = match mode {
        Mode::Manual => ("write", true),
        Mode::Auto => ("auto", false),
        Mode::Quit => ("quit", true),
    };
    let part = {
        // No import, deletion or re-index changes a module file while it is copied.
        let ms = crate::modules::global();
        let _w = ms.as_ref().map(|m| m.write_lock.lock());
        let src = sources(app, store, inc, settings)?;
        let raw: u64 = src.modules.iter().filter_map(|m| std::fs::metadata(&m.path).ok()).map(|m| m.len()).sum();
        // Compressed modules shrink to roughly half; far too little room fails before writing.
        if let Some((free, _)) = target.parent().and_then(space) {
            if free < raw / 3 {
                return Err(UserError::Invalid(fullbackup::NO_SPACE.into()));
            }
        }
        fullbackup::write_part(target, &src, password, backup::DEFAULT_KDF, env!("CARGO_PKG_VERSION"), &mut reporter(app, phase, cancellable))?
    };
    if mode != Mode::Quit {
        if let Err(e) = fullbackup::verify(&part, password, &mut reporter(app, "verify", cancellable)) {
            fullbackup::discard(&part, target);
            return Err(e);
        }
    }
    fullbackup::commit(&part, target)
}

/// Asks for the target file and writes a full backup (progress events, cancel, verified).
/// `None` if the dialog was cancelled.
#[tauri::command]
pub async fn backup_export_full(app: AppHandle, request: ExportRequest) -> Result<Option<ExportResult>> {
    blocking(move || {
        let mut dialog = app.dialog().file().add_filter("Socinus Studio backup", &[backup::EXTENSION]).set_file_name(autobackup::manual_name(now_ms()));
        if let Some(dir) = default_dir(request.directory.as_deref()) {
            dialog = dialog.set_directory(dir);
        }
        let Some(path) = dialog.blocking_save_file() else { return Ok(None) };
        let (path, fresh) = crate::commands::approved::with_extension(into_path(path)?, backup::EXTENSION);
        let _busy = Busy::take()?;
        // Never over a file the dialog did not confirm (`approved::write_dialog_file`): a name the
        // extension was added to is reserved first, so the final rename replaces only that.
        let reserved = reserve(&path, fresh)?;
        let password = request.password.as_deref().filter(|p| !p.is_empty()).map(|p| Zeroizing::new(p.to_string()));
        let store = app.state::<UserStore>();
        let bytes = write_and_verify(&app, &store, &path, request.include, request.settings, password.as_deref().map(String::as_str), Mode::Manual)
            .inspect_err(|_| reserved.release())?;
        let free = path.parent().and_then(space).map(|s| s.0);
        Ok(Some(ExportResult { path: path.to_string_lossy().into_owned(), bytes, free }))
    })
    .await
}

/// A target file created empty for a backup whose name the save dialog did not confirm.
struct Reserved(Option<PathBuf>);

impl Reserved {
    /// Removes the empty file again (the backup was not written).
    fn release(&self) {
        if let Some(p) = &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// For a `fresh` name ([`crate::commands::approved::with_extension`]) creates the file, never
/// replacing one (`[file-exists] <path>`); a name the dialog confirmed is left alone.
fn reserve(path: &Path, fresh: bool) -> Result<Reserved> {
    if !fresh {
        return Ok(Reserved(None));
    }
    match std::fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(_) => Ok(Reserved(Some(path.to_path_buf()))),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(UserError::Invalid(format!("[file-exists] {}", path.display()))),
        Err(e) => Err(e.into()),
    }
}

/// Cancels the running export or restore (the partial file is removed).
#[tauri::command]
pub fn backup_cancel() {
    JOBS.cancel.store(true, Ordering::SeqCst);
}

// ---- restoring ---------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    pub name: String,
    /// `full` (version 2), `data` (version 1) or `socinusBible`.
    pub kind: &'static str,
    pub encrypted: bool,
    pub size: u64,
}

fn read_small_backup(path: &Path) -> Result<Vec<u8>> {
    crate::fileio::read_capped(path, backup::MAX_FILE_BYTES).map_err(|e| if crate::fileio::is_too_large(&e) { UserError::Format("file too large".into()) } else { e.into() })
}

/// Lets the user choose a backup to restore (opens at the first USB stick when one is present).
#[tauri::command]
pub async fn backup_pick_restore(app: AppHandle) -> Result<Option<Picked>> {
    blocking(move || pick_restore(&app)).await
}

fn pick_restore(app: &AppHandle) -> Result<Option<Picked>> {
    let mut dialog = app.dialog().file().add_filter("Socinus Studio / Socinus Bible backup", &[backup::EXTENSION, "json"]);
    if let Some(dir) = default_dir(None) {
        dialog = dialog.set_directory(dir);
    }
    let Some(path) = dialog.blocking_pick_file() else { return Ok(None) };
    let path = into_path(path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let size = std::fs::metadata(&path)?.len();
    let picked = match fullbackup::sniff(&path)? {
        (FileKind::Full, encrypted) => Picked { name, kind: "full", encrypted, size },
        (FileKind::Other, _) => {
            let bytes = read_small_backup(&path)?;
            if mobile::is_mobile_backup(&bytes) {
                Picked { name, kind: "socinusBible", encrypted: false, size }
            } else {
                Picked { name, kind: "data", encrypted: backup::is_encrypted(&bytes)?, size }
            }
        }
    };
    *JOBS.picked.lock() = Some(path);
    Ok(Some(picked))
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub kind: &'static str,
    pub created_at: Option<i64>,
    pub app_version: Option<String>,
    pub platform: Option<String>,
    pub counts: Value,
    pub settings: usize,
    pub sessions: usize,
    pub slides: usize,
    pub shows: usize,
    pub books: Vec<PlanItem>,
    pub modules: Vec<PlanItem>,
    pub total_bytes: u64,
    /// Socinus Bible backups: what cannot be placed.
    pub report: Option<mobile::Report>,
}

fn picked_path() -> Result<PathBuf> {
    JOBS.picked.lock().clone().ok_or_else(|| UserError::Invalid("no backup file chosen".into()))
}

/// A version 1 or Socinus Bible backup, opened (as `commands::user::open_any`).
fn open_small(app: &AppHandle, bytes: &[u8], password: Option<&str>) -> Result<(backup::BackupData, Option<mobile::Report>)> {
    if mobile::is_mobile_backup(bytes) {
        let state = app.state::<AppState>();
        let content = state.store().map_err(UserError::from)?;
        let (data, report) = mobile::convert(bytes, &crate::commands::locate::ContentResolver(&content))?;
        return Ok((data, Some(report)));
    }
    Ok((backup::open(bytes, password)?, None))
}

/// What the chosen backup holds (encrypted ones need the password).
#[tauri::command]
pub async fn backup_preview(app: AppHandle, password: Option<String>) -> Result<Preview> {
    let password = password.map(Zeroizing::new);
    blocking(move || preview(&app, password.as_deref().map(String::as_str))).await
}

fn preview(app: &AppHandle, password: Option<&str>) -> Result<Preview> {
    let path = picked_path()?;
    let password = password.filter(|p| !p.is_empty());
    if fullbackup::sniff(&path)?.0 == FileKind::Full {
        let m = fullbackup::read_manifest(&path, password)?;
        let item = |e: &fullbackup::ModuleEntry| PlanItem { title: e.info.title.clone(), kind: e.info.kind.as_str().into(), size: e.size };
        return Ok(Preview {
            kind: "full",
            created_at: Some(m.created_at),
            app_version: Some(m.app_version.clone()),
            platform: Some(m.platform.clone()),
            counts: m.counts.clone(),
            settings: m.settings,
            sessions: m.sessions,
            slides: m.slides,
            shows: m.shows,
            books: m.modules.iter().filter(|e| e.is_book()).map(item).collect(),
            modules: m.modules.iter().filter(|e| !e.is_book()).map(item).collect(),
            total_bytes: m.total_bytes(),
            report: None,
        });
    }
    let bytes = read_small_backup(&path)?;
    let (data, report) = open_small(app, &bytes, password)?;
    Ok(Preview {
        kind: if report.is_some() { "socinusBible" } else { "data" },
        created_at: (data.created_at > 0).then_some(data.created_at),
        counts: serde_json::to_value(data.counts()).unwrap_or(Value::Null),
        report,
        ..Preview::default()
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreRequest {
    #[serde(default)]
    pub password: Option<String>,
    pub mode: ImportMode,
    pub include: Include,
    /// The UI's current settings, kept in `restore-undo/` before restored ones replace them.
    #[serde(default)]
    pub previous_settings: Option<Map<String, Value>>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub counts: Counts,
    /// Local storage keys for the UI to write (then every window reloads).
    pub settings: Option<Map<String, Value>>,
    pub sessions: usize,
    pub slides: usize,
    pub shows: usize,
    /// Of `shows`: added beside another state of the show, which stays as it is.
    pub shows_beside: usize,
    pub books: usize,
    pub modules: usize,
    /// Modules already installed (or unusable) and therefore not copied.
    pub skipped_modules: usize,
    /// Parts that failed after the user data was already restored (settings, slide decks, shows).
    pub warnings: Vec<String>,
}

/// Restores the chosen backup. User data is merged or replaced (snapshot first); modules,
/// personal books, slide decks, shows and sessions are added when missing. Nothing is applied
/// unless the whole file checked out.
#[tauri::command]
pub async fn backup_restore(app: AppHandle, request: RestoreRequest) -> Result<RestoreResult> {
    blocking(move || restore(&app, request)).await
}

/// A folder in `restore-undo/` for what this restore overwrites; older ones beyond the last few go.
fn undo_folder(dir: &Path) -> PathBuf {
    let root = dir.join(UNDO_DIR);
    let mut old: Vec<PathBuf> = std::fs::read_dir(&root).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default();
    old.sort();
    for p in old.iter().rev().skip(UNDO_KEEP - 1) {
        let _ = std::fs::remove_dir_all(p);
    }
    root.join(now_ms().to_string())
}

fn restore(app: &AppHandle, request: RestoreRequest) -> Result<RestoreResult> {
    let store = app.state::<UserStore>();
    let path = picked_path()?;
    let _busy = Busy::take()?;
    let password = request.password.clone().map(Zeroizing::new);
    let password = password.as_deref().map(String::as_str).filter(|p| !p.is_empty());
    let mut result = RestoreResult::default();
    if fullbackup::sniff(&path)?.0 == FileKind::Full {
        let inc = request.include;
        let dir = data_dir(app)?;
        let staging = dir.join(STAGING_DIR);
        let _ = std::fs::remove_dir_all(&staging);
        // Room for the staged modules plus the fresh copy of one of them (`ModuleStore::adopt`).
        let manifest = fullbackup::read_manifest(&path, password)?;
        let wanted: Vec<u64> = manifest.modules.iter().filter(|e| if e.is_book() { inc.books } else { inc.modules }).map(|e| e.size).collect();
        let sum = wanted.iter().fold(0u64, |a, b| a.saturating_add(*b));
        let need = (sum / 10).saturating_mul(11).saturating_add(wanted.iter().max().copied().unwrap_or(0));
        if space(&dir).is_some_and(|(free, _)| free < need) {
            return Err(UserError::Invalid(fullbackup::NO_SPACE.into()));
        }
        let x = fullbackup::extract(&path, password, &staging, Want { books: inc.books, modules: inc.modules }, &mut reporter(app, "restore", true));
        let x = match x {
            Ok(x) => x,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&staging);
                return Err(e);
            }
        };
        let applied = store
            .snapshot("before-import")
            .and_then(|_| crate::commands::user::restore_journaled(app, &store, &x.user, request.mode, Act::new("undo.backup.import")));
        result.counts = match applied {
            Ok(counts) => counts,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&staging);
                return Err(e);
            }
        };
        // User data is replaced from here on: a later failure is a warning in the result, never
        // the result itself. What gets overwritten is kept first (user data has its snapshot
        // above); what cannot be kept is not overwritten.
        let mut warn = |what: &str, e: std::io::Error| {
            log::warn!("restore: {what}: {e}");
            result.warnings.push(format!("{what}: {e}"));
        };
        let undo = undo_folder(&dir);
        let mut settings = if inc.settings { x.settings } else { None };
        if let (true, Some(prev)) = (settings.is_some(), request.previous_settings.as_ref()) {
            let kept = std::fs::create_dir_all(&undo).and_then(|()| std::fs::write(undo.join("settings.json"), serde_json::to_vec(&clean_settings(prev.clone())).unwrap_or_default()));
            if let Err(e) = kept {
                warn("settings not restored, the current ones could not be kept", e);
                settings = None;
            }
        }
        let mut slides_done = 0;
        if inc.slides {
            let slides = dir.join("slides");
            match std::fs::create_dir_all(&slides) {
                Err(e) => warn("slide decks not restored", e),
                Ok(()) => {
                    for (id, deck) in x.slides {
                        let existing = slides.join(format!("{id}.json"));
                        let exists = existing.exists();
                        if exists && request.mode != ImportMode::Replace {
                            continue;
                        }
                        if exists {
                            let kept = std::fs::create_dir_all(undo.join("slides")).and_then(|()| std::fs::copy(&existing, undo.join("slides").join(format!("{id}.json"))));
                            if let Err(e) = kept {
                                warn(&format!("slide deck {id} not restored, the current one could not be kept"), e);
                                continue;
                            }
                        }
                        match crate::commands::slides::save_deck_in(&slides, &id, deck) {
                            Ok(()) => slides_done += 1,
                            Err(e) => warn(&format!("slide deck {id} not restored"), std::io::Error::other(e.to_string())),
                        }
                    }
                }
            }
        }
        let (mut shows, mut shows_beside) = (0, 0);
        if inc.shows {
            if x.shows.len() < x.manifest.shows {
                warn("shows not restored", std::io::Error::other(format!("{} beyond the limits of a restore", x.manifest.shows - x.shows.len())));
            }
            for (id, file) in x.shows {
                match fullbackup::restore_show(&dir.join(show::DIR_NAME), &id, &file, x.manifest.created_at) {
                    Ok(ShowRestored::Added) => shows += 1,
                    Ok(ShowRestored::AddedBeside) => (shows, shows_beside) = (shows + 1, shows_beside + 1),
                    Ok(ShowRestored::Present) => {}
                    Err(e) => warn(&format!("show {id} not restored"), std::io::Error::other(e.to_string())),
                }
            }
        }
        (result.slides, result.shows, result.shows_beside) = (slides_done, shows, shows_beside);
        if let (true, Some(s)) = (inc.sessions, x.sessions) {
            result.sessions = crate::windows::import_sessions(app, s);
        }
        if let Some(ms) = crate::modules::global() {
            for (entry, staged) in &x.modules {
                match ms.adopt(staged, &entry.info, &entry.sha) {
                    Ok(Some(_)) if entry.is_book() => result.books += 1,
                    Ok(Some(_)) => result.modules += 1,
                    Ok(None) => result.skipped_modules += 1,
                    Err(e) => {
                        log::warn!("module {} not restored: {e}", entry.info.code);
                        result.skipped_modules += 1;
                    }
                }
            }
        }
        let _ = std::fs::remove_dir_all(&staging);
        result.settings = settings;
    } else {
        let bytes = read_small_backup(&path)?;
        let (data, _) = open_small(app, &bytes, password)?;
        store.snapshot("before-import")?;
        result.counts = crate::commands::user::restore_journaled(app, &store, &data, request.mode, Act::new("undo.backup.import"))?;
    }
    *JOBS.picked.lock() = None;
    let _ = app.emit(crate::commands::user::CHANGED_EVENT, serde_json::json!({ "area": "all" }));
    Ok(result)
}

/// Tells every window to reload (after the UI wrote the restored settings).
#[tauri::command]
pub fn backup_reload_all(app: AppHandle) {
    let _ = app.emit(RESTORED_EVENT, ());
}

// ---- automatic backups -------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoView {
    pub enabled: bool,
    pub folder: Option<String>,
    pub every_days: u32,
    pub on_quit: bool,
    pub keep: u32,
    pub modules: bool,
    pub has_password: bool,
    pub status: AutoStatus,
    pub running: bool,
    /// The folder exists (a USB stick may be unplugged).
    pub folder_ok: bool,
    pub folder_free: Option<u64>,
}

fn view(st: &autobackup::AutoState) -> AutoView {
    let c = &st.config;
    let folder = c.folder.as_deref().map(Path::new);
    AutoView {
        enabled: c.enabled,
        folder: c.folder.clone(),
        every_days: c.every_days,
        on_quit: c.on_quit,
        keep: c.keep,
        modules: c.modules,
        has_password: c.password.is_some(),
        status: st.status.clone(),
        running: JOBS.busy.load(Ordering::SeqCst),
        folder_ok: folder.is_some_and(Path::is_dir),
        folder_free: folder.and_then(space).map(|s| s.0),
    }
}

#[tauri::command]
pub fn backup_auto_get(app: AppHandle) -> Result<AutoView> {
    Ok(view(&autobackup::load(&data_dir(&app)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoInput {
    pub enabled: bool,
    pub every_days: u32,
    pub on_quit: bool,
    pub keep: u32,
    pub modules: bool,
    /// `None` keeps the password, `""` removes it.
    #[serde(default)]
    pub password: Option<String>,
}

#[tauri::command]
pub fn backup_auto_set(app: AppHandle, input: AutoInput) -> Result<AutoView> {
    let dir = data_dir(&app)?;
    let mut st = autobackup::load(&dir);
    let password = match input.password {
        None => st.config.password.take(),
        Some(p) => Some(p),
    };
    st.config = autobackup::AutoConfig {
        enabled: input.enabled && st.config.folder.is_some(),
        folder: st.config.folder.take(),
        every_days: input.every_days,
        on_quit: input.on_quit,
        keep: input.keep,
        modules: input.modules,
        password,
    }
    .cleaned();
    autobackup::save(&dir, &st)?;
    Ok(view(&st))
}

/// Chooses the folder for automatic backups (native dialog; opens at `directory`, a target).
#[tauri::command]
pub async fn backup_auto_pick_folder(app: AppHandle, directory: Option<String>) -> Result<Option<AutoView>> {
    // the dialog waits for the user: on the blocking pool, never on a shared async worker
    blocking(move || backup_auto_pick_folder_blocking(app, directory)).await
}

fn backup_auto_pick_folder_blocking(app: AppHandle, directory: Option<String>) -> Result<Option<AutoView>> {
    let mut dialog = app.dialog().file();
    if let Some(dir) = default_dir(directory.as_deref()) {
        dialog = dialog.set_directory(dir);
    }
    let Some(folder) = dialog.blocking_pick_folder() else { return Ok(None) };
    let folder = into_path(folder)?;
    let dir = data_dir(&app)?;
    let mut st = autobackup::load(&dir);
    st.config.folder = Some(folder.to_string_lossy().into_owned());
    st.config.enabled = true;
    st.config = st.config.cleaned();
    autobackup::save(&dir, &st)?;
    // App Sandbox: the folder stays reachable after a restart.
    crate::sandbox::remember(&dir, crate::sandbox::BACKUP, &folder, false);
    Ok(Some(view(&st)))
}

/// One automatic backup into the configured folder; records the outcome in `autobackup.json`
/// (a busy app is not a failure: nothing is recorded then). `quit`: the bounded backup on quit.
fn run_auto<R: Runtime>(app: &AppHandle<R>, quit: bool) -> Result<()> {
    let dir = data_dir(app)?;
    let mut st = autobackup::load(&dir);
    let Some(folder) = st.config.folder.clone().map(PathBuf::from) else { return Ok(()) };
    let _busy = Busy::take()?;
    if st.ensure_install_id() {
        autobackup::save(&dir, &st)?;
    }
    let _ = app.emit(AUTO_EVENT, ());
    let now = now_ms();
    // Taken out of the state (overwritten when dropped); `st` is not saved again.
    let password = st.config.password.take().map(Zeroizing::new);
    let outcome = (|| -> Result<(PathBuf, u64)> {
        if !folder.is_dir() {
            return Err(UserError::Invalid("[backup:folder-missing]".into()));
        }
        let store = app.try_state::<UserStore>().ok_or_else(|| UserError::Unavailable("user data".into()))?;
        // On quit never the modules (possibly GBs; the exit waits at most `QUIT_LIMIT`).
        let inc = Include { settings: true, sessions: true, slides: true, shows: true, books: true, modules: st.config.modules && !quit };
        let target = folder.join(autobackup::file_name(now, &st.install_id));
        let settings = JOBS.settings.lock().clone();
        let mode = if quit { Mode::Quit } else { Mode::Auto };
        let bytes = write_and_verify(app, &store, &target, inc, settings, password.as_deref().map(String::as_str), mode)?;
        // A backup on quit is not read back: it never makes an older, checked one go (the next
        // automatic backup tidies up).
        if !quit {
            autobackup::prune(&folder, st.config.keep, &st.install_id)?;
        }
        Ok((target, bytes))
    })();
    // Reload: the user may have changed the settings meanwhile.
    let mut fresh = autobackup::load(&dir);
    let r = match outcome {
        Ok((path, bytes)) => {
            fresh.status = AutoStatus { last_at: Some(now), last_path: Some(path.to_string_lossy().into_owned()), last_bytes: Some(bytes), last_error: None, failed_at: None };
            Ok(())
        }
        Err(e) => {
            let text = e.to_string();
            fresh.status.last_error = Some(if quit && text.contains(fullbackup::CANCELLED) { QUIT_TIMEOUT.into() } else { text });
            fresh.status.failed_at = Some(now);
            Err(e)
        }
    };
    autobackup::save(&dir, &fresh)?;
    drop(_busy);
    let _ = app.emit(AUTO_EVENT, ());
    r
}

/// The UI hands over its settings and asks whether a backup is due; a due backup runs in the
/// background. Called at start and every half hour. Off the main thread: the first call may
/// delete a staged restore of several gigabytes, and every call reads the backup status files.
#[tauri::command]
pub async fn backup_auto_tick(app: AppHandle, settings: Option<Map<String, Value>>) -> Result<AutoView> {
    blocking(move || auto_tick(&app, settings)).await
}

fn auto_tick(app: &AppHandle, settings: Option<Map<String, Value>>) -> Result<AutoView> {
    if let Some(s) = settings {
        *JOBS.settings.lock() = Some(clean_settings(s));
    }
    let dir = data_dir(app)?;
    // the daily safety snapshot of user.db while the app runs (at start `UserStore::open` takes it)
    if let Some(store) = app.try_state::<UserStore>() {
        store.daily_snapshot();
    }
    // Leftovers of a restore that was interrupted (crash, power) go once per run.
    // Holding the job slot, so no restore can be staging meanwhile.
    if !STAGING_CLEANED.load(Ordering::SeqCst) {
        if let Ok(_busy) = Busy::take() {
            STAGING_CLEANED.store(true, Ordering::SeqCst);
            let _ = std::fs::remove_dir_all(dir.join(STAGING_DIR));
        }
    }
    let st = autobackup::load(&dir);
    if autobackup::is_due(&st.config, &st.status, now_ms()) && !JOBS.busy.load(Ordering::SeqCst) {
        let handle = app.clone();
        std::thread::spawn(move || {
            if let Err(e) = run_auto(&handle, false) {
                log::warn!("automatic backup failed: {e}");
            }
        });
    }
    Ok(view(&st))
}

/// Runs an automatic backup now (the "Back up now" button), waiting for it.
#[tauri::command]
pub async fn backup_auto_run_now(app: AppHandle, settings: Option<Map<String, Value>>) -> Result<AutoView> {
    if let Some(s) = settings {
        *JOBS.settings.lock() = Some(clean_settings(s));
    }
    blocking(move || {
        run_auto(&app, false)?;
        Ok(view(&autobackup::load(&data_dir(&app)?)))
    })
    .await
}

/// `RunEvent::ExitRequested` once the app really quits. When the automatic backup "on quit" is due
/// (and no other backup job runs), takes the exit over: returns `true` (the caller prevents the
/// exit), shows a small progress window and writes the backup in the background, without modules
/// and without the second read, cancelled after `QUIT_LIMIT`; then quits. Called again by that
/// quit, it returns `false`.
pub fn on_quit_requested<R: Runtime>(app: &AppHandle<R>) -> bool {
    if QUIT_STARTED.swap(true, Ordering::SeqCst) {
        return false;
    }
    let Ok(dir) = data_dir(app) else { return false };
    let st = autobackup::load(&dir);
    if !autobackup::due_on_quit(&st.config, &st.status, now_ms()) || JOBS.busy.load(Ordering::SeqCst) {
        return false;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let window = tauri::WebviewWindowBuilder::new(&handle, QUIT_WINDOW, tauri::WebviewUrl::App("backup-quit.html".into()))
            .on_new_window(crate::navlock::deny_new_window)
            .title("Socinus Studio")
            .inner_size(400.0, 150.0)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .always_on_top(true)
            .center()
            .build();
        if let Err(e) = window {
            log::warn!("progress window on quit: {e}");
        }
        let timer = handle.clone();
        let deadline = quit_deadline(QUIT_LIMIT, QUIT_GRACE, || JOBS.cancel.store(true, Ordering::SeqCst), move || timer.exit(0));
        if let Err(e) = run_auto(&handle, true) {
            log::warn!("automatic backup on quit: {e}");
        }
        // the backup returned: the timer ends without a second exit request
        drop(deadline);
        handle.exit(0);
    });
    true
}

/// The time limit of the backup on quit: after `limit` it runs `cancel`, after `grace` more it
/// runs `exit`. Dropping the returned guard (the backup returned) ends the timer without either,
/// so it can never cut short what runs after the backup.
fn quit_deadline(limit: Duration, grace: Duration, cancel: impl FnOnce() + Send + 'static, exit: impl FnOnce() + Send + 'static) -> std::sync::mpsc::Sender<()> {
    use std::sync::mpsc::RecvTimeoutError;
    let (done, wait) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        if !matches!(wait.recv_timeout(limit), Err(RecvTimeoutError::Timeout)) {
            return;
        }
        cancel();
        if matches!(wait.recv_timeout(grace), Err(RecvTimeoutError::Timeout)) {
            exit();
        }
    });
    done
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Security audit 2026-12: a backup name the save dialog did not confirm (extension added) is
    /// reserved as a new file and never replaces an existing one; a confirmed name is left alone.
    #[test]
    fn a_backup_never_replaces_a_name_the_dialog_did_not_confirm() {
        let dir = std::env::temp_dir().join(format!("ss-fullbackup-reserve-{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("Backup.szbak");
        std::fs::write(&old, b"keep").unwrap();
        let e = reserve(&old, true).err().expect("an existing file is refused").to_string();
        assert!(e.contains("[file-exists]"), "{e}");
        assert_eq!(std::fs::read(&old).unwrap(), b"keep");
        assert!(reserve(&old, false).unwrap().0.is_none(), "a confirmed name is not touched");
        let new = dir.join("New.szbak");
        let r = reserve(&new, true).unwrap();
        assert!(new.exists());
        r.release();
        assert!(!new.exists(), "a failed backup leaves no empty file");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Audit 0.4.2: the quit-backup timer ends when the backup returned (no cancel, no exit);
    /// only a backup that overruns is cancelled and, after the grace time, ended. No sleep races
    /// the timer: the timer reports cancel and exit on channels, and a channel whose closure the
    /// timer dropped unused (its thread ended) is disconnected; the times it must not reach are an
    /// hour away.
    #[test]
    fn the_quit_deadline_ends_with_the_backup() {
        use std::sync::mpsc::{channel, Receiver, RecvTimeoutError::Disconnected};
        const HOUR: Duration = Duration::from_secs(3600);
        let hang = crate::budget::scaled(Duration::from_secs(10));
        let start = |limit: Duration, grace: Duration| -> (std::sync::mpsc::Sender<()>, Receiver<()>, Receiver<()>) {
            let (cancel, cancelled) = channel();
            let (exit, exited) = channel();
            let guard = quit_deadline(
                limit,
                grace,
                move || {
                    let _ = cancel.send(());
                },
                move || {
                    let _ = exit.send(());
                },
            );
            (guard, cancelled, exited)
        };
        // The backup returned before the limit.
        let (guard, cancelled, exited) = start(HOUR, HOUR);
        drop(guard);
        assert_eq!(cancelled.recv_timeout(hang), Err(Disconnected), "returned in time: the timer does nothing");
        assert_eq!(exited.recv_timeout(hang), Err(Disconnected));
        // The backup overran the limit, then returned within the grace time.
        let (guard, cancelled, exited) = start(Duration::from_millis(10), HOUR);
        assert_eq!(cancelled.recv_timeout(hang), Ok(()), "overrun: cancelled");
        drop(guard);
        assert_eq!(exited.recv_timeout(hang), Err(Disconnected), "returned within the grace time: no exit");
        // A target that does not answer: the app ends anyway.
        let (guard, cancelled, exited) = start(Duration::from_millis(10), Duration::from_millis(10));
        assert_eq!(cancelled.recv_timeout(hang), Ok(()));
        assert_eq!(exited.recv_timeout(hang), Ok(()), "a target that does not answer: the app ends anyway");
        drop(guard);
    }

    /// QA 0.4.0 R2-N6: a backup path that is a FIFO fails at once instead of blocking.
    #[cfg(unix)]
    #[test]
    fn a_fifo_as_small_backup_fails_without_blocking() {
        let p = crate::fileio::test_support::fifo("full-backup");
        assert_eq!(crate::fileio::test_support::within_2s(move || read_small_backup(&p).is_err()), Some(true));
    }

    #[test]
    fn cloud_folder_names_are_readable() {
        assert_eq!(cloud_name("GoogleDrive-name@example.com"), "Google Drive");
        assert_eq!(cloud_name("OneDrive-Personal"), "OneDrive");
        assert_eq!(cloud_name("Dropbox"), "Dropbox");
    }

    #[test]
    fn only_sozzini_string_settings_are_kept() {
        let mut m = Map::new();
        m.insert("sozzini.settings".into(), Value::String("{}".into()));
        m.insert("other".into(), Value::String("x".into()));
        m.insert("sozzini.n".into(), Value::from(3));
        assert_eq!(clean_settings(m).keys().collect::<Vec<_>>(), vec!["sozzini.settings"]);
    }

    #[test]
    fn one_job_at_a_time() {
        let a = Busy::take().unwrap();
        assert!(matches!(Busy::take(), Err(UserError::Invalid(m)) if m == BUSY));
        drop(a);
        drop(Busy::take().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn free_space_of_the_temp_folder() {
        let (free, total) = space(&std::env::temp_dir()).unwrap();
        assert!(total > 0 && free <= total);
    }
}
