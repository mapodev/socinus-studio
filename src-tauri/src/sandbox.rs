//! The App Sandbox of the Mac App Store edition (`docs/STORES.md`): folders the user picked stay
//! usable after a restart.
//!
//! In the sandbox a folder or file the user picks in an open panel (or drops, or opens with the
//! app) is reachable only until the app quits. A feature that keeps such a place in its settings
//! (the sync folder, the Markdown mirror, automatic backups, Live Studio recordings, the source
//! file of a personal book) calls [`remember`] right after the pick, while the access exists: that
//! stores a security-scoped bookmark in `folder-access.json` of the data folder. At the next start
//! [`restore`] resolves every bookmark and starts accessing it for the whole run, before sync,
//! mirror and backups run.
//!
//! - A bookmark the system reports as stale is written again from the resolved place. If the place
//!   moved (another path), the feature still names the old path: [`problems`] reports it as moved,
//!   and the UI asks the user to choose it again (`sandbox_status`, `FolderAccessNotice`).
//! - A bookmark that no longer resolves (folder deleted, disk not connected) is kept for the next
//!   start and reported as unavailable.
//! - Outside the sandbox (the website editions, Windows, Linux) every function here does nothing:
//!   [`active`] is false, no file is written.
//!
//! Only the commands that showed the dialog call [`remember`], with the path the dialog returned;
//! nothing the web view sends can add a place.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

/// File in the app data folder (inside the container) with the bookmarks.
pub const FILE: &str = "folder-access.json";

/// Keys of the places kept by the features; personal book sources use [`book_key`].
pub const SYNC: &str = "sync";
pub const MIRROR: &str = "mirror";
pub const BACKUP: &str = "backup";
pub const RECORDINGS: &str = "recordings";

/// At most this many silent entries (book sources); the oldest go first.
const MAX_SILENT: usize = 500;

