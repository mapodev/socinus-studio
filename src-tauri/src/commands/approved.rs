//! Files the user approved in this run, for every command that reads a file the UI names
//! (ADR 0009): chosen in a dialog Rust showed, dropped onto a workspace window (Rust sees the drop,
//! `windows::on_window_event`), opened with the app by the OS, or written by the app itself for the
//! user (the book builder's library copy). A script in the web view cannot add to this list, so it
//! cannot make Rust read any other file.
//!
//! One list serves every reader; each command accepts only its own kinds of file ([`lookup`]'s
//! `accept`, applied to the approved path). A path the UI hands back is matched by what it names,
//! not by its bytes: the same name can arrive composed or decomposed ("Trinität" as `a` + U+0308),
//! in another case, through `/private` or a linked folder. The command then reads the APPROVED path
//! (what the user chose), never the string it was given.

use std::collections::VecDeque;
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use unicode_normalization::UnicodeNormalization;

/// One approved file or folder. Approving never touches the file system (a drop is handled on the
/// main thread, and a network or iCloud folder may be slow); links and file identity are resolved
/// only for a lookup that found nothing by name.
#[derive(Debug, Clone)]
struct Grant {
    /// The path as the dialog, the drop or the OS gave it: what the commands read.
    path: PathBuf,
    /// [`key`] of `path`.
    key: String,
}

/// A bounded list of approved paths, most recent last.
pub struct Approved {
    list: Mutex<VecDeque<Grant>>,
    max: usize,
}

/// How a requested path matched an approved one (for the log; never the path itself).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Match {
    /// The same string.
    Exact,
    /// The same [`key`]: another Unicode form, case or spelling of the same path.
    Normalised,
    /// The same path once links are resolved (`/tmp` and `/private/tmp`, a linked folder).
    Canonical,
    /// The same file (device and inode) under another path with the same name (a firmlink such
    /// as `/System/Volumes/Data` on macOS, a bind mount).
    SameFile,
}

/// The normalised key of a path: composed Unicode (NFC), `/` as separator, `.` components and
/// repeated or trailing separators gone, a Windows verbatim prefix (`\\?\`) dropped, and the case
/// folded where file systems ignore it by default (macOS, Windows). `..` stays: only
/// [`std::fs::canonicalize`] may resolve it.
pub fn key(path: &Path) -> String {
    let mut out = String::new();
    for c in path.components() {
        match c {
            Component::Prefix(p) => match p.kind() {
                Prefix::Verbatim(s) => out.push_str(&s.to_string_lossy()),
                Prefix::VerbatimUNC(server, share) | Prefix::UNC(server, share) => {
                    out.push_str("//");
                    out.push_str(&server.to_string_lossy());
                    out.push('/');
                    out.push_str(&share.to_string_lossy());
                }
                Prefix::VerbatimDisk(d) | Prefix::Disk(d) => {
                    out.push(char::from(d));
                    out.push(':');
                }
                Prefix::DeviceNS(s) => {
                    out.push_str("//./");
                    out.push_str(&s.to_string_lossy());
                }
            },
            Component::RootDir => out.push('/'),
            Component::CurDir => {}
            Component::ParentDir | Component::Normal(_) => {
                if !out.is_empty() && !out.ends_with('/') {
                    out.push('/');
                }
                out.push_str(&c.as_os_str().to_string_lossy());
            }
        }
    }
    let nfc: String = out.nfc().collect();
    if cfg!(any(target_os = "macos", windows)) {
        nfc.chars().flat_map(char::to_lowercase).collect()
    } else {
        nfc
    }
}

/// A path on this computer: no network share (`\\server\share`, `//server/share`, `\\?\UNC\…`) and
/// no device namespace. A verbatim drive path (`\\?\C:\…`, as [`std::fs::canonicalize`] returns
/// on Windows) is a local drive. The file system is never asked about anything else: on Windows,
/// merely looking at a share opens a network session with the user's credentials.
pub fn local(path: &Path) -> bool {
    match path.components().next() {
        Some(Component::Prefix(p)) => matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)),
        _ => {
            let s = path.to_string_lossy();
            !(s.starts_with("\\\\") || s.starts_with("//"))
        }
    }
}

/// [`key`] of the last component alone (the file or folder name).
fn name_key(path: &Path) -> Option<String> {
    path.file_name().map(|n| key(Path::new(n)))
}

/// Device and inode of the file `path` names.
#[cfg(unix)]
fn file_id(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).ok().map(|m| (m.dev(), m.ino()))
}

