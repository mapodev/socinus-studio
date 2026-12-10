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

#[cfg(test)]
mod tests {
    use super::*;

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

    #[cfg(unix)]
    #[test]
    fn a_fifo_is_refused_without_blocking() {
        let p = test_support::fifo("fileio");
        let kind = test_support::within_2s(move || read_capped(&p, 100).unwrap_err().kind());
        assert_eq!(kind, Some(io::ErrorKind::InvalidInput));
    }
}
