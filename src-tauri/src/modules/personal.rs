//! Personal books (FEATURES F13, Logos "Persönliche Bücher" — but easy to find): the user's own
//! documents (DOCX, ODT, Markdown, text, HTML, PDF, EPUB) compiled into book modules with
//! bibliographic data, linked Bible references (`reflink`), a table of contents and full-text
//! search. Every book module counts as a personal book.
//!
//! Data:
//! - Title, author, copyright (`license`), language and description live in the module index row
//!   like every module's; the book type and the source file (path and modification time, for
//!   "update from file") are keys of the module file's `meta` table (`book_type`, `source_path`,
//!   `source_mtime`, `source_size`, `source_seal`). Nothing goes into user.db, so no migration is
//!   needed.
//! - A remembered source path is only used (shelf state, "update from file") when its
//!   `source_seal` proves this computer compiled the book from it: an HMAC over code and path with
//!   a key kept next to the module folder ([`SEAL_KEY_FILE`], never in a module or a backup). A
//!   book module from elsewhere (a crafted file, a backup from another computer) cannot name a
//!   file to read; the user chooses the file again.
//! - Every step is one undo entry. Importing and deleting are the module manager's
//!   `CustomOp::ModuleImport` / `ModuleDelete` (U2: `ModuleStore::trash` / `restore`, the file
//!   waits in `modules/.trash/`); updating from the source (`CustomOp::BookUpdate`, previous file
//!   kept in `modules/.trash/`) and editing the data (`CustomOp::BookMeta`) are replayed by
//!   [`apply`], called from `commands::undo_custom::apply`. The journal's `files_in_use` keeps
//!   the update's kept file until its entry is gone.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::canon::RefEdition;
use super::import::{self, Pending, ProgressFn};
use super::readers::Source;
use super::rich::plain;
use super::writer::{Meta, Writer};
use super::{clean_label, clean_label_multiline, now_ms, ModuleError, ModuleInfo, ModuleKind, ModuleRecord, ModuleStore, Result, TRASH_DIR};
use crate::user::undo::{CustomOp, Direction};

/// Book types offered in the bibliographic form (stored as these keys; the UI translates them).
pub const BOOK_TYPES: [&str; 8] = ["monograph", "article", "sermon", "lecture", "study", "notes", "collection", "other"];
/// Longest copyright text.
const MAX_LICENSE: usize = 4000;
/// Longest description.
const MAX_DESCRIPTION: usize = 8000;

/// Bibliographic data the user edits.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BookMeta {
    pub title: String,
    pub author: String,
    /// Copyright / licence line.
    pub license: String,
    pub lang: String,
    pub description: String,
    /// One of [`BOOK_TYPES`] or empty.
    pub book_type: String,
}

impl BookMeta {
    /// Trimmed, bounded, with a known type and language code.
    pub fn cleaned(&self) -> BookMeta {
        let book_type = self.book_type.trim().to_ascii_lowercase();
        BookMeta {
            title: clean_label(&self.title, 200),
            author: clean_label(&self.author, 300),
            license: clean_label_multiline(&self.license, MAX_LICENSE),
            lang: super::readers::norm_lang(&self.lang),
            description: clean_label_multiline(&self.description, MAX_DESCRIPTION),
            book_type: if BOOK_TYPES.contains(&book_type.as_str()) { book_type } else { String::new() },
        }
    }
}

/// Whether the source file changed since the book was compiled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceState {
    /// Unchanged since the last compile.
    Current,
    /// Modified after the last compile: "update" picks it up.
    Changed,
    /// Moved or deleted.
    Missing,
    /// Imported without a remembered file (module manager, older versions).
    Unknown,
}

/// One book on the shelf.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalBook {
    #[serde(flatten)]
    pub info: ModuleInfo,
    pub book_type: String,
    /// File name of the source (never the full path: the UI does not need it).
    pub source_file: String,
    pub source_state: SourceState,
}

const ROW_COLS: &str = "id, code, kind, format, title, short, lang, license, description, author, file, source_name, source_sha, size, enabled, sort, imported_at, stats_json";

