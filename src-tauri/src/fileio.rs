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
    let f = opts.open(path)?;
    let m = f.metadata()?;
    if !m.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
    }
    Ok((f, m.len()))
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

    /// Runs `f` on a thread; `None` when it has not returned within two seconds (it blocks).
    pub fn within_2s<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(f());
        });
        rx.recv_timeout(Duration::from_secs(2)).ok()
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

fn write_replacing(path: &Path, bytes: &[u8], durable: bool) -> io::Result<()> {
    use std::io::Write;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let tmp = path.with_file_name(format!("{name}.tmp"));
    {
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        if durable {
            f.sync_all()?;
        }
    }
    std::fs::rename(&tmp, path)?;
    #[cfg(unix)]
    if durable {
        if let Some(dir) = path.parent() {
            if let Ok(d) = File::open(dir) {
                let _ = d.sync_all();
            }
        }
    }
    Ok(())
}

/// Reads a JSON state file: `None` when it is missing. A file that cannot be parsed is moved
/// aside as `<name>.damaged-<unix ms>` (kept for the user, never overwritten by the next save)
/// and also gives `None`.
pub fn read_json_state<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return None,
        Err(e) => {
            log::warn!("{} not readable: {e}", path.display());
            return None;
        }
    };
    match serde_json::from_slice(&bytes) {
        Ok(v) => Some(v),
        Err(e) => {
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let aside = path.with_file_name(format!("{name}.damaged-{at}"));
            match std::fs::rename(path, &aside) {
                Ok(()) => log::warn!("{name} was damaged ({e}); kept as {}", aside.display()),
                Err(re) => log::warn!("{name} was damaged ({e}) and could not be moved aside: {re}"),
            }
            None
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
        assert_eq!(read_json_state::<serde_json::Value>(&p).unwrap()["a"], 2);
        assert!(!d.join("state.json.tmp").exists());
        assert!(read_json_state::<serde_json::Value>(&d.join("missing.json")).is_none());
        std::fs::write(&p, b"").unwrap(); // a file cut by a power loss
        assert!(read_json_state::<serde_json::Value>(&p).is_none());
        assert!(!p.exists(), "moved aside, so the next save cannot hide it");
        let kept: Vec<String> = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(kept.iter().any(|n| n.starts_with("state.json.damaged-")), "{kept:?}");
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
        assert!(!d.join("state.json.tmp").exists());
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
