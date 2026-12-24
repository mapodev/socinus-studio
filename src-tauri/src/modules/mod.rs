//! User modules: Bibles, commentaries, dictionaries, cross references, devotionals and personal
//! books the user imports from files (MyBible, Zefania XML, e-Sword, theWord, OSIS, USFM, SWORD,
//! EPUB, PDF, Markdown, plain text).
//!
//! - Every module is converted once into its own plain SQLite file `<app data>/modules/<id>.db`
//!   (schema in [`schema`]); `modules/index.db` lists them. Foreign files are never read at
//!   runtime and never trusted: readers check structure, limits and markup (see [`import`]).
//! - Imported Bibles use the same tables as the content packages (`version`, `book`, `verse`,
//!   `verse_map`, `verse_style`, …), so every Bible command reads them through
//!   `ContentStore::with(Db::Module(id), …)` without a second code path.
//! - Modules are the user's own data: unencrypted, outside the content packages, not subject to
//!   the guard, and never mixed into protected exports (their licence text travels with them).

pub mod books;
pub mod canon;
pub mod catalog;
pub mod explore;
pub mod import;
pub mod indexer;
pub mod markup;
pub mod query;
pub mod personal;
pub mod readers;
pub mod refindex;
pub mod reflink;
pub mod rich;
pub mod schema;
pub mod sniff;
pub mod writer;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_fuzz;
#[cfg(test)]
pub(crate) mod tests_limits;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::{Mutex, RwLock};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::content::{ContentError, Pool};

/// Prefix of the version codes of imported Bibles (`U_` + 10 hex digits of the source SHA-256).
pub const CODE_PREFIX: &str = "U_";
/// Most modules one installation keeps.
pub const MAX_MODULES: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModuleKind {
    Bible,
    Commentary,
    Dictionary,
    Crossrefs,
    Devotions,
    Book,
}

impl ModuleKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ModuleKind::Bible => "bible",
            ModuleKind::Commentary => "commentary",
            ModuleKind::Dictionary => "dictionary",
            ModuleKind::Crossrefs => "crossrefs",
            ModuleKind::Devotions => "devotions",
            ModuleKind::Book => "book",
        }
    }

    pub fn parse(s: &str) -> Option<ModuleKind> {
        Some(match s {
            "bible" => ModuleKind::Bible,
            "commentary" => ModuleKind::Commentary,
            "dictionary" => ModuleKind::Dictionary,
            "crossrefs" => ModuleKind::Crossrefs,
            "devotions" => ModuleKind::Devotions,
            "book" => ModuleKind::Book,
            _ => return None,
        })
    }
}

/// Counts and features of a module, shown in the preview and the module manager.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ModuleStats {
    pub books: i64,
    pub chapters: i64,
    pub verses: i64,
    /// Commentary entries, dictionary topics, cross references, devotions or book sections.
    pub entries: i64,
    /// Verses with a counterpart in KJV versification, in per cent (Bibles).
    pub mapped_pct: i64,
    /// Rows the reader could not take over (unknown books, verse 0, out-of-range numbers).
    pub skipped: i64,
    /// Verses or entries cut at the size limit.
    pub truncated: i64,
    pub has_strongs: bool,
    pub has_notes: bool,
    pub has_headings: bool,
    pub has_red_letters: bool,
    /// Dictionary whose topics are Strong numbers (H1234/G1234): shown in word study.
    pub strong_keyed: bool,
    pub testaments: Vec<String>,
    /// Pages of a PDF book.
    pub pages: i64,
    /// Bible references linked in a book (personal books, `reflink`).
    pub refs: i64,
    /// References were linked at import (`reflink`): the reader shows exactly these links and
    /// detects none of its own, so import and display agree.
    pub refs_linked: bool,
}

/// One imported module (index row), as the UI sees it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModuleInfo {
    pub id: i64,
    /// Stable code (`U_…`); for Bibles also the version code in every Bible command.
    pub code: String,
    pub kind: ModuleKind,
    /// Source format (`mybible`, `zefania`, `esword`, `theword`, `osis`, `usfm`, `sword`, `epub`, `pdf`, `markdown`, `text`).
    pub format: String,
    pub title: String,
    /// Short label (abbreviation) shown in version lists.
    pub short: String,
    pub lang: String,
    /// Licence or copyright text from the module (may be empty).
    pub license: String,
    pub description: String,
    pub author: String,
    pub enabled: bool,
    pub source_name: String,
    pub size: i64,
    pub imported_at: i64,
    pub stats: ModuleStats,
}