fn row_of(r: &rusqlite::Row<'_>) -> rusqlite::Result<ModuleRecord> {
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

fn not_found() -> ModuleError {
    ModuleError::new("not-found", "book not installed")
}

/// Undo/redo cannot apply because the state changed in between (file or row gone or taken).
fn conflict(detail: &str) -> ModuleError {
    ModuleError::new("conflict", detail.to_string())
}

impl ModuleStore {
    fn index_row(&self, id: i64) -> Result<Option<ModuleRecord>> {
        Ok(self.index.lock().query_row(&format!("SELECT {ROW_COLS} FROM module WHERE id = ?1"), [id], row_of).optional()?)
    }

    /// Another module holds the same source file (`UNIQUE(source_sha, kind)`): writing this row
    /// would collide. Checked first, so no write ever replaces another book's row.
    fn sha_taken(&self, sha: &str, kind: &str, id: i64) -> Result<bool> {
        if sha.is_empty() {
            return Ok(false);
        }
        let hit = self.index.lock().query_row("SELECT 1 FROM module WHERE source_sha = ?1 AND kind = ?2 AND id <> ?3", params![sha, kind, id], |_| Ok(())).optional()?;
        Ok(hit.is_some())
    }

    /// Rewrites the row of a book that stays installed (update, update undo/redo).
    fn update_row(&self, r: &ModuleRecord) -> Result<()> {
        if self.sha_taken(&r.source_sha, &r.kind, r.id)? {
            return Err(conflict("another book holds the same file now"));
        }
        let n = self.index.lock().execute(
            "UPDATE module SET format = ?2, title = ?3, short = ?4, lang = ?5, license = ?6, description = ?7, author = ?8, file = ?9, source_name = ?10, source_sha = ?11, size = ?12, imported_at = ?13, stats_json = ?14 WHERE id = ?1 AND code = ?15",
            params![r.id, r.format, r.title, r.short, r.lang, r.license, r.description, r.author, r.file, r.source_name, r.source_sha, r.size, r.imported_at, r.stats_json, r.code],
        )?;
        if n != 1 {
            return Err(conflict("the book is no longer installed"));
        }
        Ok(())
    }

    /// `modules/.trash/` (shared with U2's module trash, purged by the journal).
    fn book_trash_dir(&self) -> Result<PathBuf> {
        let d = self.dir.join(TRASH_DIR);
        std::fs::create_dir_all(&d)?;
        Ok(d)
    }
}

/// Document types a book is compiled from (`src/ipc/books.ts` › `BOOK_EXTENSIONS`).
pub const BOOK_EXTENSIONS: [&str; 12] = ["docx", "docm", "dotx", "dotm", "odt", "md", "markdown", "txt", "html", "htm", "pdf", "epub"];

/// Whether `path` names a document a book is compiled from (by extension).
pub fn is_book_file(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| BOOK_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// This computer's key for source seals, next to (not in) the module folder.
pub const SEAL_KEY_FILE: &str = "book-source.key";

type HmacSha256 = hmac::Hmac<sha2::Sha256>;

/// The seal key, created on first use (32 random bytes, readable only by the user).
fn seal_key(store: &ModuleStore) -> Result<[u8; 32]> {
    let path = store.dir.parent().unwrap_or(&store.dir).join(SEAL_KEY_FILE);
    let read = || std::fs::read(&path).ok().and_then(|b| <[u8; 32]>::try_from(b.as_slice()).ok());
    if let Some(k) = read() {
        return Ok(k);
    }
    let mut key = [0u8; 32];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut key);
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    match open.open(&path) {
        Ok(mut f) => {
            std::io::Write::write_all(&mut f, &key)?;
            Ok(key)
        }
        // Another thread wrote it first.
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => read().ok_or_else(|| ModuleError::new("io", "the book source key is unreadable")),
        Err(e) => Err(e.into()),
    }
}

fn seal_mac(store: &ModuleStore, code: &str, source_path: &str) -> Result<HmacSha256> {
    use hmac::Mac;
    let mut mac = HmacSha256::new_from_slice(&seal_key(store)?).map_err(|e| ModuleError::new("io", e.to_string()))?;
    mac.update(code.as_bytes());
    mac.update(b"\x1f");
    mac.update(source_path.as_bytes());
    Ok(mac)
}

/// Whether this computer remembered `source_path` for the book `code` (see the module docs).
fn trusted_source(store: &ModuleStore, code: &str, source_path: &str, seal: &str) -> bool {
    use hmac::Mac;
    !source_path.is_empty()
        && is_book_file(Path::new(source_path))
        && hex::decode(seal).is_ok_and(|tag| seal_mac(store, code, source_path).is_ok_and(|mac| mac.verify_slice(&tag).is_ok()))
}

fn file_meta(conn: &Connection, key: &str) -> String {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get::<_, String>(0)).unwrap_or_default()
}

fn mtime_ms(path: &Path) -> Option<i64> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    t.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

/// Modification time and size of a source file, remembered for a few seconds: the shelf asks
/// for every book on each reload, and a file on a slow disk must not hold it up.
fn source_stat(path: &str) -> Option<(i64, i64)> {
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};
    use std::time::{Duration, Instant};
    static SEEN: LazyLock<Mutex<HashMap<String, (Instant, Option<(i64, i64)>)>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
    if let Some((at, v)) = SEEN.lock().ok()?.get(path) {
        if at.elapsed() < Duration::from_secs(5) {
            return *v;
        }
    }
    let p = Path::new(path);
    let v = std::fs::metadata(p).ok().map(|m| (mtime_ms(p).unwrap_or(0), m.len() as i64));
    if let Ok(mut seen) = SEEN.lock() {
        if seen.len() > 2000 {
            seen.clear();
        }
        seen.insert(path.to_string(), (Instant::now(), v));
    }
    v
}

/// A path without the Windows verbatim prefix that `fs::canonicalize` adds (like the `dunce`
/// crate): `\\?\C:\x` becomes `C:\x`, `\\?\UNC\server\share` becomes `\\server\share` (still a
/// network path). Other paths are unchanged.
fn plain_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}")
    } else if let Some(rest) = path.strip_prefix("\\\\?\\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// A path on this computer (network shares are never touched just to show the shelf).
fn local_path(path: &str) -> bool {
    !(path.starts_with("\\\\") || path.starts_with("//")) && Path::new(path).is_absolute()
}

fn book_info(store: &ModuleStore, id: i64) -> Result<ModuleInfo> {
    let info = store.info(id).ok_or_else(not_found)?;
    if info.kind != ModuleKind::Book {
        return Err(ModuleError::new("unsupported", "not a book"));
    }
    Ok(info)
}

/// Type, source path, source modification time and size of a book's module file (read-only). The
/// source path is empty unless its seal proves this computer remembered it ([`trusted_source`]).
fn read_file_keys(store: &ModuleStore, id: i64) -> Result<(String, String, i64, i64)> {
    let row = store.index_row(id)?.ok_or_else(not_found)?;
    let conn = super::open_read(&store.dir.join(&row.file))?;
    let mtime = file_meta(&conn, "source_mtime").parse().unwrap_or(0);
    // -1: compiled before the size was remembered.
    let size = file_meta(&conn, "source_size").parse().unwrap_or(-1);
    let source_path = plain_path(&file_meta(&conn, "source_path"));
    let source_path = if trusted_source(store, &row.code, &source_path, &file_meta(&conn, "source_seal")) { source_path } else { String::new() };
    Ok((file_meta(&conn, "book_type"), source_path, mtime, size))
}

fn state_of(source_path: &str, mtime: i64, size: i64) -> SourceState {
    if source_path.is_empty() {
        return SourceState::Unknown;
    }
    if !local_path(source_path) {
        // A network share is checked when the user updates, not on every shelf reload.
        return SourceState::Current;
    }
    match source_stat(source_path) {
        None => SourceState::Missing,
        // A newer time or another size (copied over with the old time) both count as changed.
        Some((m, len)) if m > mtime || (size >= 0 && len != size) => SourceState::Changed,
        Some(_) => SourceState::Current,
    }
}

/// The shelf: every enabled book module, newest first.
pub fn list(store: &ModuleStore) -> Vec<PersonalBook> {
    let mut out: Vec<PersonalBook> = store
        .enabled(ModuleKind::Book)
        .into_iter()
        .map(|info| {
            let (book_type, source_path, mtime, size) = read_file_keys(store, info.id).unwrap_or_default();
            let source_file = Path::new(&source_path).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| info.source_name.clone());
            PersonalBook { source_state: state_of(&source_path, mtime, size), book_type, source_file, info }
        })
        .collect();
    out.sort_by_key(|b| std::cmp::Reverse(b.info.imported_at));
    out
}

