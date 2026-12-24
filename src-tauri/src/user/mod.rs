//! User data (`user.db` in the app data directory): highlights, notes, note documents, tags,
//! collections, bookmarks, history, reading plan progress; backups as `.szbackup`; import of Socinus Bible
//! backups (`mobile`).
//!
//! Plain SQLite (no key): the data belongs to the user (PLAN §4.3 no. 7). Work quotes are never
//! stored as plain text, only as an [`Anchor`]; they are displayed through
//! `commands::user::user_resolve_quotes`, which uses the read throttle.

pub mod audiobooks;
pub mod autobackup;
pub mod backup;
pub mod bookmarks;
pub mod custom_plans;
pub mod crosslinks;
pub mod bookbuilder;
pub mod doc;
pub mod drill;
pub mod highlights;
pub mod illustrations;
pub mod links;
pub mod lists;
pub mod fullbackup;
pub mod memory;
pub mod mirror;
pub mod mobile;
pub mod model;
pub mod pack;
pub mod plans;
pub mod prayer;
pub mod preaching;
pub mod quiz;
pub mod reading;
pub mod safety;
pub mod schema;
pub mod searches;
pub mod ranges;
pub mod structured;
pub mod topicpaths;
pub mod trainer;
pub mod undo;
pub mod unread;

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use rusqlite::types::Value;
use rusqlite::{Connection, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum UserError {
    #[error("user data database error: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("{0}")]
    Invalid(String),
    #[error("not found")]
    NotFound,
    #[error("file error: {0}")]
    Io(#[from] std::io::Error),
    #[error("backup unreadable: {0}")]
    Format(String),
    #[error("wrong password or damaged backup")]
    Decrypt,
    #[error("the backup is password protected")]
    PasswordRequired,
    #[error("user data unavailable: {0}")]
    Unavailable(String),
    #[error("{0}")]
    Content(String),
    /// An editor saved over a version it had not seen (sync, another window, undo); nothing was
    /// overwritten.
    #[error("changed elsewhere")]
    ChangedElsewhere,
}

impl Serialize for UserError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl From<crate::content::ContentError> for UserError {
    fn from(e: crate::content::ContentError) -> Self {
        UserError::Content(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, UserError>;

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Reference to a Bible passage or a work passage. Never text.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Anchor {
    /// Bible passage as canon IDs; no `version` = applies to every edition; optional word range.
    Bible {
        #[serde(default)]
        version: Option<String>,
        canon_from: i64,
        canon_to: i64,
        #[serde(default)]
        word_from: Option<i64>,
        #[serde(default)]
        word_to: Option<i64>,
    },
    /// Character range [char_start, char_end) of a work block.
    Work { work_slug: String, lang: String, block_id: i64, char_start: i64, char_end: i64 },
}

const MAX_CANON: i64 = 99_999_999;

impl Anchor {
    pub fn validate(&self) -> Result<()> {
        match self {
            Anchor::Bible { version, canon_from, canon_to, word_from, word_to } => {
                if *canon_from < 1_000_000 || *canon_to < *canon_from || *canon_to > MAX_CANON {
                    return Err(UserError::Invalid("invalid Bible passage".into()));
                }
                if let Some(v) = version {
                    if v.is_empty() || v.len() > 32 {
                        return Err(UserError::Invalid("invalid edition".into()));
                    }
                }
                match (word_from, word_to) {
                    (Some(a), Some(b)) if *a < 0 || *b < 0 => return Err(UserError::Invalid("invalid word range".into())),
                    (Some(a), Some(b)) if canon_from == canon_to && a > b => {
                        return Err(UserError::Invalid("invalid word range".into()))
                    }
                    (Some(_), None) | (None, Some(_)) => return Err(UserError::Invalid("incomplete word range".into())),
                    _ => {}
                }
                Ok(())
            }
            Anchor::Work { work_slug, lang, block_id, char_start, char_end } => {
                if work_slug.trim().is_empty() || work_slug.len() > 200 || lang.is_empty() || lang.len() > 8 || *block_id < 0 {
                    return Err(UserError::Invalid("invalid work passage".into()));
                }
                if *char_start < 0 || *char_end <= *char_start {
                    return Err(UserError::Invalid("invalid character range".into()));
                }
                Ok(())
            }
        }
    }

    /// Protected: work passages, and Bible passages of an unknown edition (never free by default).
    /// Every known Bible edition is free, the Racovian NT 1630 too since 2026-12-14. Bible anchors
    /// without edition count as free here; code that resolves them picks the edition and decides.
    pub fn is_protected(&self) -> bool {
        match self {
            Anchor::Work { .. } => true,
            Anchor::Bible { version: Some(v), .. } => crate::guard::policy::version_protection(v).unwrap_or(true),
            Anchor::Bible { version: None, .. } => false,
        }
    }

    /// Column values in the order of [`ANCHOR_COLUMNS`].
    pub fn values(&self) -> [Value; 11] {
        let opt_i = |v: &Option<i64>| v.map(Value::Integer).unwrap_or(Value::Null);
        match self {
            Anchor::Bible { version, canon_from, canon_to, word_from, word_to } => [
                Value::Text("bible".into()),
                version.clone().map(Value::Text).unwrap_or(Value::Null),
                Value::Integer(*canon_from),
                Value::Integer(*canon_to),
                opt_i(word_from),
                opt_i(word_to),
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
            ],
            Anchor::Work { work_slug, lang, block_id, char_start, char_end } => [
                Value::Text("work".into()),
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Text(work_slug.clone()),
                Value::Text(lang.clone()),
                Value::Integer(*block_id),
                Value::Integer(*char_start),
                Value::Integer(*char_end),
            ],
        }
    }

    /// Reads an anchor starting at column `at` (order as in [`ANCHOR_COLUMNS`]).
    pub fn from_row(row: &Row<'_>, at: usize) -> rusqlite::Result<Anchor> {
        let kind: String = row.get(at)?;
        if kind == "work" {
            Ok(Anchor::Work {
                work_slug: row.get(at + 6)?,
                lang: row.get(at + 7)?,
                block_id: row.get(at + 8)?,
                char_start: row.get(at + 9)?,
                char_end: row.get(at + 10)?,
            })
        } else {
            Ok(Anchor::Bible {
                version: row.get(at + 1)?,
                canon_from: row.get(at + 2)?,
                canon_to: row.get(at + 3)?,
                word_from: row.get(at + 4)?,
                word_to: row.get(at + 5)?,
            })
        }
    }
}

/// Anchor columns in fixed order.
pub const ANCHOR_COLUMNS: &str =
    "anchor_type, version, canon_from, canon_to, word_from, word_to, work_slug, lang, block_id, char_start, char_end";

/// Opens or creates `user.db` and migrates the schema to the latest version (no integrity check and
/// no snapshots; the app opens it through [`UserStore::open`], which adds both).
pub fn open_db(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut conn = Connection::open(path)?;
    safety::configure(&mut conn)?;
    migrate(&mut conn)?;
    undo::install(&conn)?;
    crate::sync::db::install(&conn)?;
    Ok(conn)
}

/// A read-write connection of a second process (the MCP server) while the app may run: migrates
/// only when the schema is behind (otherwise no write), attaches the undo journal and the sync
/// capture (TEMP only) and leaves the crash cleanup and the routine snapshots to the app (only a
/// migration takes its restore point here, which prunes as every snapshot does), so a call holds the
/// write lock just for its own change.
pub fn open_db_shared(path: &Path) -> Result<Connection> {
    let mut conn = Connection::open(path)?;
    safety::configure(&mut conn)?;
    // An AI client may start the updated binary (`--mcp`) before the app ever ran: the restore
    // point before a migration is taken here as the app takes it (`safety::open_and_prepare`).
    let current = schema_version(&conn)?;
    if current > 0 && current < schema::current_version() {
        safety::snapshot(&conn, path, &format!("schema{current}"))?;
    }
    migrate(&mut conn)?;
    undo::attach(&conn)?;
    crate::sync::db::install(&conn)?;
    Ok(conn)
}

/// In-memory database (tests).
pub fn open_memory() -> Result<Connection> {
    let mut conn = Connection::open_in_memory()?;
    migrate(&mut conn)?;
    undo::install(&conn)?;
    crate::sync::db::install(&conn)?;
    Ok(conn)
}

pub fn schema_version(conn: &Connection) -> Result<i64> {
    let has: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_version')",
        [],
        |r| r.get(0),
    )?;
    if !has {
        return Ok(0);
    }
    Ok(conn.query_row("SELECT coalesce(max(version), 0) FROM schema_version", [], |r| r.get(0))?)
}

/// Refuses a `user.db` whose schema a newer program version wrote (or none did).
fn known_schema(version: i64) -> Result<()> {
    let target = schema::current_version();
    if !(0..=target).contains(&version) {
        return Err(UserError::Invalid(format!(
            "user.db has schema {version}, this program only knows up to {target} (a newer version of Socinus Studio is needed)"
        )));
    }
    Ok(())
}

/// Runs all missing steps, each in its own transaction. The version is read again under the write
/// lock of each step: the app and the MCP server may both start on the old file after an update,
/// and the one that waited goes on from what the other left.
pub fn migrate(conn: &mut Connection) -> Result<()> {
    loop {
        let version = schema_version(conn)?;
        known_schema(version)?;
        if version == schema::current_version() {
            return Ok(());
        }
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let step = schema_version(&tx)?;
        if let Some(ddls) = schema::MIGRATIONS.get(step as usize) {
            for ddl in *ddls {
                tx.execute_batch(ddl)?;
            }
            tx.execute("DELETE FROM schema_version", [])?;
            tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [step + 1])?;
        }
        tx.commit()?;
    }
}

/// Managed state: the connection (or the reason it is missing) and the backup last chosen in the
/// file dialog (only that path may be imported).
pub struct UserStore {
    conn: Mutex<Option<Connection>>,
    error: Option<String>,
    /// Set when the start found `user.db` damaged and repaired it (`safety`).
    recovery: Option<safety::Recovery>,
    path: Option<PathBuf>,
    pub picked_backup: Mutex<Option<PathBuf>>,
}

impl UserStore {
    /// Opens `user.db` with integrity check, recovery and automatic snapshots (`safety`).
    pub fn open(path: &Path) -> UserStore {
        // The full check before the first window only after an unclean exit (or when the last
        // background check found damage); otherwise it runs beside the started app.
        let check = if crate::applog::crash::ended_cleanly() && !safety::check_requested(path) { safety::Check::Deferred } else { safety::Check::Full };
        match safety::open_checked_with(path, env!("CARGO_PKG_VERSION"), check) {
            Ok((mut c, recovery)) => {
                // Entries a newer version's backup left that this version can read now (after an
                // update) become ordinary data (`unread`, audit F11); a failure only logs.
                match unread::adopt(&mut c) {
                    Ok(0) => {}
                    Ok(n) => log::info!("user data: {n} kept backup entries adopted after the update"),
                    Err(e) => log::warn!("user data: kept backup entries not adopted: {e}"),
                }
                // Audiobook places of this device that its synced records lack (the first start
                // with sync format 1.3, an interrupted save): written without a capture, so they
                // keep the time of the place (AB4, `audiobooks::sync::publish_missing`).
                match crate::audiobooks::sync::publish_missing(&c) {
                    Ok(0) => {}
                    Ok(n) => log::info!("user data: {n} audiobook places written for sync"),
                    Err(e) => log::warn!("user data: audiobook places not written for sync: {e}"),
                }
                if check == safety::Check::Deferred {
                    safety::check_in_background(path);
                }
                safety::daily_snapshot_in_background(path);
                UserStore { conn: Mutex::new(Some(c)), error: None, recovery, path: Some(path.to_path_buf()), picked_backup: Mutex::new(None) }
            }
            Err(e) => UserStore { error: Some(e.to_string()), path: Some(path.to_path_buf()), ..UserStore::empty() },
        }
    }

    fn empty() -> UserStore {
        UserStore { conn: Mutex::new(None), error: None, recovery: None, path: None, picked_backup: Mutex::new(None) }
    }

    /// Takes the daily safety snapshot in the background when the newest one is a day old (the
    /// automatic-backup tick calls it every half hour, so a long-running app gets one a day too).
    pub fn daily_snapshot(&self) {
        if let (Some(path), None) = (&self.path, &self.error) {
            safety::daily_snapshot_in_background(path);
        }
    }

    pub fn unavailable(reason: String) -> UserStore {
        UserStore { error: Some(reason), ..UserStore::empty() }
    }

    pub fn from_connection(conn: Connection) -> UserStore {
        UserStore { conn: Mutex::new(Some(conn)), ..UserStore::empty() }
    }

    pub fn recovery(&self) -> Option<&safety::Recovery> {
        self.recovery.as_ref()
    }

    /// Snapshot of the open database before a destructive operation (e.g. a replacing import),
    /// through its own read-only connection: the store stays usable while the copy is written.
    pub fn snapshot(&self, reason: &str) -> Result<()> {
        let Some(path) = &self.path else { return Ok(()) };
        if let Some(e) = &self.error {
            return Err(UserError::Unavailable(e.clone()));
        }
        safety::snapshot_file(path, reason).map(|_| ())
    }

    pub fn error(&self) -> Option<&str> {
        self.error.as_deref()
    }

    pub fn with<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut guard = self.conn.lock();
        let conn = guard.as_mut().ok_or_else(|| UserError::Unavailable(self.error.clone().unwrap_or_default()))?;
        f(conn)
    }

    /// [`with`](Self::with), unless the store stays held longer than `wait`: then `None`.
    pub fn try_with<T>(&self, wait: std::time::Duration, f: impl FnOnce(&mut Connection) -> Result<T>) -> Option<Result<T>> {
        let mut guard = self.conn.try_lock_for(wait)?;
        Some(match guard.as_mut() {
            Some(conn) => f(conn),
            None => Err(UserError::Unavailable(self.error.clone().unwrap_or_default())),
        })
    }
}

#[cfg(test)]
mod tests_release_upgrade;

#[cfg(test)]
mod tests {
    use super::*;

    /// Audit C9: after an update the app and the MCP server start on the old file at once. The one
    /// that waited for the other's step does not run it a second time.
    #[test]
    fn a_step_another_process_ran_meanwhile_is_not_run_twice() {
        let dir = std::env::temp_dir().join(format!("sozzini-user-race-{}-{}", std::process::id(), now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("user.db");
        let open = || {
            let mut c = Connection::open(&path).unwrap();
            safety::configure(&mut c).unwrap();
            c.busy_timeout(crate::budget::scaled(std::time::Duration::from_secs(20))).unwrap();
            c
        };
        let step = |c: &Connection, n: usize| {
            for ddl in schema::MIGRATIONS[n - 1] {
                c.execute_batch(ddl).unwrap();
            }
            c.execute_batch(&format!("DELETE FROM schema_version; INSERT INTO schema_version (version) VALUES ({n});")).unwrap();
        };
        let (mut app, mut mcp) = (open(), open());
        step(&app, 1);
        let tx = app.transaction().unwrap();
        step(&tx, 2);
        std::thread::scope(|s| {
            let waiting = s.spawn(|| migrate(&mut mcp).map_err(|e| e.to_string()));
            // Time to read version 1 and to queue for the write lock behind this transaction.
            std::thread::sleep(std::time::Duration::from_millis(300));
            tx.commit().unwrap();
            assert_eq!(waiting.join().unwrap(), Ok(()));
        });
        assert_eq!(schema_version(&mcp).unwrap(), schema::current_version());
        migrate(&mut app).unwrap();
        // Versions no program wrote are refused, not looped over.
        for bad in [-1, schema::current_version() + 1] {
            app.execute("UPDATE schema_version SET version = ?1", [bad]).unwrap();
            assert!(migrate(&mut app).is_err(), "schema {bad}");
        }
        drop((app, mcp));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A snapshot (before an import, a large sync merge or a restore) is written while background
    /// work holds the store: it has its own connection and never waits for the mutex.
    #[test]
    fn snapshot_does_not_wait_for_the_store() {
        let dir = std::env::temp_dir().join(format!("sozzini-user-snap-{}-{}", std::process::id(), now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("user.db");
        let store = UserStore::open(&path);
        assert!(store.error().is_none());
        store
            .with(|c| {
                c.execute("INSERT INTO tag (name, created_at) VALUES ('kept', 1)", [])?;
                std::thread::scope(|s| {
                    let (tx, rx) = std::sync::mpsc::channel();
                    let store = &store;
                    s.spawn(move || tx.send(store.snapshot("test")).unwrap());
                    let done = rx.recv_timeout(crate::budget::scaled(std::time::Duration::from_secs(10))).expect("snapshot waited for the store mutex");
                    done.unwrap();
                });
                Ok(())
            })
            .unwrap();
        let snaps = safety::snapshots(&path);
        assert!(snaps.iter().any(|(_, p)| p.to_string_lossy().ends_with("-test.db")), "{snaps:?}");
        let copy = Connection::open(&snaps.iter().find(|(_, p)| p.to_string_lossy().ends_with("-test.db")).unwrap().1).unwrap();
        let n: i64 = copy.query_row("SELECT count(*) FROM tag WHERE name = 'kept'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "the snapshot holds what was committed");
    }

    /// The app's transactions take the write lock first: a writer in another process (the MCP
    /// server) that commits between a transaction's first read and its first write cannot make it
    /// fail with `SQLITE_BUSY` (a deferred transaction would, at once, without waiting).
    #[test]
    fn app_transactions_begin_immediate() {
        let dir = std::env::temp_dir().join(format!("sozzini-user-imm-{}-{}", std::process::id(), now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("user.db");
        let mut app = open_db(&path).unwrap();
        let other = open_db_shared(&path).unwrap();
        let tx = app.transaction().unwrap();
        let _: i64 = tx.query_row("SELECT count(*) FROM tag", [], |r| r.get(0)).unwrap();
        // the other process cannot write while the app's transaction is open
        other.busy_timeout(std::time::Duration::from_millis(50)).unwrap();
        assert!(other.execute("INSERT INTO tag (name, created_at) VALUES ('mcp', 1)", []).is_err());
        tx.execute("INSERT INTO tag (name, created_at) VALUES ('app', 1)", []).unwrap();
        tx.commit().unwrap();
        other.execute("INSERT INTO tag (name, created_at) VALUES ('mcp', 1)", []).unwrap();
    }

    /// A second process opening the database for a write leaves the app's open undo actions and
    /// the timeline alone (no crash cleanup, no pruning).
    #[test]
    fn shared_open_writes_nothing() {
        let dir = std::env::temp_dir().join(format!("sozzini-user-shared-{}-{}", std::process::id(), now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("user.db");
        let app = open_db(&path).unwrap();
        // an action the app has begun (`action_mut` commits its row before the changes)
        app.execute("INSERT INTO undo_action (scope, kind, label_key, state, created_at, updated_at) VALUES ('app', 'db', 'undo.doc.edit', 'done', 1, 1)", []).unwrap();
        let before: i64 = app.query_row("SELECT count(*) FROM undo_action", [], |r| r.get(0)).unwrap();
        drop(open_db_shared(&path).unwrap());
        let after: i64 = app.query_row("SELECT count(*) FROM undo_action", [], |r| r.get(0)).unwrap();
        assert_eq!(before, after);
        // the app's own start cleans it up
        drop(app);
        let app = open_db(&path).unwrap();
        let cleaned: i64 = app.query_row("SELECT count(*) FROM undo_action", [], |r| r.get(0)).unwrap();
        assert_eq!(cleaned, before - 1);
    }

    #[test]
    fn migrates_fresh_db_to_current_version() {
        let conn = open_memory().unwrap();
        assert_eq!(schema_version(&conn).unwrap(), schema::current_version());
    }

    #[test]
    fn migration_is_idempotent_on_disk() {
        let dir = std::env::temp_dir().join(format!("sozzini-user-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("user.db");
        drop(open_db(&path).unwrap());
        let conn = open_db(&path).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), schema::current_version());
        let rows: i64 = conn.query_row("SELECT count(*) FROM schema_version", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 1);
    }

    #[test]
    fn version_1_database_migrates_and_keeps_documents() {
        let mut conn = Connection::open_in_memory().unwrap();
        let tx = conn.transaction().unwrap();
        for ddl in schema::MIGRATIONS[0] {
            tx.execute_batch(ddl).unwrap();
        }
        tx.execute("INSERT INTO schema_version (version) VALUES (1)", []).unwrap();
        tx.execute(
            "INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at) VALUES ('Old', '{\"type\":\"doc\"}', '', 1, 1)",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
        migrate(&mut conn).unwrap();
        let (kind, folder): (String, Option<i64>) =
            conn.query_row("SELECT kind, folder_id FROM note_document WHERE title = 'Old'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(kind, "note");
        assert_eq!(folder, None);
        assert!(conn.execute("UPDATE note_document SET kind = 'poem'", []).is_err());
    }

    /// A user.db as 0.3.1 leaves it (schema 13: steps V1–V13 are unchanged since v0.3.1) with
    /// notes, a study, highlights, saved searches and a book project migrates to the current
    /// schema in one start and keeps everything; the 0.4.0 parts (link index, sync, ranges) work.
    #[test]
    fn version_13_database_of_0_3_1_migrates_with_its_data() {
        const V031: i64 = 13;
        let dir = std::env::temp_dir().join(format!("sozzini-v031-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("user.db");
        let _ = std::fs::remove_file(&path);
        {
            let mut conn = Connection::open(&path).unwrap();
            let tx = conn.transaction().unwrap();
            for step in &schema::MIGRATIONS[..V031 as usize] {
                for ddl in *step {
                    tx.execute_batch(ddl).unwrap();
                }
            }
            tx.execute("INSERT INTO schema_version (version) VALUES (?1)", [V031]).unwrap();
            let note = r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Joh 3,16","marks":[{"type":"passageLink","attrs":{"from":43003016,"to":43003016}}]}]}]}"#;
            tx.execute(
                "INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind) VALUES ('Alte Notiz', ?1, 'Joh 3,16', 1, 1, 'note')",
                [note],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_document (title, doc_json, plain_text, created_at, updated_at, kind) VALUES ('Römerbrief', '{\"blocks\":[{\"canonFrom\":45003023,\"canonTo\":45003024}]}', '', 2, 2, 'study')",
                [],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO highlight (anchor_type, version, canon_from, canon_to, color, style, created_at, updated_at) VALUES ('bible', 'LUT1912', 43003016, 43003016, 'yellow', 'fill', 1, 1)",
                [],
            )
            .unwrap();
            for (name, kind, query) in [("Liebe", "bible", "Liebe"), ("Elohim", "strong", "H430"), ("Rechtfertigung", "works", "Rechtfertigung")] {
                tx.execute(
                    "INSERT INTO saved_search (name, kind, query, filters_json, created_at, updated_at) VALUES (?1, ?2, ?3, '{\"version\":\"LUT1912\"}', 1, 1)",
                    [name, kind, query],
                )
                .unwrap();
            }
            tx.execute("INSERT INTO book_project (title, created_at, updated_at) VALUES ('Mein Buch', 1, 1)", []).unwrap();
            tx.commit().unwrap();
        }
        let mut conn = Connection::open(&path).unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), schema::current_version());
        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT count(*) FROM note_document"), 2);
        assert_eq!(count("SELECT count(*) FROM highlight"), 1);
        assert_eq!(count("SELECT count(*) FROM book_project"), 1);
        // Saved searches of 0.3.1 read as before, next to the new grammar kind.
        let saved = searches::list(&conn).unwrap();
        assert_eq!(saved.len(), 3);
        assert!(saved.iter().any(|s| s.kind == "strong" && s.query == "H430" && s.filters["version"] == "LUT1912"));
        // The link index is built for documents written before it existed.
        let linked = links::docs_for_passage(&conn, 43003016, 43003016).unwrap();
        assert!(linked.complete);
        assert_eq!(linked.docs.iter().map(|d| d.title.as_str()).collect::<Vec<_>>(), ["Alte Notiz"]);
        assert_eq!(links::docs_for_passage(&conn, 45003023, 45003023).unwrap().docs.len(), 1);
        // Sync stays off and records nothing until it is set up; ranges start empty.
        assert!(!crate::sync::db::has_captures(&conn).unwrap());
        conn.execute("UPDATE note_document SET title = 'Alte Notiz 2' WHERE title = 'Alte Notiz'", []).unwrap();
        assert!(!crate::sync::db::has_captures(&conn).unwrap());
        assert!(ranges::list(&conn).unwrap().is_empty());
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn newer_schema_is_refused() {
        let mut conn = open_memory().unwrap();
        conn.execute("UPDATE schema_version SET version = 99", []).unwrap();
        assert!(migrate(&mut conn).is_err());
    }

    #[test]
    fn anchor_json_shape() {
        let a: Anchor = serde_json::from_str(r#"{"type":"bible","canonFrom":43003016,"canonTo":43003017}"#).unwrap();
        assert_eq!(a, Anchor::Bible { version: None, canon_from: 43_003_016, canon_to: 43_003_017, word_from: None, word_to: None });
        let w: Anchor =
            serde_json::from_str(r#"{"type":"work","workSlug":"katechismus","lang":"de","blockId":5,"charStart":0,"charEnd":12}"#).unwrap();
        assert!(w.is_protected());
        assert_eq!(serde_json::to_value(&w).unwrap()["workSlug"], "katechismus");
        let rnt = Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None };
        assert!(!rnt.is_protected(), "the Racovian NT is free since 2026-12-14");
    }

    #[test]
    fn anchor_validation() {
        assert!(Anchor::Bible { version: None, canon_from: 43_003_017, canon_to: 43_003_016, word_from: None, word_to: None }
            .validate()
            .is_err());
        assert!(Anchor::Work { work_slug: "x".into(), lang: "de".into(), block_id: 1, char_start: 5, char_end: 5 }.validate().is_err());
        assert!(Anchor::Bible { version: Some("RNT1630".into()), canon_from: 43_003_016, canon_to: 43_003_016, word_from: Some(2), word_to: Some(4) }
            .validate()
            .is_ok());
    }

    #[test]
    fn schema_rejects_invalid_rows() {
        let conn = open_memory().unwrap();
        let bad = conn.execute(
            "INSERT INTO highlight (anchor_type, canon_from, canon_to, color, style, created_at, updated_at) VALUES ('bible', 5, 4, 'yellow', 'fill', 0, 0)",
            [],
        );
        assert!(bad.is_err());
        let bad_color = conn.execute(
            "INSERT INTO highlight (anchor_type, canon_from, canon_to, color, style, created_at, updated_at) VALUES ('bible', 4, 4, 'red', 'fill', 0, 0)",
            [],
        );
        assert!(bad_color.is_err());
    }
}
