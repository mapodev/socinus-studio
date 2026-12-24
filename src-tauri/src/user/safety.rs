//! Crash safety of `user.db` (FEATURES 0.7): integrity check on start with a recovery path, and
//! automatic snapshots before every schema migration, after an app upgrade, before a replacing
//! backup import and once a day.
//!
//! Snapshots are complete SQLite files (`VACUUM INTO`) in `user-backups/` next to `user.db`,
//! named `user-<unix ms>-<reason>.db`; the newest [`KEEP`] are kept, and besides them the newest
//! daily, pre-migration, pre-upgrade and pre-import snapshot and one per day of the last [`DAYS_KEPT`] days
//! ([`retained`]), so a burst of snapshots (large sync merges) never takes every clean restore
//! point. The daily snapshot is taken at start and while the app runs. A damaged `user.db` is moved
//! aside (never deleted) as `user.db.damaged-<unix ms>` and replaced by the newest snapshot that
//! passes the check, or by an empty database when there is none. The UI learns about it through
//! [`Recovery`] (`user_status`).
//!
//! Durability: WAL with `synchronous = FULL`. WAL alone already survives a killed process (every
//! committed transaction is in the log); `FULL` adds a sync per commit, so a power loss right after
//! saving does not roll the last edits back either. User data is written rarely (notes autosave at
//! most once a second), so the extra sync costs nothing noticeable.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use super::{now_ms, Result, UserError};

/// Number of newest snapshots kept, whatever their reason.
pub const KEEP: usize = 7;
/// Days for which the newest snapshot of each day is kept besides the [`KEEP`] newest.
pub const DAYS_KEPT: i64 = 7;
/// Age after which the start of the app takes a fresh daily snapshot.
pub const DAILY_MS: i64 = 24 * 60 * 60 * 1000;

const DIR: &str = "user-backups";
const VERSION_FILE: &str = "app-version";

/// What the start had to repair; shown once in the UI.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    /// File name of the damaged database, kept next to `user.db`.
    pub damaged_copy: String,
    /// File name of the snapshot that was restored; `None` = started with empty user data.
    pub restored_from: Option<String>,
    /// Time of the restored snapshot (Unix ms).
    pub restored_at: Option<i64>,
}

pub fn backup_dir(db: &Path) -> PathBuf {
    db.parent().unwrap_or(Path::new(".")).join(DIR)
}

/// Pragmas of every read-write connection to `user.db`. Transactions start `IMMEDIATE`: the
/// write lock is taken before the first read, so a writer in another process (the MCP server)
/// makes it wait (`busy_timeout`) instead of failing at once with `SQLITE_BUSY` when a read
/// transaction tries to become a write transaction after the other process committed.
pub fn configure(conn: &mut Connection) -> Result<()> {
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;")?;
    conn.set_transaction_behavior(rusqlite::TransactionBehavior::Immediate);
    Ok(())
}

/// A read-only connection to `user.db` for work that must not hold the app's connection (snapshots,
/// the background integrity check). WAL gives it a consistent view while the app goes on writing.
fn open_reader(db: &Path) -> Result<Connection> {
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    c.busy_timeout(std::time::Duration::from_millis(3000))?;
    Ok(c)
}

/// Snapshot of `user.db` through its own read-only connection: the app's connection (and its
/// mutex) stays free while the copy is written.
pub fn snapshot_file(db: &Path, reason: &str) -> Result<PathBuf> {
    snapshot(&open_reader(db)?, db, reason)
}

/// `PRAGMA quick_check` of a database file (read-only); `false` for anything that is not a sound
/// SQLite database.
pub fn file_is_sound(path: &Path) -> bool {
    let Ok(c) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) else {
        return false;
    };
    connection_is_sound(&c)
}

fn connection_is_sound(c: &Connection) -> bool {
    match c.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0)) {
        Ok(s) => s == "ok",
        Err(_) => false,
    }
}

/// Snapshot file name: `user-<unix ms>-<reason>.db` (sortable by time).
fn snapshot_name(at: i64, reason: &str) -> String {
    let reason: String = reason.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').take(40).collect();
    format!("user-{at:013}-{reason}.db")
}

fn snapshot_time(name: &str) -> Option<i64> {
    name.strip_prefix("user-")?.get(..13)?.parse().ok()
}

