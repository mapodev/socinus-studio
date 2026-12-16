//! Local generations of the sync file: every version this device read and decoded, and every
//! version it wrote, is kept as a copy in `<app data>/sync-history` (outside the cloud folder and
//! outside every backup of `user.db`). Whatever a device or a provider overwrites in the cloud, the
//! user can take entries back from an older version ([`restore_in`]): records live there but
//! deleted or changed now become local changes again; nothing is deleted.
//!
//! Kept 30 days and at most about 200 MB. Older copies are thinned by age ([`thinned`]: every copy
//! of the last hour, one per hour of the last day, one per day before), so an afternoon of typing
//! (one copy per own write) does not push the older days out; beyond the size cap the oldest go
//! first. Copies of own bytes that failed
//! their check (`verify-failed-<ts>.sscloud`) stay beside them for a report.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use rand::RngCore;
use serde::Serialize;

use super::anchor::Content;
use super::canon::sha256hex;
use super::db::{self, DbLocal};
use super::engine::Engine;
use super::file::{read_header, read_header_head, MAX_FILE, MAX_HEADER};
use super::service::Db;
use crate::user::{Result, UserError};

pub const DIR: &str = "sync-history";
pub const MAX_AGE_MS: i64 = 30 * 86_400_000;
pub const MAX_BYTES: u64 = 200 * 1024 * 1024;
/// Versions one listing shows (newest first).
pub const LIST_MAX: usize = 200;

/// The history folder below the app data folder.
pub fn dir(app_data: &Path) -> PathBuf {
    app_data.join(DIR)
}

/// `<rev, 10 digits>-<first 8 hex of the SHA-256>.sscloud`: sorted by revision, equal bytes once.
pub fn version_name(rev: u64, sha: &str) -> String {
    format!("{rev:010}-{}.sscloud", &sha[..8.min(sha.len())])
}

fn is_version_name(n: &str) -> bool {
    let Some(stem) = n.strip_suffix(".sscloud") else { return false };
    let b = stem.as_bytes();
    b.len() == 19 && b[..10].iter().all(u8::is_ascii_digit) && b[10] == b'-' && super::hlc::is_hex(&stem[11..], 8)
}

fn is_failed_name(n: &str) -> bool {
    n.strip_prefix("verify-failed-").and_then(|r| r.strip_suffix(".sscloud")).is_some_and(|r| !r.is_empty() && r.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
}

/// Whether a name is one this module writes (anything else in the folder is never touched).
pub fn is_history_name(n: &str) -> bool {
    is_version_name(n) || is_failed_name(n)
}

/// Writes `bytes` under `name` atomically and durably (temporary file synced, then renamed): a
/// version cut by a power loss would keep its name, and [`save`] never writes a name it finds
/// again, so the damaged copy would stay the only one.
fn write_atomic(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    use std::io::Write;
    fs::create_dir_all(dir)?;
    let target = dir.join(name);
    let mut r = [0u8; 6];
    rand::rngs::OsRng.fill_bytes(&mut r);
    let tmp = dir.join(format!(".{name}.tmp-{}", hex::encode(r)));
    let res = fs::File::create(&tmp).and_then(|mut f| f.write_all(bytes).and_then(|_| f.sync_all())).and_then(|_| fs::rename(&tmp, &target));
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res.map(|_| target)
}

/// Keeps a valid version (read and decoded, or about to be written by this device). `Ok(None)`:
/// these bytes are kept already. Prunes after a new copy.
pub fn save(dir: &Path, bytes: &[u8], now: i64) -> io::Result<Option<PathBuf>> {
    let rev = read_header(bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?.rev;
    let name = version_name(rev, &sha256hex(bytes));
    if dir.join(&name).exists() {
        return Ok(None);
    }
    let p = write_atomic(dir, &name, bytes)?;
    prune(dir, now);
    Ok(Some(p))
}

/// Keeps own bytes that failed their check (`verify-failed-<time>-<sha8>.sscloud`).
pub fn save_failed(dir: &Path, bytes: &[u8], now: i64) -> io::Result<PathBuf> {
    let sha = sha256hex(bytes);
    let p = write_atomic(dir, &format!("verify-failed-{now}-{}.sscloud", &sha[..8]), bytes)?;
    prune(dir, now);
    Ok(p)
}

fn mtime_ms(m: &fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64)
}

/// The history files with size and time (ms), oldest first.
fn files(dir: &Path) -> Vec<(String, u64, i64)> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<(String, u64, i64)> = entries
        .flatten()
        .take(10_000)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let m = fs::symlink_metadata(e.path()).ok().filter(|m| m.is_file())?;
            is_history_name(&name).then(|| (name, m.len(), mtime_ms(&m)))
        })
        .collect();
    out.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
    out
}