#[cfg(not(unix))]
fn file_id(_path: &Path) -> Option<(u64, u64)> {
    None
}

impl Approved {
    pub const fn new(max: usize) -> Approved {
        Approved { list: Mutex::new(VecDeque::new()), max }
    }

    /// Approves the absolute paths among `paths` (most recent last; the oldest fall out).
    pub fn approve(&self, paths: &[PathBuf]) {
        let grants: Vec<Grant> = paths.iter().filter(|p| p.is_absolute()).map(|p| Grant { path: p.clone(), key: key(p) }).collect();
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        for g in grants {
            list.retain(|q| q.path != g.path);
            if list.len() >= self.max {
                list.pop_front();
            }
            list.push_back(g);
        }
    }

    /// The approved path that `path` names, if `accept` takes it, and how it matched: the same
    /// string, the same normalised [`key`], the same path once links are resolved, or the same file.
    /// The file system is consulted only for a local path ([`local`]) that matched nothing by its
    /// key but has the name of an approved file, so a script cannot make Rust touch a network share
    /// or probe arbitrary paths. A path whose folder names nothing matches nothing; its file name
    /// counts by its key (as on a file system that keeps both Unicode forms apart).
    pub fn find(&self, path: &str, accept: impl Fn(&Path) -> bool) -> Option<(PathBuf, Match)> {
        let wanted = Path::new(path);
        if !wanted.is_absolute() {
            return None;
        }
        let list: Vec<Grant> = {
            let list = self.list.lock().unwrap_or_else(|e| e.into_inner());
            list.iter().rev().filter(|g| accept(&g.path)).cloned().collect()
        };
        if list.is_empty() {
            return None;
        }
        if let Some(g) = list.iter().find(|g| g.path == wanted) {
            return Some((g.path.clone(), Match::Exact));
        }
        let k = key(wanted);
        if let Some(g) = list.iter().find(|g| g.key == k) {
            return Some((g.path.clone(), Match::Normalised));
        }
        if !local(wanted) {
            return None;
        }
        let name = name_key(wanted)?;
        let same_name: Vec<&Grant> = list.iter().filter(|g| name_key(&g.path).as_deref() == Some(name.as_str())).collect();
        if same_name.is_empty() {
            return None;
        }
        // Links are resolved in the folder; the name is compared by its key. A file system that
        // keeps names as written (ext4: a name composed and decomposed are two names) has no file
        // under the other Unicode form, so only the folder can be resolved for it.
        let real = match std::fs::canonicalize(wanted) {
            Ok(r) => key(&r),
            Err(_) => key(&std::fs::canonicalize(wanted.parent()?).ok()?.join(wanted.file_name()?)),
        };
        if let Some(g) = same_name.iter().find(|g| g.key == real || (local(&g.path) && std::fs::canonicalize(&g.path).is_ok_and(|r| key(&r) == real))) {
            return Some((g.path.clone(), Match::Canonical));
        }
        let id = file_id(wanted)?;
        same_name.iter().find(|g| local(&g.path) && file_id(&g.path) == Some(id)).map(|g| (g.path.clone(), Match::SameFile))
    }