/// Snapshots, newest first.
pub fn snapshots(db: &Path) -> Vec<(i64, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(backup_dir(db)) else { return Vec::new() };
    let mut out: Vec<(i64, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            (name.ends_with(".db")).then(|| snapshot_time(&name).map(|t| (t, e.path()))).flatten()
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    out
}

/// Writes a consistent copy of the open database (`VACUUM INTO`) and prunes old snapshots.
pub fn snapshot(conn: &Connection, db: &Path, reason: &str) -> Result<PathBuf> {
    let dir = backup_dir(db);
    std::fs::create_dir_all(&dir)?;
    let mut at = now_ms();
    // Two snapshots within the same millisecond keep their own names.
    while snapshots(db).iter().any(|(t, _)| *t == at) {
        at += 1;
    }
    let target = dir.join(snapshot_name(at, reason));
    let tmp = target.with_extension("tmp");
    sweep_temps(&dir, at);
    let _ = std::fs::remove_file(&tmp);
    let written = (|| -> Result<()> {
        conn.execute("VACUUM INTO ?1", [tmp.to_string_lossy()])?;
        // synced before and after the rename: a power loss never leaves a cut or vanished snapshot
        std::fs::OpenOptions::new().write(true).open(&tmp)?.sync_all()?;
        std::fs::rename(&tmp, &target)?;
        Ok(())
    })();
    if let Err(e) = written {
        // a copy cut short (full disk) must not keep the space it took: the app goes on without
        // the snapshot of an update, and every later write needs that room
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    crate::fileio::sync_parent_dir(&target);
    prune(db, KEEP);
    Ok(target)
}

/// A snapshot copy older than this was left by a crash or a failed write, not one being written.
const STALE_TEMP_MS: i64 = 60 * 60 * 1000;

/// Removes the partial copies (`user-<ms>-<reason>.tmp`) that a crash during a snapshot left
/// behind; [`snapshots`] and [`prune`] see only finished `.db` files. A copy another process may
/// still be writing (younger than [`STALE_TEMP_MS`]) stays.
fn sweep_temps(dir: &Path, now: i64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.ends_with(".tmp") && snapshot_time(&name).is_some_and(|t| now - t > STALE_TEMP_MS) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Deletes the snapshots [`retained`] does not keep.
pub fn prune(db: &Path, keep: usize) {
    let snaps = snapshots(db);
    let names: Vec<(i64, String)> = snaps.iter().map(|(t, p)| (*t, p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())).collect();
    let keep = retained(&names, keep, now_ms());
    for (i, (_, path)) in snaps.into_iter().enumerate() {
        if !keep.contains(&i) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// The reason part of a snapshot name (`user-<ms>-<reason>.db`).
fn snapshot_reason(name: &str) -> &str {
    name.get(19..).and_then(|r| r.strip_suffix(".db")).unwrap_or("")
}

/// Snapshots of these kinds are restore points of their own: the newest of each is kept however
/// many others came after it. Pre-upgrade snapshots (`before-<version>`) form one kind, and so do
/// those before a migration (`schema<N>`), the only ones an earlier version can still read.
fn protected_kind(reason: &str) -> Option<&'static str> {
    let number = |v: &str| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit());
    match reason {
        "daily" => Some("daily"),
        "before-import" => Some("before-import"),
        r if r.strip_prefix("schema").is_some_and(number) => Some("schema"),
        r if r.strip_prefix("before-").is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit())) => Some("before-version"),
        _ => None,
    }
}

/// Which snapshots to keep (indices into `snaps`, newest first, as `(time, file name)`): the
/// newest `keep`, the newest of every protected kind, and the newest of each of the last
/// [`DAYS_KEPT`] days.
fn retained(snaps: &[(i64, String)], keep: usize, now: i64) -> std::collections::HashSet<usize> {
    let mut out: std::collections::HashSet<usize> = (0..snaps.len().min(keep)).collect();
    let mut kinds = std::collections::HashSet::new();
    let mut days = std::collections::HashSet::new();
    for (i, (t, name)) in snaps.iter().enumerate() {
        if let Some(kind) = protected_kind(snapshot_reason(name)) {
            if kinds.insert(kind) {
                out.insert(i);
            }
        }
        let age_days = (now - t).max(0) / DAILY_MS;
        if age_days < DAYS_KEPT && days.insert(t.div_euclid(DAILY_MS)) {
            out.insert(i);
        }
    }
    out
}

fn sidecars(db: &Path) -> [PathBuf; 2] {
    let s = db.as_os_str().to_string_lossy();
    [PathBuf::from(format!("{s}-wal")), PathBuf::from(format!("{s}-shm"))]
}

/// Moves a damaged `user.db` (and its WAL files) aside and puts the newest sound snapshot in its
/// place. Returns what happened.
fn recover(db: &Path) -> Result<Recovery> {
    let at = now_ms();
    let damaged_name = format!("{}.damaged-{at}", db.file_name().and_then(|n| n.to_str()).unwrap_or("user.db"));
    let damaged = db.with_file_name(&damaged_name);
    std::fs::rename(db, &damaged)?;
    // The WAL and shared-memory files belong to the damaged file: left in place, SQLite would
    // replay the old log into the restored snapshot. They go aside with it (or, if that fails, are
    // deleted); one that cannot be removed at all stops the recovery before the snapshot is put
    // in place, and the damaged file goes back to its name: otherwise the next start would find
    // no user.db, create an empty one and never offer the recovery again.
    if let Err(e) = sidecars_aside(db, &damaged, &damaged_name) {
        if let Err(back) = std::fs::rename(&damaged, db) {
            log::warn!("damaged user.db not put back after a failed recovery ({back})");
        }
        return Err(e.into());
    }
    for (time, snap) in snapshots(db) {
        if file_is_sound(&snap) {
            copy_durable(&snap, db)?;
            let name = snap.file_name().map(|n| n.to_string_lossy().to_string());
            log::warn!("user.db was damaged; restored {name:?}, damaged copy kept as {damaged_name}");
            return Ok(Recovery { damaged_copy: damaged_name, restored_from: name, restored_at: Some(time) });
        }
    }
    log::warn!("user.db was damaged and no sound snapshot exists; starting empty (damaged copy {damaged_name})");
    Ok(Recovery { damaged_copy: damaged_name, restored_from: None, restored_at: None })
}

fn sidecars_aside(db: &Path, damaged: &Path, damaged_name: &str) -> std::io::Result<()> {
    for (i, side) in sidecars(db).iter().enumerate() {
        if side.exists() {
            let aside = damaged.with_file_name(format!("{damaged_name}-{}", ["wal", "shm"][i]));
            if let Err(e) = std::fs::rename(side, &aside) {
                log::warn!("{side:?} not moved aside ({e}); deleting it");
                std::fs::remove_file(side)?;
            }
        }
    }
    Ok(())
}

/// Copies `from` over `to` through a synced temporary file renamed into place, then syncs the
/// folder: a crash, power loss or full disk during the recovery leaves no half-copied `user.db`
/// (which the app would open and write to).
fn copy_durable(from: &Path, to: &Path) -> std::io::Result<()> {
    let name = to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "user.db".into());
    let tmp = to.with_file_name(format!("{name}.recover-tmp"));
    let copied = (|| {
        std::fs::copy(from, &tmp)?;
        std::fs::OpenOptions::new().write(true).open(&tmp)?.sync_all()?;
        std::fs::rename(&tmp, to)
    })();
    if copied.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    copied?;
    crate::fileio::sync_parent_dir(to);
    Ok(())
}

