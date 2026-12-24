//! Automatic full backups to a folder (FEATURES F19): every N days and/or when the app quits, the
//! last K kept. The folder can be a USB stick or a synced cloud folder (iCloud Drive, Dropbox,
//! OneDrive, Google Drive), which gives a simple cloud backup without accounts.
//!
//! Configuration and status live in `autobackup.json` in the app data folder (created owner-only
//! on Unix): the optional password stays on this computer (like `user.db`, which is plain SQLite)
//! and only protects the copies in the target folder. Not in the OS keychain on purpose: the app is
//! not signed with a fixed identity, so macOS would ask for the keychain password after every
//! update, and an unattended backup on quit would wait for that prompt.
//!
//! Several computers may share one (cloud) folder: every installation names its files with its own
//! id (`Socinus-Studio-auto-<id>-<time>.szbackup`) and only ever removes its own files; partial
//! files (`.part`) only when older than a day.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rand::RngCore;
use serde::{Deserialize, Serialize};

pub const FILE: &str = "autobackup.json";
pub const PREFIX: &str = "Socinus-Studio-auto-";
pub const MAX_EVERY_DAYS: u32 = 90;
pub const MAX_KEEP: u32 = 50;
const DAY_MS: i64 = 86_400_000;
/// Quitting twice within this time makes one backup.
const QUIT_GAP_MS: i64 = 10 * 60 * 1000;
/// Partial files younger than this may belong to a backup still being written (another computer).
const PART_AGE: Duration = Duration::from_secs(24 * 3600);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutoConfig {
    pub enabled: bool,
    pub folder: Option<String>,
    /// Interval in days; 0 = only on quit.
    pub every_days: u32,
    pub on_quit: bool,
    pub keep: u32,
    /// Also the imported modules (personal books are always included).
    pub modules: bool,
    /// Encrypts the copies; never sent to the UI.
    pub password: Option<String>,
}

impl Default for AutoConfig {
    fn default() -> Self {
        AutoConfig { enabled: false, folder: None, every_days: 7, on_quit: false, keep: 5, modules: false, password: None }
    }
}