/// Drops copies older than [`MAX_AGE_MS`] and those [`thinned`] leaves out, then the oldest while
/// all together take more than [`MAX_BYTES`]; the newest copy always stays.
pub fn prune(dir: &Path, now: i64) {
    prune_to(dir, now, MAX_BYTES);
}

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 86_400_000;

/// The versions to keep by age (indices into `list`, oldest first as [`files`] gives it): every
/// one of the last hour, the newest of each hour of the last day, the newest of each day before.
/// Copies that failed their check are always kept (until age and size take them).
fn thinned(list: &[(String, u64, i64)], now: i64) -> std::collections::HashSet<usize> {
    let mut keep = std::collections::HashSet::new();
    let mut buckets = std::collections::HashSet::new();
    for (i, (name, _, at)) in list.iter().enumerate().rev() {
        let age = now - at;
        let bucket = if is_failed_name(name) || age < HOUR_MS {
            None
        } else if age < DAY_MS {
            Some((0, at.div_euclid(HOUR_MS)))
        } else {
            Some((1, at.div_euclid(DAY_MS)))
        };
        if bucket.is_none_or(|b| buckets.insert(b)) {
            keep.insert(i);
        }
    }
    keep
}

fn prune_to(dir: &Path, now: i64, max_bytes: u64) {
    let list = files(dir);
    let n = list.len();
    let keep = thinned(&list, now);
    let mut total: u64 = list.iter().map(|f| f.1).sum();
    for (i, (name, size, at)) in list.iter().enumerate() {
        if i + 1 == n {
            break;
        }
        if *at < now - MAX_AGE_MS || total > max_bytes || !keep.contains(&i) {
            if fs::remove_file(dir.join(name)).is_ok() {
                total = total.saturating_sub(*size);
            }
        }
    }
}

/// One kept version (Settings › Sync › Versions).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub name: String,
    pub rev: u64,
    pub size: u64,
    /// When this device kept it (ms).
    pub saved_at: i64,
    /// From the file's header: who wrote it and when (ms); `None` when unreadable.
    pub written_at: Option<i64>,
    pub written_by: Option<String>,
    /// Own bytes that failed their check (kept for a report; cannot be restored).
    pub failed: bool,
}

/// The kept versions, newest first, at most [`LIST_MAX`].
pub fn list(dir: &Path) -> Vec<Version> {
    let mut l = files(dir);
    l.reverse();
    l.into_iter()
        .take(LIST_MAX)
        .map(|(name, size, saved_at)| {
            let head = read_head(&dir.join(&name)).ok().and_then(|b| read_header_head(&b).ok());
            Version {
                rev: head.as_ref().map_or(0, |h| h.rev),
                written_at: head.as_ref().map(|h| h.written_at),
                written_by: head.map(|h| h.written_by),
                failed: is_failed_name(&name),
                name,
                size,
                saved_at,
            }
        })
        .collect()
}

fn read_head(p: &Path) -> io::Result<Vec<u8>> {
    use io::Read;
    let mut out = Vec::new();
    fs::File::open(p)?.take((12 + MAX_HEADER) as u64).read_to_end(&mut out)?;
    Ok(out)
}

/// The bytes of a kept version, by its name as [`list`] gave it.
pub fn read(dir: &Path, name: &str) -> io::Result<Vec<u8>> {
    use io::Read;
    if !is_version_name(name) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a kept version"));
    }
    let mut out = Vec::new();
    fs::File::open(dir.join(name))?.take(MAX_FILE).read_to_end(&mut out)?;
    Ok(out)
}

