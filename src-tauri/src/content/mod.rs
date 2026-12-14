//! Verschlüsselte Inhaltspakete (`*.szdb`, SQLCipher 4, Rohschlüssel je Datei).
//!
//! Die Oberfläche bekommt nie SQL und nie einen Schlüssel: Sie ruft benannte Befehle auf
//! (`crate::commands`), die hier über einen kleinen Verbindungsvorrat lesen.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::{Condvar, Mutex, MutexGuard};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::keys;

pub mod editions;
pub mod open;
pub mod open_study;
#[cfg(test)]
mod open_tests;

/// Die Dateien eines Inhaltspakets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Db {
    Bible,
    Library,
    LxxGrc,
    LxxEn,
    Semantic,
    Studio,
    /// An imported user module (`crate::modules`), by its index id.
    Module(u32),
    /// Further public-domain editions (optional, `editions::EDITIONS`).
    Bibles,
    /// Full texts of the dispute dossiers (optional, `commands::dossier`, ADR 0002).
    Dossiers,
}

impl Db {
    pub const ALL: [Db; 8] = [Db::Bible, Db::Library, Db::LxxGrc, Db::LxxEn, Db::Semantic, Db::Studio, Db::Bibles, Db::Dossiers];

    pub fn file_name(self) -> &'static str {
        match self {
            Db::Bible => "bible.szdb",
            Db::Library => "library.szdb",
            Db::LxxGrc => "lxx_grc.szdb",
            Db::LxxEn => "lxx_en.szdb",
            Db::Semantic => "semantic.szdb",
            Db::Studio => "studio.szdb",
            Db::Module(_) => "module",
            Db::Bibles => "bibles.szdb",
            Db::Dossiers => "dossiers.szdb",
        }
    }

    /// Pflichtdateien: ohne sie startet das Programm nicht in den Lesemodus.
    pub fn required(self) -> bool {
        matches!(self, Db::Bible | Db::Library | Db::Studio)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ContentError {
    #[error("Programm ohne Schlüsselmaterial gebaut (zuerst `npm run pack`)")]
    NoMaterial,
    #[error("Inhaltsdatei fehlt: {0}")]
    Missing(String),
    #[error("Inhaltsdatei {0} passt nicht zu diesem Programm (falscher Schlüssel oder beschädigt)")]
    WrongKey(String),
    #[error("Inhaltsdatei {file} gehört zu Paket {found}, erwartet {expected}")]
    WrongBuild { file: String, found: String, expected: String },
    #[error("Inhaltsdatei {0} nicht geladen")]
    NotLoaded(&'static str),
    #[error("Datenbankfehler: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("{0}")]
    Other(String),
}

impl Serialize for ContentError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, ContentError>;

/// Kleiner Vorrat lesender Verbindungen einer Datei.
///
/// Re-entrant per thread: a [`Pool::with`] inside another one on the same pool (the guard's
/// lookups during an export check, for instance) runs on the connection the thread already holds.
/// Taking a second connection there could wait forever: every holder of the pool might be waiting
/// for one too, or for the connection its own thread holds.
pub struct Pool {
    conns: Vec<Mutex<Connection>>,
    /// Count of connection releases; a caller that found every connection busy sleeps on `freed`
    /// until it moves, then takes whichever connection came free (not always the first).
    releases: Mutex<u64>,
    freed: Condvar,
}

thread_local! {
    /// Connections this thread holds right now: (pool address, connection index, connection).
    /// An entry lives exactly as long as the [`Lease`] that pushed it (see [`Held`]).
    static HELD: std::cell::RefCell<Vec<(usize, usize, *const Connection)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Registers a leased connection as held by this thread; dropping it (before the lease, also on a
/// panic) removes the entry again.
struct Held;

impl Held {
    fn push(pool: &Pool, index: usize, conn: &Connection) -> Held {
        HELD.with(|h| h.borrow_mut().push((pool.key(), index, conn as *const Connection)));
        Held
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        HELD.with(|h| {
            h.borrow_mut().pop();
        });
    }
}

/// A connection taken from the pool; dropping it (also on a panic in the query) wakes one waiter.
struct Lease<'a> {
    pool: &'a Pool,
    index: usize,
    conn: Option<MutexGuard<'a, Connection>>,
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        self.conn.take();
        *self.pool.releases.lock() += 1;
        self.pool.freed.notify_one();
    }
}

impl Lease<'_> {
    fn conn(&self) -> &Connection {
        self.conn.as_ref().expect("leased connection")
    }

    /// Runs `f` on the leased connection, registered as held by this thread meanwhile.
    fn run<T>(&self, f: impl FnOnce(&Connection) -> T) -> T {
        let conn = self.conn();
        let _held = Held::push(self.pool, self.index, conn);
        f(conn)
    }
}

impl Pool {
    pub fn new(conns: Vec<Connection>) -> Pool {
        assert!(!conns.is_empty(), "pool without connections");
        Pool { conns: conns.into_iter().map(Mutex::new).collect(), releases: Mutex::new(0), freed: Condvar::new() }
    }

    fn key(&self) -> usize {
        self as *const Pool as usize
    }

    /// The connection of this pool the current thread already holds (innermost first), with its index.
    fn held(&self) -> Option<(usize, *const Connection)> {
        let key = self.key();
        HELD.with(|h| h.borrow().iter().rev().find(|(k, _, _)| *k == key).map(|(_, i, c)| (*i, *c)))
    }

    /// Runs `f` on every connection in turn (each locked while `f` runs on it; one this thread
    /// already holds is used as it is).
    pub fn each(&self, mut f: impl FnMut(&Connection) -> Result<()>) -> Result<()> {
        let held = self.held();
        for (i, c) in self.conns.iter().enumerate() {
            match held {
                // SAFETY: see `with`; the outer lease of connection `i` outlives this call.
                Some((h, ptr)) if h == i => f(unsafe { &*ptr })?,
                _ => Lease { pool: self, index: i, conn: Some(c.lock()) }.run(&mut f)?,
            }
        }
        Ok(())
    }

    /// Takes a free connection; when all are busy, waits for the first one released, whichever it is.
    fn lease(&self) -> Lease<'_> {
        loop {
            // Read before scanning: a release between the scan and the wait moves the count, so the
            // wait below returns at once instead of missing it.
            let seen = *self.releases.lock();
            for (index, c) in self.conns.iter().enumerate() {
                if let Some(conn) = c.try_lock() {
                    return Lease { pool: self, index, conn: Some(conn) };
                }
            }
            let mut count = self.releases.lock();
            while *count == seen {
                self.freed.wait(&mut count);
            }
        }
    }

    /// Führt `f` mit einer freien Verbindung aus; sind alle belegt, mit der zuerst frei werdenden.
    /// Inside another `with` on this pool (same thread), `f` runs on the connection already held.
    pub fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        if let Some((_, ptr)) = self.held() {
            // SAFETY: the entry was pushed by a `Lease::run` further up this thread's stack: its
            // `MutexGuard` keeps the connection locked for this thread and alive (the pool cannot
            // drop or move while borrowed) until that frame returns, which is after this call; the
            // entry is popped before the guard is released. The reference stays on this thread
            // and is only shared, which SQLite allows for nested statements on one connection.
            return f(unsafe { &*ptr });
        }
        self.lease().run(f)
    }
}