/// Errors of the module path. `Import` carries a stable code the UI explains in plain language
/// (DE/EN/PL): `unknown-format`, `unsupported`, `too-large`, `corrupt`, `empty`, `encrypted`,
/// `duplicate`, `unsafe-archive`, `several-modules`, `versification`, `compression`, `limit`, `not-found`.
#[derive(Debug, thiserror::Error)]
pub enum ModuleError {
    #[error("[module:{code}] {detail}")]
    Import { code: &'static str, detail: String },
    #[error("[module:corrupt] {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("[module:io] {0}")]
    Io(#[from] std::io::Error),
}

impl ModuleError {
    pub fn new(code: &'static str, detail: impl Into<String>) -> ModuleError {
        ModuleError::Import { code, detail: detail.into() }
    }

    pub fn code(&self) -> &'static str {
        match self {
            ModuleError::Import { code, .. } => code,
            ModuleError::Sql(_) => "corrupt",
            ModuleError::Io(_) => "io",
        }
    }
}

impl Serialize for ModuleError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl From<ModuleError> for ContentError {
    fn from(e: ModuleError) -> Self {
        ContentError::Other(e.to_string())
    }
}

impl From<zip::result::ZipError> for ModuleError {
    fn from(e: zip::result::ZipError) -> Self {
        ModuleError::new("corrupt", format!("archive: {e}"))
    }
}

impl From<quick_xml::Error> for ModuleError {
    fn from(e: quick_xml::Error) -> Self {
        ModuleError::new("corrupt", format!("XML: {e}"))
    }
}

pub type Result<T> = std::result::Result<T, ModuleError>;

/// Reads a whole import source of at most `max` bytes: opened first and checked on the handle
/// (regular file only, never a FIFO), read with a hard limit. Larger files fail with `too-large`.
pub(crate) fn read_source(path: &Path, max: u64, what: &str) -> Result<Vec<u8>> {
    crate::fileio::read_capped(path, max).map_err(|e| if crate::fileio::is_too_large(&e) { ModuleError::new("too-large", format!("{what} too large")) } else { e.into() })
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// ---------------------------------------------------------------------------------------------
// Store and registry

/// Most module files kept open at once: cross-module lookups (commentary for a verse, dictionary
/// search, "cited in") touch every enabled module, and each open pool holds two connections with
/// their page caches and file handles. The least recently used ones beyond this are closed and
/// reopened on their next use.
const OPEN_MODULE_POOLS: usize = 12;

/// How long a module file that failed to open answers with that error before it is tried again
/// (a file locked by the indexer for a moment must not stay unreadable for the session).
const REOPEN_AFTER: std::time::Duration = std::time::Duration::from_secs(10);

/// The open read pool of a module, opened lazily and closed again when idle (see [`OPEN_MODULE_POOLS`]).
#[derive(Default)]
struct PoolSlot {
    pool: Option<Arc<Pool>>,
    used: Option<std::time::Instant>,
    /// Last failed attempt to open and its error; a success clears it.
    failed: Option<(std::time::Instant, String)>,
}

struct Loaded {
    info: RwLock<ModuleInfo>,
    /// Manager order (`module.sort`), kept in step by `reload` and `reorder` so listing needs no SQL.
    sort: std::sync::atomic::AtomicI64,
    path: PathBuf,
    slot: Mutex<PoolSlot>,
}

impl Loaded {
    fn new(info: ModuleInfo, sort: i64, path: PathBuf) -> Loaded {
        Loaded { info: RwLock::new(info), sort: std::sync::atomic::AtomicI64::new(sort), path, slot: Mutex::new(PoolSlot::default()) }
    }

    fn sort(&self) -> i64 {
        self.sort.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// The module's read pool, opened now if needed (`true` then). Only a successful open is kept;
    /// a failure is answered from memory for [`REOPEN_AFTER`], then tried again.
    fn pool(&self) -> std::result::Result<(Arc<Pool>, bool), ContentError> {
        let corrupt = |e: &str| ContentError::Other(format!("[module:corrupt] {e}"));
        let mut slot = self.slot.lock();
        slot.used = Some(std::time::Instant::now());
        if let Some(pool) = &slot.pool {
            return Ok((pool.clone(), false));
        }
        if let Some((at, e)) = &slot.failed {
            if at.elapsed() < REOPEN_AFTER {
                return Err(corrupt(e));
            }
        }
        let opened = (0..2).map(|_| open_read(&self.path)).collect::<Result<Vec<_>>>();
        match opened {
            Ok(conns) => {
                let pool = Arc::new(Pool::new(conns));
                *slot = PoolSlot { pool: Some(pool.clone()), used: slot.used, failed: None };
                Ok((pool, true))
            }
            Err(e) => {
                let e = e.to_string();
                slot.failed = Some((std::time::Instant::now(), e.clone()));
                Err(corrupt(&e))
            }
        }
    }

    /// When its pool is open: the time of its last use.
    fn open_since(&self) -> Option<std::time::Instant> {
        let slot = self.slot.lock();
        slot.pool.as_ref().and(slot.used)
    }

    /// Closes the pool (queries running on it finish on their own reference first).
    fn close(&self) {
        self.slot.lock().pool = None;
    }
}

/// Opens a module file read-only (plain SQLite, never a key).
pub fn open_read(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.execute_batch("PRAGMA query_only = 1; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000;")?;
    // The background indexer writes into module files; readers wait for its short commits.
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let format: Option<String> = conn.query_row("SELECT value FROM meta WHERE key = 'format_version'", [], |r| r.get(0)).optional()?;
    if !format.as_deref().is_some_and(schema::readable_format) {
        return Err(ModuleError::new("corrupt", "module file of another format version"));
    }
    Ok(conn)
}

pub struct ModuleStore {
    pub dir: PathBuf,
    index: Mutex<Connection>,
    loaded: RwLock<HashMap<i64, Arc<Loaded>>>,
    /// Serialises imports, deletions and re-indexing (one writer at a time).
    pub(crate) write_lock: Mutex<()>,
}

const INDEX_DDL: &str = "
CREATE TABLE IF NOT EXISTS module (
  id          INTEGER PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL,
  format      TEXT NOT NULL,
  title       TEXT NOT NULL,
  short       TEXT NOT NULL,
  lang        TEXT NOT NULL,
  license     TEXT NOT NULL,
  description TEXT NOT NULL,
  author      TEXT NOT NULL DEFAULT '',
  file        TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_sha  TEXT NOT NULL,
  size        INTEGER NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  sort        INTEGER NOT NULL DEFAULT 0,
  imported_at INTEGER NOT NULL,
  stats_json  TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS module_sha ON module(source_sha, kind);
";

fn info_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ModuleInfo> {
    let kind: String = r.get(2)?;
    let stats: String = r.get(15)?;
    Ok(ModuleInfo {
        id: r.get(0)?,
        code: r.get(1)?,
        kind: ModuleKind::parse(&kind).unwrap_or(ModuleKind::Book),
        format: r.get(3)?,
        title: r.get(4)?,
        short: r.get(5)?,
        lang: r.get(6)?,
        license: r.get(7)?,
        description: r.get(8)?,
        author: r.get(9)?,
        source_name: r.get(10)?,
        size: r.get(11)?,
        enabled: r.get::<_, i64>(12)? == 1,
        imported_at: r.get(13)?,
        stats: serde_json::from_str(&stats).unwrap_or_default(),
        // column 14 = file (not exposed)
    })
}

/// Folder for deleted modules (undo); see [`ModuleStore::trash`].
pub const TRASH_DIR: &str = ".trash";

const RECORD_COLS: &str =
    "id, code, kind, format, title, short, lang, license, description, author, file, source_name, source_sha, size, enabled, sort, imported_at, stats_json";

/// One row of `modules/index.db`: enough to put a deleted module back exactly (undo). Holds the
/// module's own metadata only, never its text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleRecord {
    pub id: i64,
    pub code: String,
    pub kind: String,
    pub format: String,
    pub title: String,
    pub short: String,
    pub lang: String,
    pub license: String,
    pub description: String,
    pub author: String,
    /// File name inside the module folder (`<n>.db`).
    pub file: String,
    pub source_name: String,
    pub source_sha: String,
    pub size: i64,
    pub enabled: bool,
    pub sort: i64,
    pub imported_at: i64,
    pub stats_json: String,
}

impl ModuleRecord {
    fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ModuleRecord> {
        Ok(ModuleRecord {
            id: r.get(0)?,
            code: r.get(1)?,
            kind: r.get(2)?,
            format: r.get(3)?,
            title: r.get(4)?,
            short: r.get(5)?,
            lang: r.get(6)?,
            license: r.get(7)?,
            description: r.get(8)?,
            author: r.get(9)?,
            file: r.get(10)?,
            source_name: r.get(11)?,
            source_sha: r.get(12)?,
            size: r.get(13)?,
            enabled: r.get::<_, i64>(14)? == 1,
            sort: r.get(15)?,
            imported_at: r.get(16)?,
            stats_json: r.get(17)?,
        })
    }

    /// The file name, if it is a plain `.db` name inside the module folder (records come back
    /// from the undo journal, so they are checked again).
    fn checked_file(&self) -> Result<&str> {
        let f = self.file.as_str();
        let plain = f.ends_with(".db")
            && f != "index.db"
            && !f.starts_with('.')
            && f.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
        if plain {
            Ok(f)
        } else {
            Err(ModuleError::new("corrupt", "invalid module file name"))
        }
    }
}

const INFO_COLS: &str =
    "id, code, kind, format, title, short, lang, license, description, author, source_name, size, enabled, imported_at, file, stats_json";

impl ModuleStore {
    /// Opens (or creates) the module directory; removes leftovers of interrupted imports and
    /// deletions before anything is opened.
    pub fn open(dir: &Path) -> Result<ModuleStore> {
        std::fs::create_dir_all(dir)?;
        let index = Connection::open(dir.join("index.db"))?;
        // FULL: the index is written only on import, rename, reorder and delete, and `cleanup`
        // deletes every module file it does not list. With NORMAL a power loss could roll back the
        // registration of a module whose file was already renamed into place, and the next start
        // would delete that file (for a book made from the clipboard, its only copy).
        index.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;")?;
        index.execute_batch(INDEX_DDL)?;
        let store = ModuleStore { dir: dir.to_path_buf(), index: Mutex::new(index), loaded: RwLock::new(HashMap::new()), write_lock: Mutex::new(()) };
        store.cleanup()?;
        store.reload()?;
        Ok(store)
    }

    fn cleanup(&self) -> Result<()> {
        let known: Vec<String> = {
            let idx = self.index.lock();
            let mut s = idx.prepare("SELECT file FROM module")?;
            let v = s.query_map([], |r| r.get(0))?.collect::<std::result::Result<Vec<String>, _>>()?;
            v
        };
        for entry in std::fs::read_dir(&self.dir)?.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            if name.starts_with("index.db") {
                continue;
            }
            if name == ".paste" {
                // Clipboard content of an interrupted "new book from clipboard".
                let _ = std::fs::remove_dir_all(&path);
                continue;
            }
            if name.ends_with(".deleted") {
                let _ = std::fs::remove_file(&path);
                let target = self.dir.join(name.trim_end_matches(".deleted"));
                let _ = std::fs::remove_file(&target);
                continue;
            }
            if name.ends_with(".part") || name.ends_with(".part-journal") || (name.ends_with(".db") && !known.contains(&name)) {
                if path.is_dir() {
                    let _ = std::fs::remove_dir_all(&path);
                } else {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
        Ok(())
    }

    /// Rebuilds the in-memory registry from the index (keeps open pools of unchanged modules).
    pub fn reload(&self) -> Result<()> {
        let rows: Vec<(ModuleInfo, String, i64)> = {
            let idx = self.index.lock();
            let mut s = idx.prepare(&format!("SELECT {INFO_COLS}, sort FROM module ORDER BY sort, id"))?;
            let v = s
                .query_map([], |r| Ok((info_from_row(r)?, r.get::<_, String>(14)?, r.get::<_, i64>(16)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            v
        };
        let mut loaded = self.loaded.write();
        let mut next = HashMap::new();
        for (info, file, sort) in rows {
            let path = self.dir.join(&file);
            if !path.exists() {
                continue;
            }
            let id = info.id;
            match loaded.remove(&id) {
                Some(l) => {
                    *l.info.write() = info;
                    l.sort.store(sort, std::sync::atomic::Ordering::Relaxed);
                    next.insert(id, l);
                }
                None => {
                    next.insert(id, Arc::new(Loaded::new(info, sort, path)));
                }
            }
        }
        *loaded = next;
        Ok(())
    }

    /// All modules (enabled and disabled), in manager order.
    pub fn list(&self) -> Vec<ModuleInfo> {
        self.listed(|_| true)
    }

    /// Enabled modules of one kind, in manager order. Called on verse clicks and hovers by every
    /// cross-module lookup: only the matching modules are cloned, and the index is not queried.
    pub fn enabled(&self, kind: ModuleKind) -> Vec<ModuleInfo> {
        self.listed(|m| m.enabled && m.kind == kind)
    }

    /// The modules `keep` accepts, in manager order (sort, then id); only those are cloned.
    fn listed(&self, keep: impl Fn(&ModuleInfo) -> bool) -> Vec<ModuleInfo> {
        let mut out: Vec<(i64, ModuleInfo)> = self
            .loaded
            .read()
            .values()
            .filter_map(|l| {
                let info = l.info.read();
                keep(&info).then(|| (l.sort(), info.clone()))
            })
            .collect();
        out.sort_by_key(|(sort, m)| (*sort, m.id));
        out.into_iter().map(|(_, m)| m).collect()
    }

    pub fn info(&self, id: i64) -> Option<ModuleInfo> {
        self.loaded.read().get(&id).map(|l| l.info.read().clone())
    }

    pub fn by_code(&self, code: &str) -> Option<ModuleInfo> {
        self.loaded.read().values().find_map(|l| {
            let info = l.info.read();
            (info.code == code).then(|| info.clone())
        })
    }

    pub fn by_sha(&self, sha: &str, kind: ModuleKind) -> Option<ModuleInfo> {
        let id: Option<i64> = self
            .index
            .lock()
            .query_row("SELECT id FROM module WHERE source_sha = ?1 AND kind = ?2", params![sha, kind.as_str()], |r| r.get(0))
            .optional()
            .ok()
            .flatten();
        id.and_then(|id| self.info(id))
    }

    /// Runs `f` with a read connection of an enabled module.
    pub fn with<T>(&self, id: i64, f: impl FnOnce(&Connection) -> crate::content::Result<T>) -> crate::content::Result<T> {
        let loaded = self.loaded.read().get(&id).cloned().ok_or_else(|| ContentError::Other("[module:not-found] module not installed".into()))?;
        if !loaded.info.read().enabled {
            return Err(ContentError::Other("[module:disabled] module is disabled".into()));
        }
        let (pool, opened) = loaded.pool()?;
        if opened {
            self.close_idle_pools(id);
        }
        pool.with(f)
    }

    /// Closes the least recently used module pools beyond [`OPEN_MODULE_POOLS`] (never `keep`).
    fn close_idle_pools(&self, keep: i64) {
        let mut open: Vec<(std::time::Instant, Arc<Loaded>)> =
            self.loaded.read().iter().filter(|(id, _)| **id != keep).filter_map(|(_, l)| l.open_since().map(|t| (t, l.clone()))).collect();
        let excess = (open.len() + 1).saturating_sub(OPEN_MODULE_POOLS);
        if excess == 0 {
            return;
        }
        open.sort_by_key(|(t, _)| *t);
        for (_, l) in open.into_iter().take(excess) {
            l.close();
        }
    }

    /// Number of module pools open right now (tests).
    #[cfg(test)]
    pub(crate) fn open_pools(&self) -> usize {
        self.loaded.read().values().filter(|l| l.open_since().is_some()).count()
    }

    /// Like `with`, but returns `Ok(None)` for modules that cannot be read (lists keep working).
    pub fn try_with<T>(&self, id: i64, f: impl FnOnce(&Connection) -> crate::content::Result<T>) -> Option<T> {
        match self.with(id, f) {
            Ok(v) => Some(v),
            Err(e) => {
                log::warn!("module {id}: {e}");
                None
            }
        }
    }

    pub(crate) fn register(&self, info: &ModuleInfo, file: &str, sha: &str) -> Result<i64> {
        let idx = self.index.lock();
        let sort: i64 = idx.query_row("SELECT IFNULL(max(sort), 0) + 1 FROM module", [], |r| r.get(0))?;
        idx.execute(
            "INSERT INTO module (code, kind, format, title, short, lang, license, description, author, file, source_name, source_sha, size, enabled, sort, imported_at, stats_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1, ?14, ?15, ?16)",
            params![
                info.code,
                info.kind.as_str(),
                info.format,
                info.title,
                info.short,
                info.lang,
                info.license,
                info.description,
                info.author,
                file,
                info.source_name,
                sha,
                info.size,
                sort,
                info.imported_at,
                serde_json::to_string(&info.stats).unwrap_or_else(|_| "{}".into()),
            ],
        )?;
        let id = idx.last_insert_rowid();
        drop(idx);
        self.reload()?;
        Ok(id)
    }

    pub fn count(&self) -> usize {
        self.loaded.read().len()
    }

    pub fn set_enabled(&self, id: i64, enabled: bool) -> Result<ModuleInfo> {
        self.index.lock().execute("UPDATE module SET enabled = ?2 WHERE id = ?1", params![id, enabled as i64])?;
        self.reload()?;
        self.info(id).ok_or_else(|| ModuleError::new("not-found", "module not installed"))
    }

    /// New title and short label; Bibles also get the title in their `version` row.
    pub fn rename(&self, id: i64, title: &str, short: &str) -> Result<ModuleInfo> {
        let title = clean_label(title, 200);
        let short = clean_label(short, 16);
        if title.is_empty() {
            return Err(ModuleError::new("limit", "empty title"));
        }
        let info = self.info(id).ok_or_else(|| ModuleError::new("not-found", "module not installed"))?;
        let short = if short.is_empty() { info.short.clone() } else { short };
        let _w = self.write_lock.lock();
        if info.kind == ModuleKind::Bible {
            let path = self.path_of(id)?;
            let conn = Connection::open(&path)?;
            conn.execute("UPDATE version SET title = ?1", [&title])?;
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('short', ?1)", [&short])?;
        }
        self.index.lock().execute("UPDATE module SET title = ?2, short = ?3 WHERE id = ?1", params![id, title, short])?;
        // Drop the pool so readers see the new title.
        self.loaded.write().remove(&id);
        self.reload()?;
        self.info(id).ok_or_else(|| ModuleError::new("not-found", "module not installed"))
    }

    pub fn reorder(&self, ids: &[i64]) -> Result<()> {
        {
            let mut idx = self.index.lock();
            let tx = idx.transaction()?;
            for (i, id) in ids.iter().enumerate() {
                tx.execute("UPDATE module SET sort = ?2 WHERE id = ?1", params![id, i as i64])?;
            }
            tx.commit()?;
        }
        let loaded = self.loaded.read();
        for (i, id) in ids.iter().enumerate() {
            if let Some(l) = loaded.get(id) {
                l.sort.store(i as i64, std::sync::atomic::Ordering::Relaxed);
            }
        }
        Ok(())
    }

    fn path_of(&self, id: i64) -> Result<PathBuf> {
        let file: String = self.index.lock().query_row("SELECT file FROM module WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or_else(|| ModuleError::new("not-found", "module not installed"))?;
        Ok(self.dir.join(file))
    }

    /// Removes a module: index row first, then the file moves to `.trash/` (undo brings it back;
    /// [`ModuleStore::purge_trash`] deletes it once no undo entry needs it). Returns its record.
    pub fn delete(&self, id: i64) -> Result<ModuleRecord> {
        let rec = self.record(id)?;
        self.trash(&rec)?;
        Ok(rec)
    }

    /// The full index row of a module (what undo needs to put it back exactly).
    pub fn record(&self, id: i64) -> Result<ModuleRecord> {
        self.index
            .lock()
            .query_row(&format!("SELECT {RECORD_COLS} FROM module WHERE id = ?1"), [id], ModuleRecord::from_row)
            .optional()?
            .ok_or_else(|| ModuleError::new("not-found", "module not installed"))
    }

    fn trash_dir(&self) -> PathBuf {
        self.dir.join(TRASH_DIR)
    }

    /// Takes a module out of the index and moves its file to `.trash/` (a copy plus a tombstone if
    /// the file is still open). A module that is already gone is fine (redo after a restart).
    pub fn trash(&self, rec: &ModuleRecord) -> Result<()> {
        let file = rec.checked_file()?;
        let _w = self.write_lock.lock();
        self.index.lock().execute("DELETE FROM module WHERE id = ?1", [rec.id])?;
        self.loaded.write().remove(&rec.id);
        self.reload()?;
        let path = self.dir.join(file);
        if !path.exists() {
            return Ok(());
        }
        std::fs::create_dir_all(self.trash_dir())?;
        let target = self.trash_dir().join(file);
        if std::fs::rename(&path, &target).is_err() {
            std::fs::copy(&path, &target)?;
            if std::fs::remove_file(&path).is_err() {
                let tomb = PathBuf::from(format!("{}.deleted", path.display()));
                let _ = std::fs::write(tomb, b"");
            }
        }
        Ok(())
    }

    // ---- full backup (FEATURES F19) ----------------------------------------------------------

    /// Every installed module with its file and source hash, in manager order (full backup).
    pub fn backup_rows(&self) -> Result<Vec<(ModuleInfo, PathBuf, String)>> {
        let rows: Vec<(i64, String, String)> = {
            let idx = self.index.lock();
            let mut s = idx.prepare("SELECT id, file, source_sha FROM module")?;
            let v = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<Vec<_>, _>>()?;
            v
        };
        let mut out = Vec::new();
        for info in self.list() {
            if let Some((_, file, sha)) = rows.iter().find(|(id, _, _)| *id == info.id) {
                let path = self.dir.join(file);
                if path.is_file() {
                    out.push((info, path, sha.clone()));
                }
            }
        }
        Ok(out)
    }

    /// Installs a module file restored from a full backup. `Ok(None)` when the same module (source
    /// hash or code) is already installed. The staged file is foreign input: its schema must be
    /// exactly that of a module of its kind, and only a fresh copy (built from the reference schema,
    /// rows copied, full-text index rebuilt, machine-local meta keys left out) is installed. The staged file is always removed.
    pub fn adopt(&self, staged: &Path, info: &ModuleInfo, sha: &str) -> Result<Option<i64>> {
        let r = self.adopt_checked(staged, &cleaned_info(info), sha);
        let _ = std::fs::remove_file(staged);
        r
    }

    fn adopt_checked(&self, staged: &Path, info: &ModuleInfo, sha: &str) -> Result<Option<i64>> {
        if self.by_sha(sha, info.kind).is_some() || self.by_code(&info.code).is_some() {
            return Ok(None);
        }
        if self.count() >= MAX_MODULES {
            return Err(ModuleError::new("limit", format!("at most {MAX_MODULES} modules")));
        }
        let code_ok = info.code.starts_with(CODE_PREFIX) && info.code.len() <= 40 && info.code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
        if !code_ok {
            return Err(ModuleError::new("corrupt", "invalid module code"));
        }
        let reference = check_backup_module(staged, info)?;
        let _w = self.write_lock.lock();
        let file = format!("{}.db", info.code.to_ascii_lowercase());
        let target = self.dir.join(&file);
        if target.exists() {
            return Ok(None);
        }
        // `.part` files are removed at the next start if anything below is interrupted; a renamed
        // but unregistered file is an unknown `.db` and removed then as well (`cleanup`).
        let fresh = self.dir.join(format!("{file}.part"));
        let _ = std::fs::remove_file(&fresh);
        let copied = copy_into_fresh(staged, &fresh, &reference);
        if let Err(e) = copied.and_then(|()| std::fs::rename(&fresh, &target).map_err(ModuleError::from)) {
            let _ = std::fs::remove_file(&fresh);
            let _ = std::fs::remove_file(self.dir.join(format!("{file}.part-journal")));
            return Err(e);
        }
        drop(_w);
        let size = std::fs::metadata(&target).map_or(info.size, |m| m.len() as i64);
        let id = match self.register(&ModuleInfo { size, ..info.clone() }, &file, sha) {
            Ok(id) => id,
            Err(e) => {
                let _ = std::fs::remove_file(&target);
                return Err(e);
            }
        };
        if !info.enabled {
            self.set_enabled(id, false)?;
        }
        Ok(Some(id))
    }

    /// Puts a trashed module back with the same id, code and position. Fails when its file is
    /// gone or another module took its id, code or source meanwhile.
    pub fn restore(&self, rec: &ModuleRecord) -> Result<ModuleInfo> {
        let file = rec.checked_file()?;
        let _w = self.write_lock.lock();
        if self.info(rec.id).is_some() {
            return Err(ModuleError::new("duplicate", "module is installed"));
        }
        // Another module with the same source (the file imported again meanwhile): a conflict
        // the user can read, not the raw UNIQUE error of the insert below.
        let taken: Option<i64> = self
            .index
            .lock()
            .query_row("SELECT id FROM module WHERE source_sha = ?1 AND kind = ?2 AND id <> ?3 AND source_sha <> ''", params![rec.source_sha, rec.kind, rec.id], |r| r.get(0))
            .optional()?;
        if taken.is_some() {
            return Err(ModuleError::new("conflict", "another module holds the same file now"));
        }
        let path = self.dir.join(file);
        let trashed = self.trash_dir().join(file);
        let tomb = PathBuf::from(format!("{}.deleted", path.display()));
        // Still in place (a copy went to the trash while the file was open) or in the trash.
        let in_place = path.exists();
        if !in_place && !trashed.exists() {
            return Err(ModuleError::new("not-found", "module file no longer exists"));
        }
        // Row first, inside a transaction; the file moves only once the row is in, and the row is
        // committed only once the file is back. A failure leaves both where they were.
        let idx = self.index.lock();
        let tx = idx.unchecked_transaction()?;
        tx.execute(
            &format!("INSERT INTO module ({RECORD_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)"),
            params![
                rec.id,
                rec.code,
                rec.kind,
                rec.format,
                rec.title,
                rec.short,
                rec.lang,
                rec.license,
                rec.description,
                rec.author,
                rec.file,
                rec.source_name,
                rec.source_sha,
                rec.size,
                rec.enabled as i64,
                rec.sort,
                rec.imported_at,
                rec.stats_json,
            ],
        )?;
        if !in_place {
            std::fs::rename(&trashed, &path)?;
        }
        if let Err(e) = tx.commit() {
            if !in_place {
                let _ = std::fs::rename(&path, &trashed);
            }
            return Err(e.into());
        }
        drop(idx);
        let _ = std::fs::remove_file(&tomb);
        if in_place {
            let _ = std::fs::remove_file(&trashed);
        }
        self.reload()?;
        self.info(rec.id).ok_or_else(|| ModuleError::new("not-found", "module not installed"))
    }

    /// Deletes trashed module files that no undo entry needs any more (`keep` = their file names).
    pub fn purge_trash(&self, keep: &std::collections::HashSet<String>) -> usize {
        // Not while a module or book moves through the trash.
        let _w = self.write_lock.lock();
        let Ok(entries) = std::fs::read_dir(self.trash_dir()) else { return 0 };
        let mut n = 0;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !keep.contains(&name) && std::fs::remove_file(entry.path()).is_ok() {
                n += 1;
            }
        }
        n
    }
}

/// Index data of a module from a full backup, bounded like an import (labels, licence texts).
pub fn cleaned_info(i: &ModuleInfo) -> ModuleInfo {
    ModuleInfo {
        code: i.code.chars().take(40).collect(),
        format: clean_label(&i.format, 32),
        title: clean_label(&i.title, 200),
        short: clean_label(&i.short, 16),
        lang: clean_label(&i.lang, 16),
        license: clean_label_multiline(&i.license, 65_536),
        description: clean_label_multiline(&i.description, 65_536),
        author: clean_label(&i.author, 300),
        source_name: clean_label(&i.source_name, 300),
        ..i.clone()
    }
}

/// Type, name and (whitespace-normalised) SQL of every schema object, SQLite's own included.
fn schema_objects(c: &Connection) -> Result<Vec<(String, String, String)>> {
    let mut s = c.prepare("SELECT type, name, IFNULL(sql, '') FROM sqlite_master ORDER BY type, name")?;
    let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (t, n, sql) = row?;
        out.push((t, n, sql.split_whitespace().collect::<Vec<_>>().join(" ")));
    }
    Ok(out)
}

/// Meta keys that only hold on this computer: where a personal book's source file was (an absolute
/// path, with the user name), its time and size. A full backup leaves them out; a restored book
/// then has no source file remembered.
pub const MACHINE_LOCAL_META: [&str; 3] = ["source_path", "source_mtime", "source_size"];

/// Writes a copy of module file `path` to `dest` without the [`MACHINE_LOCAL_META`] keys, if it
/// has any (`Ok(false)`: nothing to leave out, the file can be taken as it is). The removed values
/// are overwritten in the copy (`secure_delete`), not only unlinked. A file without a readable
/// `meta` table has no such keys and is taken as it is (a restore checks it anyway).
pub fn portable_copy(path: &Path, dest: &Path) -> Result<bool> {
    let src = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    src.execute_batch("PRAGMA trusted_schema = OFF;")?;
    let n = src.query_row("SELECT COUNT(*) FROM meta WHERE key IN (?1, ?2, ?3)", MACHINE_LOCAL_META, |r| r.get::<_, i64>(0));
    if !n.is_ok_and(|n| n > 0) {
        return Ok(false);
    }
    let _ = std::fs::remove_file(dest);
    src.execute("VACUUM INTO ?1", [dest.to_string_lossy().as_ref()])?;
    drop(src);
    let copy = Connection::open(dest)?;
    copy.execute_batch("PRAGMA journal_mode = MEMORY; PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;")?;
    copy.execute("DELETE FROM meta WHERE key IN (?1, ?2, ?3)", MACHINE_LOCAL_META)?;
    Ok(true)
}

/// The objects SQLite creates itself and may legitimately be in a module file (`ANALYZE`
/// statistics, automatic indexes of UNIQUE / PRIMARY KEY constraints). Any other `sqlite_` name
/// (possible only through `writable_schema`) is refused.
fn sqlite_own(kind: &str, name: &str) -> bool {
    match kind {
        "table" => matches!(name, "sqlite_stat1" | "sqlite_stat4" | "sqlite_sequence"),
        "index" => name.starts_with("sqlite_autoindex_"),
        _ => false,
    }
}

/// The schema a module of `info`'s kind is written with, in an in-memory database. Non-Bible
/// files written since F18 also carry the reverse reference index (`with_refs`); older ones and
/// files not indexed yet do not.
fn reference_schema(info: &ModuleInfo, with_refs: bool, with_section_indexes: bool) -> Result<Connection> {
    let reference = Connection::open_in_memory()?;
    reference.execute_batch(schema::META_DDL)?;
    if info.kind == ModuleKind::Bible {
        reference.execute_batch(schema::BIBLE_DDL)?;
        reference.execute_batch(&schema::bible_fts_ddl(&info.code))?;
    } else {
        reference.execute_batch(schema::ENTRY_DDL)?;
        if with_refs {
            reference.execute_batch(refindex::DDL)?;
        }
        if with_section_indexes {
            reference.execute_batch(schema::SECTION_INDEX_DDL)?;
        }
    }
    Ok(reference)
}

/// Checks a module file from a backup: readable format version, intact, kind and code as the
/// manifest says, no trigger or view at all, no `sqlite_` object SQLite would not make itself,
/// and otherwise exactly the tables, indexes and virtual tables a module of this kind is written
/// with. FTS5 shadow tables must be plain tables of the expected names (SQLite generates their
/// SQL; they are never copied, the index is rebuilt). Returns the reference schema the file is
/// then copied into ([`copy_into_fresh`]).
fn check_backup_module(path: &Path, info: &ModuleInfo) -> Result<Connection> {
    let bad = || ModuleError::new("corrupt", "module file failed the check");
    let c = open_read(path)?;
    let ok: String = c.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if ok != "ok" {
        return Err(bad());
    }
    let meta = |k: &str| -> Result<Option<String>> { Ok(c.query_row("SELECT value FROM meta WHERE key = ?1", [k], |r| r.get(0)).optional()?) };
    if meta("kind")?.as_deref() != Some(info.kind.as_str()) || meta("code")?.as_deref() != Some(info.code.as_str()) {
        return Err(bad());
    }
    let with_refs = info.kind != ModuleKind::Bible
        && c.query_row("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'ref_index'", [], |_| Ok(())).optional()?.is_some();
    let with_section_indexes = info.kind != ModuleKind::Bible
        && c.query_row("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'section_ordinal'", [], |_| Ok(())).optional()?.is_some();
    let reference = reference_schema(info, with_refs, with_section_indexes)?;
    let fts = if info.kind == ModuleKind::Bible { format!("fts_bible_{}", info.code.to_ascii_lowercase()) } else { "fts_entry".to_string() };
    let shadow = |name: &str| name.strip_prefix(fts.as_str()).is_some_and(|r| r.starts_with('_'));
    let objects = schema_objects(&c)?;
    for (kind, name, sql) in &objects {
        let refused = kind == "trigger"
            || kind == "view"
            || (name.starts_with("sqlite_") && !sqlite_own(kind, name))
            || (shadow(name) && !(kind == "table" && sql.starts_with("CREATE TABLE")));
        if refused {
            return Err(bad());
        }
    }
    let own = |v: Vec<(String, String, String)>| -> Vec<(String, String, String)> {
        v.into_iter().filter(|(_, n, _)| !n.starts_with("sqlite_")).map(|(t, n, sql)| if shadow(&n) { (t, n, String::new()) } else { (t, n, sql) }).collect()
    };
    if own(objects) != own(schema_objects(&reference)?) {
        return Err(bad());
    }
    if info.kind == ModuleKind::Bible {
        let code: Option<String> = c.query_row("SELECT code FROM version WHERE id = 1", [], |r| r.get(0)).optional()?;
        if code.as_deref() != Some(info.code.as_str()) {
            return Err(bad());
        }
    }
    Ok(reference)
}

/// Writes `fresh` from the reference schema and copies only the rows of its plain tables out of
/// the checked file (nothing else of that file's schema is taken over), then rebuilds the
/// full-text index and the query statistics.
fn copy_into_fresh(staged: &Path, fresh: &Path, reference: &Connection) -> Result<()> {
    let mut tables: Vec<String> = Vec::new();
    {
        let mut st = reference.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_'")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (name, sql) = row?;
            // Virtual tables and their shadow tables are rebuilt, not copied.
            if !sql.starts_with("CREATE VIRTUAL") && !name.starts_with("fts_") {
                tables.push(name);
            }
        }
    }
    let conn = Connection::open(fresh)?;
    conn.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA trusted_schema = OFF;")?;
    let ddl: Vec<String> = {
        let mut st = reference.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_' ORDER BY rowid")?;
        let v = st.query_map([], |r| r.get::<_, String>(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
        v
    };
    for sql in ddl {
        // FTS5 creates its shadow tables itself.
        if sql.starts_with("CREATE TABLE '") {
            continue;
        }
        conn.execute_batch(&sql)?;
    }
    conn.execute("ATTACH DATABASE ?1 AS src", [staged.to_string_lossy().as_ref()])?;
    conn.execute_batch("BEGIN")?;
    for t in &tables {
        let cols: Vec<String> = {
            let mut st = reference.prepare(&format!("PRAGMA table_info(\"{t}\")"))?;
            let v = st.query_map([], |r| r.get::<_, String>(1))?.collect::<std::result::Result<Vec<_>, _>>()?;
            v
        };
        let list = cols.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(", ");
        if t == "meta" {
            // Machine-local keys never come over (older backups still carried them).
            conn.execute(&format!("INSERT INTO main.meta ({list}) SELECT {list} FROM src.meta WHERE key NOT IN (?1, ?2, ?3)"), MACHINE_LOCAL_META)?;
        } else {
            conn.execute(&format!("INSERT INTO main.\"{t}\" ({list}) SELECT {list} FROM src.\"{t}\""), [])?;
        }
    }
    conn.execute_batch("COMMIT; DETACH DATABASE src;")?;
    writer::rebuild_fts(&conn)?;
    conn.execute_batch("ANALYZE; PRAGMA optimize;")?;
    Ok(())
}

/// Bidirectional overrides and invisible format characters that can make a label read differently
/// than it is (for example U+202E). Joiners (U+200C/U+200D) stay: scripts need them.
fn is_hidden_format(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200B}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206F}' | '\u{FEFF}' | '\u{FFF9}'..='\u{FFFB}')
}

/// Trims, removes control and hidden format characters and limits a user-visible label.
pub fn clean_label(s: &str, max: usize) -> String {
    let s: String = s.chars().filter(|c| !c.is_control() && !is_hidden_format(*c)).collect();
    s.trim().chars().take(max).collect()
}

/// Like [`clean_label`], but keeps line breaks (licence and description texts).
pub fn clean_label_multiline(s: &str, max: usize) -> String {
    let s: String = s.replace("\r\n", "\n").chars().filter(|c| *c == '\n' || (!c.is_control() && !is_hidden_format(*c))).collect();
    let lines: Vec<&str> = s.lines().map(str::trim).collect();
    let mut out = lines.join("\n");
    while out.contains("\n\n\n") {
        out = out.replace("\n\n\n", "\n\n");
    }
    out.trim().chars().take(max).collect()
}

// ---------------------------------------------------------------------------------------------
// Global store (set at start-up; Bible commands resolve `U_…` codes through it)

static STORE: RwLock<Option<Arc<ModuleStore>>> = RwLock::new(None);

pub fn install(store: Arc<ModuleStore>) {
    *STORE.write() = Some(store);
}

pub fn global() -> Option<Arc<ModuleStore>> {
    STORE.read().clone()
}

pub fn store() -> std::result::Result<Arc<ModuleStore>, ContentError> {
    global().ok_or_else(|| ContentError::Other("[module:unavailable] module directory unavailable".into()))
}

/// Id of an enabled imported Bible with this version code.
pub fn bible_slot(code: &str) -> Option<u32> {
    if !code.starts_with(CODE_PREFIX) {
        return None;
    }
    let store = global()?;
    let info = store.by_code(code)?;
    (info.kind == ModuleKind::Bible && info.enabled).then_some(info.id as u32)
}

pub fn is_module_code(code: &str) -> bool {
    code.starts_with(CODE_PREFIX)
}

/// `ContentStore::with` for `Db::Module(id)`.
pub fn with_module<T>(id: u32, f: impl FnOnce(&Connection) -> crate::content::Result<T>) -> crate::content::Result<T> {
    store()?.with(id as i64, f)
}

pub fn module_exists(id: u32) -> bool {
    global().and_then(|s| s.info(id as i64)).is_some_and(|m| m.enabled)
}

/// Enabled imported Bibles in manager order (for version lists).
pub fn enabled_bibles() -> Vec<ModuleInfo> {
    global().map(|s| s.enabled(ModuleKind::Bible)).unwrap_or_default()
}