/// Whether this process runs in the App Sandbox. macOS sets `APP_SANDBOX_CONTAINER_ID` for every
/// sandboxed process (the app and the `--mcp`/`--pdf-text` processes of the same binary).
pub fn active() -> bool {
    #[cfg(target_os = "macos")]
    {
        static ACTIVE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ACTIVE.get_or_init(|| std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some_and(|v| !v.is_empty()))
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// The command snapd puts on the PATH for our snap. The program file inside the snap cannot be
/// started from outside: it needs the libraries and the data folder snapd gives it.
pub const SNAP_COMMAND: &str = "/snap/bin/socinus-studio";

/// Whether snapd runs this process as our own snap (Snap Store edition, `docs/STORES.md`). The snap
/// holds the program of the `.deb`, so it is told apart at run time.
pub fn in_snap() -> bool {
    cfg!(target_os = "linux") && is_our_snap(std::env::var("SNAP_NAME").ok().as_deref())
}

/// A `.deb` started from another snap (a terminal, an editor) inherits that snap's name.
fn is_our_snap(snap_name: Option<&str>) -> bool {
    snap_name == Some("socinus-studio")
}

/// The key of a personal book's source file.
pub fn book_key(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    format!("book:{}", hex::encode(&digest[..12]))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Stored {
    version: u32,
    entries: BTreeMap<String, Entry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Entry {
    /// The path the feature keeps (what the dialog returned).
    path: String,
    /// The bookmark data, hex.
    bookmark: String,
    /// A book source: never reported in the UI (the shelf shows the state of each book).
    #[serde(default)]
    silent: bool,
    /// Unix milliseconds of the pick.
    #[serde(default)]
    at: i64,
}

/// Why a remembered place cannot be used in this run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// The bookmark does not resolve (deleted, renamed beyond recognition, disk not connected) or
    /// the system refused access.
    Unavailable,
    /// The place was moved or renamed; the feature still names the old path.
    Moved,
    /// A feature names a place this edition was never given (settings restored from a backup of
    /// the website edition or of another computer): no bookmark exists for it
    /// (`commands::sandbox`).
    NotGranted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    /// [`SYNC`], [`MIRROR`], [`BACKUP`] or [`RECORDINGS`].
    pub key: String,
    /// The path the feature keeps.
    pub path: String,
    pub reason: Reason,
    /// For [`Reason::Moved`]: where the place is now.
    pub now: Option<String>,
}

/// Bookmarks of the system (macOS) or of a test.
trait Backend {
    /// A security-scoped bookmark of `path`; needs the access the pick gave.
    fn create(&self, path: &Path) -> Result<Vec<u8>, String>;
    /// Resolves `data` and starts accessing it: the place now, whether the system called the
    /// bookmark stale, and the handle that ends the access when dropped.
    fn open(&self, data: &[u8]) -> Result<(PathBuf, bool, Access), String>;
}

/// Access to one place for as long as it lives (dropping it ends the access).
struct Access(#[allow(dead_code)] Box<dyn Send + Sync>);

#[derive(Default)]
struct Run {
    /// Places opened in this run, by key.
    open: BTreeMap<String, Access>,
    problems: Vec<Problem>,
}

static RUN: Mutex<Option<Run>> = Mutex::new(None);
/// One read-modify-write of [`FILE`] at a time.
static FILE_LOCK: Mutex<()> = Mutex::new(());

fn load(data_dir: &Path) -> Stored {
    std::fs::read(data_dir.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(data_dir: &Path, stored: &Stored) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let bytes = serde_json::to_vec_pretty(stored).map_err(std::io::Error::other)?;
    crate::fileio::write_durable(&data_dir.join(FILE), &bytes)
}

/// Keeps access to `path` across restarts under `key` (replacing what the key held). `silent`:
/// a book source, not reported in the UI. Does nothing outside the sandbox. Failures are logged:
/// the feature works for this run either way.
pub fn remember(data_dir: &Path, key: &str, path: &Path, silent: bool) {
    if !active() {
        return;
    }
    #[cfg(target_os = "macos")]
    if let Err(e) = remember_with(&mac::System, data_dir, key, path, silent, crate::user::now_ms()) {
        log::warn!("folder access: {key} not kept for the next start: {e}");
    }
}

fn remember_with(backend: &dyn Backend, data_dir: &Path, key: &str, path: &Path, silent: bool, now: i64) -> Result<(), String> {
    let data = backend.create(path)?;
    let _file = FILE_LOCK.lock();
    let mut stored = load(data_dir);
    stored.version = 1;
    stored.entries.insert(key.to_string(), Entry { path: path.to_string_lossy().into_owned(), bookmark: hex::encode(data), silent, at: now });
    prune(&mut stored);
    save(data_dir, &stored).map_err(|e| e.to_string())?;
    let mut run = RUN.lock();
    let run = run.get_or_insert_with(Run::default);
    // The access of the old place under this key ends; the pick gave access to the new one.
    run.open.remove(key);
    run.problems.retain(|p| p.key != key);
    Ok(())
}

/// Drops the oldest silent entries beyond [`MAX_SILENT`].
fn prune(stored: &mut Stored) {
    let mut silent: Vec<(i64, String)> = stored.entries.iter().filter(|(_, e)| e.silent).map(|(k, e)| (e.at, k.clone())).collect();
    if silent.len() <= MAX_SILENT {
        return;
    }
    silent.sort();
    for (_, key) in silent.iter().take(silent.len() - MAX_SILENT) {
        stored.entries.remove(key);
    }
}

/// Forgets the place under `key` (the feature no longer uses it) and ends its access.
pub fn forget(data_dir: &Path, key: &str) {
    if !active() {
        return;
    }
    forget_in(data_dir, key);
}

fn forget_in(data_dir: &Path, key: &str) {
    {
        let _file = FILE_LOCK.lock();
        let mut stored = load(data_dir);
        if stored.entries.remove(key).is_some() {
            if let Err(e) = save(data_dir, &stored) {
                log::warn!("folder access: {key} not forgotten: {e}");
            }
        }
    }
    if let Some(run) = RUN.lock().as_mut() {
        run.open.remove(key);
        run.problems.retain(|p| p.key != key);
    }
}

/// Start: resolves every remembered place and keeps it accessible for this run. The feature
/// places first (sync, mirror, backups and recordings start right after), the book sources in a
/// background thread. Does nothing outside the sandbox.
pub fn restore(data_dir: &Path) {
    if !active() {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let started = std::time::Instant::now();
        let n = restore_with(&mac::System, data_dir, false);
        log::info!("folder access: {n} places restored in {} ms", started.elapsed().as_millis());
        let dir = data_dir.to_path_buf();
        std::thread::Builder::new()
            .name("folder-access".into())
            .spawn(move || {
                restore_with(&mac::System, &dir, true);
            })
            .ok();
    }
}

/// Resolves the entries with `silent == books`; returns how many are open now.
fn restore_with(backend: &dyn Backend, data_dir: &Path, books: bool) -> usize {
    let entries: Vec<(String, Entry)> = {
        let _file = FILE_LOCK.lock();
        load(data_dir).entries.into_iter().filter(|(_, e)| e.silent == books).collect()
    };
    let mut opened = Vec::new();
    let mut problems = Vec::new();
    let mut renewed = Vec::new();
    for (key, entry) in entries {
        let resolved = hex::decode(&entry.bookmark).map_err(|e| e.to_string()).and_then(|data| backend.open(&data));
        match resolved {
            Ok((now, stale, access)) => {
                let moved = !same_place(&now, Path::new(&entry.path));
                if stale || moved {
                    // Written again from the place as it is now, while the access is open.
                    match backend.create(&now) {
                        Ok(data) => renewed.push((key.clone(), hex::encode(data))),
                        Err(e) => log::warn!("folder access: {key}: stale bookmark not renewed: {e}"),
                    }
                }
                if moved && !entry.silent {
                    problems.push(Problem { key: key.clone(), path: entry.path.clone(), reason: Reason::Moved, now: Some(now.to_string_lossy().into_owned()) });
                }
                opened.push((key, access));
            }
            Err(e) => {
                log::warn!("folder access: {key} unavailable: {e}");
                if !entry.silent {
                    problems.push(Problem { key, path: entry.path, reason: Reason::Unavailable, now: None });
                }
            }
        }
    }
    if !renewed.is_empty() {
        let _file = FILE_LOCK.lock();
        let mut stored = load(data_dir);
        for (key, bookmark) in renewed {
            if let Some(e) = stored.entries.get_mut(&key) {
                e.bookmark = bookmark;
            }
        }
        if let Err(e) = save(data_dir, &stored) {
            log::warn!("folder access: renewed bookmarks not saved: {e}");
        }
    }
    let n = opened.len();
    let mut run = RUN.lock();
    let run = run.get_or_insert_with(Run::default);
    for (key, access) in opened {
        run.open.insert(key, access);
    }
    run.problems.extend(problems);
    n
}

/// The same place: equal paths, or equal once links are resolved (`/private/var` and `/var`).
fn same_place(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(x), Ok(y)) if x == y)
}

/// Whether the place under `key` covers `place` (the folder itself or a file in it, as the sync
/// file in the sync folder): a bookmark for it exists. The bookmark may still fail to resolve; that
/// is one of [`problems`].
pub fn granted(data_dir: &Path, key: &str, place: &Path) -> bool {
    load(data_dir).entries.get(key).is_some_and(|e| {
        let kept = Path::new(&e.path);
        place.starts_with(kept) || matches!((kept.canonicalize(), place.canonicalize()), (Ok(k), Ok(p)) if p.starts_with(&k))
    })
}

/// The places of this run that could not be restored (never book sources).
pub fn problems() -> Vec<Problem> {
    RUN.lock().as_ref().map(|r| r.problems.clone()).unwrap_or_default()
}

/// Folder for a file written in steps and renamed onto `target` at the end (a full backup's
/// `.part` file). `None` outside the App Sandbox: the caller writes beside `target` as always.
/// Inside it, only the file the user chose in the save panel is writable, not a new file beside
/// it, so the system's replacement folder on `target`'s volume is used
/// (`NSItemReplacementDirectory`, what document apps save through) and the final rename stays on
/// one volume. The caller removes the folder.
pub fn staging_dir(target: &Path) -> Option<PathBuf> {
    if !active() {
        return None;
    }
    #[cfg(target_os = "macos")]
    let dir = mac::replacement_dir(target);
    #[cfg(not(target_os = "macos"))]
    let dir = {
        let _ = target;
        None
    };
    if dir.is_none() {
        log::warn!("App Sandbox: no staging folder for a save target");
    }
    dir
}

#[cfg(target_os = "macos")]
mod mac {
    use std::path::{Path, PathBuf};

    use objc2::rc::Retained;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSData, NSString, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, NSURL};

    use super::{Access, Backend};

    /// A URL whose security-scoped access ends when it is dropped.
    struct Scoped(Retained<NSURL>);

    impl Drop for Scoped {
        fn drop(&mut self) {
            // SAFETY: balanced with the successful `startAccessingSecurityScopedResource` in `open`.
            unsafe { self.0.stopAccessingSecurityScopedResource() }
        }
    }

    pub struct System;

    impl Backend for System {
        fn create(&self, path: &Path) -> Result<Vec<u8>, String> {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
            let data = url
                .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(NSURLBookmarkCreationOptions::WithSecurityScope, None, None)
                .map_err(|e| e.localizedDescription().to_string())?;
            Ok(data.to_vec())
        }

        fn open(&self, data: &[u8]) -> Result<(PathBuf, bool, Access), String> {
            let data = NSData::with_bytes(data);
            let mut stale = Bool::NO;
            // Never mounts a network volume or shows UI at start (it would hold the start up); a
            // place on a volume that is not there is reported as unavailable.
            let options = NSURLBookmarkResolutionOptions::WithSecurityScope | NSURLBookmarkResolutionOptions::WithoutUI | NSURLBookmarkResolutionOptions::WithoutMounting;
            // SAFETY: `stale` is a valid out pointer for the duration of the call.
            let url = unsafe { NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(&data, options, None, &mut stale) }
                .map_err(|e| e.localizedDescription().to_string())?;
            // SAFETY: plain message send; balanced by `Scoped::drop`.
            if !unsafe { url.startAccessingSecurityScopedResource() } {
                return Err("the system refused access".into());
            }
            let scoped = Scoped(url);
            let path = scoped.0.path().map(|p| PathBuf::from(p.to_string())).ok_or("bookmark without a path")?;
            Ok((path, stale.as_bool(), Access(Box::new(scoped))))
        }
    }

    /// `-[NSFileManager URLForDirectory:NSItemReplacementDirectory inDomain:NSUserDomainMask
    /// appropriateForURL:target create:YES error:]`: a new folder on `target`'s volume that the
    /// sandbox lets the app write to.
    pub fn replacement_dir(target: &Path) -> Option<PathBuf> {
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        use objc2_foundation::NSError;
        /// `NSItemReplacementDirectory` and `NSUserDomainMask` (NSPathUtilities.h).
        const ITEM_REPLACEMENT_DIRECTORY: usize = 99;
        const USER_DOMAIN_MASK: usize = 1;
        let url = NSURL::fileURLWithPath(&NSString::from_str(&target.to_string_lossy()));
        // SAFETY: class and selector exist on every supported macOS; the arguments have the types
        // the method declares (NSUInteger, NSUInteger, NSURL *, BOOL, NSError **).
        let dir: Result<Retained<NSURL>, Retained<NSError>> = unsafe {
            let fm: Retained<AnyObject> = msg_send![class!(NSFileManager), defaultManager];
            msg_send![&*fm, URLForDirectory: ITEM_REPLACEMENT_DIRECTORY, inDomain: USER_DOMAIN_MASK, appropriateForURL: &*url, create: true, error: _]
        };
        dir.ok()?.path().map(|p| PathBuf::from(p.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::HashMap;

    use super::*;

    /// Bookmarks as the path's bytes; `places` maps a stored path to where it resolves now (absent:
    /// unavailable); `stale` lists paths the system would call stale.
    #[derive(Default)]
    struct Fake {
        places: HashMap<PathBuf, PathBuf>,
        stale: Vec<PathBuf>,
        refuse_create: bool,
        created: RefCell<Vec<PathBuf>>,
    }

    impl Backend for Fake {
        fn create(&self, path: &Path) -> Result<Vec<u8>, String> {
            if self.refuse_create {
                return Err("no access".into());
            }
            self.created.borrow_mut().push(path.to_path_buf());
            Ok(path.to_string_lossy().as_bytes().to_vec())
        }

        fn open(&self, data: &[u8]) -> Result<(PathBuf, bool, Access), String> {
            let stored = PathBuf::from(String::from_utf8(data.to_vec()).unwrap());
            let now = self.places.get(&stored).cloned().ok_or("not found")?;
            Ok((now, self.stale.contains(&stored), Access(Box::new(()))))
        }
    }

    fn dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sandbox-access-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn reset() {
        *RUN.lock() = None;
    }

    // One test at a time touches the process-wide run state.
    static SERIAL: Mutex<()> = Mutex::new(());

    #[test]
    fn only_our_own_snap_counts_as_the_snap_store_edition() {
        assert!(is_our_snap(Some("socinus-studio")));
        assert!(!is_our_snap(Some("ghostty")), "a .deb started from a terminal that is a snap");
        assert!(!is_our_snap(None));
    }

    #[test]
    fn a_remembered_place_is_restored_at_the_next_start() {
        let _s = SERIAL.lock();
        reset();
        let d = dir("restore");
        let fake = Fake { places: HashMap::from([(PathBuf::from("/x/Sync"), PathBuf::from("/x/Sync"))]), ..Fake::default() };
        remember_with(&fake, &d, SYNC, Path::new("/x/Sync"), false, 1).unwrap();
        let stored = load(&d);
        assert_eq!(stored.entries[SYNC].path, "/x/Sync");
        assert_eq!(hex::decode(&stored.entries[SYNC].bookmark).unwrap(), b"/x/Sync");
        // the next start
        reset();
        assert_eq!(restore_with(&fake, &d, false), 1);
        assert!(problems().is_empty());
        assert!(RUN.lock().as_ref().unwrap().open.contains_key(SYNC));
    }

    #[test]
    fn a_missing_place_is_reported_and_kept_for_the_next_start() {
        let _s = SERIAL.lock();
        reset();
        let d = dir("missing");
        let fake = Fake::default();
        remember_with(&fake, &d, MIRROR, Path::new("/Volumes/Stick/Notes"), false, 1).unwrap();
        reset();
        assert_eq!(restore_with(&fake, &d, false), 0);
        assert_eq!(problems(), vec![Problem { key: MIRROR.into(), path: "/Volumes/Stick/Notes".into(), reason: Reason::Unavailable, now: None }]);
        assert!(load(&d).entries.contains_key(MIRROR), "kept: the disk may be back next time");
    }

    #[test]
    fn a_stale_bookmark_is_renewed_and_a_moved_place_reported() {
        let _s = SERIAL.lock();
        reset();
        let d = dir("stale");
        let mut fake = Fake::default();
        remember_with(&fake, &d, BACKUP, Path::new("/x/Backups"), false, 1).unwrap();
        remember_with(&fake, &d, RECORDINGS, Path::new("/x/Videos"), false, 1).unwrap();
        fake.places.insert(PathBuf::from("/x/Backups"), PathBuf::from("/x/Backups"));
        fake.places.insert(PathBuf::from("/x/Videos"), PathBuf::from("/y/Videos"));
        fake.stale.push(PathBuf::from("/x/Backups"));
        fake.created.borrow_mut().clear();
        reset();
        assert_eq!(restore_with(&fake, &d, false), 2);
        // both written again from where they are now; only the moved one is a problem
        assert_eq!(*fake.created.borrow(), vec![PathBuf::from("/x/Backups"), PathBuf::from("/y/Videos")]);
        assert_eq!(problems(), vec![Problem { key: RECORDINGS.into(), path: "/x/Videos".into(), reason: Reason::Moved, now: Some("/y/Videos".into()) }]);
        assert_eq!(hex::decode(&load(&d).entries[RECORDINGS].bookmark).unwrap(), b"/y/Videos");
    }

    #[test]
    fn book_sources_are_restored_apart_and_never_reported() {
        let _s = SERIAL.lock();
        reset();
        let d = dir("books");
        let fake = Fake::default();
        let book = Path::new("/x/Book.docx");
        remember_with(&fake, &d, &book_key(book), book, true, 1).unwrap();
        remember_with(&fake, &d, SYNC, Path::new("/x/Sync"), false, 1).unwrap();
        reset();
        // feature places first: the book is not among them
        assert_eq!(restore_with(&fake, &d, false), 0);
        assert_eq!(problems().len(), 1);
        assert_eq!(restore_with(&fake, &d, true), 0);
        assert_eq!(problems().len(), 1, "a missing book source is not a UI problem");
    }

    #[test]
    fn picking_again_replaces_the_place_and_clears_its_problem() {
        let _s = SERIAL.lock();
        reset();
        let d = dir("again");
        let fake = Fake::default();
        remember_with(&fake, &d, SYNC, Path::new("/x/Old"), false, 1).unwrap();
        reset();
        restore_with(&fake, &d, false);
        assert_eq!(problems().len(), 1);
        remember_with(&fake, &d, SYNC, Path::new("/x/New"), false, 2).unwrap();
        assert!(problems().is_empty());
        assert_eq!(load(&d).entries[SYNC].path, "/x/New");
        forget_in(&d, SYNC);
        assert!(load(&d).entries.is_empty());
    }

    #[test]
    fn a_refused_bookmark_changes_nothing() {
        let _s = SERIAL.lock();
        reset();
        let d = dir("refused");
        let fake = Fake { refuse_create: true, ..Fake::default() };
        assert!(remember_with(&fake, &d, MIRROR, Path::new("/x/Notes"), false, 1).is_err());
        assert!(!d.join(FILE).exists());
    }

    #[test]
    fn only_the_newest_book_sources_are_kept() {
        let mut stored = Stored::default();
        for i in 0..(MAX_SILENT + 3) {
            stored.entries.insert(format!("book:{i:04}"), Entry { path: format!("/b/{i}"), bookmark: String::new(), silent: true, at: i as i64 });
        }
        stored.entries.insert(SYNC.into(), Entry { path: "/s".into(), bookmark: String::new(), silent: false, at: 0 });
        prune(&mut stored);
        assert_eq!(stored.entries.len(), MAX_SILENT + 1);
        assert!(stored.entries.contains_key(SYNC));
        assert!(!stored.entries.contains_key("book:0000") && !stored.entries.contains_key("book:0002"));
        assert!(stored.entries.contains_key("book:0003"));
    }

    #[test]
    fn book_keys_are_stable_and_do_not_show_the_path() {
        let k = book_key(Path::new("/Users/a/Secret Book.pdf"));
        assert_eq!(k, book_key(Path::new("/Users/a/Secret Book.pdf")));
        assert!(k.starts_with("book:") && k.len() == 5 + 24 && !k.contains("Secret"));
        assert_ne!(k, book_key(Path::new("/Users/a/Other.pdf")));
    }

    #[test]
    fn a_place_is_granted_only_with_its_bookmark() {
        let _serial = SERIAL.lock();
        reset();
        let data = dir("granted");
        let sync = data.join("Cloud").join("Studio");
        assert!(!granted(&data, SYNC, &sync.join("studio.sscloud")), "nothing remembered yet");
        remember_with(&Fake::default(), &data, SYNC, &sync, false, 1).unwrap();
        assert!(granted(&data, SYNC, &sync.join("studio.sscloud")), "the sync file in the remembered folder");
        assert!(granted(&data, SYNC, &sync));
        assert!(!granted(&data, SYNC, &data.join("Cloud").join("Other").join("studio.sscloud")), "another folder");
        assert!(!granted(&data, MIRROR, &sync), "another feature's place");
    }

    #[test]
    fn outside_the_sandbox_nothing_is_written() {
        if active() {
            return;
        }
        let d = dir("inactive");
        remember(&d, SYNC, Path::new("/x"), false);
        forget(&d, SYNC);
        restore(&d);
        assert!(!d.join(FILE).exists());
    }
}