pub struct ContentStore {
    pub dir: PathBuf,
    pools: HashMap<Db, Pool>,
    /// Distinct for every opened store (caches of derived data key on it).
    pub generation: u64,
    /// The open data package (`open.sqlite`, ADR 0006) is attached to the Bible pool.
    open_data: std::sync::atomic::AtomicBool,
    /// The package waits for its full check in the background ([`ContentStore::verify_open_data`]).
    open_pending: std::sync::atomic::AtomicBool,
    /// Why a needed package is not attached (missing or refused); the Bible runs on its own data.
    open_error: Mutex<Option<String>>,
    build_id: String,
}

/// How the open data package came out of opening the store.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenData {
    /// No package (an old Bible package that does not need one).
    Absent,
    Attached,
    /// Not yet verified: attached after the full hash in the background.
    Pending,
    /// The Bible needs a package, but it is missing or was refused (the reason): the Bible works
    /// on its own data with the stand-ins of [`open::fallback`].
    Refused(String),
}

static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

const POOL_SIZE: usize = 3;
/// Page cache of the 2nd and 3rd connection of a content pool (KiB; the first one has 32 MB).
const OVERFLOW_CACHE_KIB: u32 = 8_000;
/// Soft limit of SQLite's heap for the whole process: past it the page caches recycle their least
/// recently used pages instead of growing (decrypted pages of every package and module otherwise
/// pile up over a long session).
pub const SQLITE_SOFT_HEAP_LIMIT: i64 = 256 * 1024 * 1024;