/// Current bibliographic data of a book.
pub fn meta(store: &ModuleStore, id: i64) -> Result<BookMeta> {
    let info = book_info(store, id)?;
    let (book_type, ..) = read_file_keys(store, id)?;
    Ok(BookMeta { title: info.title, author: info.author, license: info.license, lang: info.lang, description: info.description, book_type })
}

/// Writes bibliographic data into the index row and the module file.
fn write_meta(store: &ModuleStore, id: i64, m: &BookMeta) -> Result<ModuleInfo> {
    let _w = store.write_lock.lock();
    let row = store.index_row(id)?.ok_or_else(not_found)?;
    {
        let conn = Connection::open(store.dir.join(&row.file))?;
        let put = |k: &str, v: &str| conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![k, v]);
        put("title", &m.title)?;
        put("author", &m.author)?;
        put("license", &m.license)?;
        put("lang", &m.lang)?;
        put("description", &m.description)?;
        put("book_type", &m.book_type)?;
    }
    store.index.lock().execute(
        "UPDATE module SET title = ?2, author = ?3, license = ?4, lang = ?5, description = ?6 WHERE id = ?1",
        params![id, m.title, m.author, m.license, m.lang, m.description],
    )?;
    store.loaded.write().remove(&id);
    store.reload()?;
    store.info(id).ok_or_else(not_found)
}

fn write_source(store: &ModuleStore, code: &str, path: &Path, source: &Path) -> Result<()> {
    use hmac::Mac;
    let conn = Connection::open(path)?;
    let abs = std::fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf());
    let stored = plain_path(&abs.display().to_string());
    let seal = hex::encode(seal_mac(store, code, &stored)?.finalize().into_bytes());
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('source_path', ?1)", [&stored])?;
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('source_seal', ?1)", [&seal])?;
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('source_mtime', ?1)", [mtime_ms(source).unwrap_or(0).to_string()])?;
    let size = std::fs::metadata(source).map(|m| m.len() as i64).unwrap_or(-1);
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('source_size', ?1)", [size.to_string()])?;
    Ok(())
}

/// Changes the bibliographic data; returns the book and its undo op.
pub fn set_meta(store: &ModuleStore, id: i64, m: &BookMeta) -> Result<(ModuleInfo, Option<CustomOp>)> {
    let before = meta(store, id)?;
    let mut after = m.cleaned();
    if after.title.is_empty() {
        after.title = before.title.clone();
    }
    if after == before {
        return Ok((book_info(store, id)?, None));
    }
    let info = write_meta(store, id, &after)?;
    Ok((info, Some(CustomOp::BookMeta { id, before, after })))
}

/// Error of a staged item (`[module:<code>] detail`) as a module error with its code.
fn staged_error(s: &str) -> ModuleError {
    const CODES: [&str; 14] =
        ["unknown-format", "unsupported", "too-large", "corrupt", "empty", "encrypted", "duplicate", "unsafe-archive", "several-modules", "versification", "compression", "limit", "not-found", "io"];
    let code = s.strip_prefix("[module:").and_then(|r| r.split_once(']')).map(|(c, _)| c).unwrap_or("corrupt");
    let detail = s.split_once("] ").map(|(_, d)| d).unwrap_or(s);
    ModuleError::new(CODES.iter().find(|c| **c == code).copied().unwrap_or("corrupt"), detail)
}

/// Compiles a document into a new personal book with the given bibliographic data (empty fields
/// keep what the file declares). Returns the book and the undo op.
pub fn create(store: &ModuleStore, path: &Path, m: &BookMeta, refs: &[RefEdition], progress: ProgressFn) -> Result<(ModuleInfo, CustomOp)> {
    if std::fs::metadata(path).map(|md| md.is_dir()).unwrap_or(false) {
        return Err(ModuleError::new("unsupported", "a folder is no book"));
    }
    let pending = Pending::default();
    let staged = import::stage(store, &pending, path, refs, progress)?;
    let fail = |e: ModuleError| {
        import::discard(&pending, &staged.token);
        e
    };
    let [item] = staged.items.as_slice() else {
        return Err(fail(ModuleError::new("several-modules", "the file holds several modules; use the module manager")));
    };
    if let Some(e) = &item.error {
        return Err(fail(staged_error(e)));
    }
    if item.kind != ModuleKind::Book {
        return Err(fail(ModuleError::new("unsupported", format!("this file is a {} module; use the module manager", item.kind.as_str()))));
    }
    let wanted = m.cleaned();
    let info = import::commit(store, &pending, &staged.token, item.index, Some(&wanted.title).filter(|t| !t.is_empty()).map(String::as_str), None)?;
    let row = store.index_row(info.id)?.ok_or_else(not_found)?;
    write_source(store, &info.code, &store.dir.join(&row.file), path)?;
    let merged = BookMeta {
        title: info.title.clone(),
        author: if wanted.author.is_empty() { info.author.clone() } else { wanted.author },
        license: if wanted.license.is_empty() { info.license.clone() } else { wanted.license },
        lang: if wanted.lang.is_empty() { info.lang.clone() } else { wanted.lang },
        description: if wanted.description.is_empty() { info.description.clone() } else { wanted.description },
        book_type: wanted.book_type,
    };
    let info = write_meta(store, info.id, &merged)?;
    let record = store.record(info.id)?;
    Ok((info, CustomOp::ModuleImport { record }))
}

/// Largest pasted text or HTML (bytes) that becomes a book.
pub const MAX_PASTE_BYTES: usize = 32 * 1024 * 1024;

/// Title of a pasted book: its first line (at most 80 characters, cut at a word), else `fallback`.
fn paste_title(plain_text: &str, fallback: &str) -> String {
    let line = plain_text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let line = line.trim_start_matches('#').trim();
    if line.is_empty() {
        return fallback.trim().to_string();
    }
    if line.chars().count() <= 80 {
        return line.to_string();
    }
    let cut: String = line.chars().take(80).collect();
    let cut = cut.rsplit_once(' ').map(|(a, _)| a).filter(|a| a.len() > 20).unwrap_or(&cut);
    format!("{} …", cut.trim_end_matches([',', ';', ':', '.', ' ']))
}