fn is_corruption(e: &UserError) -> bool {
    matches!(
        e,
        UserError::Sql(rusqlite::Error::SqliteFailure(f, _))
            if matches!(f.code, rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
    )
}

/// How much checking the start does before it opens `user.db`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Check {
    /// `PRAGMA quick_check` before opening (after an unclean exit, or when asked for).
    Full,
    /// Opening only; the caller runs [`check_in_background`]. A file that is not a database at
    /// all is still caught (opening it fails with `SQLITE_NOTADB`).
    Deferred,
}

/// Outcome of the start's integrity probe.
enum Probe {
    Sound,
    Damaged,
    /// The check could not run (locked, permission, I/O): says nothing about damage.
    Unreadable(UserError),
}

fn is_busy(e: &UserError) -> bool {
    matches!(
        e,
        UserError::Sql(rusqlite::Error::SqliteFailure(f, _))
            if matches!(f.code, rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}

/// Tries of the probe while another process (the MCP server) holds the file.
const PROBE_TRIES: usize = 3;

/// `PRAGMA quick_check` on a read-write connection (opening it replays a WAL left by a killed
/// process). Only a check result other than `ok`, `SQLITE_CORRUPT` or `SQLITE_NOTADB` counts as
/// damage; a busy file is tried again.
fn probe(db: &Path) -> Probe {
    probe_with(db, std::time::Duration::from_millis(3000), PROBE_TRIES)
}

fn probe_with(db: &Path, busy: std::time::Duration, tries: usize) -> Probe {
    let once = || -> Result<String> {
        let c = Connection::open(db)?;
        c.busy_timeout(busy)?;
        Ok(c.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))?)
    };
    let mut last = None;
    for attempt in 0..tries {
        match once() {
            Ok(s) if s == "ok" => return Probe::Sound,
            Ok(_) => return Probe::Damaged,
            Err(e) if is_corruption(&e) => return Probe::Damaged,
            Err(e) if is_busy(&e) => {
                last = Some(e);
                if attempt + 1 < tries {
                    std::thread::sleep(busy.min(std::time::Duration::from_millis(250)));
                }
            }
            Err(e) => return Probe::Unreadable(e),
        }
    }
    Probe::Unreadable(last.unwrap_or_else(|| UserError::Unavailable("busy".into())))
}

/// Marker in `user-backups/`: the background check found damage, so the next start checks fully
/// (and recovers) before it opens the file.
const CHECK_MARKER: &str = "check-next-start";

/// Whether the background check of an earlier run asked for a full check at this start.
pub fn check_requested(db: &Path) -> bool {
    backup_dir(db).join(CHECK_MARKER).exists()
}

/// `PRAGMA quick_check` on its own read-only connection after a clean start ([`Check::Deferred`]),
/// so the first window is not held up by reading the whole file. Damage found here is repaired
/// at the next start (the running connection keeps working on what it can read).
pub fn check_in_background(db: &Path) {
    let db = db.to_path_buf();
    let spawned = std::thread::Builder::new().name("user-db-check".into()).spawn(move || {
        if !background_check(&db) {
            log::warn!("user.db failed its integrity check; the next start repairs it");
        }
    });
    if let Err(e) = spawned {
        log::warn!("user.db background check not started: {e}");
    }
}

/// The background check itself; `false` when it found damage (and left the marker).
fn background_check(db: &Path) -> bool {
    let result = open_reader(db).and_then(|c| Ok(c.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))?));
    let damaged = match &result {
        Ok(s) => s != "ok",
        Err(e) => is_corruption(e),
    };
    if damaged {
        let dir = backup_dir(db);
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join(CHECK_MARKER), b"quick_check failed");
    } else if let Err(e) = &result {
        log::info!("user.db background check skipped: {e}");
    }
    !damaged
}

/// Opens `user.db` safely: checks it, recovers a damaged file, snapshots before a migration or
/// after an app upgrade, migrates. `app_version` is the version of the running program.
pub fn open_checked(db: &Path, app_version: &str) -> Result<(Connection, Option<Recovery>)> {
    open_checked_with(db, app_version, Check::Full)
}

