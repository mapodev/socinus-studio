//! Versioned indexes of module files (F18): full-text index (`fts_bible_*` / `fts_entry`) and, for
//! books, the reference links and the reverse index ([`super::refindex`]).
//!
//! Module files keep format 1 (older versions still read them); the indexes carry their own
//! version in `meta.index_version`. Bibles and the other non-book kinds have had their full-text
//! index since import, so for them only the version is recorded; books get their references
//! linked and the reverse index built (an additive table).
//!
//! - [`pending`] lists modules whose indexes are older than [`INDEX_VERSION`]; the app indexes
//!   them in the background ([`run`], cancellable, throttled, with progress) after start-up.
//!   A module file whose indexing failed for the current version is remembered in `index.db` and
//!   not retried (or warned about) on every start; a manual rebuild clears the mark.
//! - [`index_one`] indexes one module ("Index neu aufbauen" rebuilds the full-text index too).
//!
//! Books need the reference editions of the content package (versifications): without them
//! (`refs = None`, the package is not open yet) a book is not touched and stays pending, so it is
//! never linked with the wrong versification.
//!
//! Indexing never holds the store's global write lock while it works and never removes the
//! module from the registry: it writes through its own connection in short transactions, while
//! imports, deletions and readers go on (readers wait for a commit through their busy timeout).
//! Only the final bookkeeping runs under the write lock, and only if the module's index row
//! (file, source, code) is still the one indexing started with; otherwise (the file was replaced
//! by an update or an undo, or the module was deleted) the result is discarded.
//!
//! Bump [`INDEX_VERSION`] whenever indexing changes, and every installation re-indexes once.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;

use super::canon::RefEdition;
use super::{writer, ModuleError, ModuleInfo, ModuleKind, ModuleStore, Result};

/// Version of the indexes a module file carries (`meta.index_version`). 2 (0.3.1): note markers
/// glued to a reference ("Kol 2,16¹") no longer hide it, and references without a book ("V. 36",
/// "(22,6–9)") continue the passage before them, so books are linked once more. 3 (0.4.x): books
/// get indexes on their sections' order and anchors ([`super::schema::SECTION_INDEX_DDL`]).
pub const INDEX_VERSION: i64 = 3;

/// Module files whose indexing failed, with the index version it failed for (in `index.db`).
/// Keyed by id and file, so a new module that reuses a deleted module's id is not affected.
const FAILED_DDL: &str = "CREATE TABLE IF NOT EXISTS module_index_failed (id INTEGER PRIMARY KEY, file TEXT NOT NULL, version INTEGER NOT NULL)";

/// Module files being indexed right now (a second request for the same file is refused).
static BUSY: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// Marks a module file busy until dropped (also when indexing panics).
struct BusyGuard(PathBuf);

impl BusyGuard {
    fn take(path: &Path) -> Option<BusyGuard> {
        let mut busy = BUSY.lock();
        if busy.iter().any(|p| p == path) {
            return None;
        }
        busy.push(path.to_path_buf());
        Some(BusyGuard(path.to_path_buf()))
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.lock().retain(|p| *p != self.0);
    }
}

fn not_found() -> ModuleError {
    ModuleError::new("not-found", "module not installed")
}

/// Write connection of the indexer: never creates a file, waits for readers instead of failing.
fn open_write(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    // A larger cache keeps a transaction's pages in memory until its (short) commit.
    conn.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32000;")?;
    Ok(conn)
}

/// Ids of installed modules whose current file failed for this index version. Marks of deleted
/// modules, replaced files or older versions are dropped on the way.
fn failed_ids(store: &ModuleStore) -> HashSet<i64> {
    let idx = store.index.lock();
    let mut out = HashSet::new();
    if idx.execute_batch(FAILED_DDL).is_err() {
        return out;
    }
    let _ = idx.execute(
        "DELETE FROM module_index_failed WHERE version <> ?1 OR NOT EXISTS (SELECT 1 FROM module m WHERE m.id = module_index_failed.id AND m.file = module_index_failed.file)",
        [INDEX_VERSION],
    );
    if let Ok(mut s) = idx.prepare("SELECT id FROM module_index_failed") {
        if let Ok(rows) = s.query_map([], |r| r.get::<_, i64>(0)) {
            out.extend(rows.flatten());
        }
    }
    out
}

fn set_failed(store: &ModuleStore, id: i64, failed: bool) {
    let idx = store.index.lock();
    let _ = idx.execute_batch(FAILED_DDL);
    let _ = if failed {
        idx.execute(
            "INSERT OR REPLACE INTO module_index_failed (id, file, version) SELECT id, file, ?2 FROM module WHERE id = ?1",
            params![id, INDEX_VERSION],
        )
    } else {
        idx.execute("DELETE FROM module_index_failed WHERE id = ?1", [id])
    };
}