/// Compiles pasted content (the clipboard) into a new personal book: the HTML flavour when there
/// is one (a copied web page keeps headings, lists and emphasis; scripts, styles and images are
/// dropped by the HTML reader), else the plain text. The book has no source file to update from.
pub fn create_from_paste(store: &ModuleStore, text: &str, html: Option<&str>, fallback_title: &str, refs: &[RefEdition], progress: ProgressFn) -> Result<(ModuleInfo, CustomOp)> {
    let html = html.map(str::trim).filter(|h| !h.is_empty());
    let text = text.trim();
    if html.is_none() && text.is_empty() {
        return Err(ModuleError::new("empty", "the clipboard holds no text"));
    }
    if text.len() > MAX_PASTE_BYTES || html.is_some_and(|h| h.len() > MAX_PASTE_BYTES) {
        return Err(ModuleError::new("too-large", "the clipboard content is too large for a book"));
    }
    let title = if text.is_empty() {
        let (blocks, _) = super::rich::html_to_rich(html.unwrap_or(""), &|_| None);
        paste_title(&plain(&blocks[..blocks.len().min(3)]), fallback_title)
    } else {
        paste_title(text, fallback_title)
    };
    // The file name becomes the book's source name: the title, made safe for every file system.
    let stem: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).collect();
    let stem = stem.trim().chars().take(60).collect::<String>();
    let dir = store.dir.join(".paste").join(now_ms().to_string());
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("{}.{}", if stem.is_empty() { "paste" } else { &stem }, if html.is_some() { "html" } else { "txt" }));
    // Clipboard HTML is usually a fragment (`<meta charset>` + body content): make it a document.
    let content = match html {
        Some(h) if !h.get(..9).is_some_and(|p| p.eq_ignore_ascii_case("<!doctype")) && !h.to_ascii_lowercase().contains("<html") => format!("<!DOCTYPE html>\n<html><body>{h}</body></html>"),
        Some(h) => h.to_string(),
        None => text.to_string(),
    };
    let result = std::fs::write(&file, content).map_err(ModuleError::from).and_then(|()| {
        let wanted = BookMeta { title, ..BookMeta::default() };
        let (info, op) = create(store, &file, &wanted, refs, progress)?;
        let row = store.index_row(info.id)?.ok_or_else(not_found)?;
        let conn = Connection::open(store.dir.join(&row.file))?;
        conn.execute("DELETE FROM meta WHERE key IN ('source_path', 'source_mtime', 'source_size', 'source_seal')", [])?;
        Ok((info, op))
    });
    let _ = std::fs::remove_dir_all(&dir);
    result
}

fn trash_name(code: &str) -> String {
    format!("{}-{}.db", code.to_ascii_lowercase(), now_ms())
}

/// Recompiles a book from its source file (or `path`), keeping id, code, bibliographic data and
/// type. The previous file goes to the trash for undo. Returns the book and the undo op.
pub fn update(store: &ModuleStore, id: i64, path: Option<&Path>, refs: &[RefEdition], progress: ProgressFn) -> Result<(ModuleInfo, CustomOp)> {
    let info = book_info(store, id)?;
    let current = meta(store, id)?;
    // Only a path this computer remembered (sealed); anything else needs a new choice.
    let (_, stored, ..) = read_file_keys(store, id)?;
    let source_path: PathBuf = match path {
        Some(p) => p.to_path_buf(),
        None if !stored.is_empty() => PathBuf::from(&stored),
        None => return Err(ModuleError::new("pick", "no trusted source file remembered; choose the file")),
    };
    if !source_path.is_file() {
        return Err(ModuleError::new("not-found", "the source file cannot be found"));
    }
    if std::fs::metadata(&source_path)?.len() > import::MAX_SOURCE {
        return Err(ModuleError::new("too-large", "the file is larger than 2 GiB"));
    }
    let detected = super::sniff::detect(&source_path)?;
    let detected = match detected {
        super::sniff::Detected::Zip if import::zip_is_epub(&source_path) => super::sniff::Detected::Epub,
        d => d,
    };
    let name = source_path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let source = Source { input: super::readers::Input::File(source_path.clone()), detected, name: name.clone() };
    if source.kind()? != ModuleKind::Book {
        return Err(ModuleError::new("unsupported", "this file is no book"));
    }
    // A file already installed as another book (same content) would take that book's place.
    let sha = import::sha_file(&source_path)?;
    if store.sha_taken(&sha, ModuleKind::Book.as_str(), id)? {
        return Err(ModuleError::new("duplicate", "this file is already installed as another book"));
    }
    let probed = source.probe()?;
    let meta = Meta {
        kind: Some(ModuleKind::Book),
        format: probed.format.clone(),
        title: current.title.clone(),
        short: info.short.clone(),
        lang: if current.lang.is_empty() { probed.lang.clone() } else { current.lang.clone() },
        license: current.license.clone(),
        description: current.description.clone(),
        author: current.author.clone(),
        lxx_hint: false,
    };
    // Unique per run: two updates of one book never share a file.
    let staged = store.dir.join(format!("update-{}-{}.part", info.code.to_ascii_lowercase(), now_ms()));
    let p = progress.clone();
    let token = format!("book-{id}");
    let item_name = name.clone();
    let built = (|| -> Result<super::ModuleStats> {
        let mut w = Writer::create(
            &staged,
            ModuleKind::Book,
            &info.code,
            &meta,
            Box::new(move |done, total| {
                let percent = if total == 0 { 0 } else { done * 100 / total };
                p(import::Progress { token: token.clone(), phase: if percent >= 88 { "indexing" } else { "reading" }.into(), item: 1, items: 1, name: item_name.clone(), percent });
            }),
        )?;
        source.read(&meta, &mut w)?;
        let (_, stats) = w.finish(refs, false)?;
        let conn = Connection::open(&staged)?;
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('book_type', ?1)", [&current.book_type])?;
        drop(conn);
        write_source(store, &info.code, &staged, &source_path)?;
        Ok(stats)
    })();
    let stats = match built {
        Ok(s) => s,
        Err(e) => {
            let _ = std::fs::remove_file(&staged);
            return Err(e);
        }
    };
    let _w = store.write_lock.lock();
    let Some(before) = store.index_row(id)? else {
        let _ = std::fs::remove_file(&staged);
        return Err(not_found());
    };
    // The data may have been edited while the file compiled: the new file takes the current data.
    let now = self::meta(store, id)?;
    if now != current {
        let conn = Connection::open(&staged)?;
        for (k, v) in [("title", &now.title), ("author", &now.author), ("license", &now.license), ("lang", &now.lang), ("description", &now.description), ("book_type", &now.book_type)] {
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![k, v])?;
        }
    }
    let trash = trash_name(&before.code);
    let target = store.dir.join(&before.file);
    let kept = store.book_trash_dir()?.join(&trash);
    let after = ModuleRecord {
        format: probed.format,
        source_name: name,
        source_sha: sha,
        size: std::fs::metadata(&staged).map(|m| m.len() as i64).unwrap_or(0),
        imported_at: now_ms(),
        stats_json: serde_json::to_string(&stats).unwrap_or_else(|_| "{}".into()),
        ..before.clone()
    };
    // Checked again under the lock: another import may have taken the file meanwhile.
    if store.sha_taken(&after.source_sha, &after.kind, id)? {
        let _ = std::fs::remove_file(&staged);
        return Err(ModuleError::new("duplicate", "this file is already installed as another book"));
    }
    store.loaded.write().remove(&id);
    std::fs::rename(&target, &kept)?;
    if let Err(e) = std::fs::rename(&staged, &target) {
        let _ = std::fs::rename(&kept, &target);
        let _ = std::fs::remove_file(&staged);
        return Err(e.into());
    }
    if let Err(e) = store.update_row(&after) {
        let _ = std::fs::rename(&target, &staged);
        let _ = std::fs::rename(&kept, &target);
        let _ = std::fs::remove_file(&staged);
        return Err(e);
    }
    store.reload()?;
    drop(_w);
    let info = store.info(id).ok_or_else(not_found)?;
    Ok((info, CustomOp::BookUpdate { id, file: before.file.clone(), trash, before, after }))
}

