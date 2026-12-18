//! Bounded reads of files the user (or another program) chose: importers, study packs, backups.
//!
//! The file is opened first and checked on the open handle (no `metadata` then `read` race), FIFOs
//! and devices are refused without blocking (non-blocking open on Unix), and never more than the
//! limit is read into memory, whatever the file grows to while it is read.

use std::fs::{File, OpenOptions};
use std::io::{self, Read};
use std::path::Path;

/// Opens a regular file for reading; anything else (folder, FIFO, device, socket) is refused with
/// `InvalidInput`. Returns the handle and its size at opening.
pub fn open_regular(path: &Path) -> io::Result<(File, u64)> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // A FIFO opened for reading would block until a writer appears.
        opts.custom_flags(libc::O_NONBLOCK);
    }
    let f = match opts.open(path) {
        Ok(f) => f,
        // Windows refuses to open a folder as a file with "Access is denied": the same refusal as
        // on other systems, not a permission problem the user should look into.
        Err(e) if e.kind() == io::ErrorKind::PermissionDenied && std::fs::metadata(path).is_ok_and(|m| m.is_dir()) => return Err(not_regular()),
        Err(e) => return Err(e),
    };
    let m = f.metadata()?;
    if !m.is_file() {
        return Err(not_regular());
    }
    Ok((f, m.len()))
}

fn not_regular() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "not a regular file")
}

/// Reads a whole regular file of at most `max` bytes; larger files fail with `FileTooLarge`
/// (also when they grow beyond the limit while being read).
pub fn read_capped(path: &Path, max: u64) -> io::Result<Vec<u8>> {
    let (f, len) = open_regular(path)?;
    if len > max {
        return Err(too_large());
    }
    let mut out = Vec::with_capacity(len.min(max).min(64 * 1024 * 1024) as usize);
    f.take(max.saturating_add(1)).read_to_end(&mut out)?;
    if out.len() as u64 > max {
        return Err(too_large());
    }
    Ok(out)
}

fn too_large() -> io::Error {
    io::Error::new(io::ErrorKind::FileTooLarge, "file too large")
}

/// Whether an error of [`read_capped`] means the size limit.
pub fn is_too_large(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::FileTooLarge
}

/// Test helpers: a FIFO to read from, and a call that must not block.
#[cfg(all(test, unix))]
pub(crate) mod test_support {
    use std::path::PathBuf;
    use std::time::Duration;

    /// A fresh FIFO in a fresh temp folder.
    pub fn fifo(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-fifo-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("pipe");
        let c = std::ffi::CString::new(p.to_str().unwrap()).unwrap();
        // SAFETY: a valid C string; mkfifo only creates the node.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        p
    }

    /// Runs `f` on a thread; `None` when it has not returned within two seconds × the timing scale
    /// (it blocks).
    pub fn within_2s<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(f());
        });
        rx.recv_timeout(crate::budget::scaled(Duration::from_secs(2))).ok()
    }
}

/// Writes `bytes` to `path` so that a crash or power loss leaves the old file or the new one,
/// never an empty or cut one: a temporary file in the same folder, synced to disk, renamed over
/// `path`, then the folder synced (so the rename itself survives).
pub fn write_durable(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_replacing(path, bytes, true)
}

/// Writes `bytes` to `path` through a temporary file renamed over it, without syncing: a crash of
/// the app leaves the old file or the new one (the system still holds the data), only a power loss
/// before the system wrote it back can lose the change. For state written often in the background
/// whose durable copy is written on quit ([`write_durable`] there): a sync is a full drive-cache
/// flush on macOS (`F_FULLFSYNC`), costly when it runs every second.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_replacing(path, bytes, false)
}