impl AutoConfig {
    /// Bounded values.
    pub fn cleaned(mut self) -> AutoConfig {
        self.every_days = self.every_days.min(MAX_EVERY_DAYS);
        self.keep = self.keep.clamp(1, MAX_KEEP);
        self.password = self.password.filter(|p| !p.is_empty());
        self
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutoStatus {
    pub last_at: Option<i64>,
    pub last_path: Option<String>,
    pub last_bytes: Option<u64>,
    pub last_error: Option<String>,
    /// Time of the last failed attempt (a failure does not move `last_at`).
    pub failed_at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AutoState {
    pub config: AutoConfig,
    pub status: AutoStatus,
    /// Names this installation's files in a shared folder (8 hex digits).
    pub install_id: String,
}

fn id_ok(id: &str) -> bool {
    id.len() == 8 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl AutoState {
    /// The installation id, created on first use (`true` when it was created; save then).
    pub fn ensure_install_id(&mut self) -> bool {
        if id_ok(&self.install_id) {
            return false;
        }
        let mut b = [0u8; 4];
        rand::rngs::OsRng.fill_bytes(&mut b);
        self.install_id = hex::encode(b);
        true
    }
}

pub fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

/// Marks the status of a state rebuilt from a damaged `autobackup.json` (the UI explains it).
pub const DAMAGED: &str = "[backup:config-damaged]";

/// Reads the state; a missing file is the default (off). A damaged or unreadable file is kept
/// aside (`fileio::read_json_state`) and the default is saved with [`DAMAGED`] as the last error,
/// so the user sees that automatic backup was turned off instead of finding it silently off. A
/// file that can be neither read nor moved aside (a sharing lock) is no damage: the default is
/// returned but not saved, and [`save`] replaces the file only after moving it aside
/// (`fileio::check_held`); every load reads the file again, so the configuration comes back as
/// soon as the lock is gone.
pub fn load(data_dir: &Path) -> AutoState {
    use crate::fileio::StateFile;
    let mut st = AutoState::default();
    match crate::fileio::read_json_state(&path(data_dir)) {
        StateFile::Loaded(st) => return st,
        StateFile::Missing => return st,
        StateFile::Unreadable => {
            log::warn!("{FILE} could not be read; it is kept as it is and not overwritten");
            return st;
        }
        StateFile::Damaged => {}
    }
    log::warn!("{FILE} was damaged: automatic backup is off until it is set up again");
    st.status.last_error = Some(format!("{DAMAGED} {FILE}"));
    st.status.failed_at = Some(crate::user::now_ms());
    if let Err(e) = save(data_dir, &st) {
        log::warn!("{FILE} could not be written again: {e}");
    }
    st
}

/// Writes atomically; the file is created owner-only on Unix (it may hold the password), so it is
/// never readable by others, not even for a moment.
pub fn save(data_dir: &Path, state: &AutoState) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    // A name of its own per write: two writers (a tick and the button) never share a file.
    let mut unique = [0u8; 6];
    rand::rngs::OsRng.fill_bytes(&mut unique);
    let tmp = data_dir.join(format!("{FILE}.{}-{}.tmp", std::process::id(), hex::encode(unique)));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options.open(&tmp).and_then(|mut f| {
        f.write_all(&serde_json::to_vec_pretty(state).map_err(std::io::Error::other)?)?;
        f.sync_all()
    });
    let r = written.and_then(|()| crate::fileio::check_held(&path(data_dir))).and_then(|()| std::fs::rename(&tmp, path(data_dir)));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

/// Whether the interval is over (at start-up and while the app runs).
pub fn is_due(c: &AutoConfig, s: &AutoStatus, now: i64) -> bool {
    if !c.enabled || c.folder.is_none() || c.every_days == 0 {
        return false;
    }
    // After a failure, retry at most once an hour.
    if s.failed_at.is_some_and(|f| now - f < 3_600_000) {
        return false;
    }
    s.last_at.is_none_or(|t| now - t >= i64::from(c.every_days) * DAY_MS)
}

/// Whether quitting should make a backup.
pub fn due_on_quit(c: &AutoConfig, s: &AutoStatus, now: i64) -> bool {
    c.enabled && c.on_quit && c.folder.is_some() && s.last_at.is_none_or(|t| now - t >= QUIT_GAP_MS)
}

/// UTC civil date and time from Unix milliseconds (Howard Hinnant's algorithm).
fn civil(ms: i64) -> (i64, i64, i64, i64, i64, i64) {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d, rem / 3600, rem % 3600 / 60, rem % 60)
}

/// File name of an automatic backup of installation `id` (UTC time stamp; sorts by time).
pub fn file_name(now: i64, id: &str) -> String {
    let (y, m, d, h, mi, s) = civil(now);
    format!("{PREFIX}{id}-{y:04}-{m:02}-{d:02}-{h:02}{mi:02}{s:02}Z.{}", super::backup::EXTENSION)
}

/// The day of a time as in file names (`2026-12-09`, UTC).
pub fn day(ms: i64) -> String {
    let (y, m, d, ..) = civil(ms);
    format!("{y:04}-{m:02}-{d:02}")
}

/// File name of a manual full backup (`Socinus-Studio-Full-2026-12-09.szbackup`).
pub fn manual_name(now: i64) -> String {
    format!("Socinus-Studio-Full-{}.{}", day(now), super::backup::EXTENSION)
}

/// Removes the oldest automatic backups of installation `id` beyond `keep` and its leftovers of
/// interrupted backups older than a day. Files of other computers and any other file in the folder
/// are never touched. Returns the removed files.
pub fn prune(folder: &Path, keep: u32, id: &str) -> std::io::Result<Vec<PathBuf>> {
    let own = format!("{PREFIX}{id}-");
    let ext = format!(".{}", super::backup::EXTENSION);
    let mut autos = Vec::new();
    let mut removed = Vec::new();
    for entry in std::fs::read_dir(folder)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !id_ok(id) || !name.starts_with(&own) || !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        if name.ends_with(".part") {
            let old = entry.metadata().and_then(|m| m.modified()).is_ok_and(|t| SystemTime::now().duration_since(t).is_ok_and(|age| age >= PART_AGE));
            if old && std::fs::remove_file(entry.path()).is_ok() {
                removed.push(entry.path());
            }
        } else if name.ends_with(&ext) {
            autos.push(name);
        }
    }
    autos.sort_unstable_by(|a, b| b.cmp(a));
    for name in autos.into_iter().skip(keep.max(1) as usize) {
        let p = folder.join(name);
        if std::fs::remove_file(&p).is_ok() {
            removed.push(p);
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interval_and_quit_rules() {
        let mut c = AutoConfig { enabled: true, folder: Some("/x".into()), every_days: 7, ..Default::default() };
        let mut s = AutoStatus::default();
        let now = 1_765_000_000_000;
        assert!(is_due(&c, &s, now), "never backed up");
        s.last_at = Some(now - 6 * DAY_MS);
        assert!(!is_due(&c, &s, now));
        s.last_at = Some(now - 7 * DAY_MS);
        assert!(is_due(&c, &s, now));
        s.failed_at = Some(now - 1000);
        assert!(!is_due(&c, &s, now), "no retry loop after a failure");
        c.every_days = 0;
        s.failed_at = None;
        assert!(!is_due(&c, &s, now), "0 = only on quit");
        assert!(!due_on_quit(&c, &s, now));
        c.on_quit = true;
        assert!(due_on_quit(&c, &s, now));
        s.last_at = Some(now - 60_000);
        assert!(!due_on_quit(&c, &s, now), "two quits in a row make one backup");
        c.folder = None;
        s.last_at = None;
        assert!(!due_on_quit(&c, &s, now) && !is_due(&c, &s, now));
        assert_eq!(AutoConfig { keep: 0, every_days: 1000, password: Some(String::new()), ..Default::default() }.cleaned().keep, 1);
    }

    #[test]
    fn a_damaged_file_is_kept_aside_and_reported() {
        let d = std::env::temp_dir().join(format!("sozzini-autobackup-damaged-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(load(&d), AutoState::default(), "a missing file is plain off");
        assert!(!path(&d).exists());
        std::fs::write(path(&d), b"{\"config\": {\"enabled\": tru").unwrap();
        let st = load(&d);
        assert!(!st.config.enabled);
        assert!(st.status.last_error.as_deref().is_some_and(|e| e.starts_with(DAMAGED)) && st.status.failed_at.is_some());
        let aside = std::fs::read_dir(&d).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&format!("{FILE}.damaged-"))).count();
        assert_eq!(aside, 1, "the damaged file is kept");
        assert_eq!(load(&d), st, "the notice survives the next load");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A file locked by another program (neither readable nor movable) is no damage: no notice,
    /// nothing written over it, and the configuration is back once it reads again.
    #[cfg(unix)]
    #[test]
    fn an_unreadable_file_is_not_reset() {
        use std::os::unix::fs::PermissionsExt;
        let d = std::env::temp_dir().join(format!("sozzini-autobackup-locked-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let on = AutoState { config: AutoConfig { enabled: true, ..Default::default() }, ..Default::default() };
        save(&d, &on).unwrap();
        let bytes = std::fs::read(path(&d)).unwrap();
        std::fs::set_permissions(path(&d), std::fs::Permissions::from_mode(0o000)).unwrap();
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o555)).unwrap();
        let locked = std::fs::read(path(&d)).is_err();
        if locked {
            let st = load(&d);
            assert_eq!(st, AutoState::default(), "no damage notice for a lock");
            std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::set_permissions(path(&d), std::fs::Permissions::from_mode(0o600)).unwrap();
            assert_eq!(std::fs::read(path(&d)).unwrap(), bytes, "not overwritten");
            assert!(load(&d).config.enabled, "back once it reads again");
        }
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap();
        let _ = std::fs::remove_dir_all(&d);
    }

    const ID: &str = "0a1b2c3d";
    const OTHER: &str = "ffee0011";

    #[test]
    fn names_sort_by_time() {
        assert_eq!(file_name(0, ID), "Socinus-Studio-auto-0a1b2c3d-1970-01-01-000000Z.szbackup");
        assert_eq!(file_name(1_765_289_400_000, ID), "Socinus-Studio-auto-0a1b2c3d-2025-12-09-141000Z.szbackup");
        assert_eq!(manual_name(1_765_289_400_000), "Socinus-Studio-Full-2025-12-09.szbackup");
        assert!(file_name(1_000_000_000_000, ID) < file_name(1_000_000_001_000, ID));
    }

    #[test]
    fn install_id_is_made_once() {
        let mut st = AutoState::default();
        assert!(st.ensure_install_id());
        assert!(id_ok(&st.install_id));
        let id = st.install_id.clone();
        assert!(!st.ensure_install_id());
        assert_eq!(st.install_id, id);
        st.install_id = "../x".into();
        assert!(st.ensure_install_id(), "a damaged id is replaced");
    }

    #[test]
    fn prune_keeps_the_newest_and_never_foreign_files() {
        let dir = std::env::temp_dir().join(format!("sozzini-autobackup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..5 {
            std::fs::write(dir.join(file_name(1_000_000_000_000 + i * 1000, ID)), b"x").unwrap();
        }
        // Another computer syncing into the same folder: its backups and its running write stay.
        for i in 0..3 {
            std::fs::write(dir.join(file_name(1_000_000_000_000 + i * 1000, OTHER)), b"y").unwrap();
        }
        let theirs_part = format!("{}.part", file_name(1, OTHER));
        std::fs::write(dir.join(&theirs_part), b"half").unwrap();
        let fresh_part = format!("{}.part", file_name(10_000, ID));
        std::fs::write(dir.join(&fresh_part), b"half").unwrap();
        let old_part = format!("{}.part", file_name(1, ID));
        let f = std::fs::File::create(dir.join(&old_part)).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(25 * 3600)).unwrap();
        drop(f);
        std::fs::write(dir.join("Socinus-Studio-Full-2026-01-01.szbackup"), b"manual").unwrap();
        std::fs::write(dir.join("Steuer.pdf"), b"foreign").unwrap();
        let removed = prune(&dir, 2, ID).unwrap();
        assert_eq!(removed.len(), 4, "{removed:?}");
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        let mut want = vec![
            file_name(1_000_000_003_000, ID),
            file_name(1_000_000_004_000, ID),
            file_name(1_000_000_000_000, OTHER),
            file_name(1_000_000_001_000, OTHER),
            file_name(1_000_000_002_000, OTHER),
            theirs_part,
            fresh_part,
            "Socinus-Studio-Full-2026-01-01.szbackup".to_string(),
            "Steuer.pdf".to_string(),
        ];
        want.sort();
        assert_eq!(left, want);
        assert!(prune(&dir, 1, "../..").unwrap().is_empty(), "an invalid id removes nothing");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn state_file_roundtrip_is_private() {
        let dir = std::env::temp_dir().join(format!("sozzini-autobackup-state-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut st = AutoState::default();
        assert!(!st.config.enabled);
        st.config.password = Some("pw".into());
        st.status.last_at = Some(5);
        st.ensure_install_id();
        save(&dir, &st).unwrap();
        assert_eq!(load(&dir), st);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(path(&dir)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