/// Deletes a book; its file waits in `modules/.trash/` for undo. Returns the undo op.
pub fn delete(store: &ModuleStore, id: i64) -> Result<CustomOp> {
    book_info(store, id)?;
    let record = store.delete(id)?;
    Ok(CustomOp::ModuleDelete { record })
}

/// Swaps the module file with the kept one and sets the row (update undo/redo). Every check runs
/// before the first rename; a failed step puts the files back.
fn swap(store: &ModuleStore, file: &str, trash: &str, expect: &ModuleRecord, row: &ModuleRecord) -> Result<()> {
    let _w = store.write_lock.lock();
    if store.index_row(row.id)?.as_ref().map(|r| (r.code.as_str(), r.source_sha.as_str())) != Some((expect.code.as_str(), expect.source_sha.as_str())) {
        return Err(conflict("the book changed since"));
    }
    if store.sha_taken(&row.source_sha, &row.kind, row.id)? {
        return Err(conflict("another book holds the same file now"));
    }
    let live = store.dir.join(file);
    let kept = store.dir.join(TRASH_DIR).join(trash);
    if !kept.is_file() || !live.is_file() {
        return Err(conflict("the kept file is gone"));
    }
    let tmp = store.dir.join(TRASH_DIR).join(format!("{trash}.swap"));
    store.loaded.write().remove(&row.id);
    std::fs::rename(&live, &tmp)?;
    if let Err(e) = std::fs::rename(&kept, &live) {
        let _ = std::fs::rename(&tmp, &live);
        return Err(e.into());
    }
    if let Err(e) = std::fs::rename(&tmp, &kept) {
        let _ = std::fs::rename(&live, &kept);
        let _ = std::fs::rename(&tmp, &live);
        return Err(e.into());
    }
    if let Err(e) = store.update_row(row) {
        let _ = std::fs::rename(&kept, &tmp);
        let _ = std::fs::rename(&live, &kept);
        let _ = std::fs::rename(&tmp, &live);
        return Err(e);
    }
    store.reload()?;
    Ok(())
}

