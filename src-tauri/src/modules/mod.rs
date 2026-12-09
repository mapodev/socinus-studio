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
pub mod import;
pub mod markup;
pub mod query;
pub mod readers;
pub mod rich;
pub mod schema;
pub mod sniff;
pub mod writer;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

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

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// ---------------------------------------------------------------------------------------------
// Store and registry

struct Loaded {
    info: RwLock<ModuleInfo>,
    path: PathBuf,
    pool: OnceLock<std::result::Result<Pool, String>>,
}

impl Loaded {
    fn pool(&self) -> std::result::Result<&Pool, ContentError> {
        self.pool
            .get_or_init(|| {
                let mut conns = Vec::with_capacity(2);
                for _ in 0..2 {
                    conns.push(open_read(&self.path).map_err(|e| e.to_string())?);
                }
                Ok(Pool::new(conns))
            })
            .as_ref()
            .map_err(|e| ContentError::Other(format!("[module:corrupt] {e}")))
    }
}

/// Opens a module file read-only (plain SQLite, never a key).
pub fn open_read(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.execute_batch("PRAGMA query_only = 1; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000;")?;
    let format: Option<String> = conn.query_row("SELECT value FROM meta WHERE key = 'format_version'", [], |r| r.get(0)).optional()?;
    if format.as_deref() != Some(schema::FORMAT_VERSION) {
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
        index.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")?;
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
        let rows: Vec<(ModuleInfo, String)> = {
            let idx = self.index.lock();
            let mut s = idx.prepare(&format!("SELECT {INFO_COLS} FROM module ORDER BY sort, id"))?;
            let v = s
                .query_map([], |r| Ok((info_from_row(r)?, r.get::<_, String>(14)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            v
        };
        let mut loaded = self.loaded.write();
        let mut next = HashMap::new();
        for (info, file) in rows {
            let path = self.dir.join(&file);
            if !path.exists() {
                continue;
            }
            match loaded.remove(&info.id) {
                Some(l) => {
                    *l.info.write() = info.clone();
                    next.insert(info.id, l);
                }
                None => {
                    next.insert(info.id, Arc::new(Loaded { info: RwLock::new(info.clone()), path, pool: OnceLock::new() }));
                }
            }
        }
        *loaded = next;
        Ok(())
    }

    /// All modules (enabled and disabled), in manager order.
    pub fn list(&self) -> Vec<ModuleInfo> {
        let mut out: Vec<ModuleInfo> = self.loaded.read().values().map(|l| l.info.read().clone()).collect();
        let order: HashMap<i64, i64> = {
            let idx = self.index.lock();
            let mut map = HashMap::new();
            if let Ok(mut s) = idx.prepare("SELECT id, sort FROM module") {
                if let Ok(rows) = s.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))) {
                    for (id, sort) in rows.flatten() {
                        map.insert(id, sort);
                    }
                }
            }
            map
        };
        out.sort_by_key(|m| (order.get(&m.id).copied().unwrap_or(0), m.id));
        out
    }

    /// Enabled modules of one kind.
    pub fn enabled(&self, kind: ModuleKind) -> Vec<ModuleInfo> {
        self.list().into_iter().filter(|m| m.enabled && m.kind == kind).collect()
    }

    pub fn info(&self, id: i64) -> Option<ModuleInfo> {
        self.loaded.read().get(&id).map(|l| l.info.read().clone())
    }

    pub fn by_code(&self, code: &str) -> Option<ModuleInfo> {
        self.loaded.read().values().map(|l| l.info.read().clone()).find(|m| m.code == code)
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
        loaded.pool()?.with(f)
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
        let idx = self.index.lock();
        for (i, id) in ids.iter().enumerate() {
            idx.execute("UPDATE module SET sort = ?2 WHERE id = ?1", params![id, i as i64])?;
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

    /// Puts a trashed module back with the same id, code and position. Fails when its file is
    /// gone or another module took its id, code or source meanwhile.
    pub fn restore(&self, rec: &ModuleRecord) -> Result<ModuleInfo> {
        let file = rec.checked_file()?;
        let _w = self.write_lock.lock();
        if self.info(rec.id).is_some() {
            return Err(ModuleError::new("duplicate", "module is installed"));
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

    /// Rebuilds the full-text index of a module.
    pub fn reindex(&self, id: i64) -> Result<ModuleInfo> {
        let _w = self.write_lock.lock();
        let path = self.path_of(id)?;
        self.loaded.write().remove(&id);
        {
            let conn = Connection::open(&path)?;
            writer::rebuild_fts(&conn)?;
        }
        self.reload()?;
        self.info(id).ok_or_else(|| ModuleError::new("not-found", "module not installed"))
    }
}

/// Trims, removes control characters and limits a user-visible label.
pub fn clean_label(s: &str, max: usize) -> String {
    let s: String = s.chars().filter(|c| !c.is_control()).collect();
    s.trim().chars().take(max).collect()
}

/// Like [`clean_label`], but keeps line breaks (licence and description texts).
pub fn clean_label_multiline(s: &str, max: usize) -> String {
    let s: String = s.replace("\r\n", "\n").chars().filter(|c| *c == '\n' || !c.is_control()).collect();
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