/// Restores a kept version (`bytes`): decodes it with this device's keys (it must belong to the
/// linked set), takes a safety snapshot of `user.db` (no snapshot, no restore), then in one
/// transaction gives every record live there but deleted or changed now its old values back as a
/// local change. Returns the number of restored records; the next cycle writes them.
pub fn restore_in(db: &impl Db, engine: &mut Engine, content: &dyn Content, bytes: &[u8], at: i64) -> Result<usize> {
    let dec = engine.decode(bytes).map_err(|e| UserError::Invalid(e.code.into()))?;
    let aliases: Vec<String> = engine.aliases.iter().cloned().collect();
    if !engine.sync_id.as_deref().is_some_and(|s| dec.header.accepts(s, &aliases)) {
        return Err(UserError::Invalid("E_OTHER_SET".into()));
    }
    db.safety_snapshot("sync-restore")?;
    db.lock(|c| {
        let tx = c.transaction()?;
        let cat = engine.cat.clone();
        let mut local = DbLocal::new(&tx, content, &cat);
        // a lost local write rolls the restore back (`DbLocal::check`)
        let r = db::restore(engine, &mut local, &dec.state, at).and_then(|n| local.check().map(|_| n)).and_then(|n| db::save_state(&tx, engine).map(|_| n));
        match r.and_then(|n| tx.commit().map(|_| n)) {
            Ok(n) => Ok(n),
            Err(e) => {
                // memory follows the rolled back database
                let _ = db::load_engine(c, engine);
                Err(e.into())
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sscloud-history-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn age(p: &Path, ms: u64) {
        let t = std::time::SystemTime::now() - std::time::Duration::from_millis(ms);
        fs::File::options().write(true).open(p).unwrap().set_modified(t).unwrap();
    }

    #[test]
    fn names_are_checked_before_any_read() {
        assert!(is_version_name(&version_name(42, &"ab".repeat(32))));
        assert!(is_failed_name("verify-failed-1796774400000-0123abcd.sscloud"));
        for bad in ["../x.sscloud", "0000000042-0123abcd.sscloud/..", "42-0123abcd.sscloud", "0000000042-0123ABCD.sscloud", "notes.db"] {
            assert!(!is_history_name(bad), "{bad}");
        }
        assert!(read(Path::new("/tmp"), "../etc/passwd").is_err());
    }

    /// An afternoon of own writes (one copy each) does not push the older days out: older copies
    /// are thinned to one per hour, then one per day.
    #[test]
    fn many_recent_copies_are_thinned_by_age_not_by_order() {
        let now = 40 * DAY_MS;
        let mut list: Vec<(String, u64, i64)> = Vec::new();
        // one copy a day for 20 days, then 300 copies (one a minute) over the last 5 hours
        for d in (1..=20).rev() {
            list.push((version_name(100 - d as u64, &format!("{d:08x}")), 1, now - d * DAY_MS - 1000));
        }
        for m in (0..300).rev() {
            list.push((version_name(1000 - m as u64, &format!("{m:08x}")), 1, now - m * 60_000));
        }
        list.push(("verify-failed-1-abcdef12.sscloud".into(), 1, now - 3 * HOUR_MS - 5));
        list.sort_by_key(|f| f.2);
        let keep = thinned(&list, now);
        let kept_at = |from: i64, to: i64| list.iter().enumerate().filter(|(i, f)| keep.contains(i) && f.2 > now - from && f.2 <= now - to).count();
        assert_eq!(kept_at(HOUR_MS, -1), 60, "every copy of the last hour");
        assert!(kept_at(DAY_MS, HOUR_MS) <= 6, "one per hour after it (and the failed copy)");
        assert_eq!(kept_at(21 * DAY_MS, DAY_MS), 20, "every older day keeps its copy");
        assert!(list.iter().enumerate().any(|(i, f)| keep.contains(&i) && is_failed_name(&f.0)));
    }

    #[test]
    fn pruning_drops_old_copies_and_the_oldest_beyond_the_size_cap() {
        let dir = temp("prune");
        let now = crate::user::now_ms();
        let old = dir.join(version_name(1, &"a".repeat(64)));
        let mid = dir.join(version_name(2, &"b".repeat(64)));
        let new = dir.join(version_name(3, &"c".repeat(64)));
        let other = dir.join("keep-me.txt");
        for p in [&old, &mid, &new, &other] {
            fs::write(p, b"x").unwrap();
        }
        age(&old, (MAX_AGE_MS + 60_000) as u64);
        age(&mid, 60_000);
        age(&other, (MAX_AGE_MS + 60_000) as u64);
        prune(&dir, now);
        assert!(!old.exists(), "older than 30 days");
        assert!(mid.exists() && new.exists());
        assert!(other.exists(), "foreign files are never touched");
        // beyond the size cap the oldest go, the newest stays
        let big = vec![0u8; 600];
        fs::write(&mid, &big).unwrap();
        age(&mid, 60_000);
        fs::write(&new, &big).unwrap();
        prune_to(&dir, now, 1000);
        assert!(!mid.exists(), "the oldest goes beyond the cap");
        assert!(new.exists(), "the newest always stays");
        let listed = list(&dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, version_name(3, &"c".repeat(64)));
        fs::remove_dir_all(&dir).unwrap();
    }
}
