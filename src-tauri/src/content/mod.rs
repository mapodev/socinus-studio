//! Verschlüsselte Inhaltspakete (`*.szdb`, SQLCipher 4, Rohschlüssel je Datei).
//!
//! Die Oberfläche bekommt nie SQL und nie einen Schlüssel: Sie ruft benannte Befehle auf
//! (`crate::commands`), die hier über einen kleinen Verbindungsvorrat lesen.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, OnceLock};

use parking_lot::{Condvar, Mutex, MutexGuard};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::keys;

pub mod editions;
pub mod open;
pub mod open_study;
pub mod titles;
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
///
/// A content pool starts with one open connection and opens the others only when every open one is
/// busy ([`Pool::lazy`]); the slots never move, so the addresses in `HELD` stay valid.
pub struct Pool {
    conns: Vec<OnceLock<Mutex<Connection>>>,
    /// Opens a further connection into a free slot (lazy pools only).
    more: Option<Opener>,
    /// Held while a connection is added (opened, readied, put in its slot) and while
    /// [`Pool::each_after`] takes its snapshot, so each connection is either in the snapshot or
    /// readied after the change made before it (attaching the open data package).
    grow: Mutex<()>,
    /// Count of connection releases; a caller that found every connection busy sleeps on `freed`
    /// until it moves, then takes whichever connection came free (not always the first).
    releases: Mutex<u64>,
    freed: Condvar,
    /// When opening a further connection last failed: no new try before [`RETRY_AFTER`] (a
    /// caller waits for a busy connection instead of deriving the key again on every call).
    grow_failed: Mutex<Option<std::time::Instant>>,
}

/// How long a failed open of a content connection is not tried again.
const RETRY_AFTER: std::time::Duration = std::time::Duration::from_secs(30);