    /// Number of approved paths.
    pub fn len(&self) -> usize {
        self.list.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Nothing approved yet.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Approved paths kept per run (dialog choices, drops, files opened with the app).
const MAX_APPROVED: usize = 1024;

/// The approved files and folders of this run.
static FILES: Approved = Approved::new(MAX_APPROVED);

/// Approves files or folders the user chose in a dialog Rust showed, dropped onto a workspace
/// window or opened with the app, or that the app wrote for the user (absolute paths only).
pub fn approve(paths: &[PathBuf]) {
    FILES.approve(paths);
}

/// The approved path that `path` names, if `accept` takes it (see [`Approved::find`]). Logs how a
/// path that came back in another form was matched, and a miss (never the path itself).
pub fn lookup(path: &str, accept: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    match FILES.find(path, accept) {
        Some((p, how)) => {
            if how != Match::Exact {
                log::info!("approved file matched by {how:?}: the path came back in another form");
            }
            Some(p)
        }
        None => {
            log::warn!("file not approved in this run ({} approved, absolute: {})", FILES.len(), Path::new(path).is_absolute());
            None
        }
    }
}

/// An open dialog that starts at `hint`, a file or folder the UI names (a file to choose again):
/// in that folder, with the file preselected if `accept` takes its kind (a kind this dialog opens;
/// any other file only sets the folder, so a script cannot put an unrelated file one click away).
/// Only sets where the dialog opens; nothing is read or approved until the user chooses. A relative
/// hint, or one on a network share ([`local`]), changes nothing.
pub fn start_at<R: tauri::Runtime>(dialog: tauri_plugin_dialog::FileDialogBuilder<R>, hint: Option<&str>, accept: impl Fn(&Path) -> bool) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    let Some(hint) = hint.map(Path::new).filter(|p| p.is_absolute() && local(p)) else {
        return dialog;
    };
    if hint.is_dir() {
        return dialog.set_directory(hint);
    }
    let folder = hint.parent().filter(|d| d.is_dir());
    if !accept(hint) || !hint.is_file() {
        return match folder {
            Some(dir) => dialog.set_directory(dir),
            None => dialog,
        };
    }
    // macOS: an open panel has no name field (a preset name is ignored), but a panel whose folder
    // is the file itself opens that folder with the file selected, so one click on "Open" adds it.
    if cfg!(target_os = "macos") {
        return dialog.set_directory(hint);
    }
    match (folder, hint.file_name()) {
        (Some(dir), Some(name)) => dialog.set_directory(dir).set_file_name(name.to_string_lossy()),
        _ => dialog,
    }
}

/// One-time tickets for files the user chose in a save dialog Rust showed ([`save_target`]):
/// commands that write a file take a ticket, never a path, so a script in the web view cannot make
/// them write anywhere (QA 0.4.0 R2-N7). A ticket is for one kind of file, used once, and expires.
pub struct SaveTickets {
    list: Mutex<Vec<Ticket>>,
}

struct Ticket {
    id: String,
    kind: &'static str,
    path: PathBuf,
    issued: Instant,
}

/// How long a ticket stays valid (the PDF of a long book renders after the dialog closed).
pub const TICKET_TTL: Duration = Duration::from_secs(600);
/// Tickets kept at most (older ones fall out).
const MAX_TICKETS: usize = 16;

impl SaveTickets {
    pub const fn new() -> SaveTickets {
        SaveTickets { list: Mutex::new(Vec::new()) }
    }

    /// A new ticket for writing `path` as a file of `kind`.
    pub fn issue(&self, kind: &'static str, path: PathBuf) -> String {
        self.issue_at(kind, path, Instant::now())
    }

    fn issue_at(&self, kind: &'static str, path: PathBuf, now: Instant) -> String {
        let id = format!("{:032x}", rand::random::<u128>());
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        list.retain(|t| now.saturating_duration_since(t.issued) < TICKET_TTL);
        if list.len() >= MAX_TICKETS {
            list.remove(0);
        }
        list.push(Ticket { id: id.clone(), kind, path, issued: now });
        id
    }

    /// The path of a valid ticket for `kind`; the ticket is used up. Anything else (a path, an
    /// unknown, used, expired ticket or one for another kind of file) is `None`.
    pub fn redeem(&self, ticket: &str, kind: &str) -> Option<PathBuf> {
        self.redeem_at(ticket, kind, Instant::now())
    }

    fn redeem_at(&self, ticket: &str, kind: &str, now: Instant) -> Option<PathBuf> {
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        let i = list.iter().position(|t| t.id == ticket && t.kind == kind)?;
        let t = list.remove(i);
        (now.saturating_duration_since(t.issued) < TICKET_TTL).then_some(t.path)
    }
}

/// The save tickets of this run.
pub static SAVE_TICKETS: SaveTickets = SaveTickets::new();

/// File kinds a save ticket can be issued for: (kind, extension, filter label).
const SAVE_KINDS: [(&str, &str, &str); 6] = [
    ("pdf", "pdf", "PDF"),
    ("md", "md", "Markdown"),
    ("png", "png", "PNG"),
    ("csv", "csv", "CSV"),
    ("json", "json", "JSON"),
    ("epub", "epub", "EPUB"),
];

/// Text file kinds [`save_text_file`] writes.
const TEXT_KINDS: [&str; 3] = ["md", "csv", "json"];
/// Largest text file [`save_text_file`] writes.
pub const MAX_TEXT_FILE_BYTES: usize = 8 * 1024 * 1024;

/// A file the user chose to save to: the ticket for the writing command, the path for the status.
#[derive(serde::Serialize)]
pub struct SaveTarget {
    pub ticket: String,
    pub path: String,
}

/// Shows the save dialog for a file of `kind` (`pdf`, `md`, `png`, `csv`, `json`, `epub`) named `name`; returns a ticket
/// for that file, `None` if the dialog was cancelled. The dialog waits on the blocking pool: held
/// open for minutes, it must not occupy an async runtime worker.
#[tauri::command]
pub async fn save_target(app: tauri::AppHandle, kind: String, name: String) -> Result<Option<SaveTarget>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (kind, ext, label) = SAVE_KINDS.into_iter().find(|(k, _, _)| *k == kind).ok_or_else(|| format!("unknown file kind {kind}"))?;
    let file = crate::commands::cite::safe_file_name(&name, ext);
    let dialog = app.dialog().file().add_filter(label, &[ext]).set_file_name(file);
    #[cfg(debug_assertions)]
    let dialog = match std::env::var_os("SOZZINI_QA_DIR").and_then(|dir| qa_save_folder(Path::new(&dir))) {
        Some(folder) => dialog.set_directory(folder),
        None => dialog,
    };
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file()).await.map_err(|e| e.to_string())?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    if !path.is_absolute() {
        return Err("the target must be an absolute path".into());
    }
    let shown = path.to_string_lossy().into_owned();
    Ok(Some(SaveTarget { ticket: SAVE_TICKETS.issue(kind, path), path: shown }))
}