/// Sets [`SQLITE_SOFT_HEAP_LIMIT`] (idempotent; done when a content store opens, in the app and
/// in the `--mcp` process alike).
pub fn limit_sqlite_memory() {
    // SAFETY: a plain setter of SQLite's global configuration, safe to call at any time.
    unsafe {
        rusqlite::ffi::sqlite3_soft_heap_limit64(SQLITE_SOFT_HEAP_LIMIT);
    }
}

/// Öffnet eine verschlüsselte Datei lesend mit ihrem abgeleiteten Schlüssel und prüft die build_id.
pub fn open_encrypted(path: &Path, key: &[u8; 32], expected_build: &str, readonly: bool) -> Result<Connection> {
    let file = path.file_name().and_then(|n| n.to_str()).unwrap_or("?").to_string();
    let flags = if readonly {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX
    };
    let conn = Connection::open_with_flags(path, flags)?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", keys::sqlcipher_key_literal(key)))?;
    let found: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'studio_build_id'", [], |r| r.get(0))
        .map_err(|_| ContentError::WrongKey(file.clone()))?;
    if found != expected_build {
        return Err(ContentError::WrongBuild { file, found, expected: expected_build.to_string() });
    }
    if readonly {
        conn.execute_batch("PRAGMA query_only = 1; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32000;")?;
    }
    Ok(conn)
}

impl ContentStore {
    /// Opens the content packages; an open data package not verified before is hashed in full now.
    pub fn open(dir: &Path) -> Result<ContentStore> {
        let store = Self::open_with(dir, false)?;
        store.verify_open_data()?;
        Ok(store)
    }

    /// Opens the content packages without hashing the open data package in full (app start): one
    /// verified before is attached at once, a new or changed one waits for
    /// [`ContentStore::verify_open_data`] (run it off the main thread); until then the open data
    /// counts as unavailable.
    pub fn open_deferred(dir: &Path) -> Result<ContentStore> {
        Self::open_with(dir, true)
    }

    fn open_with(dir: &Path, defer: bool) -> Result<ContentStore> {
        limit_sqlite_memory();
        let material = keys::material().ok_or(ContentError::NoMaterial)?;
        let mut pools = HashMap::new();
        let mut open_data = OpenData::Absent;
        for db in Db::ALL {
            let path = dir.join(db.file_name());
            if !path.exists() {
                if db.required() {
                    return Err(ContentError::Missing(db.file_name().into()));
                }
                continue;
            }
            let key = keys::derive_file_key(&material, db.file_name()).map_err(|e| ContentError::Other(e.to_string()))?;
            let mut conns = Vec::with_capacity(POOL_SIZE);
            for i in 0..POOL_SIZE {
                let conn = open_encrypted(&path, &key, &material.build_id, true)?;
                if i > 0 {
                    // The pool hands out the first free connection: the first one carries the warm
                    // cache, the others serve overflow and get a smaller one (caches are per
                    // connection under SQLCipher).
                    conn.execute_batch(&format!("PRAGMA cache_size = -{OVERFLOW_CACHE_KIB};"))?;
                }
                conns.push(conn);
            }
            if db == Db::Bible {
                open_data = attach_open_data(&conns, dir, &material.build_id, open_hash_cache().as_deref(), defer)?;
            }
            pools.insert(db, Pool::new(conns));
        }
        let generation = GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(ContentStore {
            dir: dir.to_path_buf(),
            pools,
            generation,
            open_data: (open_data == OpenData::Attached).into(),
            open_pending: (open_data == OpenData::Pending).into(),
            open_error: Mutex::new(match open_data {
                OpenData::Refused(e) => Some(e),
                _ => None,
            }),
            build_id: material.build_id.clone(),
        })
    }