/// [`open_checked`] with the given amount of checking before the open.
pub fn open_checked_with(db: &Path, app_version: &str, check: Check) -> Result<(Connection, Option<Recovery>)> {
    if let Some(dir) = db.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut recovery = None;
    if db.exists() && check == Check::Full {
        match probe(db) {
            Probe::Sound => {}
            Probe::Damaged => recovery = Some(recover(db)?),
            // Locked by another process, no permission, I/O error: not damage. The file stays
            // where it is and the app shows user data as unavailable.
            Probe::Unreadable(e) => return Err(UserError::Unavailable(format!("user.db cannot be checked: {e}"))),
        }
    }
    let conn = match open_and_prepare(db, app_version) {
        Ok(c) => c,
        Err(e) if is_corruption(&e) && recovery.is_none() => {
            recovery = Some(recover(db)?);
            open_and_prepare(db, app_version)?
        }
        Err(e) => return Err(e),
    };
    if recovery.is_some() {
        // Restored from a snapshot: its journal may not match the rows any more (rowids reused).
        super::undo::clear(&conn)?;
    }
    if check == Check::Full {
        let _ = std::fs::remove_file(backup_dir(db).join(CHECK_MARKER));
    }
    Ok((conn, recovery))
}

fn open_and_prepare(db: &Path, app_version: &str) -> Result<Connection> {
    let existed = db.exists();
    let mut conn = Connection::open(db)?;
    configure(&mut conn)?;
    let current = super::schema_version(&conn)?;
    // Before any snapshot: a program that cannot read the file must not push out the restore
    // points it could read, one failed start after another.
    super::known_schema(current)?;
    let target = super::schema::current_version();
    let version_file = backup_dir(db).join(VERSION_FILE);
    let last_version = std::fs::read_to_string(&version_file).ok().map(|s| s.trim().to_string());
    // The restore point before a migration is required; the one after an update without a schema
    // change is best effort: a full disk or an unwritable `user-backups/` must not make every note
    // unavailable at the first start of a new version. The next start tries again (the version
    // file is only written once that snapshot exists).
    let mut noted = true;
    if existed && current > 0 {
        if current < target {
            snapshot(&conn, db, &format!("schema{current}"))?;
        } else if last_version.as_deref().is_some_and(|v| v != app_version) {
            if let Err(e) = snapshot(&conn, db, &format!("before-{app_version}")) {
                log::warn!("user.db: snapshot before {app_version} not taken: {e}");
                noted = false;
            }
        }
    }
    super::migrate(&mut conn)?;
    super::undo::install(&conn)?;
    crate::sync::db::install(&conn)?;
    if noted && last_version.as_deref() != Some(app_version) {
        let written = std::fs::create_dir_all(backup_dir(db)).and_then(|_| std::fs::write(&version_file, app_version));
        if let Err(e) = written {
            log::warn!("user.db: app version not noted: {e}");
        }
    }
    Ok(conn)
}

/// Takes the daily snapshot in the background when the newest one is older than [`DAILY_MS`]
/// (its own read connection, so the start is not delayed). Called at start and periodically
/// while the app runs (an app left open for a week still gets one a day).
///
/// At most one daily snapshot per database runs at a time: the start and the first periodic
/// tick could otherwise both find the newest snapshot too old and write two at once (sharing a
/// temporary name when they land in the same millisecond).
pub fn daily_snapshot_in_background(db: &Path) {
    let newest = snapshots(db).first().map(|(t, _)| *t).unwrap_or(0);
    if now_ms() - newest < DAILY_MS || !db.exists() {
        return;
    }
    let Some(claim) = DailyClaim::take(db) else { return };
    let db = db.to_path_buf();
    let spawned = std::thread::Builder::new().name("user-db-daily".into()).spawn(move || {
        let _claim = claim;
        if let Err(e) = snapshot_file(&db, "daily") {
            log::warn!("daily user.db snapshot failed: {e}");
        }
    });
    if let Err(e) = spawned {
        log::warn!("daily user.db snapshot not started: {e}");
    }
}

/// Databases whose daily snapshot is running (in-flight flag per file; tests use several).
static DAILY_RUNNING: parking_lot::Mutex<Vec<PathBuf>> = parking_lot::Mutex::new(Vec::new());

/// The right to take the daily snapshot of one database; released when dropped.
struct DailyClaim(PathBuf);

impl DailyClaim {
    /// `None` while another daily snapshot of `db` runs.
    fn take(db: &Path) -> Option<DailyClaim> {
        let mut running = DAILY_RUNNING.lock();
        if running.iter().any(|p| p == db) {
            return None;
        }
        running.push(db.to_path_buf());
        Some(DailyClaim(db.to_path_buf()))
    }
}