/// Index version of one module file (0 = never indexed by this scheme); read-only.
fn index_version_of(store: &ModuleStore, id: i64) -> i64 {
    let Ok(path) = store.path_of(id) else { return INDEX_VERSION };
    let Ok(c) = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) else { return INDEX_VERSION };
    let _ = c.busy_timeout(Duration::from_secs(2));
    if writer::fts_incomplete(&c) {
        // An interrupted full-text rebuild: indexed again (in full) by the next run.
        return 0;
    }
    c.query_row("SELECT value FROM meta WHERE key = 'index_version'", [], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

/// Modules whose indexes are older than [`INDEX_VERSION`] (manager order), without those that
/// already failed for this version.
pub fn pending(store: &ModuleStore) -> Vec<i64> {
    let failed = failed_ids(store);
    store.list().into_iter().filter(|m| !failed.contains(&m.id) && index_version_of(store, m.id) < INDEX_VERSION).map(|m| m.id).collect()
}

/// Indexes one module: for books the reference links and the reverse index; with `full` also the
/// full-text index (every kind). Error codes: `no-refs` (a book without `refs`; nothing
/// written), `cancelled` (between sections), `busy` (the file is being indexed already),
/// `changed` (the module was replaced or deleted meanwhile; nothing recorded). Returns the
/// updated module.
pub fn index_one(store: &ModuleStore, id: i64, refs: Option<&[RefEdition]>, full: bool, cancel: &AtomicBool) -> Result<ModuleInfo> {
    index_with(store, id, refs, full, cancel, &|| {})
}

/// [`index_one`] with a hook that runs after the work and before the final check (tests).
pub(crate) fn index_with(store: &ModuleStore, id: i64, refs: Option<&[RefEdition]>, full: bool, cancel: &AtomicBool, before_commit: &dyn Fn()) -> Result<ModuleInfo> {
    let info = store.info(id).ok_or_else(not_found)?;
    let refs = match (info.kind, refs) {
        (ModuleKind::Book, None) => return Err(ModuleError::new("no-refs", "reference editions not loaded yet")),
        (_, refs) => refs.unwrap_or_default(),
    };
    let start = store.record(id)?;
    let path = store.path_of(id)?;
    let _busy = BusyGuard::take(&path).ok_or_else(|| ModuleError::new("busy", "module is being indexed"))?;
    let conn = open_write(&path)?;
    if full || writer::fts_incomplete(&conn) {
        writer::rebuild_fts(&conn)?;
    }
    let book = if info.kind == ModuleKind::Book { Some(super::refindex::index_book_in_batches(&conn, refs, cancel)?) } else { None };
    if info.kind == ModuleKind::Book {
        conn.execute_batch(super::schema::SECTION_INDEX_DDL)?;
    }
    before_commit();
    {
        // Short bookkeeping, only for the module indexing started with.
        let _w = store.write_lock.lock();
        let same = store.record(id).ok().is_some_and(|now| (&now.file, &now.source_sha, &now.code) == (&start.file, &start.source_sha, &start.code));
        if !same {
            return Err(ModuleError::new("changed", "module was replaced or deleted while it was indexed"));
        }
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('index_version', ?1)", [INDEX_VERSION.to_string()])?;
        drop(conn);
        if let (Some(b), Some(now)) = (book, store.info(id)) {
            let mut stats = now.stats;
            stats.refs = b.refs;
            // The bodies now carry the links (as after an import with `reflink`): the reader
            // shows exactly these. A book with sections that could not be read keeps the
            // reader's own detection.
            stats.refs_linked = b.complete;
            store.index.lock().execute("UPDATE module SET stats_json = ?2 WHERE id = ?1", params![id, serde_json::to_string(&stats).unwrap_or_else(|_| "{}".into())])?;
        }
    }
    set_failed(store, id, false);
    store.reload()?;
    store.info(id).ok_or_else(not_found)
}

/// Progress of a background indexing run (event `modules://index`).
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IndexProgress {
    /// `indexing`, `done` or `cancelled`.
    pub phase: String,
    pub done: usize,
    pub total: usize,
    /// Title of the module being indexed.
    pub name: String,
    pub failed: usize,
}

/// Indexes `ids` one after another until done or `cancel` is set (also inside a module). Failures
/// are logged once, remembered and counted; they never stop the run. Modules replaced or deleted
/// meanwhile are skipped (they stay pending). After each module the run pauses about as long as
/// the module took (at most a second), so it uses at most half the time.
pub fn run(store: &ModuleStore, ids: &[i64], refs: Option<&[RefEdition]>, full: bool, cancel: &AtomicBool, progress: &dyn Fn(IndexProgress)) -> IndexProgress {
    let mut p = IndexProgress { phase: "indexing".into(), total: ids.len(), ..IndexProgress::default() };
    for id in ids {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Some(m) = store.info(*id) else {
            // Deleted meanwhile.
            p.done += 1;
            continue;
        };
        p.name = m.title;
        progress(p.clone());
        let started = Instant::now();
        match index_one(store, *id, refs, full, cancel) {
            Ok(_) => {}
            Err(e) if e.code() == "cancelled" => break,
            Err(e) if matches!(e.code(), "not-found" | "busy" | "changed" | "no-refs") => {}
            Err(e) => {
                log::warn!("module {id}: indexing failed: {e}");
                set_failed(store, *id, true);
                p.failed += 1;
            }
        }
        p.done += 1;
        let pause = started.elapsed().min(Duration::from_secs(1));
        if !pause.is_zero() && !cancel.load(Ordering::Relaxed) {
            std::thread::sleep(pause);
        }
    }
    p.phase = if cancel.load(Ordering::Relaxed) { "cancelled" } else { "done" }.into();
    p.name.clear();
    progress(p.clone());
    p
}
