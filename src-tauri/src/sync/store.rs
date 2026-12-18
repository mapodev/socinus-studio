//! Access to the sync file: the provider-neutral interface, the file system implementation and
//! the sibling name rule (§9.2). The simulated provider of the tests is `sim::SimFile`.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::SystemTime;

use rand::RngCore;
use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use super::siblings::Listed;

/// An I/O error that carries a sync status code (`E_PLACEHOLDER`, `E_CHANGED`, `E_VERIFY`), so
/// the caller reports the code instead of a plain `E_IO`.
#[derive(Debug)]
pub struct Coded(pub &'static str);

impl std::fmt::Display for Coded {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Coded {}

/// An I/O error with a sync status code ([`Coded`]).
pub fn coded(code: &'static str) -> io::Error {
    io::Error::other(Coded(code))
}

/// The sync status code an I/O error carries ([`coded`]).
pub fn code_of(e: &io::Error) -> Option<&'static str> {
    e.get_ref().and_then(|x| x.downcast_ref::<Coded>()).map(|c| c.0)
}

/// The status code of a failed access to the main file.
pub fn io_status(e: &io::Error) -> &'static str {
    match code_of(e) {
        Some(c) => c,
        None if e.kind() == io::ErrorKind::TimedOut => "E_TIMEOUT",
        None => "E_IO",
    }
}

/// `p` with a symbolic link in its last component resolved (the file or folder the user chose
/// through a link): writes then replace the link's target, never the link. Other paths stay as
/// they are (no `\\?\` form on Windows for a plain path).
pub fn resolved(p: &Path) -> PathBuf {
    if !fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink()) {
        return p.to_path_buf();
    }
    match fs::canonicalize(p) {
        Ok(c) => strip_verbatim(c),
        Err(_) => p.to_path_buf(),
    }
}

#[cfg(windows)]
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => p,
    }
}

#[cfg(not(windows))]
fn strip_verbatim(p: PathBuf) -> PathBuf {
    p
}

/// Tries of the main file's rename when the platform refuses it for a moment (Windows: a virus
/// scanner or the provider holds the file).
const RENAME_TRIES: usize = 3;

/// What a stat of the sync file shows (§9.1 step 1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileStat {
    pub len: u64,
    pub modified: Option<SystemTime>,
}

/// One sync file as a provider presents it.
pub trait SyncFile {
    /// The file name of the main file.
    fn name(&self) -> String;
    /// `None` when the file does not exist.
    fn stat(&self) -> io::Result<Option<FileStat>>;
    /// The whole file; `None` when it does not exist (`E_MISSING`, §9.6).
    fn read(&self) -> io::Result<Option<Vec<u8>>>;
    /// Replaces the file in place, atomically where the platform allows.
    fn write(&self, bytes: &[u8]) -> io::Result<()>;
    /// Names of the siblings beside the file (§9.2); empty where the platform cannot list.
    fn siblings(&self) -> io::Result<Vec<String>>;
    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>>;
    /// The first `max` bytes of a sibling or retired file (enough for its header).
    fn read_sibling_head(&self, name: &str, max: usize) -> io::Result<Vec<u8>> {
        self.read_sibling(name).map(|mut b| {
            b.truncate(max);
            b
        })
    }
    /// Retires a merged sibling (§9.2): renames it to `to`, replacing a file of that name (which
    /// holds the same bytes). A rename keeps whatever the provider put under `from` meanwhile, a
    /// delete would lose it.
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()>;
    /// Names of the retired files beside the file (§9.2 retention), provider copies included.
    fn retired(&self) -> io::Result<Vec<String>>;
    /// Deletes a retired file (§9.2 retention).
    fn remove_retired(&self, name: &str) -> io::Result<()>;
    /// Size and modification time of a sibling; `None` where the platform cannot tell.
    fn sibling_stat(&self, _name: &str) -> io::Result<Option<FileStat>> {
        Ok(None)
    }
    /// Siblings the provider keeps online only, as placeholders a read does not download (iCloud's
    /// `.<name>.icloud` files), by their sibling names.
    fn placeholders(&self) -> io::Result<Vec<String>> {
        Ok(Vec::new())
    }
    /// Asks the provider to download a sibling kept online only (§9.6).
    fn request_download(&self, _name: &str) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }
    /// What the folder shows of the siblings (§9.2): every name, placeholders, and the size and
    /// time (ms) of at most [`MAX_STATS`] of them. Beyond that the listings take the names in
    /// turns, so a folder full of copies neither makes a listing slow nor leaves a copy unseen.
    fn list_siblings(&self) -> io::Result<Vec<Listed>> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static TURN: AtomicUsize = AtomicUsize::new(0);
        let ms = |t: SystemTime| t.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        let names = self.siblings()?;
        let n = names.len();
        let from = if n > MAX_STATS { TURN.fetch_add(MAX_STATS, Ordering::Relaxed) % n } else { 0 };
        let mut out: Vec<Listed> = names
            .into_iter()
            .enumerate()
            .map(|(i, name)| {
                let stat = if (i + n - from) % n < MAX_STATS { self.sibling_stat(&name).ok().flatten().map(|s| (s.len, s.modified.map_or(0, ms))) } else { None };
                Listed { name, stat, placeholder: false }
            })
            .collect();
        for name in self.placeholders().unwrap_or_default() {
            if !out.iter().any(|l| l.name == name) {
                out.push(Listed { name, stat: None, placeholder: true });
            }
        }
        Ok(out)
    }
}