fn recent(at: Option<std::time::Instant>) -> bool {
    at.is_some_and(|t| t.elapsed() < RETRY_AFTER)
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

/// Opens one further connection of a lazy pool, ready for use.
pub type Opener = Box<dyn Fn() -> Result<Connection> + Send + Sync>;

impl Pool {
    pub fn new(conns: Vec<Connection>) -> Pool {
        assert!(!conns.is_empty(), "pool without connections");
        Pool { conns: conns.into_iter().map(|c| OnceLock::from(Mutex::new(c))).collect(), more: None, grow: Mutex::new(()), releases: Mutex::new(0), freed: Condvar::new(), grow_failed: Mutex::new(None) }
    }

    /// A pool of up to `size` connections, `first` open; `more` opens the others when needed.
    pub fn lazy(first: Connection, size: usize, more: Opener) -> Pool {
        let conns = std::iter::once(OnceLock::from(Mutex::new(first))).chain((1..size).map(|_| OnceLock::new())).collect();
        Pool { conns, more: Some(more), grow: Mutex::new(()), releases: Mutex::new(0), freed: Condvar::new(), grow_failed: Mutex::new(None) }
    }

    /// The open connections with their slot index.
    fn open_conns(&self) -> impl Iterator<Item = (usize, &Mutex<Connection>)> {
        self.conns.iter().enumerate().filter_map(|(i, c)| c.get().map(|c| (i, c)))
    }

    fn key(&self) -> usize {
        self as *const Pool as usize
    }

    /// The connection of this pool the current thread already holds (innermost first), with its index.
    fn held(&self) -> Option<(usize, *const Connection)> {
        let key = self.key();
        HELD.with(|h| h.borrow().iter().rev().find(|(k, _, _)| *k == key).map(|(_, i, c)| (*i, *c)))
    }

    /// Runs `f` on every open connection in turn (each locked while `f` runs on it; one this
    /// thread already holds is used as it is).
    pub fn each(&self, f: impl FnMut(&Connection) -> Result<()>) -> Result<()> {
        self.each_after(|| {}, f)
    }

    /// [`Pool::each`] over the connections open once `before` ran; `before` runs while no
    /// connection is being added, so one added later is readied after it (and not visited twice).
    fn each_after(&self, before: impl FnOnce(), mut f: impl FnMut(&Connection) -> Result<()>) -> Result<()> {
        let open: Vec<(usize, &Mutex<Connection>)> = {
            let _grow = self.grow.lock();
            before();
            self.open_conns().collect()
        };
        let held = self.held();
        for (i, c) in open {
            match held {
                // SAFETY: see `with`; the outer lease of connection `i` outlives this call.
                Some((h, ptr)) if h == i => f(unsafe { &*ptr })?,
                _ => Lease { pool: self, index: i, conn: Some(c.lock()) }.run(&mut f)?,
            }
        }
        Ok(())
    }

    /// Takes a free connection; when all are busy, opens a further one (lazy pool with a free slot)
    /// or waits for the first one released, whichever it is.
    fn lease(&self) -> Lease<'_> {
        loop {
            // Read before scanning: a release between the scan and the wait moves the count, so the
            // wait below returns at once instead of missing it.
            let seen = *self.releases.lock();
            for (index, c) in self.open_conns() {
                if let Some(conn) = c.try_lock() {
                    return Lease { pool: self, index, conn: Some(conn) };
                }
            }
            if let Some(lease) = self.grow() {
                return lease;
            }
            let mut count = self.releases.lock();
            while *count == seen {
                self.freed.wait(&mut count);
            }
        }
    }

    /// Opens a further connection into a free slot and leases it. `None` (the caller then waits
    /// for a release) when the pool is fixed or full, another thread is adding one, or opening
    /// failed (logged; the open connections keep serving).
    fn grow(&self) -> Option<Lease<'_>> {
        let more = self.more.as_ref()?;
        let _grow = self.grow.try_lock()?;
        let (index, slot) = self.conns.iter().enumerate().find(|(_, c)| c.get().is_none())?;
        if recent(*self.grow_failed.lock()) {
            return None;
        }
        match more() {
            Ok(conn) => {
                *self.grow_failed.lock() = None;
                let conn = slot.get_or_init(|| Mutex::new(conn)).try_lock()?;
                Some(Lease { pool: self, index, conn: Some(conn) })
            }
            Err(e) => {
                log::warn!("further content connection not opened: {e}");
                *self.grow_failed.lock() = Some(std::time::Instant::now());
                None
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
    /// One entry per content file present. The required files are open from the start (one
    /// connection each, checked like every connection); the optional ones open on first use.
    pools: HashMap<Db, OnceLock<Pool>>,
    /// Serializes opening an optional file on first use.
    opening: Mutex<()>,
    /// Optional files whose first open failed: when, and why. Such a file is not available
    /// ([`ContentStore::has`]) and not opened again before [`RETRY_AFTER`].
    failed: Mutex<HashMap<Db, (std::time::Instant, String)>>,
    /// How a further Bible connection is readied ([`OPEN_PLAIN`], [`OPEN_ATTACH`],
    /// [`OPEN_FALLBACK`]): like the open ones, so every connection reads the same data.
    open_mode: Arc<AtomicU8>,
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

/// A value derived from the open data (`src_word`, `xref`, …) and kept for the process. While the
/// package of a first start is still being checked ([`OpenData::Pending`]) the Bible reads empty
/// stand-ins; a value built then must not outlive the check. So the value is keyed by the store
/// ([`ContentStore::generation`]) and by whether the package is attached, and built again when
/// either changes.
pub struct OpenDataCache<T> {
    slot: Mutex<Option<((u64, bool), Arc<T>)>>,
}

impl<T> OpenDataCache<T> {
    pub const fn new() -> Self {
        OpenDataCache { slot: Mutex::new(None) }
    }

    /// The cached value for the current state of `store`, else `load()` (callers of the same cache
    /// wait for one load instead of loading in parallel).
    pub fn get_or_load(&self, store: &ContentStore, load: impl FnOnce() -> Result<T>) -> Result<Arc<T>> {
        // Read before loading: a package attached during the load leaves the old key, so the next
        // call loads again with the open data.
        let key = (store.generation, store.open_data());
        let mut slot = self.slot.lock();
        if let Some((k, v)) = slot.as_ref() {
            if *k == key {
                return Ok(v.clone());
            }
        }
        let v = Arc::new(load()?);
        *slot = Some((key, v.clone()));
        Ok(v)
    }
}

impl<T> Default for OpenDataCache<T> {
    fn default() -> Self {
        Self::new()
    }
}

const POOL_SIZE: usize = 3;
/// Page cache of the 2nd and 3rd connection of a content pool (KiB; the first one has 32 MB).
const OVERFLOW_CACHE_KIB: u32 = 8_000;
/// A further Bible connection needs nothing (no open data package, an old Bible package).
const OPEN_PLAIN: u8 = 0;
/// A further Bible connection gets the verified package attached ([`open::attach`]).
const OPEN_ATTACH: u8 = 1;
/// A further Bible connection gets the stand-ins ([`open::fallback`]): package pending or refused.
const OPEN_FALLBACK: u8 = 2;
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

    /// Opens the first connection of every required file (a missing, foreign or damaged one fails
    /// here, as before); the other connections and the optional files open when needed.
    fn open_with(dir: &Path, defer: bool) -> Result<ContentStore> {
        limit_sqlite_memory();
        let material = keys::material().ok_or(ContentError::NoMaterial)?;
        let mut pools = HashMap::new();
        let mut open_data = OpenData::Absent;
        let open_mode = Arc::new(AtomicU8::new(OPEN_PLAIN));
        for db in Db::ALL {
            if !dir.join(db.file_name()).exists() {
                if db.required() {
                    return Err(ContentError::Missing(db.file_name().into()));
                }
                continue;
            }
            let cell = OnceLock::new();
            if db.required() {
                let first = open_content(dir, db)?;
                let ready: Box<dyn Fn(&Connection) -> Result<()> + Send + Sync> = if db == Db::Bible {
                    open_data = attach_open_data(std::slice::from_ref(&first), dir, &material.build_id, open_hash_cache().as_deref(), defer)?;
                    open_mode.store(
                        match open_data {
                            OpenData::Absent => OPEN_PLAIN,
                            OpenData::Attached => OPEN_ATTACH,
                            OpenData::Pending | OpenData::Refused(_) => OPEN_FALLBACK,
                        },
                        Ordering::SeqCst,
                    );
                    bible_ready(dir, &material.build_id, open_mode.clone())
                } else {
                    Box::new(|_| Ok(()))
                };
                let _ = cell.set(content_pool(dir, db, first, ready));
            }
            pools.insert(db, cell);
        }
        let generation = GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(ContentStore {
            dir: dir.to_path_buf(),
            pools,
            opening: Mutex::new(()),
            failed: Mutex::new(HashMap::new()),
            open_mode,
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
        let Some(pool) = self.pools.get(&Db::Bible).and_then(OnceLock::get) else { return Ok(false) };
        match finish_open_data(pool, &self.dir, &self.build_id, open_hash_cache().as_deref(), &self.open_mode) {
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
        let pools = dbs.into_iter().map(|(db, conns)| (db, OnceLock::from(Pool::new(conns)))).collect();
        ContentStore {
            dir: dir.to_path_buf(),
            pools,
            opening: Mutex::new(()),
            failed: Mutex::new(HashMap::new()),
            open_mode: Arc::new(AtomicU8::new(OPEN_PLAIN)),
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
            _ => self.pools.contains_key(&db) && !self.open_failed(db),
        }
    }

    /// Whether the last open of optional file `db` failed less than [`RETRY_AFTER`] ago.
    fn open_failed(&self, db: Db) -> bool {
        recent(self.failed.lock().get(&db).map(|f| f.0))
    }

    pub fn with<T>(&self, db: Db, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        if let Db::Module(id) = db {
            return crate::modules::with_module(id, f);
        }
        self.pool(db)?.with(f)
    }

    /// [`ContentStore::with`] in one read transaction: the statements of `f` (and of every nested
    /// `with` on this file) share one lock and one check of the file and of the attached open data
    /// package, instead of taking them once per statement (about 50 µs a statement on Windows; a
    /// chapter with its words and lexicon summaries runs several hundred). A transaction already
    /// open on the connection is kept; imported modules run as with [`ContentStore::with`].
    pub fn read<T>(&self, db: Db, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        if matches!(db, Db::Module(_)) {
            return self.with(db, f);
        }
        self.with(db, |c| {
            if !c.is_autocommit() {
                return f(c);
            }
            c.execute_batch("BEGIN")?;
            /// Ends the transaction however `f` ends (an error or a panic included), so the
            /// connection goes back to the pool without a lock held.
            struct End<'a>(&'a Connection);
            impl Drop for End<'_> {
                fn drop(&mut self) {
                    if !self.0.is_autocommit() {
                        let _ = self.0.execute_batch("COMMIT");
                    }
                }
            }
            let _end = End(c);
            f(c)
        })
    }

    /// The pool of `db`; an optional file is opened on its first use (each connection checked as
    /// at the start; a failure is reported to this caller and tried again on the next use).
    fn pool(&self, db: Db) -> Result<&Pool> {
        let cell = self.pools.get(&db).ok_or(ContentError::NotLoaded(db.file_name()))?;
        if let Some(pool) = cell.get() {
            return Ok(pool);
        }
        let _opening = self.opening.lock();
        if let Some(pool) = cell.get() {
            return Ok(pool);
        }
        if let Some((at, why)) = self.failed.lock().get(&db) {
            if recent(Some(*at)) {
                return Err(ContentError::Other(why.clone()));
            }
        }
        let first = open_content(&self.dir, db).inspect_err(|e| {
            log::warn!("{} not opened: {e}", db.file_name());
            self.failed.lock().insert(db, (std::time::Instant::now(), e.to_string()));
        })?;
        self.failed.lock().remove(&db);
        let pool = content_pool(&self.dir, db, first, Box::new(|_| Ok(())));
        Ok(cell.get_or_init(|| pool))
    }

    pub fn loaded(&self) -> Vec<Db> {
        Db::ALL.into_iter().filter(|d| self.pools.contains_key(d) && !self.open_failed(*d)).collect()
    }
}

/// Opens one read connection of content file `db` (the key derived anew, never kept).
fn open_content(dir: &Path, db: Db) -> Result<Connection> {
    let material = keys::material().ok_or(ContentError::NoMaterial)?;
    let key = keys::derive_file_key(&material, db.file_name()).map_err(|e| ContentError::Other(e.to_string()))?;
    open_encrypted(&dir.join(db.file_name()), &key, &material.build_id, true)
}

/// A pool over content file `db` with `first` open. The further connections open when every open
/// one is busy, readied by `ready`; the first one carries the warm cache, the others serve overflow
/// and get a smaller one (caches are per connection under SQLCipher).
fn content_pool(dir: &Path, db: Db, first: Connection, ready: Box<dyn Fn(&Connection) -> Result<()> + Send + Sync>) -> Pool {
    let dir = dir.to_path_buf();
    Pool::lazy(
        first,
        POOL_SIZE,
        Box::new(move || {
            let conn = open_content(&dir, db)?;
            conn.execute_batch(&format!("PRAGMA cache_size = -{OVERFLOW_CACHE_KIB};"))?;
            ready(&conn)?;
            Ok(conn)
        }),
    )
}

/// Readies a further Bible connection like the open ones ([`ContentStore::open_mode`]): the
/// package attached only once it was verified, else the stand-ins.
fn bible_ready(dir: &Path, build_id: &str, mode: Arc<AtomicU8>) -> Box<dyn Fn(&Connection) -> Result<()> + Send + Sync> {
    let (path, build_id) = (dir.join(open::FILE), build_id.to_string());
    Box::new(move |conn| match mode.load(Ordering::SeqCst) {
        OPEN_ATTACH => open::attach(conn, &path, &build_id),
        OPEN_FALLBACK => open::fallback(conn),
        _ => Ok(()),
    })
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
/// `mode` tells how a connection opened later is readied; it changes together with the snapshot of
/// the open ones each pass works on, so every connection is readied exactly once.
fn finish_open_data(pool: &Pool, dir: &Path, build_id: &str, cache: Option<&Path>, mode: &AtomicU8) -> Result<()> {
    let path = dir.join(open::FILE);
    // Only the sealed hash needs a connection; the file is hashed without holding one, so Bible
    // readers keep the whole pool meanwhile.
    let result = pool
        .with(|c| open::hash_to_check(c, &path, cache))
        .and_then(|expected| expected.map_or(Ok(()), |e| open::check_file_hash(&path, &e, cache)))
        // Verified: from here on a further connection gets the package, too.
        .and_then(|()| pool.each_after(|| mode.store(OPEN_ATTACH, Ordering::SeqCst), |c| open::attach(c, &path, build_id)));
    if result.is_err() {
        let _ = pool.each_after(|| mode.store(OPEN_FALLBACK, Ordering::SeqCst), |c| {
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
        held_rx.recv_timeout(crate::budget::scaled(Duration::from_secs(5))).expect("connection held");
        release_tx
    }

    /// `read` runs its statements and those of nested calls in one transaction, and the connection
    /// leaves it however the closure ends: a value, an error or a panic.
    #[test]
    fn read_shares_one_transaction_and_always_ends_it() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);").unwrap();
        let store = ContentStore::from_connections(Path::new("."), vec![(Db::Bible, vec![c])], false);
        let autocommit = || store.with(Db::Bible, |c| Ok(c.is_autocommit())).unwrap();
        let n: i64 = store
            .read(Db::Bible, |c| {
                assert!(!c.is_autocommit(), "a transaction is open");
                let inner = store.read(Db::Bible, |c| Ok((c.is_autocommit(), c.query_row("SELECT x FROM t", [], |r| r.get::<_, i64>(0))?)))?;
                let nested = store.with(Db::Bible, |c| Ok(c.is_autocommit()))?;
                assert_eq!((inner.0, nested), (false, false), "nested calls run in the same transaction");
                Ok(inner.1)
            })
            .unwrap();
        assert_eq!(n, 1);
        assert!(autocommit(), "ended after a value");
        assert!(store.read(Db::Bible, |c| Ok(c.query_row("SELECT x FROM missing", [], |r| r.get::<_, i64>(0))?)).is_err());
        assert!(autocommit(), "ended after an error");
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| store.read(Db::Bible, |_| -> Result<()> { panic!("boom") })));
        assert!(panicked.is_err());
        assert!(autocommit(), "ended after a panic");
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
            assert_eq!(done_rx.recv_timeout(crate::budget::scaled(Duration::from_secs(5))), Ok(7), "the freed second connection serves the waiter");
            slow.send(()).unwrap();
        });
    }

    /// Runs `f` on a scoped thread and fails the test instead of hanging when it does not finish.
    fn finishes_within<T: Send>(secs: u64, f: impl FnOnce() -> T + Send) -> T {
        std::thread::scope(|s| {
            let (tx, rx) = mpsc::channel();
            s.spawn(move || tx.send(f()).unwrap());
            rx.recv_timeout(crate::budget::scaled(Duration::from_secs(secs))).expect("nested pool use deadlocked")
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

    /// A lazy pool opens a further connection only while every open one is busy, never more than
    /// its size, and `each` reaches the connections opened later.
    #[test]
    fn a_lazy_pool_opens_further_connections_only_when_busy() {
        let opened = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = opened.clone();
        let pool = Pool::lazy(
            Connection::open_in_memory().unwrap(),
            2,
            Box::new(move || {
                counter.fetch_add(1, Ordering::SeqCst);
                Ok(Connection::open_in_memory()?)
            }),
        );
        for _ in 0..3 {
            pool.with(|c| Ok(c.query_row("SELECT 1", [], |r| r.get::<_, i64>(0))?)).unwrap();
        }
        assert_eq!(opened.load(Ordering::SeqCst), 0, "one caller at a time needs no second connection");
        std::thread::scope(|s| {
            let first = hold(s, &pool);
            let second = hold(s, &pool);
            assert_eq!(opened.load(Ordering::SeqCst), 1, "the busy pool opened its second connection");
            let (done_tx, done_rx) = mpsc::channel();
            let pool = &pool;
            s.spawn(move || done_tx.send(pool.with(|_| Ok(3)).unwrap()).unwrap());
            assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err(), "a full pool makes the third caller wait");
            first.send(()).unwrap();
            assert_eq!(done_rx.recv_timeout(crate::budget::scaled(Duration::from_secs(5))), Ok(3));
            second.send(()).unwrap();
        });
        assert_eq!(opened.load(Ordering::SeqCst), 1, "never more than the pool size");
        let mut visited = 0;
        pool.each(|_| {
            visited += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(visited, 2);
    }

    /// A failing further connection leaves the pool serving on the open ones.
    #[test]
    fn a_failing_further_connection_waits_for_an_open_one() {
        let pool = Pool::lazy(Connection::open_in_memory().unwrap(), 3, Box::new(|| Err(ContentError::Other("gone".into()))));
        std::thread::scope(|s| {
            let held = hold(s, &pool);
            let (done_tx, done_rx) = mpsc::channel();
            let pool = &pool;
            s.spawn(move || done_tx.send(pool.with(|_| Ok(1)).unwrap()).unwrap());
            assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
            held.send(()).unwrap();
            assert_eq!(done_rx.recv_timeout(crate::budget::scaled(Duration::from_secs(5))), Ok(1));
        });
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

#[cfg(test)]
mod open_data_cache_tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    /// A value built while the open data was still being checked (empty stand-ins) is built again
    /// once the package is attached; then it is kept. Another store has its own value.
    #[test]
    fn a_value_from_the_stand_ins_is_built_again_once_the_package_is_attached() {
        let cache: OpenDataCache<usize> = OpenDataCache::new();
        let loads = AtomicUsize::new(0);
        let load = |n: usize| {
            loads.fetch_add(1, Ordering::SeqCst);
            Ok(n)
        };
        let dir = std::env::temp_dir();
        let store = ContentStore::from_connections(&dir, vec![], false);
        assert_eq!(*cache.get_or_load(&store, || load(0)).unwrap(), 0, "pending: the stand-ins have no rows");
        assert_eq!(*cache.get_or_load(&store, || load(99)).unwrap(), 0, "same state: cached");
        store.open_data.store(true, Ordering::SeqCst);
        assert_eq!(*cache.get_or_load(&store, || load(7)).unwrap(), 7, "attached: built again");
        assert_eq!(*cache.get_or_load(&store, || load(99)).unwrap(), 7);
        let other = ContentStore::from_connections(&dir, vec![], true);
        assert_eq!(*cache.get_or_load(&other, || load(3)).unwrap(), 3, "another store");
        assert_eq!(loads.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn a_failed_load_is_not_cached() {
        let cache: OpenDataCache<usize> = OpenDataCache::new();
        let store = ContentStore::from_connections(&std::env::temp_dir(), vec![], true);
        assert!(cache.get_or_load(&store, || Err(ContentError::Other("x".into()))).is_err());
        assert_eq!(*cache.get_or_load(&store, || Ok(5)).unwrap(), 5);
    }
}

#[cfg(test)]
mod failed_open_tests {
    use super::*;

    /// An optional file whose first open fails is not reported as available, and is not opened
    /// again on every call (the failure is remembered for [`RETRY_AFTER`]).
    #[test]
    fn a_failed_optional_open_is_not_available() {
        let dir = std::env::temp_dir().join(format!("sozzini-content-failed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(Db::Dossiers.file_name()), b"not a database").unwrap();
        let mut store = ContentStore::from_connections(&dir, vec![], false);
        store.pools.insert(Db::Dossiers, OnceLock::new());
        assert!(store.has(Db::Dossiers), "before the first use the file counts");
        assert!(store.with(Db::Dossiers, |_| Ok(())).is_err());
        assert!(!store.has(Db::Dossiers), "a failed open is remembered");
        assert!(!store.loaded().contains(&Db::Dossiers));
        let at = store.failed.lock()[&Db::Dossiers].0;
        assert!(store.with(Db::Dossiers, |_| Ok(())).is_err());
        assert_eq!(store.failed.lock()[&Db::Dossiers].0, at, "not opened again within the back-off");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