/// Replays a book update or a change of the bibliographic data in `direction`. Returns `false`
/// for other ops (imports and deletes of books are module ops, see the module docs).
pub fn apply(store: &ModuleStore, op: &CustomOp, direction: Direction) -> Result<bool> {
    let undo = direction == Direction::Undo;
    match op {
        CustomOp::BookUpdate { file, trash, before, after, .. } => {
            if undo {
                swap(store, file, trash, after, before)?
            } else {
                swap(store, file, trash, before, after)?
            }
        }
        CustomOp::BookMeta { id, before, after } => {
            write_meta(store, *id, if undo { before } else { after })?;
        }
        _ => return Ok(false),
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::Arc;

    use super::*;
    use crate::modules::query;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-books-{}-{name}-{}", std::process::id(), now_ms()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn zip_of(path: &Path, files: &[(&str, &[u8])]) {
        let mut z = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in files {
            z.start_file(*name, opts).unwrap();
            z.write_all(data).unwrap();
        }
        z.finish().unwrap();
    }

    /// A small Word document: two headings, a reference in bold, a footnote.
    fn docx(path: &Path, second: &str) {
        let doc = format!(
            r#"<w:document xmlns:w="w"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Sabbat</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Paulus schreibt in </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Kol 2,16</w:t></w:r><w:r><w:t xml:space="preserve"> über Feste.</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>{second}</w:t></w:r></w:p>
<w:p><w:r><w:t>Vgl. Mk 2,27 und Röm 14,5.</w:t></w:r></w:p></w:body></w:document>"#
        );
        let styles = br#"<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>"#;
        let notes = br#"<w:footnotes xmlns:w="w"><w:footnote w:id="1"><w:p><w:r><w:t>Siehe Gal 4,10.</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
        let core = br#"<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:title>Sabbat Debatte</dc:title><dc:creator>Jan</dc:creator><dc:language>de-DE</dc:language></cp:coreProperties>"#;
        zip_of(path, &[("[Content_Types].xml", b"<Types/>"), ("word/document.xml", doc.as_bytes()), ("word/styles.xml", styles), ("word/footnotes.xml", notes), ("docProps/core.xml", core)]);
    }

    /// Replays an op like `commands::undo_custom::apply` does (module ops through U2's trash).
    fn replay(store: &ModuleStore, op: &CustomOp, direction: Direction) -> Result<()> {
        match op {
            CustomOp::ModuleImport { record } | CustomOp::ModuleDelete { record } => {
                if (direction == Direction::Undo) == matches!(op, CustomOp::ModuleImport { .. }) {
                    store.trash(record)
                } else {
                    store.restore(record).map(|_| ())
                }
            }
            _ => apply(store, op, direction).map(|handled| assert!(handled)),
        }
    }

    fn quiet() -> ProgressFn {
        Arc::new(|_| {})
    }

    fn section_bodies(store: &ModuleStore, id: i64) -> Vec<(String, String)> {
        query::book_toc(store, id)
            .unwrap()
            .into_iter()
            .filter(|t| t.anchor.is_none())
            .map(|t| {
                let s = query::book_section(store, id, Some(t.section_id), None).unwrap().unwrap();
                (s.title, s.body)
            })
            .collect()
    }

    #[test]
    fn docx_becomes_a_linked_book_with_metadata() {
        let dir = tmp("create");
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        let src = dir.join("Sabbat.docx");
        docx(&src, "Markus");
        let wanted = BookMeta { title: "Sabbat, Debatte, alles".into(), license: "© 2026 Jan".into(), book_type: "study".into(), ..BookMeta::default() };
        let (info, op) = create(&store, &src, &wanted, &[], quiet()).unwrap();
        assert_eq!(info.kind, ModuleKind::Book);
        assert_eq!(info.format, "docx");
        assert_eq!((info.title.as_str(), info.author.as_str(), info.lang.as_str(), info.license.as_str()), ("Sabbat, Debatte, alles", "Jan", "de", "© 2026 Jan"));
        assert_eq!(info.stats.refs, 4, "Kol 2,16, Gal 4,10, Mk 2,27, Röm 14,5");
        assert!(matches!(op, CustomOp::ModuleImport { .. }));
        let sections = section_bodies(&store, info.id);
        let titles: Vec<&str> = sections.iter().map(|s| s.0.as_str()).collect();
        assert_eq!(titles, vec!["Sabbat", "Markus", "Anmerkungen"]);
        assert!(sections[0].1.contains(r#"{"t":"Kol 2,16","b":true,"r":[51002016,51002016]}"#), "{}", sections[0].1);
        assert!(sections[1].1.contains(r#""r":[41002027,41002027]"#));
        let shelf = list(&store);
        assert_eq!(shelf.len(), 1);
        assert_eq!(shelf[0].book_type, "study");
        assert_eq!(shelf[0].source_file, "Sabbat.docx");
        assert_eq!(shelf[0].source_state, SourceState::Current);
        let hits = query::search_entries(&store, "Feste", None, &[ModuleKind::Book], 10);
        assert_eq!(hits.len(), 1);
        // The same file again is a duplicate.
        let again = create(&store, &src, &BookMeta::default(), &[], quiet()).unwrap_err();
        assert_eq!(again.code(), "duplicate");
    }

    #[test]
    fn import_delete_update_and_meta_undo_and_redo() {
        let dir = tmp("undo");
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        let src = dir.join("buch.docx");
        docx(&src, "Markus");
        let (info, import_op) = create(&store, &src, &BookMeta::default(), &[], quiet()).unwrap();
        let id = info.id;

        // Import: undo removes, redo brings back the same id and code.
        replay(&store, &import_op, Direction::Undo).unwrap();
        assert!(store.info(id).is_none());
        replay(&store, &import_op, Direction::Redo).unwrap();
        assert_eq!(store.info(id).unwrap().code, info.code);

        // Meta edit.
        let (_, meta_op) = set_meta(&store, id, &BookMeta { title: "Neu".into(), author: "A".into(), book_type: "sermon".into(), ..meta(&store, id).unwrap() }).unwrap();
        let meta_op = meta_op.unwrap();
        assert_eq!(meta(&store, id).unwrap().book_type, "sermon");
        replay(&store, &meta_op, Direction::Undo).unwrap();
        assert_eq!(store.info(id).unwrap().title, "Sabbat Debatte");
        assert_eq!(meta(&store, id).unwrap().book_type, "");
        replay(&store, &meta_op, Direction::Redo).unwrap();
        assert_eq!(store.info(id).unwrap().title, "Neu");
        // Unchanged data records nothing.
        assert!(set_meta(&store, id, &meta(&store, id).unwrap()).unwrap().1.is_none());

        // Update from the changed source keeps id, code, title and type.
        std::thread::sleep(std::time::Duration::from_millis(20));
        docx(&src, "Lukas");
        assert_eq!(list(&store)[0].source_state, SourceState::Changed);
        let (_, upd) = update(&store, id, None, &[], quiet()).unwrap();
        let titles = |s: &ModuleStore| section_bodies(s, id).into_iter().map(|x| x.0).collect::<Vec<_>>();
        assert_eq!(titles(&store)[1], "Lukas");
        assert_eq!(list(&store)[0].source_state, SourceState::Current);
        let after = store.info(id).unwrap();
        assert_eq!((after.code.as_str(), after.title.as_str()), (info.code.as_str(), "Neu"));
        assert_eq!(meta(&store, id).unwrap().book_type, "sermon");
        replay(&store, &upd, Direction::Undo).unwrap();
        assert_eq!(titles(&store)[1], "Markus");
        replay(&store, &upd, Direction::Redo).unwrap();
        assert_eq!(titles(&store)[1], "Lukas");

        // Delete: undo restores the exact row, redo deletes again; serde form round-trips.
        let del = delete(&store, id).unwrap();
        assert!(store.info(id).is_none());
        let json = serde_json::to_string(&del).unwrap();
        assert!(json.starts_with(r#"{"op":"moduleDelete","record":{"id":"#), "{json}");
        let del: CustomOp = serde_json::from_str(&json).unwrap();
        replay(&store, &del, Direction::Undo).unwrap();
        assert_eq!(store.info(id).unwrap().title, "Neu");
        assert_eq!(titles(&store)[1], "Lukas");
        replay(&store, &del, Direction::Redo).unwrap();
        assert!(store.info(id).is_none());
        // A second redo finds nothing to delete: fine, not a panic.
        replay(&store, &del, Direction::Redo).unwrap();
        // Kept files referenced by no entry are purged (here the update's previous file).
        let CustomOp::ModuleDelete { record } = &del else { panic!("delete is a module op") };
        assert!(store.purge_trash(&std::collections::HashSet::from([record.file.clone()])) >= 1);
        replay(&store, &del, Direction::Undo).unwrap();
        assert!(store.info(id).is_some());
    }

    #[test]
    fn only_a_source_this_computer_sealed_is_read() {
        use hmac::Mac;
        let dir = tmp("seal");
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        let src = dir.join("buch.docx");
        docx(&src, "Markus");
        let (info, _) = create(&store, &src, &BookMeta::default(), &[], quiet()).unwrap();
        assert_eq!(list(&store)[0].source_state, SourceState::Current);
        let file = store.dir.join(store.index_row(info.id).unwrap().unwrap().file);
        let put = |k: &str, v: &str| {
            Connection::open(&file).unwrap().execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![k, v]).unwrap();
        };
        let titles = |s: &ModuleStore| section_bodies(s, info.id).into_iter().map(|x| x.0).collect::<Vec<_>>();

        // A module naming another file (the seal of the real one does not fit): never read.
        let other = std::fs::canonicalize(dir.join(".")).unwrap().join("geheim.docx");
        docx(&other, "Geheim");
        let sealed = Connection::open(&file).unwrap().query_row("SELECT value FROM meta WHERE key = 'source_path'", [], |r| r.get::<_, String>(0)).unwrap();
        put("source_path", &other.display().to_string());
        assert_eq!(list(&store)[0].source_state, SourceState::Unknown);
        let e = update(&store, info.id, None, &[], quiet()).unwrap_err();
        assert_eq!(e.code(), "pick");
        assert_eq!(titles(&store)[1], "Markus");

        // A sealed path that is no document (key known, e.g. a tampered file of this computer).
        let key_file = dir.join(".").join(SEAL_KEY_FILE);
        let secret = std::fs::canonicalize(&dir).unwrap().join("id_ed25519");
        std::fs::write(&secret, "x").unwrap();
        let seal = hex::encode(seal_mac(&store, &info.code, &secret.display().to_string()).unwrap().finalize().into_bytes());
        put("source_path", &secret.display().to_string());
        put("source_seal", &seal);
        assert_eq!(update(&store, info.id, None, &[], quiet()).unwrap_err().code(), "pick");

        // The real path with its own seal works again; another computer (other key) does not.
        put("source_path", &sealed);
        put("source_seal", &hex::encode(seal_mac(&store, &info.code, &sealed).unwrap().finalize().into_bytes()));
        assert_eq!(list(&store)[0].source_state, SourceState::Current);
        std::fs::remove_file(&key_file).unwrap();
        assert_eq!(list(&store)[0].source_state, SourceState::Unknown);
        assert_eq!(update(&store, info.id, None, &[], quiet()).unwrap_err().code(), "pick");
        // An explicitly chosen file is still accepted (the command approves it first).
        update(&store, info.id, Some(&src), &[], quiet()).unwrap();
        assert_eq!(list(&store)[0].source_state, SourceState::Current);
    }

    /// Each book still installed with a readable module file.
    fn intact(store: &ModuleStore, ids: &[i64]) {
        for id in ids {
            let row = store.index_row(*id).unwrap().unwrap_or_else(|| panic!("row {id} gone"));
            assert!(store.dir.join(&row.file).is_file(), "file of {id} gone");
            assert!(!section_bodies(store, *id).is_empty());
        }
    }

    #[test]
    fn no_step_replaces_another_books_row() {
        let dir = tmp("unique");
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        let (fa, fb) = (dir.join("a.docx"), dir.join("b.docx"));
        docx(&fa, "Markus");
        docx(&fb, "Lukas");
        let (a, _) = create(&store, &fa, &BookMeta::default(), &[], quiet()).unwrap();
        let (b, _) = create(&store, &fb, &BookMeta::default(), &[], quiet()).unwrap();

        // (a) "Other file …" with book A's source on book B: refused, both stay.
        assert_eq!(update(&store, b.id, Some(&fa), &[], quiet()).unwrap_err().code(), "duplicate");
        intact(&store, &[a.id, b.id]);

        // (b) Delete A, add the same file again as C, undo the delete: conflict, C stays.
        let del = delete(&store, a.id).unwrap();
        let (c, _) = create(&store, &fa, &BookMeta::default(), &[], quiet()).unwrap();
        assert!(replay(&store, &del, Direction::Undo).is_err());
        intact(&store, &[b.id, c.id]);
        assert!(store.info(a.id).is_none());

        // (c) Update B v1 → v2, import v1 as D, undo the update: conflict, D stays.
        let v1 = dir.join("b-v1.docx");
        std::fs::copy(&fb, &v1).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        docx(&fb, "Johannes");
        let (_, upd) = update(&store, b.id, None, &[], quiet()).unwrap();
        let (d, _) = create(&store, &v1, &BookMeta::default(), &[], quiet()).unwrap();
        assert_eq!(replay(&store, &upd, Direction::Undo).unwrap_err().code(), "conflict");
        intact(&store, &[b.id, c.id, d.id]);
        assert_eq!(section_bodies(&store, b.id)[1].0, "Johannes", "B keeps v2 after the refused undo");
        // Once D is gone the undo goes through.
        delete(&store, d.id).unwrap();
        replay(&store, &upd, Direction::Undo).unwrap();
        assert_eq!(section_bodies(&store, b.id)[1].0, "Lukas");
        intact(&store, &[b.id, c.id]);
    }

    #[test]
    fn long_documents_keep_all_their_text() {
        let dir = tmp("long");
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        // One chapter of ~640,000 characters in 2,000 paragraphs, then one paragraph of 500,000
        // characters without a break, then a short closing chapter.
        let para = "Paulus schreibt über den Sabbat und die Feste, und jeder Satz zählt hier gleich viel. ".repeat(4);
        let mut body = String::from(r#"<w:document xmlns:w="w"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Kapitel</w:t></w:r></w:p>"#);
        for i in 0..2000 {
            body.push_str(&format!("<w:p><w:r><w:t>{i} {para}</w:t></w:r></w:p>"));
        }
        body.push_str(&format!("<w:p><w:r><w:t>{}ANFANGSENDE</w:t></w:r></w:p>", "wort ".repeat(100_000)));
        body.push_str(r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Schluss</w:t></w:r></w:p><w:p><w:r><w:t>LETZTER SATZ</w:t></w:r></w:p></w:body></w:document>"#);
        let styles = br#"<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>"#;
        let src = dir.join("monographie.docx");
        zip_of(&src, &[("[Content_Types].xml", b"<Types/>"), ("word/document.xml", body.as_bytes()), ("word/styles.xml", styles)]);
        let (info, _) = create(&store, &src, &BookMeta { title: "Monographie".into(), ..BookMeta::default() }, &[], quiet()).unwrap();
        assert_eq!(info.stats.truncated, 0, "nothing cut");
        let sections = section_bodies(&store, info.id);
        let titles: Vec<&str> = sections.iter().map(|s| s.0.as_str()).collect();
        assert_eq!(titles.first(), Some(&"Kapitel"));
        assert!(titles.contains(&"Kapitel (2)") && titles.contains(&"Kapitel (3)"), "{titles:?}");
        assert_eq!(titles.last(), Some(&"Schluss"));
        let all: String = sections.iter().map(|s| s.1.as_str()).collect();
        assert!(all.contains("1999 Paulus") && all.contains("ANFANGSENDE") && all.contains("LETZTER SATZ"));
        let words = all.matches("wort ").count() + all.matches("wort\"").count();
        assert!(words >= 99_990, "the long paragraph is complete: {words}");
        for (title, s) in &sections {
            let blocks: Vec<crate::modules::rich::Block> = serde_json::from_str(s).unwrap();
            assert!(plain(&blocks).chars().count() <= crate::modules::rich::MAX_BODY_CHARS + blocks.len(), "{title} too long");
        }
    }

    #[test]
    fn html_is_recognised_after_a_prolog_as_a_fragment_and_by_extension() {
        use crate::modules::sniff::{detect, Detected};
        let dir = tmp("sniff");
        let cases = [
            ("a.xhtml", "<?xml version=\"1.0\"?>\n<!-- saved -->\n<!DOCTYPE html>\n<html><body><p>x</p></body></html>"),
            ("b.txt", "<div><h1>Titel</h1><p>Text</p></div>"),
            ("c.htm", "<custom-root><p>Text</p></custom-root>"),
        ];
        for (name, content) in cases {
            let p = dir.join(name);
            std::fs::write(&p, content).unwrap();
            assert!(matches!(detect(&p).unwrap(), Detected::Html), "{name}");
        }
        let xml = dir.join("d.xml");
        std::fs::write(&xml, "<catalog><item/></catalog>").unwrap();
        assert_eq!(detect(&xml).unwrap_err().code(), "unknown-format");
    }

    #[test]
    fn windows_verbatim_paths_are_stored_plain() {
        assert_eq!(plain_path(r"\\?\C:\Users\Jan\Predigt.docx"), r"C:\Users\Jan\Predigt.docx");
        assert_eq!(plain_path(r"\\?\UNC\server\share\a.docx"), r"\\server\share\a.docx");
        assert!(!local_path(&plain_path(r"\\?\UNC\server\share\a.docx")), "a share stays a network path");
        assert_eq!(plain_path("/Users/jan/a.docx"), "/Users/jan/a.docx");
        assert_eq!(plain_path(r"C:\a.docx"), r"C:\a.docx");
    }

    #[test]
    fn html_books_and_folders() {
        let dir = tmp("html");
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        assert_eq!(create(&store, &dir, &BookMeta::default(), &[], quiet()).unwrap_err().code(), "unsupported");
        let html = dir.join("seite.html");
        std::fs::write(&html, "<!DOCTYPE html><html lang=en><head><title>Page</title></head><body><h1>One</h1><p>See John 3:16.</p><h2>Two</h2><p>Text.</p></body></html>").unwrap();
        let (info, _) = create(&store, &html, &BookMeta::default(), &[], quiet()).unwrap();
        assert_eq!((info.format.as_str(), info.title.as_str(), info.stats.refs), ("html", "Page", 1));
        assert_eq!(query::book_toc(&store, info.id).unwrap().len(), 2);
    }

    #[test]
    fn pasted_web_page_and_plain_text_become_books() {
        let dir = tmp("paste");
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        let html = "<meta charset=utf-8><script>alert(1)</script><style>p{}</style><h1>Gnade allein</h1><p>Lies <b>Röm 3,23; 6,23</b> und <i>Eph 2,8</i>.</p><img src=x.png><ul><li>Joh 3,16</li></ul><h2>Zweitens</h2><p>Text.</p>";
        let text = "Gnade allein\n\nLies Röm 3,23; 6,23 und Eph 2,8.";
        let (info, op) = create_from_paste(&store, text, Some(html), "Clipboard", &[], quiet()).unwrap();
        assert!(matches!(op, CustomOp::ModuleImport { .. }));
        assert_eq!((info.format.as_str(), info.title.as_str(), info.stats.refs), ("html", "Gnade allein", 4));
        let sections = section_bodies(&store, info.id);
        assert_eq!(sections.iter().map(|s| s.0.as_str()).collect::<Vec<_>>(), vec!["Gnade allein", "Zweitens"]);
        assert!(!sections[0].1.contains("alert") && !sections[0].1.contains("x.png"), "{}", sections[0].1);
        assert!(sections[0].1.contains(r#""b":true,"r":[45006023,45006023]"#), "{}", sections[0].1);
        assert!(sections[0].1.contains(r#""k":"li""#));
        let shelf = list(&store);
        assert_eq!((shelf[0].source_state, shelf[0].source_file.as_str()), (SourceState::Unknown, "Gnade allein.html"));
        assert!(!dir.join("modules").join(".paste").read_dir().map(|mut d| d.next().is_some()).unwrap_or(false), "no leftovers");
        // Plain text only; the same content again is a duplicate; nothing at all is an error.
        let (plain_book, _) = create_from_paste(&store, "Notizen zu John 3:16\nmehr", None, "Clipboard", &[], quiet()).unwrap();
        assert_eq!((plain_book.format.as_str(), plain_book.title.as_str()), ("text", "Notizen zu John 3:16"));
        assert_eq!(create_from_paste(&store, "Notizen zu John 3:16\nmehr", None, "C", &[], quiet()).unwrap_err().code(), "duplicate");
        assert_eq!(create_from_paste(&store, "  ", Some(" "), "C", &[], quiet()).unwrap_err().code(), "empty");
        assert_eq!(paste_title("", "Aus der Zwischenablage"), "Aus der Zwischenablage");
        assert_eq!(paste_title(&"Wort ".repeat(40), "x").chars().count() <= 82, true);
    }
}