/// §9.2 retention: at most this many retired files stay, none older than [`RETIRED_MAX_AGE_MS`].
pub const RETIRED_KEEP: usize = 16;
pub const RETIRED_MAX_AGE_MS: i64 = 30 * 86_400_000;
/// Siblings whose size and time one listing asks for ([`SyncFile::list_siblings`]).
pub const MAX_STATS: usize = 64;
/// §9.2: the longest name a retirement creates, in UTF-8 bytes: what every desktop file system
/// takes (255 bytes on Linux and macOS, 255 UTF-16 units on Windows).
pub const NAME_MAX: usize = 255;
/// A temporary file of an own write older than this is a leftover of an interrupted write.
const TMP_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(3600);

fn sibling_tail() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // ECMAScript `.` (with /u) is any code point but a line terminator; `\d` is ASCII.
    RE.get_or_init(|| {
        Regex::new(
            r"^(?: \([^\n\r\u{2028}\u{2029}]{1,160}\)| [0-9]{1,4}|-[A-Za-z0-9][A-Za-z0-9._-]{0,63}|_conflict-[0-9][0-9-]{7,30}|\.sync-conflict-[0-9A-Za-z-]{1,64})$",
        )
        .expect("valid pattern")
    })
}

fn strip_ext(name: &str) -> Option<&str> {
    let n = name.len();
    (n >= 8 && name.is_char_boundary(n - 8) && name[n - 8..].eq_ignore_ascii_case(".sscloud")).then(|| &name[..n - 8])
}

/// §9.2: whether `candidate` is a provider's conflicted copy of the main file `main` (both names
/// compared after NFC normalisation).
pub fn is_sibling_name(main: &str, candidate: &str) -> bool {
    let m: String = main.nfc().collect();
    let c: String = candidate.nfc().collect();
    let (Some(ms), Some(cs)) = (strip_ext(&m), strip_ext(&c)) else { return false };
    c != m
        && cs.strip_prefix(ms).is_some_and(|tail| {
            // retired siblings and damaged backups, also as provider copies of themselves, never match again
            let lower = tail.to_ascii_lowercase();
            sibling_tail().is_match(tail) && !lower.contains(".merged-") && !lower.contains(".damaged-")
        })
}

/// §9.2: the name a merged sibling is retired to; equal bytes give the same name.
pub fn retired_name(main: &str, bytes: &[u8]) -> String {
    retired_name_for(main, &super::canon::sha256hex(bytes))
}