impl Drop for DailyClaim {
    fn drop(&mut self) {
        DAILY_RUNNING.lock().retain(|p| p != &self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::user::{model, open_db, Anchor};

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sozzini-safety-{tag}-{}-{}", std::process::id(), now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn add_note(c: &mut Connection, body: &str) {
        let a = Anchor::Bible { version: None, canon_from: 43_001_001, canon_to: 43_001_001, word_from: None, word_to: None };
        model::add_note(c, &a, body, &[]).unwrap();
    }

    fn note_count(c: &Connection) -> i64 {
        c.query_row("SELECT count(*) FROM note", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn pragmas_are_wal_and_full() {
        let dir = temp_dir("pragmas");
        let (c, rec) = open_checked(&dir.join("user.db"), "0.1.0").unwrap();
        assert!(rec.is_none());
        let mode: String = c.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
        let sync: i64 = c.query_row("PRAGMA synchronous", [], |r| r.get(0)).unwrap();
        assert_eq!(mode, "wal");
        assert_eq!(sync, 2, "synchronous = FULL");
    }

    #[test]
    fn snapshot_before_migration_and_after_upgrade() {
        let dir = temp_dir("migrate");
        let db = dir.join("user.db");
        // A database at schema 1 with one note.
        {
            let mut c = Connection::open(&db).unwrap();
            let tx = c.transaction().unwrap();
            for ddl in crate::user::schema::MIGRATIONS[0] {
                tx.execute_batch(ddl).unwrap();
            }
            tx.execute("INSERT INTO schema_version (version) VALUES (1)", []).unwrap();
            tx.commit().unwrap();
            add_note(&mut c, "before the migration");
        }
        let (c, _) = open_checked(&db, "0.1.0").unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        let snaps = snapshots(&db);
        assert_eq!(snaps.len(), 1);
        assert!(snaps[0].1.to_string_lossy().ends_with("-schema1.db"));
        let old = Connection::open(&snaps[0].1).unwrap();
        assert_eq!(crate::user::schema_version(&old).unwrap(), 1, "snapshot holds the old schema");
        assert_eq!(note_count(&old), 1);
        drop(c);
        // Same version again: no new snapshot. Newer program version: one more.
        drop(open_checked(&db, "0.1.0").unwrap());
        assert_eq!(snapshots(&db).len(), 1);
        drop(open_checked(&db, "0.2.0").unwrap());
        let snaps = snapshots(&db);
        assert_eq!(snaps.len(), 2);
        assert!(snaps[0].1.to_string_lossy().ends_with("-before-0.2.0.db"));
    }

    /// The MCP server (`--mcp`) of an updated binary that migrates user.db before the app ever ran
    /// takes the same restore point as the app (`schema<old>`).
    #[test]
    fn the_mcp_connection_snapshots_before_a_migration() {
        let dir = temp_dir("mcp-migrate");
        let db = dir.join("user.db");
        {
            let mut c = Connection::open(&db).unwrap();
            let tx = c.transaction().unwrap();
            for ddl in crate::user::schema::MIGRATIONS[0] {
                tx.execute_batch(ddl).unwrap();
            }
            tx.execute("INSERT INTO schema_version (version) VALUES (1)", []).unwrap();
            tx.commit().unwrap();
            add_note(&mut c, "before the migration");
        }
        let c = crate::user::open_db_shared(&db).unwrap();
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
        let snaps = snapshots(&db);
        assert_eq!(snaps.len(), 1, "{snaps:?}");
        assert!(snaps[0].1.to_string_lossy().ends_with("-schema1.db"));
        assert_eq!(note_count(&Connection::open(&snaps[0].1).unwrap()), 1);
        drop(c);
        // Current schema: no snapshot, no write.
        drop(crate::user::open_db_shared(&db).unwrap());
        assert_eq!(snapshots(&db).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A partial copy that a crash or a full disk left during a snapshot is removed by the next
    /// snapshot once it is old; one another process may still be writing stays, as do other files.
    #[test]
    fn partial_snapshot_copies_are_swept() {
        let dir = temp_dir("sweep-temps");
        let db = dir.join("user.db");
        let (c, _) = open_checked(&db, "0.1.0").unwrap();
        let backups = backup_dir(&db);
        std::fs::create_dir_all(&backups).unwrap();
        let partial = |age: i64| backups.join(snapshot_name(now_ms() - age, "before-0.6.0")).with_extension("tmp");
        let (old, young, other) = (partial(2 * STALE_TEMP_MS), partial(1_000), backups.join("notes.tmp"));
        for p in [&old, &young, &other] {
            std::fs::write(p, vec![7u8; 4096]).unwrap();
        }
        snapshot(&c, &db, "manual").unwrap();
        assert!(!old.exists(), "a stale partial copy is removed");
        assert!(young.exists(), "a copy being written stays");
        assert!(other.exists(), "files that are no snapshot copies stay");
        drop(c);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The first start of a new version with a full disk or an unwritable `user-backups/` still
    /// opens the notes; the snapshot it could not take is tried again at the next start.
    #[cfg(unix)]
    #[test]
    fn an_update_snapshot_that_cannot_be_written_does_not_lock_the_user_data() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("readonly-backups");
        let db = dir.join("user.db");
        {
            let (mut c, _) = open_checked(&db, "0.1.0").unwrap();
            add_note(&mut c, "kept");
        }
        let backups = backup_dir(&db);
        let before = snapshots(&db).len();
        std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o555)).unwrap();
        let opened = open_checked(&db, "0.2.0");
        std::fs::set_permissions(&backups, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (c, _) = opened.expect("user data stays available");
        assert_eq!(note_count(&c), 1);
        assert_eq!(snapshots(&db).len(), before, "nothing could be written");
        drop(c);
        // Writable again: the next start takes the missed snapshot and notes the version.
        drop(open_checked(&db, "0.2.0").unwrap());
        assert!(snapshots(&db).iter().any(|(_, p)| p.to_string_lossy().ends_with("-before-0.2.0.db")));
        assert_eq!(std::fs::read_to_string(backups.join(VERSION_FILE)).unwrap().trim(), "0.2.0");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A burst of large sync merges keeps the last clean points: the newest daily, pre-migration,
    /// pre-upgrade and pre-import snapshot and one per recent day survive however many merges follow.
    #[test]
    fn a_burst_of_snapshots_keeps_the_older_restore_points() {
        let day = DAILY_MS;
        let now = 100 * day;
        let mut snaps: Vec<(i64, String)> = Vec::new();
        for i in 0..12 {
            snaps.push((now - i, format!("user-{:013}-sync-merge.db", now - i)));
        }
        snaps.push((now - day, format!("user-{:013}-daily.db", now - day)));
        snaps.push((now - 2 * day, format!("user-{:013}-before-0.4.1.db", now - 2 * day)));
        snaps.push((now - 3 * day, format!("user-{:013}-before-import.db", now - 3 * day)));
        snaps.push((now - 4 * day, format!("user-{:013}-daily.db", now - 4 * day)));
        snaps.push((now - 30 * day, format!("user-{:013}-daily.db", now - 30 * day)));
        snaps.push((now - 31 * day, format!("user-{:013}-before-0.3.0.db", now - 31 * day)));
        // Audit C7: the last file an earlier version can read, and the one of the update before.
        snaps.push((now - 40 * day, format!("user-{:013}-schema25.db", now - 40 * day)));
        snaps.push((now - 90 * day, format!("user-{:013}-schema13.db", now - 90 * day)));
        let keep = retained(&snaps, KEEP, now);
        let kept: Vec<&str> = (0..snaps.len()).filter(|i| keep.contains(i)).map(|i| snapshot_reason(&snaps[i].1)).collect();
        assert_eq!(kept.iter().filter(|r| **r == "sync-merge").count(), KEEP, "{kept:?}");
        for r in ["daily", "before-0.4.1", "before-import", "schema25"] {
            assert!(kept.contains(&r), "{r} kept: {kept:?}");
        }
        assert_eq!(kept.iter().filter(|r| **r == "daily").count(), 2, "the newest daily and the one of day 4 (one per day)");
        assert!(!kept.contains(&"before-0.3.0"), "an older pre-upgrade snapshot goes");
        assert!(!kept.contains(&"schema13"), "an older pre-migration snapshot goes");
        assert!(keep.len() <= KEEP + 4 + DAYS_KEPT as usize);
    }

    #[test]
    fn only_the_newest_snapshots_are_kept() {
        let dir = temp_dir("prune");
        let db = dir.join("user.db");
        let (c, _) = open_checked(&db, "0.1.0").unwrap();
        for i in 0..(KEEP + 3) {
            snapshot(&c, &db, &format!("t{i}")).unwrap();
        }
        let snaps = snapshots(&db);
        assert_eq!(snaps.len(), KEEP);
        assert!(snaps[0].1.to_string_lossy().ends_with(&format!("-t{}.db", KEEP + 2)), "{:?}", snaps[0].1);
    }

    #[test]
    fn damaged_database_is_moved_aside_and_the_newest_snapshot_restored() {
        let dir = temp_dir("recover");
        let db = dir.join("user.db");
        {
            let (mut c, _) = open_checked(&db, "0.1.0").unwrap();
            add_note(&mut c, "kept in the snapshot");
            snapshot(&c, &db, "daily").unwrap();
            add_note(&mut c, "after the snapshot");
            c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
        }
        // Damage the file: overwrite pages in the middle.
        let mut bytes = std::fs::read(&db).unwrap();
        let mid = bytes.len() / 2;
        for b in bytes.iter_mut().skip(100).take(mid) {
            *b = 0x5a;
        }
        std::fs::write(&db, bytes).unwrap();
        assert!(!file_is_sound(&db));

        let (c, rec) = open_checked(&db, "0.1.0").unwrap();
        let rec = rec.expect("recovery reported");
        assert!(rec.restored_from.as_deref().unwrap().ends_with("-daily.db"));
        assert!(dir.join(&rec.damaged_copy).exists(), "damaged copy kept");
        assert_eq!(note_count(&c), 1, "state of the snapshot");
        assert!(connection_is_sound(&c));
        assert!(!dir.join("user.db.recover-tmp").exists(), "the snapshot is copied through a temporary file");
    }

    /// Audit 0.4.2: the stale `-wal`/`-shm` of a damaged file go aside with it, so the restored
    /// snapshot does not get the old log replayed into it.
    #[test]
    fn recovery_moves_the_stale_wal_aside_with_the_damaged_file() {
        let dir = temp_dir("recover-wal");
        let db = dir.join("user.db");
        {
            let (mut c, _) = open_checked(&db, "0.1.0").unwrap();
            add_note(&mut c, "kept in the snapshot");
            snapshot(&c, &db, "daily").unwrap();
            c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
        }
        std::fs::write(&db, b"not a database any more").unwrap();
        let [wal, shm] = sidecars(&db);
        std::fs::write(&wal, b"stale log").unwrap();
        std::fs::write(&shm, b"stale index").unwrap();
        let rec = recover(&db).unwrap();
        assert!(rec.restored_from.is_some());
        assert!(!wal.exists() && !shm.exists(), "no stale sidecar next to the restored file");
        assert_eq!(std::fs::read(dir.join(format!("{}-wal", rec.damaged_copy))).unwrap(), b"stale log");
        assert_eq!(std::fs::read(dir.join(format!("{}-shm", rec.damaged_copy))).unwrap(), b"stale index");
        let c = Connection::open(&db).unwrap();
        assert_eq!(note_count(&c), 1, "state of the snapshot");
    }

    /// QA 0.5: a sidecar that can be neither moved nor deleted stops the recovery and leaves the
    /// damaged user.db under its own name (not a missing one the next start would replace by an
    /// empty database without a recovery notice).
    #[cfg(windows)]
    #[test]
    fn a_locked_sidecar_stops_the_recovery_without_losing_user_db() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp_dir("recover-locked");
        let db = dir.join("user.db");
        {
            let (mut c, _) = open_checked(&db, "0.1.0").unwrap();
            add_note(&mut c, "kept in the snapshot");
            snapshot(&c, &db, "daily").unwrap();
            c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
        }
        std::fs::write(&db, b"not a database any more").unwrap();
        let [wal, _] = sidecars(&db);
        std::fs::write(&wal, b"stale log").unwrap();
        // held without sharing: neither renamed nor deleted
        let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(&wal).unwrap();
        assert!(recover(&db).is_err());
        assert_eq!(std::fs::read(&db).unwrap(), b"not a database any more", "the damaged file keeps its name");
        drop(lock);
        let rec = recover(&db).unwrap();
        assert!(rec.restored_from.is_some(), "the next attempt recovers");
    }

    /// Audit 0.4.2: only one daily snapshot of a database runs at a time.
    #[test]
    fn only_one_daily_snapshot_runs_at_a_time() {
        let dir = temp_dir("daily-once");
        let db = dir.join("user.db");
        let other = dir.join("other.db");
        let claim = DailyClaim::take(&db).expect("free");
        assert!(DailyClaim::take(&db).is_none(), "a second one is refused");
        assert!(DailyClaim::take(&other).is_some(), "another database is not held up");
        // while one runs, the start and the periodic tick start no second snapshot
        drop(open_checked(&db, "0.1.0").unwrap());
        daily_snapshot_in_background(&db);
        daily_snapshot_in_background(&db);
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(snapshots(&db).iter().all(|(_, p)| !p.to_string_lossy().ends_with("-daily.db")));
        drop(claim);
        assert!(DailyClaim::take(&db).is_some(), "released when done");
    }

    /// A recovery that cannot copy the snapshot (full disk, a vanished file) leaves no partial
    /// `user.db` behind for the app to open and write to.
    #[test]
    fn a_failed_recovery_copy_leaves_no_half_database() {
        let dir = temp_dir("recover-copy");
        let to = dir.join("user.db");
        assert!(copy_durable(&dir.join("missing.db"), &to).is_err());
        assert!(!to.exists());
        assert!(!dir.join("user.db.recover-tmp").exists());
        std::fs::write(dir.join("snap.db"), b"snapshot bytes").unwrap();
        copy_durable(&dir.join("snap.db"), &to).unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), b"snapshot bytes");
        assert!(!dir.join("user.db.recover-tmp").exists());
    }

    #[test]
    fn garbage_without_snapshot_starts_empty() {
        let dir = temp_dir("garbage");
        let db = dir.join("user.db");
        std::fs::write(&db, b"this is not a database at all, just text").unwrap();
        let (c, rec) = open_checked(&db, "0.1.0").unwrap();
        let rec = rec.expect("recovery reported");
        assert_eq!(rec.restored_from, None);
        assert!(dir.join(&rec.damaged_copy).exists());
        assert_eq!(note_count(&c), 0);
        assert_eq!(crate::user::schema_version(&c).unwrap(), crate::user::schema::current_version());
    }

    #[test]
    fn newer_schema_is_not_treated_as_damage() {
        let dir = temp_dir("newer");
        let db = dir.join("user.db");
        {
            let c = open_db(&db).unwrap();
            c.execute("UPDATE schema_version SET version = 999", []).unwrap();
        }
        assert!(open_checked(&db, "0.1.0").is_err());
        assert!(db.exists(), "the file stays where it is");
        assert!(std::fs::read_dir(&dir).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().contains("damaged")));
    }

    /// Audit C7: after an update and back, the older version refuses the file at every start and
    /// takes no snapshot of it: the restore points stay as they are.
    #[test]
    fn a_program_too_old_for_the_file_takes_no_snapshot() {
        let dir = temp_dir("too-old");
        let db = dir.join("user.db");
        let (c, _) = open_checked(&db, "99.0.0").unwrap();
        c.execute("UPDATE schema_version SET version = 999", []).unwrap();
        snapshot(&c, &db, "schema25").unwrap();
        drop(c);
        let before = snapshots(&db);
        for _ in 0..=KEEP {
            let e = open_checked(&db, "0.1.0").unwrap_err().to_string();
            assert!(e.contains("newer version"), "{e}");
        }
        assert_eq!(snapshots(&db), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A file another process holds (here: exclusive locking) is not damage: the probe says it
    /// cannot read it and nothing is moved aside or restored.
    #[test]
    fn busy_file_is_not_treated_as_damage() {
        let dir = temp_dir("busy");
        let db = dir.join("user.db");
        {
            let (mut c, _) = open_checked(&db, "0.1.0").unwrap();
            add_note(&mut c, "mine");
        }
        let holder = Connection::open(&db).unwrap();
        holder.execute_batch("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE note SET body = body; COMMIT;").unwrap();
        assert!(matches!(probe_with(&db, std::time::Duration::from_millis(20), 2), Probe::Unreadable(_)));
        assert!(db.exists(), "the file stays where it is");
        assert!(std::fs::read_dir(&dir).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().contains("damaged")));
        drop(holder);
        assert!(matches!(probe_with(&db, std::time::Duration::from_millis(20), 2), Probe::Sound));
        let (c, rec) = open_checked(&db, "0.1.0").unwrap();
        assert!(rec.is_none());
        assert_eq!(note_count(&c), 1);
    }

    /// After a clean exit the start opens without the full check; the check runs beside the app,
    /// and damage it finds is repaired at the next start.
    #[test]
    fn deferred_check_repairs_at_the_next_start() {
        let dir = temp_dir("deferred");
        let db = dir.join("user.db");
        {
            let (mut c, _) = open_checked(&db, "0.1.0").unwrap();
            add_note(&mut c, "kept");
            snapshot(&c, &db, "daily").unwrap();
            add_note(&mut c, "later");
        }
        assert!(background_check(&db), "a sound file passes");
        assert!(!check_requested(&db));
        let mut bytes = std::fs::read(&db).unwrap();
        let mid = bytes.len() / 2;
        for b in bytes.iter_mut().skip(4096).take(mid) {
            *b = 0x5a;
        }
        std::fs::write(&db, bytes).unwrap();
        assert!(!background_check(&db), "damage found");
        assert!(check_requested(&db), "the next start checks fully");
        let (c, rec) = open_checked(&db, "0.1.0").unwrap();
        assert!(rec.is_some(), "repaired");
        assert_eq!(note_count(&c), 1, "state of the snapshot");
        assert!(!check_requested(&db), "marker cleared");
    }

    /// The deferred open still catches a file that is no database at all.
    #[test]
    fn deferred_open_catches_garbage() {
        let dir = temp_dir("deferred-garbage");
        let db = dir.join("user.db");
        std::fs::write(&db, b"this is not a database at all, just text").unwrap();
        let (c, rec) = open_checked_with(&db, "0.1.0", Check::Deferred).unwrap();
        assert!(rec.is_some());
        assert_eq!(note_count(&c), 0);
    }

    #[test]
    fn snapshot_names_sort_by_time() {
        assert_eq!(snapshot_name(1_700_000_000_000, "schema 3/../x"), "user-1700000000000-schema3..x.db");
        assert_eq!(snapshot_time("user-1700000000000-daily.db"), Some(1_700_000_000_000));
        assert_eq!(snapshot_time("other.db"), None);
    }

    /// Child half of [`killed_writer_loses_no_committed_edit`]: saves a growing note body in a
    /// loop (like the editor's autosave) and reports each committed save on stdout.
    #[test]
    #[ignore = "run by killed_writer_loses_no_committed_edit as a child process"]
    fn crash_child_writer() {
        let Ok(path) = std::env::var("SOZZINI_CRASH_DB") else { return };
        let (mut c, _) = open_checked(Path::new(&path), "0.1.0").unwrap();
        add_note(&mut c, "");
        let id: i64 = c.query_row("SELECT max(id) FROM note", [], |r| r.get(0)).unwrap();
        let mut body = String::new();
        for i in 0.. {
            body.push_str(&format!("{i} "));
            model::update_note(&mut c, id, &body, &[]).unwrap();
            println!("SAVED {i}");
            use std::io::Write;
            std::io::stdout().flush().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
    }

    /// Kills a process in the middle of saving note edits (SIGKILL, no clean shutdown) and checks
    /// that the database is sound and holds every save the process reported as done.
    #[test]
    fn killed_writer_loses_no_committed_edit() {
        use std::io::{BufRead, BufReader};
        use std::process::{Command, Stdio};
        let dir = temp_dir("kill");
        let db = dir.join("user.db");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "user::safety::tests::crash_child_writer", "--ignored", "--nocapture", "--test-threads=1"])
            .env("SOZZINI_CRASH_DB", &db)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut last = -1i64;
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        while let Some(Ok(line)) = lines.next() {
            if let Some(n) = line.strip_prefix("SAVED ") {
                last = n.trim().parse().unwrap();
                if last >= 150 {
                    break;
                }
            }
        }
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(last >= 150, "child did not write ({last})");

        let (c, rec) = open_checked(&db, "0.1.0").unwrap();
        assert!(rec.is_none(), "no damage after a kill");
        let body: String = c.query_row("SELECT body FROM note ORDER BY id DESC LIMIT 1", [], |r| r.get(0)).unwrap();
        let saved: i64 = body.split_whitespace().last().unwrap().parse().unwrap();
        assert!(saved >= last, "last reported save {last}, database has {saved}");
    }
}