/// The temporary file has a name of its own (`.<name>.<random>.tmp`, created with `create_new`),
/// so two writers of the same file never write into one temporary file and an existing file (or
/// a link planted under a fixed name) is never opened; it is removed again when the write fails.
fn write_replacing(path: &Path, bytes: &[u8], durable: bool) -> io::Result<()> {
    use std::io::Write;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let (tmp, mut f) = create_temp_beside(path, &name)?;
    let written = (|| {
        f.write_all(bytes)?;
        if durable {
            f.sync_all()?;
        }
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if durable {
        sync_parent_dir(path);
    }
    Ok(())
}

/// Creates a new temporary file next to `path` under a name no other writer uses.
fn create_temp_beside(path: &Path, name: &str) -> io::Result<(std::path::PathBuf, File)> {
    let mut tries = 0;
    loop {
        let tmp = path.with_file_name(format!(".{name}.{:016x}.tmp", rand::random::<u64>()));
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(f) => return Ok((tmp, f)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && tries < 8 => tries += 1,
            Err(e) => return Err(e),
        }
    }
}

/// Syncs the folder of `path` after a rename into it, so the rename itself survives a power loss
/// (Unix; elsewhere the rename is durable once the file is). Best effort, like the callers' use.
pub fn sync_parent_dir(path: &Path) {
    #[cfg(unix)]
    if let Some(dir) = path.parent() {
        if let Ok(d) = File::open(dir) {
            let _ = d.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// What [`read_json_state`] found.
#[derive(Debug, PartialEq)]
pub enum StateFile<T> {
    Loaded(T),
    /// No file: a first start.
    Missing,
    /// The file could not be used (not parseable, or not readable) and was moved aside as
    /// `<name>.damaged-<unix ms>` / `<name>.unreadable-<unix ms>`: the caller starts empty and may
    /// save, the user's file is kept.
    Damaged,
    /// The file could not be used and could not be moved aside either (a sharing lock held by an
    /// antivirus scanner or a sync client): it is still in place, so saves to it are held
    /// ([`check_held`]) until it can be moved aside.
    Unreadable,
}

impl<T> StateFile<T> {
    /// The loaded value; `None` for a missing, damaged or unreadable file.
    pub fn ok(self) -> Option<T> {
        match self {
            StateFile::Loaded(v) => Some(v),
            _ => None,
        }
    }
}

/// State files that could neither be read nor moved aside in this run ([`StateFile::Unreadable`]).
fn held() -> &'static parking_lot::Mutex<std::collections::HashSet<std::path::PathBuf>> {
    static HELD: std::sync::OnceLock<parking_lot::Mutex<std::collections::HashSet<std::path::PathBuf>>> = std::sync::OnceLock::new();
    HELD.get_or_init(Default::default)
}

/// Must be called before a state file read by [`read_json_state`] is written. A file that was
/// [`StateFile::Unreadable`] is moved aside first; while that still fails, the write is refused
/// (`Err`), so the empty state the app started with never replaces the file it could not read.
pub fn check_held(path: &Path) -> io::Result<()> {
    let mut held = held().lock();
    if !held.contains(path) {
        return Ok(());
    }
    if !path.exists() || keep_aside(path, "unreadable", "held since start") {
        held.remove(path);
        return Ok(());
    }
    Err(io::Error::other(format!("{} could not be read nor moved aside; not overwritten", path.display())))
}

/// Reads a JSON state file ([`StateFile`]). A file that cannot be parsed is moved aside as
/// `<name>.damaged-<unix ms>` (kept for the user, never overwritten by the next save). A file
/// that exists but cannot be read (permissions, a lock held by another program, a failing disk)
/// is tried again briefly and then moved aside as `<name>.unreadable-<unix ms>`: the caller
/// starts empty and saves soon, and that save must not replace sessions it could not read. When
/// the move fails too, the file stays [`StateFile::Unreadable`] and [`check_held`] refuses saves.
pub fn read_json_state<T: serde::de::DeserializeOwned>(path: &Path) -> StateFile<T> {
    let mut tries = 0;
    let found = loop {
        match std::fs::read(path) {
            Ok(b) => break serde_json::from_slice(&b).map_err(|e| ("damaged", e.to_string())),
            Err(e) if e.kind() == io::ErrorKind::NotFound => break Err(("", String::new())),
            Err(e) if tries < 2 => {
                tries += 1;
                log::warn!("{} not readable ({e}); trying again", path.display());
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(e) => break Err(("unreadable", e.to_string())),
        }
    };
    let state = match found {
        Ok(v) => StateFile::Loaded(v),
        Err(("", _)) => StateFile::Missing,
        Err((what, why)) if keep_aside(path, what, &why) => StateFile::Damaged,
        Err(_) => StateFile::Unreadable,
    };
    let mut held = held().lock();
    if matches!(state, StateFile::Unreadable) {
        held.insert(path.to_path_buf());
    } else {
        held.remove(path);
    }
    state
}

/// Moves a state file that cannot be used aside as `<name>.<what>-<unix ms>`; returns whether it
/// was moved.
fn keep_aside(path: &Path, what: &str, why: &str) -> bool {
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let aside = path.with_file_name(format!("{name}.{what}-{at}"));
    match std::fs::rename(path, &aside) {
        Ok(()) => {
            log::warn!("{name} was {what} ({why}); kept as {}", aside.display());
            true
        }
        Err(re) => {
            log::warn!("{name} was {what} ({why}) and could not be moved aside: {re}");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durable_writes_replace_and_damaged_state_is_kept() {
        let d = tmp("durable");
        let p = d.join("state.json");
        write_durable(&p, b"{\"a\":1}").unwrap();
        write_durable(&p, b"{\"a\":2}").unwrap();
        assert_eq!(read_json_state::<serde_json::Value>(&p).ok().unwrap()["a"], 2);
        assert_eq!(leftovers(&d), Vec::<String>::new());
        assert_eq!(read_json_state::<serde_json::Value>(&d.join("missing.json")), StateFile::Missing);
        std::fs::write(&p, b"").unwrap(); // a file cut by a power loss
        assert_eq!(read_json_state::<serde_json::Value>(&p), StateFile::Damaged);
        assert!(!p.exists(), "moved aside, so the next save cannot hide it");
        let kept: Vec<String> = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(kept.iter().any(|n| n.starts_with("state.json.damaged-")), "{kept:?}");
    }

    /// A state file the app cannot read is not taken for a missing one: it is moved aside, so the
    /// empty state the app starts with is never saved over the sessions it holds.
    #[cfg(unix)]
    #[test]
    fn unreadable_state_is_kept_aside() {
        use std::os::unix::fs::PermissionsExt;
        let d = tmp("unreadable");
        let p = d.join("sessions.json");
        std::fs::write(&p, b"{\"a\":1}").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read(&p).is_ok() {
            // running as root: permissions do not stop the read
            let _ = std::fs::remove_dir_all(&d);
            return;
        }
        assert_eq!(read_json_state::<serde_json::Value>(&p), StateFile::Damaged);
        assert!(!p.exists(), "moved aside, so the next save cannot replace it");
        let kept: Vec<std::path::PathBuf> = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.path()).collect();
        let aside = kept.iter().find(|p| p.file_name().unwrap().to_string_lossy().starts_with("sessions.json.unreadable-")).expect("kept aside");
        std::fs::set_permissions(aside, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(std::fs::read(aside).unwrap(), b"{\"a\":1}");
        write_durable(&p, b"{}").unwrap();
        assert_eq!(std::fs::read(aside).unwrap(), b"{\"a\":1}", "the next save leaves the kept file alone");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A state file that can neither be read nor moved aside (Windows: a sharing lock) is
    /// `Unreadable`; saves to it are refused until it can be moved aside, and it is never replaced.
    #[cfg(unix)]
    #[test]
    fn unreadable_state_that_cannot_move_holds_saves() {
        use std::os::unix::fs::PermissionsExt;
        let d = tmp("stuck");
        let p = d.join("windows.json");
        std::fs::write(&p, b"{\"a\":1}").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o000)).unwrap();
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o555)).unwrap();
        if std::fs::read(&p).is_ok() {
            std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap();
            let _ = std::fs::remove_dir_all(&d);
            return;
        }
        assert_eq!(read_json_state::<serde_json::Value>(&p), StateFile::Unreadable);
        assert!(check_held(&p).is_err(), "still in place: no save may replace it");
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap();
        check_held(&p).unwrap();
        assert!(!p.exists(), "moved aside before the first save");
        write_durable(&p, b"{}").unwrap();
        let aside = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.path()).find(|q| q.file_name().unwrap().to_string_lossy().starts_with("windows.json.unreadable-")).expect("kept aside");
        std::fs::set_permissions(&aside, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(std::fs::read(&aside).unwrap(), b"{\"a\":1}");
        check_held(&p).unwrap();
        let _ = std::fs::remove_dir_all(&d);
    }

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-fileio-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn reads_up_to_the_limit_and_refuses_more() {
        let d = tmp("cap");
        let p = d.join("f.txt");
        std::fs::write(&p, b"12345").unwrap();
        assert_eq!(read_capped(&p, 5).unwrap(), b"12345");
        assert!(is_too_large(&read_capped(&p, 4).unwrap_err()));
        assert_eq!(read_capped(&d, 100).unwrap_err().kind(), io::ErrorKind::InvalidInput, "a folder is no file");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn atomic_writes_replace_without_leftovers() {
        let d = tmp("atomic");
        let p = d.join("state.json");
        write_atomic(&p, b"{\"a\":1}").unwrap();
        write_atomic(&p, b"{\"a\":2}").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"{\"a\":2}");
        assert_eq!(leftovers(&d), Vec::<String>::new());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Temporary files left in `d`.
    fn leftovers(d: &Path) -> Vec<String> {
        std::fs::read_dir(d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".tmp")).collect()
    }

    /// Audit 0.4.2: a failed write removes its temporary file, a file under the old fixed temporary
    /// name is left alone, and parallel writers of one file never share a temporary file.
    #[test]
    fn replacing_writes_use_their_own_temporary_file() {
        let d = tmp("own-tmp");
        let p = d.join("state.json");
        std::fs::write(d.join("state.json.tmp"), b"someone else's").unwrap();
        write_durable(&p, b"{}").unwrap();
        assert_eq!(std::fs::read(d.join("state.json.tmp")).unwrap(), b"someone else's");
        std::fs::remove_file(d.join("state.json.tmp")).unwrap();
        // the rename fails: a folder stands where the file goes
        let blocked = d.join("blocked");
        std::fs::create_dir_all(blocked.join("inside")).unwrap();
        assert!(write_durable(&blocked, b"{}").is_err());
        assert_eq!(leftovers(&d), Vec::<String>::new(), "temporary file removed after the failure");
        let writers: Vec<_> = (0..8)
            .map(|i| {
                let p = p.clone();
                std::thread::spawn(move || write_atomic(&p, format!("{{\"w\":{i}}}").as_bytes()))
            })
            .collect();
        for w in writers {
            w.join().unwrap().unwrap();
        }
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        assert!(v["w"].is_number(), "one whole write won: {v}");
        assert_eq!(leftovers(&d), Vec::<String>::new());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_is_refused_without_blocking() {
        let p = test_support::fifo("fileio");
        let kind = test_support::within_2s(move || read_capped(&p, 100).unwrap_err().kind());
        assert_eq!(kind, Some(io::ErrorKind::InvalidInput));
    }
}