/// [`retired_name`] from the SHA-256 (hex) of the bytes.
pub fn retired_name_for(main: &str, sha: &str) -> String {
    let m: String = main.nfc().collect();
    let stem = strip_ext(&m).unwrap_or(&m);
    format!("{stem}.merged-{sha}.sscloud")
}

/// §9.2: a fresh sibling name (the held name) that a merged sibling holds between the two renames
/// of its retirement: bytes a provider put under the sibling just before the first rename are
/// checked under it and stay a sibling, merged by a later cycle, whatever fails afterwards.
pub fn retiring_name(main: &str) -> String {
    let mut r = [0u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut r);
    let m: String = main.nfc().collect();
    let stem = strip_ext(&m).unwrap_or(&m);
    format!("{stem} (retiring {}).sscloud", hex::encode(r))
}

/// §9.2: whether `candidate` is exactly a held name of `main` (`<main stem> (retiring <16
/// lowercase hex>).sscloud`): only a desktop's first rename gives a copy such a name, so its
/// retirement needs the second rename only. A provider's copy of a held file is no held name.
pub fn is_retiring_name(main: &str, candidate: &str) -> bool {
    let m: String = main.nfc().collect();
    let c: String = candidate.nfc().collect();
    let (Some(ms), Some(cs)) = (strip_ext(&m), strip_ext(&c)) else { return false };
    c.ends_with(".sscloud")
        && cs
            .strip_prefix(ms)
            .and_then(|t| t.strip_prefix(" (retiring "))
            .and_then(|t| t.strip_suffix(')'))
            .is_some_and(|h| h.len() == 16 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// §9.2: a retired file of `main`, or a provider copy of one (counted by the retention rule).
pub fn is_retired_name(main: &str, candidate: &str) -> bool {
    let m: String = main.nfc().collect();
    let c: String = candidate.nfc().collect();
    let (Some(ms), Some(cs)) = (strip_ext(&m), strip_ext(&c)) else { return false };
    cs.strip_prefix(ms).is_some_and(|tail| tail.len() >= 8 && tail.is_char_boundary(8) && tail[..8].eq_ignore_ascii_case(".merged-"))
}

/// §9.2 retention: which retired files to delete, given `(name, writtenAt)` (`None` = unreadable).
/// Drops the unreadable and those older than 30 days, then all but the 16 newest.
pub fn retired_to_prune(list: &[(String, Option<i64>)], wall: i64) -> Vec<String> {
    let mut l: Vec<(&String, i64)> = list.iter().map(|(n, t)| (n, t.unwrap_or(-1))).collect();
    l.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.as_bytes().cmp(b.0.as_bytes())));
    let n = l.len();
    l.iter()
        .enumerate()
        .filter(|(i, (_, t))| *t < 0 || *t < wall - RETIRED_MAX_AGE_MS || *i + RETIRED_KEEP < n)
        .map(|(_, (name, _))| (*name).clone())
        .collect()
}

/// The sync file in a local or provider-synced folder.
pub struct FsFile {
    pub path: PathBuf,
}

impl FsFile {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    fn dir(&self) -> &Path {
        self.path.parent().unwrap_or_else(|| Path::new("."))
    }

    /// iCloud's stub of the main file while it is kept online only (`.<name>.icloud`).
    pub fn placeholder_path(&self) -> PathBuf {
        self.dir().join(format!(".{}.icloud", self.name()))
    }

    /// Whether the folder holds the main file's iCloud stub, a conflicted copy or a stub of one: a
    /// new file must not be created there (it would meet the old one once the provider syncs).
    pub fn occupied(&self) -> bool {
        self.placeholder_path().exists() || self.siblings().is_ok_and(|s| !s.is_empty()) || self.placeholders().is_ok_and(|s| !s.is_empty())
    }

    /// The file a write replaces: the target of a link in place of the main file (a rename over
    /// the link would turn it into a plain file beside the user's real one).
    fn write_target(&self) -> io::Result<PathBuf> {
        match fs::symlink_metadata(&self.path) {
            Ok(m) if m.file_type().is_symlink() => match fs::canonicalize(&self.path) {
                Ok(p) => Ok(p),
                // a dangling link: its target, relative to the link's folder
                Err(_) => {
                    let t = fs::read_link(&self.path)?;
                    Ok(if t.is_relative() { self.dir().join(t) } else { t })
                }
            },
            _ => Ok(self.path.clone()),
        }
    }