    /// Why the open data package is not available (refused or missing), for the status.
    pub fn open_data_error(&self) -> Option<String> {
        self.open_error.lock().clone()
    }

    /// The open data package is attached (verified).
    pub fn open_data(&self) -> bool {
        self.open_data.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The open data package waits for its check ([`ContentStore::verify_open_data`]).
    pub fn open_data_pending(&self) -> bool {
        self.open_pending.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The full check of a package [`ContentStore::open_deferred`] left pending, then attaching it
    /// to every Bible connection. Blocking (hashes the whole file): run it off the main thread.
    /// `Ok(true)` once the open data is available; a refused package stays unavailable, the reason
    /// in [`ContentStore::open_data_error`] when the Bible package needs it (it then runs on its
    /// own data).
    pub fn verify_open_data(&self) -> Result<bool> {
        if !self.open_pending.swap(false, std::sync::atomic::Ordering::SeqCst) {
            return Ok(self.open_data());
        }
        let Some(pool) = self.pools.get(&Db::Bible) else { return Ok(false) };
        match finish_open_data(pool, &self.dir, &self.build_id, open_hash_cache().as_deref()) {
            Ok(()) => {
                self.open_data.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(true)
            }
            Err(e) => {
                let needed = pool.with(open::needs_package).unwrap_or(false);
                log::warn!("{} refused: {e}", open::FILE);
                if needed {
                    *self.open_error.lock() = Some(e.to_string());
                }
                Ok(false)
            }
        }
    }

    /// A store over ready connections (tests with fixture databases).
    #[cfg(test)]
    pub fn from_connections(dir: &Path, dbs: Vec<(Db, Vec<Connection>)>, open_data: bool) -> ContentStore {
        let pools = dbs.into_iter().map(|(db, conns)| (db, Pool::new(conns))).collect();
        ContentStore {
            dir: dir.to_path_buf(),
            pools,
            generation: GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            open_data: open_data.into(),
            open_pending: false.into(),
            open_error: Mutex::new(None),
            build_id: String::new(),
        }
    }

    pub fn has(&self, db: Db) -> bool {
        match db {
            Db::Module(id) => crate::modules::module_exists(id),
            _ => self.pools.contains_key(&db),
        }
    }

    pub fn with<T>(&self, db: Db, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        if let Db::Module(id) = db {
            return crate::modules::with_module(id, f);
        }
        self.pools.get(&db).ok_or(ContentError::NotLoaded(db.file_name()))?.with(f)
    }

    pub fn loaded(&self) -> Vec<Db> {
        Db::ALL.into_iter().filter(|d| self.pools.contains_key(d)).collect()
    }
}

/// Attaches the open data package (`open::FILE`) to every Bible connection. Required once the Bible
/// package no longer holds the source words (packages built since 0.4.0); older packages work
/// without it.
///
/// The plain file is checked first (SHA-256 sealed in `bible.szdb`, schema allow-list, build id);
/// a package that fails counts as missing: [`OpenData::Refused`] for such a Bible package (it reads
/// its own data through [`open::fallback`]), ignored for an old one. With `defer`, a package whose
/// fingerprint is not in `cache` is not hashed now but left [`OpenData::Pending`] for
/// [`finish_open_data`] (with the stand-ins until then).
fn attach_open_data(conns: &[Connection], dir: &Path, build_id: &str, cache: Option<&Path>, defer: bool) -> Result<OpenData> {
    let path = dir.join(open::FILE);
    let needed = conns.first().map(open::needs_package).transpose()?.unwrap_or(false);
    if !path.exists() {
        if !needed {
            return Ok(OpenData::Absent);
        }
        conns.iter().try_for_each(open::fallback)?;
        log::error!("{} missing: the open data is not available", open::FILE);
        return Ok(OpenData::Refused(ContentError::Missing(open::FILE.into()).to_string()));
    }
    let checked = conns.first().map_or(Ok(true), |c| open::cached(c, &path, cache)).and_then(|known| {
        if !known && defer {
            return Ok(false);
        }
        conns.first().map_or(Ok(()), |c| open::verify_hash(c, &path, cache))?;
        conns.iter().try_for_each(|c| open::attach(c, &path, build_id))?;
        Ok(true)
    });
    match checked {
        Ok(true) => Ok(OpenData::Attached),
        Ok(false) => {
            conns.iter().try_for_each(open::fallback)?;
            Ok(OpenData::Pending)
        }
        Err(e) => {
            conns.iter().for_each(open::detach);
            if needed {
                log::error!("{} refused: {e}", open::FILE);
                Ok(OpenData::Refused(e.to_string()))
            } else {
                log::warn!("{} ignored: {e}", open::FILE);
                Ok(OpenData::Absent)
            }
        }
    }
}

/// The deferred part of [`attach_open_data`]: hashes the package in full, then attaches it to
/// every connection of the Bible pool; a refused package is detached from all of them again.
fn finish_open_data(pool: &Pool, dir: &Path, build_id: &str, cache: Option<&Path>) -> Result<()> {
    let path = dir.join(open::FILE);
    // Only the sealed hash needs a connection; the file is hashed without holding one, so Bible
    // readers keep the whole pool meanwhile.
    let result = pool
        .with(|c| open::hash_to_check(c, &path, cache))
        .and_then(|expected| expected.map_or(Ok(()), |e| open::check_file_hash(&path, &e, cache)))
        .and_then(|()| pool.each(|c| open::attach(c, &path, build_id)));
    if result.is_err() {
        let _ = pool.each(|c| {
            open::detach(c);
            Ok(())
        });
    }
    result
}

/// Where the verified hash of the open data package is remembered (`SOZZINI_CACHE_DIR`, else the
/// user cache folder; unit tests never write there).
fn open_hash_cache() -> Option<PathBuf> {
    let dir = match std::env::var("SOZZINI_CACHE_DIR") {
        Ok(d) => PathBuf::from(d),
        Err(_) if cfg!(test) => return None,
        Err(_) => dirs::cache_dir()?.join(crate::run_identifier(crate::RELEASE_IDENTIFIER, cfg!(debug_assertions))),
    };
    Some(dir.join("open-sha256.json"))
}

/// Sucht das Inhaltsverzeichnis: Umgebungsvariable, Ressourcen des Pakets, Entwicklungsordner.
pub fn locate_content_dir(resource_dir: Option<PathBuf>) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("SOZZINI_CONTENT_DIR") {
        let p = PathBuf::from(p);
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    if let Some(r) = resource_dir {
        let p = r.join("content");
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    // Fallback: the bundle's resource folder computed from the canonical executable path.
    if let Some(r) = crate::mcp::installed_resource_dir() {
        let p = r.join("content");
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    #[cfg(debug_assertions)]
    {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    None
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;

    #[test]
    fn opens_real_package_and_reads_john_3_16() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if !dir.join("bible.szdb").exists() {
            eprintln!("kein Inhaltspaket, übersprungen");
            return;
        }
        let store = ContentStore::open(&dir).expect("Paket öffnen");
        let text: String = store
            .with(Db::Bible, |c| {
                Ok(c.query_row(
                    "SELECT v.text FROM verse v JOIN version x ON x.id = v.version_id
                      WHERE x.code = 'LUT1912' AND v.local_book = 43 AND v.local_chapter = 3 AND v.local_verse = 16",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(text.starts_with("Also hat Gott die Welt geliebt"));
        let works: i64 = store.with(Db::Library, |c| Ok(c.query_row("SELECT count(*) FROM work", [], |r| r.get(0))?)).unwrap();
        assert!(works > 200);
        let hits: i64 = store
            .with(Db::Studio, |c| Ok(c.query_row("SELECT count(*) FROM work_fts WHERE work_fts MATCH 'Rechtfertigung'", [], |r| r.get(0))?))
            .unwrap();
        assert!(hits > 10);
    }

    #[test]
    fn wrong_key_is_rejected() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if !dir.join("bible.szdb").exists() {
            return;
        }
        let err = open_encrypted(&dir.join("bible.szdb"), &[7u8; 32], "x", true).err().expect("muss scheitern");
        assert!(matches!(err, ContentError::WrongKey(_)));
    }
}

#[cfg(all(test, has_material))]
mod command_tests {
    use super::*;

    /// Gleiche Abfrage wie `commands::bible::list_books`, gegen alle Ausgaben des echten Pakets.
    #[test]
    fn books_query_runs_for_every_version() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if !dir.join("bible.szdb").exists() {
            return;
        }
        let store = ContentStore::open(&dir).unwrap();
        for code in ["LUT1912", "KJV", "BSB", "ELB1905", "PLBG"] {
            let n: i64 = store
                .with(Db::Bible, |c| {
                    let vid = crate::commands::bible::version_id(c, code)?;
                    Ok(c.query_row(
                        "SELECT count(*) FROM book b WHERE EXISTS (SELECT 1 FROM verse v WHERE v.version_id = ?1 AND v.local_book = b.id)
                           AND (SELECT n.name FROM book_name n WHERE n.book_id = b.id AND n.lang = (SELECT lang FROM version WHERE id = ?1)) IS NOT NULL OR ?1 <> 6",
                        [vid],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(n >= 27, "{code}: {n}");
        }
    }
}

#[cfg(test)]
mod pool_tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    fn pool(n: usize) -> Pool {
        Pool::new((0..n).map(|_| Connection::open_in_memory().unwrap()).collect())
    }

    /// Holds a connection of `pool` on a scoped thread until `release` is sent; returns once held.
    fn hold<'s>(s: &'s std::thread::Scope<'s, '_>, pool: &'s Pool) -> mpsc::Sender<()> {
        let (held_tx, held_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        s.spawn(move || {
            pool.with(|_| {
                held_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(())
            })
            .unwrap();
        });
        held_rx.recv_timeout(Duration::from_secs(5)).expect("connection held");
        release_tx
    }

    /// A long query on the first connection does not stall callers once another connection frees
    /// (they used to wait on `conns[0]` only).
    #[test]
    fn waiting_callers_take_whichever_connection_frees_first() {
        let pool = pool(2);
        std::thread::scope(|s| {
            let slow = hold(s, &pool);
            let fast = hold(s, &pool);
            let (done_tx, done_rx) = mpsc::channel();
            let pool = &pool;
            s.spawn(move || {
                let n: i64 = pool.with(|c| Ok(c.query_row("SELECT 7", [], |r| r.get(0))?)).unwrap();
                done_tx.send(n).unwrap();
            });
            assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err(), "all connections are busy");
            fast.send(()).unwrap();
            assert_eq!(done_rx.recv_timeout(Duration::from_secs(5)), Ok(7), "the freed second connection serves the waiter");
            slow.send(()).unwrap();
        });
    }

    /// Runs `f` on a scoped thread and fails the test instead of hanging when it does not finish.
    fn finishes_within<T: Send>(secs: u64, f: impl FnOnce() -> T + Send) -> T {
        std::thread::scope(|s| {
            let (tx, rx) = mpsc::channel();
            s.spawn(move || tx.send(f()).unwrap());
            rx.recv_timeout(Duration::from_secs(secs)).expect("nested pool use deadlocked")
        })
    }

    /// A lookup inside a held connection (the guard's checks during an export) reuses that
    /// connection: with one connection it used to wait on itself forever.
    #[test]
    fn nested_use_on_the_same_thread_reuses_the_held_connection() {
        let pool = pool(1);
        let n = finishes_within(5, || {
            pool.with(|outer| {
                outer.execute_batch("CREATE TEMP TABLE t(x); INSERT INTO t VALUES (41);")?;
                // A temp table is per connection: the nested call sees it only on the same one.
                pool.with(|inner| Ok(inner.query_row("SELECT x + 1 FROM t", [], |r| r.get::<_, i64>(0))?))
            })
        });
        assert_eq!(n.unwrap(), 42);
        // Released again afterwards: another thread gets the connection.
        let m = finishes_within(5, || std::thread::scope(|s| s.spawn(|| pool.with(|c| Ok(c.query_row("SELECT 1", [], |r| r.get::<_, i64>(0))?))).join().unwrap()));
        assert_eq!(m.unwrap(), 1);
    }

    /// Every connection held, each holder asking for one more inside: they used to wait for each
    /// other forever (the self-deadlock of an export check while all connections were busy).
    #[test]
    fn all_holders_nesting_at_once_do_not_deadlock() {
        let pool = pool(3);
        let barrier = std::sync::Barrier::new(3);
        finishes_within(10, || {
            std::thread::scope(|s| {
                for _ in 0..3 {
                    let (pool, barrier) = (&pool, &barrier);
                    s.spawn(move || {
                        pool.with(|_| {
                            barrier.wait();
                            pool.with(|c| Ok(c.query_row("SELECT 1", [], |r| r.get::<_, i64>(0))?))
                        })
                        .unwrap()
                    });
                }
            })
        });
    }

    /// `each` inside a held connection runs on that one as it is and locks only the others; a
    /// panic inside a nested call leaves the pool usable.
    #[test]
    fn each_inside_with_and_panics_keep_the_pool_usable() {
        let pool = pool(2);
        let visited = finishes_within(5, || {
            pool.with(|_| {
                let mut n = 0;
                pool.each(|_| {
                    n += 1;
                    Ok(())
                })?;
                Ok(n)
            })
        });
        assert_eq!(visited.unwrap(), 2);
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = pool.with(|_| pool.with(|_| -> Result<()> { panic!("query panicked") }));
        }));
        assert!(caught.is_err());
        let after = finishes_within(5, || std::thread::scope(|s| {
            let a = s.spawn(|| pool.with(|_| Ok(1)));
            let b = s.spawn(|| pool.with(|_| Ok(2)));
            a.join().unwrap().unwrap() + b.join().unwrap().unwrap()
        }));
        assert_eq!(after, 3);
        assert!(pool.held().is_none(), "no stale entry after the panic");
    }

    /// The soft heap limit is set process-wide (page caches recycle instead of growing past it).
    #[test]
    fn sqlite_memory_is_capped() {
        limit_sqlite_memory();
        // A negative argument only reads the current limit.
        assert_eq!(unsafe { rusqlite::ffi::sqlite3_soft_heap_limit64(-1) }, SQLITE_SOFT_HEAP_LIMIT);
    }

    /// Many callers on few connections all finish (no lost wake-up), also after a failing query.
    #[test]
    fn every_waiter_is_served() {
        let pool = pool(2);
        let served = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|s| {
            for i in 0..16 {
                let (pool, served) = (&pool, &served);
                s.spawn(move || {
                    for _ in 0..50 {
                        let r = pool.with(|c| {
                            if i % 4 == 0 {
                                return Err(ContentError::Other("fails".into()));
                            }
                            Ok(c.query_row("SELECT 1", [], |r| r.get::<_, i64>(0))?)
                        });
                        assert_eq!(r.is_err(), i % 4 == 0);
                        served.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    }
                });
            }
        });
        assert_eq!(served.load(std::sync::atomic::Ordering::Relaxed), 16 * 50);
    }
}