/// Debug builds with the QA hook (`qahook.rs`): `save-folder.txt` in its folder names the folder the
/// next save dialog opens in, so a test run writes neither to the user's folders nor to a place
/// the app may not write to. Read once, then removed.
#[cfg(debug_assertions)]
fn qa_save_folder(qa: &Path) -> Option<PathBuf> {
    let file = qa.join("save-folder.txt");
    let folder = std::fs::read_to_string(&file).ok()?;
    let _ = std::fs::remove_file(&file);
    Some(PathBuf::from(folder.trim())).filter(|p| p.is_absolute() && p.is_dir())
}

/// The path a text export of `kind` is written to: the file of a valid ticket for that kind, with
/// the kind's extension. An extension the dialog dropped is added; a file of that new name is never
/// replaced (the dialog confirmed overwriting the chosen file only).
/// The second value says the file must be new (an extension was added).
fn text_target(ticket: &str, kind: &str, content_len: usize) -> Result<(PathBuf, bool), String> {
    if !TEXT_KINDS.contains(&kind) {
        return Err(format!("unknown text file kind {kind}"));
    }
    if content_len > MAX_TEXT_FILE_BYTES {
        return Err("[export-too-large] the export is too large".into());
    }
    let path = SAVE_TICKETS.redeem(ticket, kind).ok_or_else(|| "[save-ticket] choose the file again".to_string())?;
    Ok(with_extension(path, kind))
}

/// The file a save dialog returned, with the extension `ext`. An extension the dialog dropped (a
/// name typed without it, on systems whose dialog does not add it) is added; the second value
/// then says the file must be new: the dialog confirmed overwriting the name it showed, not the
/// one with the extension ([`write_target`]).
pub fn with_extension(mut path: PathBuf, ext: &str) -> (PathBuf, bool) {
    let fresh = path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case(ext)) != Some(true);
    if fresh {
        path.set_extension(ext);
    }
    (path, fresh)
}

/// Writes an export to the file of a save dialog. A `fresh` name ([`with_extension`]) is created,
/// never replaced (`[file-exists] <path>`, no check-then-write race). `commit` runs once the file
/// is open and before anything is written (e.g. counting the export with the guard); if it fails,
/// the file is left as it was (a new one is removed again).
pub fn write_target(path: &Path, fresh: bool, bytes: &[u8], commit: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .create_new(fresh)
        .truncate(false)
        .open(path)
        .map_err(|e| if e.kind() == std::io::ErrorKind::AlreadyExists { format!("[file-exists] {}", path.display()) } else { e.to_string() })?;
    if let Err(e) = commit() {
        drop(file);
        if fresh {
            let _ = std::fs::remove_file(path);
        }
        return Err(e);
    }
    file.set_len(0).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())
}

/// Writes a share file (`.szchain`, topic paths) to the path a native save dialog returned, by the
/// same rule as every other export: the extension is added when the dialog dropped it (or gave
/// another one), and such a name is created, never replaced (`[file-exists] <path>`), because the
/// dialog confirmed overwriting only the name it showed. A name the dialog showed with the
/// extension was confirmed by the dialog itself and is replaced. Returns the written path.
pub fn write_dialog_file(path: PathBuf, ext: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let (path, fresh) = with_extension(path, ext);
    write_target(&path, fresh, bytes, || Ok(()))?;
    Ok(path)
}