    /// A sibling path; names with separators are refused so no path leaves the folder.
    fn sibling_path(&self, name: &str) -> io::Result<PathBuf> {
        if name.is_empty() || name.contains(['/', '\\']) || name == "." || name == ".." {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "sibling name"));
        }
        Ok(self.dir().join(name))
    }
}

/// Reads at most `max` bytes of a regular file. FIFOs, devices and (with `follow` = false)
/// symbolic links are refused before they are opened, so a read never blocks on them and never
/// takes more than the limit into memory. Bytes after the limit are not needed: a valid file ends
/// before `MAX_FILE` (§6.4), and what follows its end mark is ignored anyway.
fn read_bounded(p: &Path, max: u64, follow: bool) -> io::Result<Vec<u8>> {
    let m = if follow { fs::metadata(p)? } else { fs::symlink_metadata(p)? };
    if !m.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
    }
    let mut out = Vec::with_capacity(m.len().min(max) as usize);
    fs::File::open(p)?.take(max).read_to_end(&mut out)?;
    Ok(out)
}

fn not_found_none<T>(r: io::Result<T>) -> io::Result<Option<T>> {
    match r {
        Ok(x) => Ok(Some(x)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

impl FsFile {
    /// Removes `.<name>.tmp-<12 hex>` files of this file older than [`TMP_MAX_AGE`]; younger ones
    /// may be a write in progress (also another device's, synced by the provider).
    fn remove_stale_tmp(dir: &Path, name: &str) {
        let prefix = format!(".{name}.tmp-");
        let Ok(entries) = fs::read_dir(dir) else { return };
        for e in entries.flatten().take(10_000) {
            let name = e.file_name().to_string_lossy().into_owned();
            let ours = name.strip_prefix(&prefix).is_some_and(|r| super::hlc::is_hex(r, 12));
            let stale = ours
                && fs::symlink_metadata(e.path()).is_ok_and(|m| {
                    m.is_file() && m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > TMP_MAX_AGE)
                });
            if stale {
                let _ = fs::remove_file(e.path());
            }
        }
    }
}

impl SyncFile for FsFile {
    fn name(&self) -> String {
        self.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
    }

    fn stat(&self) -> io::Result<Option<FileStat>> {
        Ok(not_found_none(fs::metadata(&self.path))?.map(|m| FileStat { len: m.len(), modified: m.modified().ok() }))
    }

    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        // the main file may be a link the user chose; it must still be a regular file
        match read_bounded(&self.path, super::file::MAX_FILE, true) {
            Ok(b) => Ok(Some(b)),
            // iCloud keeps the file online only: ask for it and wait, it is not missing (§9.6)
            Err(e) if e.kind() == io::ErrorKind::NotFound && self.placeholder_path().exists() => {
                match start_download(&self.path) {
                    Ok(()) => log::info!(target: "sync", "download of the sync file requested"),
                    Err(e) => log::info!(target: "sync", "download of the sync file not requested: {e}"),
                }
                Err(coded("E_PLACEHOLDER"))
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Writes `.<name>.tmp-<rand>` in the same folder, syncs it and renames it over the file (over
    /// a link's target, not the link). Leftovers of interrupted writes (older than an hour) are
    /// removed first. A refused rename is tried again a moment later; the folder is synced after
    /// the rename where the platform allows (Unix), so the new name survives a power loss.
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        let target = self.write_target()?;
        let dir = target.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
        let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| self.name());
        Self::remove_stale_tmp(&dir, &name);
        let mut r = [0u8; 6];
        rand::rngs::OsRng.fill_bytes(&mut r);
        let tmp = dir.join(format!(".{name}.tmp-{}", hex::encode(r)));
        let result = (|| {
            let mut f = fs::File::create(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
            drop(f);
            let mut tries = 1;
            loop {
                match fs::rename(&tmp, &target) {
                    Ok(()) => break,
                    Err(e) if e.kind() == io::ErrorKind::PermissionDenied && tries < RENAME_TRIES => {
                        tries += 1;
                        std::thread::sleep(std::time::Duration::from_millis(150));
                    }
                    Err(e) => return Err(e),
                }
            }
            #[cfg(unix)]
            if let Ok(d) = fs::File::open(&dir) {
                let _ = d.sync_all();
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result
    }

    fn siblings(&self) -> io::Result<Vec<String>> {
        let main = self.name();
        let mut out = Vec::new();
        for e in fs::read_dir(self.dir())? {
            let name = e?.file_name().to_string_lossy().into_owned();
            if is_sibling_name(&main, &name) {
                out.push(name);
            }
        }
        out.sort();
        Ok(out)
    }

    fn read_sibling(&self, name: &str) -> io::Result<Vec<u8>> {
        read_bounded(&self.sibling_path(name)?, super::file::MAX_FILE, false)
    }

    fn read_sibling_head(&self, name: &str, max: usize) -> io::Result<Vec<u8>> {
        read_bounded(&self.sibling_path(name)?, max as u64, false)
    }

    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        fs::rename(self.sibling_path(from)?, self.sibling_path(to)?)
    }

    fn retired(&self) -> io::Result<Vec<String>> {
        let main = self.name();
        let mut out = Vec::new();
        for e in fs::read_dir(self.dir())? {
            let name = e?.file_name().to_string_lossy().into_owned();
            if is_retired_name(&main, &name) {
                out.push(name);
            }
        }
        out.sort();
        Ok(out)
    }

    fn remove_retired(&self, name: &str) -> io::Result<()> {
        if !is_retired_name(&self.name(), name) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a retired file"));
        }
        fs::remove_file(self.sibling_path(name)?)
    }

    fn sibling_stat(&self, name: &str) -> io::Result<Option<FileStat>> {
        Ok(not_found_none(fs::symlink_metadata(self.sibling_path(name)?))?.map(|m| FileStat { len: m.len(), modified: m.modified().ok() }))
    }

    fn placeholders(&self) -> io::Result<Vec<String>> {
        let main = self.name();
        let mut out = Vec::new();
        for e in fs::read_dir(self.dir())? {
            let name = e?.file_name().to_string_lossy().into_owned();
            if let Some(inner) = name.strip_prefix('.').and_then(|n| n.strip_suffix(".icloud")) {
                if is_sibling_name(&main, inner) {
                    out.push(inner.to_string());
                }
            }
        }
        out.sort();
        Ok(out)
    }

    fn request_download(&self, name: &str) -> io::Result<()> {
        start_download(&self.sibling_path(name)?)
    }
}

/// Asks iCloud Drive to download an item kept online only (`NSFileManager`); the item appears
/// under its own name once it is here.
#[cfg(target_os = "macos")]
fn start_download(path: &Path) -> io::Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager().startDownloadingUbiquitousItemAtURL_error(&url).map_err(|e| io::Error::other(e.localizedDescription().to_string()))
}

#[cfg(not(target_os = "macos"))]
fn start_download(_: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fs_file_writes_in_place_and_lists_siblings() {
        let dir = std::env::temp_dir().join(format!("sscloud-store-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let f = FsFile::new(dir.join("Socinus Sync.sscloud"));
        assert_eq!(f.read().unwrap(), None);
        assert_eq!(f.stat().unwrap(), None);
        f.write(b"one").unwrap();
        f.write(b"two!").unwrap();
        assert_eq!(f.read().unwrap().as_deref(), Some(&b"two!"[..]));
        assert_eq!(f.stat().unwrap().map(|s| s.len), Some(4));
        fs::write(dir.join("Socinus Sync (1).sscloud"), b"x").unwrap();
        fs::write(dir.join("Socinus Sync backup.sscloud"), b"x").unwrap();
        assert_eq!(f.siblings().unwrap(), vec!["Socinus Sync (1).sscloud".to_string()]);
        let t = retired_name("Socinus Sync.sscloud", b"x");
        f.retire_sibling("Socinus Sync (1).sscloud", &t).unwrap();
        assert!(f.siblings().unwrap().is_empty());
        assert_eq!(f.retired().unwrap(), vec![t.clone()]);
        // the same bytes retired again leave one file
        fs::write(dir.join("Socinus Sync 2.sscloud"), b"x").unwrap();
        f.retire_sibling("Socinus Sync 2.sscloud", &t).unwrap();
        assert!(f.siblings().unwrap().is_empty());
        assert_eq!(f.retired().unwrap().len(), 1);
        assert!(f.remove_retired("Socinus Sync.sscloud").is_err());
        f.remove_retired(&t).unwrap();
        assert!(f.retired().unwrap().is_empty());
        assert!(f.read_sibling("../x").is_err());
        // no temporary file is left behind
        let left: Vec<_> = fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().contains(".tmp-")).collect();
        assert!(left.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sscloud-store-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn icloud_placeholders_are_listed_as_siblings_to_download() {
        let dir = temp("icloud");
        let f = FsFile::new(dir.join("Socinus Sync.sscloud"));
        for stub in [".Socinus Sync 2.sscloud.icloud", ".Socinus Sync.sscloud.icloud", ".Andere Datei 2.sscloud.icloud"] {
            fs::write(dir.join(stub), b"bplist00").unwrap();
        }
        fs::write(dir.join("Socinus Sync (1).sscloud"), b"abc").unwrap();
        // the main file's own placeholder and those of other files are no siblings
        assert_eq!(f.placeholders().unwrap(), vec!["Socinus Sync 2.sscloud".to_string()]);
        let listed = f.list_siblings().unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.contains(&Listed { name: "Socinus Sync 2.sscloud".into(), stat: None, placeholder: true }));
        let real = listed.iter().find(|l| l.name == "Socinus Sync (1).sscloud").unwrap();
        assert_eq!(real.stat.map(|s| s.0), Some(3));
        assert!(!real.placeholder);
        // outside iCloud Drive the request fails, without harm
        assert!(f.request_download("Socinus Sync 2.sscloud").is_err());
        assert!(f.request_download("../x").is_err());
        // the name between the two renames of a retirement is a sibling's, fresh each time
        let held = retiring_name("Socinus Sync.sscloud");
        assert!(is_sibling_name("Socinus Sync.sscloud", &held));
        assert!(!is_retired_name("Socinus Sync.sscloud", &held));
        assert_ne!(held, retiring_name("Socinus Sync.sscloud"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn held_names_are_exactly_those_a_first_rename_gives() {
        let main = "Socinus Sync.sscloud";
        let held = retiring_name(main);
        assert!(is_retiring_name(main, &held) && is_sibling_name(main, &held) && !is_retired_name(main, &held));
        assert!(is_retiring_name("Ma\u{0308}rcins Sync.sscloud", "M\u{e4}rcins Sync (retiring 0123456789abcdef).sscloud"), "after NFC");
        for name in [
            "Socinus Sync (retiring 0123456789ABCDEF).sscloud",
            "Socinus Sync (retiring 0123456789abcde).sscloud",
            "Socinus Sync (retiring 0123456789abcdef0).sscloud",
            "Socinus Sync (retiring 0123456789abcdeg).sscloud",
            "Socinus Sync (retiring 0123456789abcdef).SSCLOUD",
            // a provider's copy of a held file: a sibling, retired through a held name of its own
            "Socinus Sync (retiring 0123456789abcdef) (Marcins conflicted copy).sscloud",
            "Socinus Sync(retiring 0123456789abcdef).sscloud",
            "Andere Datei (retiring 0123456789abcdef).sscloud",
            "Socinus Sync (1).sscloud",
            main,
        ] {
            assert!(!is_retiring_name(main, name), "{name}");
        }
        assert!(is_sibling_name(main, "Socinus Sync (retiring 0123456789abcdef) (Marcins conflicted copy).sscloud"));
    }

    /// A folder with many siblings that counts the stats a listing asks for.
    struct Many {
        names: Vec<String>,
        stats: std::cell::RefCell<Vec<String>>,
    }

    impl SyncFile for Many {
        fn name(&self) -> String {
            "Socinus Sync.sscloud".into()
        }
        fn stat(&self) -> io::Result<Option<FileStat>> {
            Ok(None)
        }
        fn read(&self) -> io::Result<Option<Vec<u8>>> {
            Ok(None)
        }
        fn write(&self, _: &[u8]) -> io::Result<()> {
            Ok(())
        }
        fn siblings(&self) -> io::Result<Vec<String>> {
            Ok(self.names.clone())
        }
        fn read_sibling(&self, _: &str) -> io::Result<Vec<u8>> {
            Err(io::ErrorKind::NotFound.into())
        }
        fn retire_sibling(&self, _: &str, _: &str) -> io::Result<()> {
            Ok(())
        }
        fn retired(&self) -> io::Result<Vec<String>> {
            Ok(Vec::new())
        }
        fn remove_retired(&self, _: &str) -> io::Result<()> {
            Ok(())
        }
        fn sibling_stat(&self, name: &str) -> io::Result<Option<FileStat>> {
            self.stats.borrow_mut().push(name.to_string());
            Ok(Some(FileStat { len: 1, modified: None }))
        }
    }

    #[test]
    fn a_listing_asks_for_a_bounded_number_of_sizes_and_takes_the_names_in_turns() {
        let few = Many { names: (0..10).map(|i| format!("Socinus Sync ({i}).sscloud")).collect(), stats: Default::default() };
        assert!(few.list_siblings().unwrap().iter().all(|l| l.stat.is_some()), "a usual folder: every copy");
        let many = Many { names: (0..200).map(|i| format!("Socinus Sync ({i:03}).sscloud")).collect(), stats: Default::default() };
        let mut seen = std::collections::BTreeSet::new();
        for _ in 0..100 {
            many.stats.borrow_mut().clear();
            let listed = many.list_siblings().unwrap();
            assert_eq!(listed.len(), 200, "every name, every time");
            let asked = many.stats.borrow().clone();
            assert!(asked.len() <= MAX_STATS, "{} stats in one listing", asked.len());
            assert_eq!(listed.iter().filter(|l| l.stat.is_some()).count(), asked.len());
            seen.extend(asked);
            if seen.len() == 200 {
                break;
            }
        }
        assert_eq!(seen.len(), 200, "the listings take every name in turn");
    }

    #[test]
    fn reads_stop_at_the_file_limit_and_refuse_symlinked_siblings() {
        let dir = temp("limit");
        let f = FsFile::new(dir.join("Socinus Sync.sscloud"));
        // sparse files: a file beyond the limit is never read whole
        fs::File::create(&f.path).unwrap().set_len(super::super::file::MAX_FILE + 4096).unwrap();
        assert_eq!(f.read().unwrap().map(|b| b.len() as u64), Some(super::super::file::MAX_FILE));
        let sib = dir.join("Socinus Sync (1).sscloud");
        fs::File::create(&sib).unwrap().set_len(super::super::file::MAX_FILE + 4096).unwrap();
        assert_eq!(f.read_sibling("Socinus Sync (1).sscloud").unwrap().len() as u64, super::super::file::MAX_FILE);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", dir.join("Socinus Sync (2).sscloud")).unwrap();
            assert!(f.read_sibling("Socinus Sync (2).sscloud").is_err(), "a symlinked sibling is not followed");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_in_place_of_the_file_or_a_sibling_does_not_block() {
        let dir = temp("fifo");
        let main = dir.join("Socinus Sync.sscloud");
        let sib = dir.join("Socinus Sync (1).sscloud");
        for p in [&main, &sib] {
            assert!(std::process::Command::new("mkfifo").arg(p).status().unwrap().success());
        }
        let (tx, rx) = std::sync::mpsc::channel();
        let m = main.clone();
        std::thread::spawn(move || {
            let f = FsFile::new(m);
            let _ = tx.send((f.read().is_err(), f.read_sibling("Socinus Sync (1).sscloud").is_err()));
        });
        assert_eq!(rx.recv_timeout(crate::budget::scaled(std::time::Duration::from_secs(3))), Ok((true, true)), "FIFOs are refused at once");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn stale_temporary_files_of_an_interrupted_write_are_removed() {
        let dir = temp("tmp");
        let f = FsFile::new(dir.join("Socinus Sync.sscloud"));
        let old = dir.join(".Socinus Sync.sscloud.tmp-0123456789ab");
        let fresh = dir.join(".Socinus Sync.sscloud.tmp-ba9876543210");
        let foreign = dir.join(".Other.sscloud.tmp-0123456789ab");
        for p in [&old, &fresh, &foreign] {
            fs::write(p, b"x").unwrap();
        }
        let hours_ago = SystemTime::now() - std::time::Duration::from_secs(2 * 3600);
        for p in [&old, &foreign] {
            fs::File::options().write(true).open(p).unwrap().set_modified(hours_ago).unwrap();
        }
        f.write(b"one").unwrap();
        assert!(!old.exists(), "a leftover of a crashed write goes");
        assert!(fresh.exists(), "a write in progress (maybe another device's) stays");
        assert!(foreign.exists(), "other files stay");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn retention_keeps_the_sixteen_newest_within_thirty_days() {
        let wall = 100 * 86_400_000;
        let mut l: Vec<(String, Option<i64>)> = (0..20).map(|i| (format!("r{i:02}"), Some(wall - i * 1000))).collect();
        l.push(("old".into(), Some(wall - RETIRED_MAX_AGE_MS - 1)));
        l.push(("bad".into(), None));
        let mut p = retired_to_prune(&l, wall);
        p.sort();
        assert_eq!(p, vec!["bad", "old", "r16", "r17", "r18", "r19"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_write_through_a_symlinked_main_file_replaces_the_target_and_keeps_the_link() {
        let dir = temp("symlink");
        let real_dir = dir.join("real");
        fs::create_dir_all(&real_dir).unwrap();
        let real = real_dir.join("Socinus Sync.sscloud");
        fs::write(&real, b"old").unwrap();
        let link = dir.join("Socinus Sync.sscloud");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let f = FsFile::new(&link);
        f.write(b"new bytes").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "the link stays a link");
        assert_eq!(fs::read(&real).unwrap(), b"new bytes", "the target holds the new bytes");
        assert_eq!(f.read().unwrap().as_deref(), Some(&b"new bytes"[..]));
        let left: Vec<_> = fs::read_dir(&real_dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains(".tmp-")).collect();
        assert!(left.is_empty(), "the temporary file was made beside the target and renamed");
        assert_eq!(resolved(&link), fs::canonicalize(&real).unwrap());
        assert_eq!(resolved(&real_dir), real_dir, "a plain path stays as it is");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_evicted_icloud_main_file_is_a_placeholder_not_a_missing_file() {
        let dir = temp("evicted");
        let f = FsFile::new(dir.join("Socinus Sync.sscloud"));
        assert_eq!(f.read().unwrap(), None, "no file, no stub: missing");
        assert!(!f.occupied());
        fs::write(dir.join(".Socinus Sync.sscloud.icloud"), b"bplist00").unwrap();
        let e = f.read().unwrap_err();
        assert_eq!(code_of(&e), Some("E_PLACEHOLDER"));
        assert_eq!(io_status(&e), "E_PLACEHOLDER");
        assert!(f.occupied(), "a new file is not created beside the stub");
        fs::remove_file(dir.join(".Socinus Sync.sscloud.icloud")).unwrap();
        fs::write(dir.join("Socinus Sync (1).sscloud"), b"x").unwrap();
        assert!(f.occupied(), "nor beside a conflicted copy");
        assert_eq!(io_status(&io::Error::new(io::ErrorKind::TimedOut, "t")), "E_TIMEOUT");
        fs::remove_dir_all(&dir).unwrap();
    }
}
