//! Access to the sync file: the provider-neutral interface, the file system implementation and
//! the sibling name rule (§9.2). The simulated provider of the tests is `sim::SimFile`.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::SystemTime;

use rand::RngCore;
use regex::Regex;
use unicode_normalization::UnicodeNormalization;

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
    /// Retires a merged sibling (§9.2): renames it to `to`, or deletes it when `to` exists already
    /// (that file holds the same bytes).
    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()>;
    /// Names of the retired files beside the file (§9.2 retention), provider copies included.
    fn retired(&self) -> io::Result<Vec<String>>;
    /// Deletes a retired file (§9.2 retention).
    fn remove_retired(&self, name: &str) -> io::Result<()>;
}

/// §9.2 retention: at most this many retired files stay, none older than [`RETIRED_MAX_AGE_MS`].
pub const RETIRED_KEEP: usize = 16;
pub const RETIRED_MAX_AGE_MS: i64 = 30 * 86_400_000;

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
    let m: String = main.nfc().collect();
    let stem = strip_ext(&m).unwrap_or(&m);
    format!("{stem}.merged-{}.sscloud", super::canon::sha256hex(bytes))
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

    /// A sibling path; names with separators are refused so no path leaves the folder.
    fn sibling_path(&self, name: &str) -> io::Result<PathBuf> {
        if name.is_empty() || name.contains(['/', '\\']) || name == "." || name == ".." {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "sibling name"));
        }
        Ok(self.dir().join(name))
    }
}

fn not_found_none<T>(r: io::Result<T>) -> io::Result<Option<T>> {
    match r {
        Ok(x) => Ok(Some(x)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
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
        not_found_none(fs::read(&self.path))
    }

    /// Writes `.<name>.tmp-<rand>` in the same folder, syncs it and renames it over the file.
    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        let mut r = [0u8; 6];
        rand::rngs::OsRng.fill_bytes(&mut r);
        let tmp = self.dir().join(format!(".{}.tmp-{}", self.name(), hex::encode(r)));
        let result = (|| {
            let mut f = fs::File::create(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
            fs::rename(&tmp, &self.path)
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
        fs::read(self.sibling_path(name)?)
    }

    fn retire_sibling(&self, from: &str, to: &str) -> io::Result<()> {
        let (from, to) = (self.sibling_path(from)?, self.sibling_path(to)?);
        if to.exists() {
            fs::remove_file(from)
        } else {
            fs::rename(from, to)
        }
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
}