/// Writes a text export (Markdown, CSV, JSON) to the file of a save ticket ([`save_target`]); a
/// path from the UI is never written to. The caller built `content` from references and from
/// texts the export guard granted (`user_export_quotes`); returns the written path. Async with the
/// write on the blocking pool: a sync command runs on the main thread, and writing up to
/// [`MAX_TEXT_FILE_BYTES`] to a slow (network, cloud) folder froze every window.
#[tauri::command]
pub async fn save_text_file(ticket: String, kind: String, content: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || write_text_file(&ticket, &kind, &content)).await.map_err(|e| e.to_string())?
}

fn write_text_file(ticket: &str, kind: &str, content: &str) -> Result<String, String> {
    let (path, fresh) = text_target(ticket, kind, content.len())?;
    write_target(&path, fresh, content.as_bytes(), || Ok(()))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_ticket_is_for_one_kind_once_and_expires() {
        let tickets = SaveTickets::new();
        let dir = std::env::temp_dir();
        let t0 = Instant::now();
        let a = tickets.issue_at("pdf", dir.join("a.pdf"), t0);
        // A path or an unknown ticket is no ticket.
        assert!(tickets.redeem_at(dir.join("a.pdf").to_str().unwrap(), "pdf", t0).is_none());
        assert!(tickets.redeem_at("0123", "pdf", t0).is_none());
        // Another kind of file is refused and does not use the ticket up.
        assert!(tickets.redeem_at(&a, "png", t0).is_none());
        assert_eq!(tickets.redeem_at(&a, "pdf", t0), Some(dir.join("a.pdf")));
        assert!(tickets.redeem_at(&a, "pdf", t0).is_none(), "used once");
        let late = tickets.issue_at("md", dir.join("b.md"), t0);
        assert!(tickets.redeem_at(&late, "md", t0 + TICKET_TTL).is_none(), "expired");
        // Bounded: the oldest of many falls out.
        let first = tickets.issue_at("png", dir.join("0.png"), t0);
        let rest: Vec<String> = (1..=MAX_TICKETS).map(|i| tickets.issue_at("png", dir.join(format!("{i}.png")), t0)).collect();
        assert!(tickets.redeem_at(&first, "png", t0).is_none());
        assert!(rest.iter().all(|t| tickets.redeem_at(t, "png", t0).is_some()));
    }

    #[cfg(debug_assertions)]
    #[test]
    fn a_test_run_names_the_folder_of_the_next_save_dialog_once() {
        let qa = std::env::temp_dir().join(format!("ss-qa-save-{}", rand::random::<u32>()));
        std::fs::create_dir_all(&qa).unwrap();
        assert_eq!(qa_save_folder(&qa), None, "no request");
        std::fs::write(qa.join("save-folder.txt"), format!("{}\n", qa.display())).unwrap();
        assert_eq!(qa_save_folder(&qa), Some(qa.clone()));
        assert_eq!(qa_save_folder(&qa), None, "read once");
        for bad in ["relative", "/no/such/folder"] {
            std::fs::write(qa.join("save-folder.txt"), bad).unwrap();
            assert_eq!(qa_save_folder(&qa), None, "{bad}");
        }
        std::fs::remove_dir_all(&qa).unwrap();
    }

    #[test]
    fn a_text_export_needs_a_ticket_of_its_kind_and_a_text_kind() {
        let dir = std::env::temp_dir().join(format!("ss-text-{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let csv = SAVE_TICKETS.issue("csv", dir.join("list.csv"));
        assert!(write_text_file(&csv, "json", "x").is_err(), "other kind");
        assert_eq!(write_text_file(&csv, "csv", "a;b\n").unwrap(), dir.join("list.csv").to_string_lossy());
        assert_eq!(std::fs::read_to_string(dir.join("list.csv")).unwrap(), "a;b\n");
        assert!(write_text_file(&csv, "csv", "again").is_err(), "used once");
        let png = SAVE_TICKETS.issue("png", dir.join("x.png"));
        assert!(write_text_file(&png, "png", "x").is_err(), "no text kind");
        let big = SAVE_TICKETS.issue("md", dir.join("big.md"));
        assert!(write_text_file(&big, "md", &"x".repeat(MAX_TEXT_FILE_BYTES + 1)).is_err(), "too large");
        // A dropped extension is added, but an existing file of that name is not replaced.
        std::fs::write(dir.join("taken.json"), "keep").unwrap();
        let json = SAVE_TICKETS.issue("json", dir.join("taken"));
        assert!(write_text_file(&json, "json", "{}").is_err());
        assert_eq!(std::fs::read_to_string(dir.join("taken.json")).unwrap(), "keep");
        let fresh = SAVE_TICKETS.issue("json", dir.join("fresh"));
        assert_eq!(write_text_file(&fresh, "json", "{}").unwrap(), dir.join("fresh.json").to_string_lossy());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Audit F9: share files from a native save dialog follow the export rule: a name the dialog
    /// confirmed (with the extension) is replaced, a name it did not show (extension added or
    /// changed) is never overwritten silently.
    #[test]
    fn dialog_share_files_never_replace_a_name_the_dialog_did_not_confirm() {
        let dir = std::env::temp_dir().join(format!("ss-share-{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        // Extension dropped: added, and a fresh file is written.
        assert_eq!(write_dialog_file(dir.join("Chain"), "szchain", b"one").unwrap(), dir.join("Chain.szchain"));
        assert_eq!(std::fs::read(dir.join("Chain.szchain")).unwrap(), b"one");
        // The same dropped-extension name again: the existing file is kept.
        let e = write_dialog_file(dir.join("Chain"), "szchain", b"two").unwrap_err();
        assert!(e.starts_with("[file-exists]") && e.contains("Chain.szchain"), "{e}");
        assert_eq!(std::fs::read(dir.join("Chain.szchain")).unwrap(), b"one");
        // Another extension typed: replaced by ours, and never over an existing file either.
        std::fs::write(dir.join("Path.sztopic"), b"keep").unwrap();
        assert!(write_dialog_file(dir.join("Path.txt"), "sztopic", b"x").unwrap_err().starts_with("[file-exists]"));
        assert_eq!(std::fs::read(dir.join("Path.sztopic")).unwrap(), b"keep");
        assert!(!dir.join("Path.txt").exists());
        // The name the dialog showed and confirmed: replaced (shorter content leaves no tail).
        assert_eq!(write_dialog_file(dir.join("Chain.SZCHAIN"), "szchain", b"2").unwrap(), dir.join("Chain.SZCHAIN"));
        assert_eq!(std::fs::read(dir.join("Chain.SZCHAIN")).unwrap(), b"2");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Security audit 2026-12: every command that writes to a native save dialog's file decides
    /// "new or confirmed" with `with_extension` (`write_dialog_file`, `write_target`), never by
    /// adding the extension by hand and writing over whatever has that name.
    #[test]
    fn save_dialog_commands_never_add_the_extension_by_hand() {
        let files = [
            ("audit.rs", include_str!("audit.rs")),
            ("crosslinks.rs", include_str!("crosslinks.rs")),
            ("fullbackup.rs", include_str!("fullbackup.rs")),
            ("pack.rs", include_str!("pack.rs")),
            ("slides.rs", include_str!("slides.rs")),
            ("topicpaths.rs", include_str!("topicpaths.rs")),
            ("user.rs", include_str!("user.rs")),
        ];
        for (name, src) in files {
            let code = src.split("#[cfg(test)]").next().unwrap_or(src);
            assert!(code.contains("blocking_save_file"), "{name} no longer shows a save dialog; update this list");
            assert!(!code.contains(".set_extension("), "{name}: an extension added by hand replaces a file the dialog did not confirm");
        }
    }

    /// An export file is written only after its charge passed; a failed charge leaves an existing
    /// file untouched and creates no new one.
    #[test]
    fn write_target_commits_before_writing() {
        let dir = std::env::temp_dir().join(format!("ss-target-{}", rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let old = dir.join("old.pdf");
        std::fs::write(&old, "keep").unwrap();
        assert_eq!(write_target(&old, false, b"new", || Err("[export-pause:3] x".into())).unwrap_err(), "[export-pause:3] x");
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "keep");
        write_target(&old, false, b"new", || Ok(())).unwrap();
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "new", "the dialog confirmed replacing it");
        let fresh = dir.join("fresh.pdf");
        assert!(write_target(&fresh, true, b"x", || Err("no".into())).is_err());
        assert!(!fresh.exists(), "a failed charge leaves no empty file");
        let err = write_target(&old, true, b"x", || Ok(())).unwrap_err();
        assert!(err.starts_with("[file-exists]"), "{err}");
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "new");
        assert_eq!(with_extension(dir.join("Predigt"), "pdf"), (dir.join("Predigt.pdf"), true));
        assert_eq!(with_extension(dir.join("a.PDF"), "pdf"), (dir.join("a.PDF"), false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn absolute_paths_are_approved_each_command_takes_its_kinds_and_the_list_is_bounded() {
        let list = Approved::new(3);
        let dir = std::env::temp_dir().join("approved-bounded");
        let (a, b) = (dir.join("a.md"), dir.join("b.txt"));
        list.approve(&[a.clone(), b.clone(), PathBuf::from("rel.md")]);
        let md = |p: &Path| p.extension().is_some_and(|e| e == "md");
        assert_eq!(list.find(a.to_str().unwrap(), md), Some((a.clone(), Match::Exact)));
        assert!(list.find(b.to_str().unwrap(), md).is_none(), "approved, but not a kind this command reads");
        assert!(list.find(b.to_str().unwrap(), |_| true).is_some());
        assert!(list.find("rel.md", |_| true).is_none(), "relative paths are never approved");
        assert!(list.find(dir.join("other.md").to_str().unwrap(), |_| true).is_none());
        let more: Vec<PathBuf> = (0..3).map(|i| dir.join(format!("m{i}.md"))).collect();
        list.approve(&more);
        assert_eq!(list.len(), 3);
        assert!(list.find(a.to_str().unwrap(), |_| true).is_none(), "the oldest falls out");
        assert!(more.iter().all(|p| list.find(p.to_str().unwrap(), |_| true).is_some()));
    }

    /// An absolute path on this platform for a fixture written with `/` (`/Users/t/a.docx`): on
    /// Windows a path without a drive is not absolute, so it gets one (`C:/Users/t/a.docx`).
    fn abs(path: &str) -> String {
        if cfg!(windows) {
            format!("C:{path}")
        } else {
            path.to_string()
        }
    }

    /// A scratch folder with the given files (created empty).
    fn scratch(name: &str, files: &[&str]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("approved-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for f in files {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        dir
    }

    #[test]
    fn a_path_in_another_unicode_form_or_spelling_is_the_approved_file() {
        // The tester's folder and file names (0.3.1, Intel Mac), approved decomposed, asked composed
        // and the other way round; the command gets the approved path back.
        let nfd: String = abs("/Users/t/ARTIEKLN UND BÜCHER/Bibel Projekt/Trinität/Studium Trójcy Świętej – notatki.docx").nfd().collect();
        let nfc: String = nfd.nfc().collect();
        assert_ne!(nfd, nfc);
        let list = Approved::new(8);
        list.approve(&[PathBuf::from(&nfd)]);
        assert_eq!(list.find(&nfc, |_| true), Some((PathBuf::from(&nfd), Match::Normalised)));
        assert_eq!(list.find(&nfd, |_| true), Some((PathBuf::from(&nfd), Match::Exact)));
        let list = Approved::new(8);
        list.approve(&[PathBuf::from(&nfc)]);
        assert_eq!(list.find(&nfd, |_| true), Some((PathBuf::from(&nfc), Match::Normalised)));
        // `.`, doubled and trailing separators are spelling, `..` is not.
        let list = Approved::new(8);
        list.approve(&[PathBuf::from(abs("/Users/t/Docs/a.docx"))]);
        for same in ["/Users/t/./Docs//a.docx", "/Users/t/Docs/a.docx/"].map(abs) {
            assert!(list.find(&same, |_| true).is_some(), "{same}");
        }
        assert!(list.find(&abs("/Users/t/Docs/x/../a.docx"), |_| true).is_none(), "`..` resolves only on disk (and x does not exist)");
        assert_eq!(key(Path::new("/A/B.DOCX")) == key(Path::new("/a/b.docx")), cfg!(any(target_os = "macos", windows)));
        #[cfg(windows)]
        {
            // Backslashes, a lower-case drive and a verbatim prefix are spellings of the same path.
            for same in ["c:\\users\\T\\Docs\\A.docx", "\\\\?\\C:\\Users\\t\\Docs\\a.docx"] {
                assert_eq!(list.find(same, |_| true), Some((PathBuf::from(abs("/Users/t/Docs/a.docx")), Match::Normalised)), "{same}");
            }
        }
    }

    #[test]
    fn a_path_through_a_link_or_to_the_same_file_is_the_approved_file() {
        let dir = scratch("links", &["Predigt.docx", "Andere.docx"]);
        let doc = dir.join("Predigt.docx");
        let list = Approved::new(8);
        list.approve(std::slice::from_ref(&doc));
        // The canonical path (on macOS the temp folder lies behind /private).
        let real = std::fs::canonicalize(&doc).unwrap();
        let got = list.find(real.to_str().unwrap(), |_| true).unwrap();
        assert_eq!(got.0, doc);
        // Windows: the canonical path carries a verbatim prefix (`\\?\C:\…`), which the key drops.
        assert!(matches!(got.1, Match::Exact | Match::Normalised | Match::Canonical), "{got:?}");
        #[cfg(unix)]
        {
            // A linked folder, and a second (hard) link of the same file.
            let linked = dir.with_extension("link");
            let _ = std::fs::remove_file(&linked);
            std::os::unix::fs::symlink(&dir, &linked).unwrap();
            assert_eq!(list.find(linked.join("Predigt.docx").to_str().unwrap(), |_| true), Some((doc.clone(), Match::Canonical)));
            // The same file (a second hard link) under the same name elsewhere; under another name
            // the file system is not asked at all.
            std::fs::create_dir_all(dir.join("sub")).unwrap();
            std::fs::hard_link(&doc, dir.join("sub").join("Predigt.docx")).unwrap();
            assert_eq!(list.find(dir.join("sub").join("Predigt.docx").to_str().unwrap(), |_| true), Some((doc.clone(), Match::SameFile)));
            std::fs::hard_link(&doc, dir.join("Kopie.docx")).unwrap();
            assert!(list.find(dir.join("Kopie.docx").to_str().unwrap(), |_| true).is_none());
            std::os::unix::fs::symlink(&doc, dir.join("Alias.docx")).unwrap();
            assert!(list.find(dir.join("Alias.docx").to_str().unwrap(), |_| true).is_none());
            // Approved through the link, asked for the real path.
            let list = Approved::new(8);
            list.approve(&[linked.join("Predigt.docx")]);
            assert_eq!(list.find(real.to_str().unwrap(), |_| true), Some((linked.join("Predigt.docx"), Match::Canonical)));
            let _ = std::fs::remove_file(&linked);
        }
        #[cfg(unix)]
        {
            // A decomposed name through a linked folder, asked composed: ext4 keeps the two forms
            // apart (no file under the composed name), APFS does not; both find the approved file.
            let nfd: String = "Trinität.docx".nfd().collect();
            std::fs::write(dir.join(&nfd), b"x").unwrap();
            let list = Approved::new(8);
            list.approve(&[dir.join(&nfd)]);
            let linked = dir.with_extension("nfc-link");
            let _ = std::fs::remove_file(&linked);
            std::os::unix::fs::symlink(&dir, &linked).unwrap();
            assert_eq!(list.find(linked.join("Trinität.docx").to_str().unwrap(), |_| true), Some((dir.join(&nfd), Match::Canonical)));
            assert!(list.find(linked.join("missing").join("Trinität.docx").to_str().unwrap(), |_| true).is_none(), "a folder that names nothing");
            let _ = std::fs::remove_file(&linked);
        }
        // Another file in the same folder, or a path that names nothing, stays unapproved.
        assert!(list.find(dir.join("Andere.docx").to_str().unwrap(), |_| true).is_none());
        assert!(list.find(dir.join("missing.docx").to_str().unwrap(), |_| true).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test]
    fn a_network_path_is_matched_by_its_key_only_and_never_looked_up() {
        assert!(local(Path::new("/Users/t/a.docx")));
        assert!(!local(Path::new("//server/share/a.docx")));
        assert!(!local(Path::new("\\\\server\\share\\a.docx")));
        #[cfg(windows)]
        {
            assert!(local(Path::new("C:\\Users\\t\\a.docx")));
            assert!(!local(Path::new("\\\\?\\UNC\\server\\share\\a.docx")));
            assert!(!local(Path::new("\\\\.\\PhysicalDrive0")));
            // What canonicalize returns for a local file (also behind an 8.3 short name).
            assert!(local(Path::new("\\\\?\\C:\\Users\\t\\a.docx")));
        }
        let list = Approved::new(4);
        list.approve(&[PathBuf::from(abs("/Users/t/a.docx"))]);
        assert!(list.find(&abs("/Users/t/a.docx"), |_| true).is_some());
        assert!(list.find("//server/share/a.docx", |_| true).is_none());
        assert!(list.find("\\\\server\\share\\a.docx", |_| true).is_none());
    }
}
