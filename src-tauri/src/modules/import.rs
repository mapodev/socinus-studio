//! Import in two steps, so the user sees what a file contains before it is installed:
//!
//! 1. [`stage`] detects the format by content, unpacks archives safely, converts every module it
//!    finds into `modules/staged-<token>-<n>.part` and returns a preview with real counts.
//! 2. [`commit`] moves one staged file into place and registers it; [`discard`] removes the rest.
//!
//! Limits: source files up to 2 GiB, archives up to 5 000 members and 4 GiB unpacked (no member
//! may expand more than 1:400), at most 20 modules per source. Archive paths are taken only via
//! `enclosed_name` (no absolute paths, no `..`), symlinks are not created.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::Mutex;
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::canon::RefEdition;
use super::readers::{Input, Source};
use super::sniff::{detect, Detected};
use super::writer::Writer;
use super::{now_ms, ModuleError, ModuleInfo, ModuleKind, ModuleStats, ModuleStore, Result, CODE_PREFIX, MAX_MODULES};

pub const MAX_SOURCE: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ARCHIVE_MEMBERS: usize = 5_000;
const MAX_UNPACKED: u64 = 4 * 1024 * 1024 * 1024;
const MAX_RATIO: u64 = 400;
const MAX_ITEMS: usize = 20;

/// Progress of a running import (sent to the UI as event `modules://progress`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub token: String,
    /// `unpacking`, `reading`, `indexing`, `done`
    pub phase: String,
    /// 1-based item and item count.
    pub item: usize,
    pub items: usize,
    pub name: String,
    pub percent: u64,
}

pub type ProgressFn = Arc<dyn Fn(Progress) + Send + Sync>;

/// Preview of one module found in a source.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Staged {
    pub index: usize,
    pub code: String,
    pub kind: ModuleKind,
    pub format: String,
    pub title: String,
    pub short: String,
    pub lang: String,
    pub license: String,
    pub description: String,
    pub author: String,
    pub source_name: String,
    pub size: i64,
    pub stats: ModuleStats,
    /// Set when the same source is already installed (`module` = the installed one).
    pub duplicate_of: Option<i64>,
    /// Error code if this item could not be converted (`[module:<code>] detail`).
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageResult {
    pub token: String,
    pub items: Vec<Staged>,
}

struct StagedFile {
    preview: Staged,
    path: Option<PathBuf>,
    sha: String,
}

/// Staged imports waiting for commit or discard (token → files).
#[derive(Default)]
pub struct Pending {
    map: Mutex<HashMap<String, Vec<StagedFile>>>,
}

pub(crate) fn sha_file(path: &Path) -> Result<String> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

fn sha_str(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

/// A fresh random token (staged imports, catalogue downloads).
pub(crate) fn new_token() -> String {
    use rand::RngCore;
    let mut b = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut b);
    hex::encode(b)
}

/// Whether member `i` is password-protected: read from its header without decrypting, because
/// opening it for reading fails on encryption with an error that looks like damage (R2b-N7).
pub(crate) fn member_encrypted<R: Read + std::io::Seek>(a: &mut zip::ZipArchive<R>, i: usize) -> bool {
    a.by_index_raw(i).is_ok_and(|f| f.encrypted())
}

/// Unpacks a ZIP archive into `dest` with the limits above. Returns the extracted files.
pub fn unpack(zip_path: &Path, dest: &Path) -> Result<Vec<PathBuf>> {
    unpack_limited(zip_path, dest, MAX_UNPACKED)
}

/// [`unpack`] with a lower total for the unpacked contents (catalogue downloads).
pub(crate) fn unpack_limited(zip_path: &Path, dest: &Path, max_unpacked: u64) -> Result<Vec<PathBuf>> {
    let max_unpacked = max_unpacked.min(MAX_UNPACKED);
    let file = File::open(zip_path)?;
    let archive_len = file.metadata()?.len();
    let mut a = zip::ZipArchive::new(file).map_err(|_| ModuleError::new("corrupt", "the archive cannot be read"))?;
    if a.len() > MAX_ARCHIVE_MEMBERS {
        return Err(ModuleError::new("unsafe-archive", "archive with too many files"));
    }
    std::fs::create_dir_all(dest)?;
    // Declared sizes are foreign values (a ZIP64 field holds any u64): the sum is checked, never
    // wrapped, and the bytes actually written are counted against the same limit.
    let mut total = 0u64;
    let mut written = 0u64;
    let mut out = Vec::new();
    for i in 0..a.len() {
        if member_encrypted(&mut a, i) {
            return Err(ModuleError::new("encrypted", "the archive is password-protected"));
        }
        let mut f = a.by_index(i).map_err(|_| ModuleError::new("corrupt", "archive member damaged"))?;
        if f.is_dir() {
            continue;
        }
        if f.is_symlink() {
            return Err(ModuleError::new("unsafe-archive", "archive contains links"));
        }
        if f.encrypted() {
            return Err(ModuleError::new("encrypted", "the archive is password-protected"));
        }
        let Some(rel) = f.enclosed_name() else {
            return Err(ModuleError::new("unsafe-archive", "archive path outside the archive"));
        };
        // macOS resource forks and hidden files are no modules.
        if rel.components().any(|c| c.as_os_str().to_string_lossy().starts_with("__MACOSX") || c.as_os_str().to_string_lossy().starts_with("._")) {
            continue;
        }
        let declared = f.size();
        // A member cannot hold more compressed bytes than the archive has; a larger value would
        // also make the ratio check below pass for any declared size.
        if f.compressed_size() > archive_len {
            return Err(ModuleError::new("unsafe-archive", "archive member larger than the archive"));
        }
        total = total.checked_add(declared).filter(|t| *t <= max_unpacked).ok_or_else(|| ModuleError::new("too-large", "archive contents too large"))?;
        let compressed = f.compressed_size().max(1);
        if declared / compressed > MAX_RATIO && declared > 1024 * 1024 {
            return Err(ModuleError::new("unsafe-archive", "archive member expands implausibly (zip bomb?)"));
        }
        let target = dest.join(&rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut w = File::create(&target)?;
        // Never trust the declared size: copy at most declared + 1 bytes (declared ≤ the limit
        // here), and never more than the limit leaves in all.
        let room = max_unpacked - written;
        let copied = std::io::copy(&mut f.by_ref().take(declared.min(room) + 1), &mut w)?;
        written += copied;
        if copied > declared || written > max_unpacked {
            return Err(ModuleError::new("unsafe-archive", "archive member larger than declared"));
        }
        w.flush()?;
        out.push(target);
    }
    Ok(out)
}

fn is_gzip(path: &Path) -> Result<bool> {
    let mut magic = [0u8; 2];
    let n = File::open(path)?.read(&mut magic)?;
    Ok(n == 2 && magic == [0x1F, 0x8B])
}

/// Unpacks a single-file gzip into `dest/<name>` with the limits of [`unpack`].
pub fn gunzip(gz: &Path, dest: &Path, name: &str) -> Result<PathBuf> {
    let compressed = std::fs::metadata(gz)?.len().max(1);
    let limit = MAX_UNPACKED.min((compressed * MAX_RATIO).max(1024 * 1024));
    std::fs::create_dir_all(dest)?;
    // Only a plain file name: the archive name never becomes a path.
    let file = Path::new(name).file_name().map(PathBuf::from).unwrap_or_else(|| PathBuf::from("module"));
    let target = dest.join(file);
    let mut w = File::create(&target)?;
    let d = flate2::read::MultiGzDecoder::new(File::open(gz)?);
    let copied = std::io::copy(&mut Read::take(d, limit + 1), &mut w).map_err(|_| ModuleError::new("corrupt", "the archive cannot be read"))?;
    if copied > limit {
        return Err(ModuleError::new("unsafe-archive", "archive member expands implausibly (zip bomb?)"));
    }
    w.flush()?;
    Ok(target)
}

/// `pl.dictionary.zip` → `pl.dictionary`.
fn archive_inner_name(archive: &str) -> String {
    let lower = archive.to_ascii_lowercase();
    [".zip", ".gz"].iter().find(|e| lower.ends_with(*e)).map(|e| archive[..archive.len() - e.len()].to_string()).unwrap_or_else(|| archive.to_string())
}

/// Module sources in an unpacked archive. A member named only by its extension (`.SQLite3`, as
/// mybible.zone ships them) takes the archive's name; a single-file module keeps the hash of its
/// own content, so the same module as a file and zipped counts as one (duplicate check).
fn archive_sources(work: &Path, files: &[PathBuf], archive: &str, archive_sha: &str) -> Result<Vec<(Source, String, String)>> {
    sources_in(work, files)?
        .into_iter()
        .map(|(mut s, key)| {
            // A USFM set is named after its folder, here the random work folder: use the archive.
            let usfm_set = matches!(s.input, Input::UsfmSet(_));
            if usfm_set || super::readers::file_stem(&s.name).is_empty() {
                s.name = archive_inner_name(archive);
            }
            let sha = match &s.input {
                Input::File(p) => sha_file(p)?,
                // The same archive is the same module (duplicate check), whatever the work folder.
                _ if usfm_set => sha_str(&format!("{archive_sha}:usfm")),
                _ => sha_str(&format!("{archive_sha}:{key}")),
            };
            Ok((s, key, sha))
        })
        .collect()
}

/// Is this ZIP an EPUB (mimetype entry or package container)?
pub(crate) fn zip_is_epub(path: &Path) -> bool {
    let Ok(f) = File::open(path) else { return false };
    let Ok(mut a) = zip::ZipArchive::new(f) else { return false };
    if let Ok(mut m) = a.by_name("mimetype") {
        let mut s = String::new();
        if m.by_ref().take(64).read_to_string(&mut s).is_ok() && s.trim() == "application/epub+zip" {
            return true;
        }
    }
    let container = a.by_name("META-INF/container.xml").is_ok();
    container
}

/// Finds module sources in a list of files (unpacked archive or folder).
fn sources_in(root: &Path, files: &[PathBuf]) -> Result<Vec<(Source, String)>> {
    let mut out = Vec::new();
    // SWORD: mods.d/*.conf next to modules/…
    let confs: Vec<&PathBuf> = files
        .iter()
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("conf")) && p.parent().and_then(|d| d.file_name()).is_some_and(|d| d == "mods.d"))
        .collect();
    if !confs.is_empty() {
        for conf in confs {
            let sword_root = conf.parent().and_then(Path::parent).unwrap_or(root).to_path_buf();
            // An unreadable conf still becomes an item: its error shows in the preview.
            let kind = if super::readers::sword::is_commentary(conf).unwrap_or(false) { ModuleKind::Commentary } else { ModuleKind::Bible };
            let name = conf.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            out.push((Source { input: Input::Sword { root: sword_root, conf: conf.clone() }, detected: Detected::Sword(kind), name: name.clone() }, format!("sword:{name}")));
        }
        return Ok(out);
    }
    let mut usfm = Vec::new();
    let mut sorted: Vec<&PathBuf> = files.iter().collect();
    sorted.sort();
    for p in sorted {
        let name = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        // Hidden files are no modules – except in mybible.zone archives, whose single member is
        // named only by its extension (`.SQLite3`).
        if name.starts_with('.') && !name.to_ascii_lowercase().ends_with(".sqlite3") {
            continue;
        }
        let d = match detect(p) {
            Ok(d) => d,
            Err(_) => continue,
        };
        match d {
            Detected::Usfm => usfm.push(p.clone()),
            Detected::Zip => {
                if zip_is_epub(p) {
                    out.push((Source { input: Input::File(p.clone()), detected: Detected::Epub, name: name.clone() }, name));
                }
            }
            Detected::Text | Detected::Markdown => {
                // Inside archives, loose text files (readme, licence) are no books.
                let lower = name.to_ascii_lowercase();
                if !(lower.contains("readme") || lower.contains("license") || lower.contains("licence") || lower.contains("copying")) {
                    out.push((Source { input: Input::File(p.clone()), detected: d, name: name.clone() }, name));
                }
            }
            Detected::Unsupported(_) => {}
            other => out.push((Source { input: Input::File(p.clone()), detected: other, name: name.clone() }, name)),
        }
    }
    if !usfm.is_empty() {
        let name = root.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "USFM".into());
        out.insert(0, (Source { input: Input::UsfmSet(usfm), detected: Detected::Usfm, name: name.clone() }, format!("usfm:{name}")));
    }
    Ok(out)
}

/// Lists the regular files of a folder (6 levels deep, no links) with the limits of an archive:
/// no file larger than a single import, all together no more than an archive may unpack to.
fn list_dir(dir: &Path, depth: usize, out: &mut Vec<PathBuf>, total: &mut u64) -> Result<()> {
    if depth > 6 || out.len() > MAX_ARCHIVE_MEMBERS {
        return Ok(());
    }
    for e in std::fs::read_dir(dir)?.flatten() {
        let ft = e.file_type()?;
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            list_dir(&e.path(), depth + 1, out, total)?;
        } else if ft.is_file() {
            let len = e.metadata()?.len();
            *total = total.saturating_add(len);
            if len > MAX_SOURCE {
                return Err(ModuleError::new("too-large", "a file in the folder is larger than 2 GiB"));
            }
            if *total > MAX_UNPACKED {
                return Err(ModuleError::new("too-large", "the folder's files are too large together"));
            }
            out.push(e.path());
        }
    }
    Ok(())
}

/// Detects and converts everything in `path` (file, archive or folder).
pub fn stage(store: &ModuleStore, pending: &Pending, path: &Path, refs: &[RefEdition], progress: ProgressFn) -> Result<StageResult> {
    stage_limited(store, pending, path, refs, progress, MAX_UNPACKED)
}

/// [`stage`] with a lower total for unpacked archive contents (catalogue downloads, whose size is
/// known: `catalog::unpack_limit`).
pub fn stage_limited(store: &ModuleStore, pending: &Pending, path: &Path, refs: &[RefEdition], progress: ProgressFn, max_unpacked: u64) -> Result<StageResult> {
    let meta = std::fs::metadata(path).map_err(|_| ModuleError::new("not-found", "the file cannot be opened"))?;
    let tok = new_token();
    let display = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let report = |phase: &str, item: usize, items: usize, name: &str, percent: u64| {
        progress(Progress { token: tok.clone(), phase: phase.into(), item, items, name: name.into(), percent });
    };
    let work = store.dir.join(format!("work-{tok}.part"));
    let result = (|| -> Result<Vec<StagedFile>> {
        // Single-file gzip (MySword ships `*.dct.mybible.gz`): unpacked first, then read like a ZIP
        // member (`detect` rejects compressed files).
        let gzip = !meta.is_dir() && meta.len() <= MAX_SOURCE && is_gzip(path)?;
        let sources: Vec<(Source, String, String)> = if gzip {
            report("unpacking", 1, 1, &display, 0);
            let file = gunzip(path, &work, &archive_inner_name(&display))?;
            archive_sources(&work, &[file], &display, &sha_file(path)?)?
        } else if meta.is_dir() {
            let mut files = Vec::new();
            list_dir(path, 0, &mut files, &mut 0)?;
            let base = sha_str(&path.display().to_string());
            sources_in(path, &files)?.into_iter().map(|(s, key)| (s, key.clone(), sha_str(&format!("{base}:{key}")))).collect()
        } else {
            if meta.len() > MAX_SOURCE {
                return Err(ModuleError::new("too-large", "the file is larger than 2 GiB"));
            }
            if meta.len() == 0 {
                return Err(ModuleError::new("empty", "the file is empty"));
            }
            report("reading", 1, 1, &display, 0);
            let file_sha = sha_file(path)?;
            match detect(path)? {
                Detected::Zip if zip_is_epub(path) => {
                    vec![(Source { input: Input::File(path.to_path_buf()), detected: Detected::Epub, name: display.clone() }, display.clone(), file_sha)]
                }
                Detected::Zip => {
                    report("unpacking", 1, 1, &display, 0);
                    let files = unpack_limited(path, &work, max_unpacked)?;
                    archive_sources(&work, &files, &display, &file_sha)?
                }
                Detected::Unsupported(what) => return Err(ModuleError::new("unsupported", what)),
                d => vec![(Source { input: Input::File(path.to_path_buf()), detected: d, name: display.clone() }, display.clone(), file_sha)],
            }
        };
        if sources.is_empty() {
            return Err(ModuleError::new("unknown-format", "no module found"));
        }
        if sources.len() > MAX_ITEMS {
            return Err(ModuleError::new("several-modules", format!("{} modules in one source (at most {MAX_ITEMS})", sources.len())));
        }
        if store.count() + sources.len() > MAX_MODULES {
            return Err(ModuleError::new("limit", format!("at most {MAX_MODULES} modules")));
        }
        let items = sources.len();
        let mut staged = Vec::new();
        let mut used_codes: Vec<String> = Vec::new();
        for (i, (source, _key, sha)) in sources.into_iter().enumerate() {
            report("reading", i + 1, items, &source.name, 0);
            staged.push(stage_one(store, &tok, i, &source, &sha, refs, &mut used_codes, &progress, items));
        }
        Ok(staged)
    })();
    let _ = std::fs::remove_dir_all(&work);
    let staged = result?;
    report("done", staged.len(), staged.len(), &display, 100);
    let previews: Vec<Staged> = staged.iter().map(|s| s.preview.clone()).collect();
    pending.map.lock().insert(tok.clone(), staged);
    Ok(StageResult { token: tok, items: previews })
}

#[allow(clippy::too_many_arguments)]
fn stage_one(
    store: &ModuleStore,
    tok: &str,
    index: usize,
    source: &Source,
    sha: &str,
    refs: &[RefEdition],
    used_codes: &mut Vec<String>,
    progress: &ProgressFn,
    items: usize,
) -> StagedFile {
    let mut code = format!("{CODE_PREFIX}{}", sha[..10].to_ascii_uppercase());
    let mut salt = 0;
    while store.by_code(&code).is_some_and(|m| store.by_sha(sha, m.kind).is_none()) || used_codes.contains(&code) {
        salt += 1;
        code = format!("{CODE_PREFIX}{}", sha_str(&format!("{sha}:{salt}"))[..10].to_ascii_uppercase());
    }
    used_codes.push(code.clone());
    let mut preview = Staged {
        index,
        code: code.clone(),
        kind: ModuleKind::Book,
        format: source.format().to_string(),
        title: super::readers::file_stem(&source.name),
        short: String::new(),
        lang: String::new(),
        license: String::new(),
        description: String::new(),
        author: String::new(),
        source_name: source.name.clone(),
        size: 0,
        stats: ModuleStats::default(),
        duplicate_of: None,
        error: None,
    };
    let fail = |mut p: Staged, e: ModuleError| {
        p.error = Some(e.to_string());
        StagedFile { preview: p, path: None, sha: sha.to_string() }
    };
    let meta = match source.probe() {
        Ok(m) => m,
        Err(e) => return fail(preview, e),
    };
    let kind = meta.kind.unwrap_or(ModuleKind::Book);
    let format = meta.format.clone();
    preview.kind = kind;
    preview.format = format.clone();
    preview.title = meta.title.clone();
    preview.short = meta.short.clone();
    preview.lang = meta.lang.clone();
    preview.license = meta.license.clone();
    preview.description = meta.description.clone();
    preview.author = meta.author.clone();
    if let Some(existing) = store.by_sha(sha, kind) {
        preview.duplicate_of = Some(existing.id);
        preview.code = existing.code.clone();
        return fail(preview, ModuleError::new("duplicate", format!("already installed as “{}”", existing.title)));
    }
    let path = store.dir.join(format!("staged-{tok}-{index}.part"));
    // The probe fell back to the file name: a flat document's first line may name it better.
    let stem_title = meta.title == super::clean_label(&super::readers::file_stem(&source.name), 200);
    let run = || -> Result<(ModuleStats, Option<String>, String)> {
        let p = progress.clone();
        let (tk, name) = (tok.to_string(), source.name.clone());
        let mut meta = meta.clone();
        meta.format = format.clone();
        let mut w = Writer::create(
            &path,
            kind,
            &code,
            &meta,
            Box::new(move |done, total| {
                let percent = if total == 0 { 0 } else { done * 100 / total };
                p(Progress { token: tk.clone(), phase: if percent >= 88 { "indexing" } else { "reading" }.into(), item: index + 1, items, name: name.clone(), percent });
            }),
        )?;
        source.read(&meta, &mut w)?;
        let (mut title, mut lang) = (None, String::new());
        if kind == ModuleKind::Book {
            if let Some(t) = w.title_hint.take().filter(|_| stem_title).map(|t| super::clean_label(&t, 200)).filter(|t| !t.is_empty()) {
                w.set_meta("title", &t)?;
                title = Some(t);
            }
            if meta.lang.trim().is_empty() {
                lang = w.guess_lang();
                if !lang.is_empty() {
                    w.set_meta("lang", &lang)?;
                }
            }
        }
        let (_, stats) = w.finish(refs, meta.lxx_hint)?;
        Ok((stats, title, lang))
    };
    match run() {
        Ok((stats, title, lang)) => {
            preview.size = std::fs::metadata(&path).map(|m| m.len() as i64).unwrap_or(0);
            preview.stats = stats;
            if let Some(t) = title {
                preview.title = t;
            }
            if !lang.is_empty() {
                preview.lang = lang;
            }
            StagedFile { preview, path: Some(path), sha: sha.to_string() }
        }
        Err(e) => {
            let _ = std::fs::remove_file(&path);
            fail(preview, e)
        }
    }
}

/// Installs a staged module; `title`/`short` override the detected labels.
pub fn commit(store: &ModuleStore, pending: &Pending, tok: &str, index: usize, title: Option<&str>, short: Option<&str>) -> Result<ModuleInfo> {
    let item = {
        let mut map = pending.map.lock();
        let list = map.get_mut(tok).ok_or_else(|| ModuleError::new("not-found", "import expired; please choose the file again"))?;
        let pos = list.iter().position(|s| s.preview.index == index).ok_or_else(|| ModuleError::new("not-found", "import item not found"))?;
        let item = list.remove(pos);
        if list.is_empty() {
            map.remove(tok);
        }
        item
    };
    let Some(path) = item.path else {
        return Err(ModuleError::new("corrupt", item.preview.error.unwrap_or_else(|| "nothing to install".into())));
    };
    if store.count() >= MAX_MODULES {
        let _ = std::fs::remove_file(&path);
        return Err(ModuleError::new("limit", format!("at most {MAX_MODULES} modules")));
    }
    let _w = store.write_lock.lock();
    let p = item.preview;
    let file = format!("{}.db", p.code.to_ascii_lowercase());
    let target = store.dir.join(&file);
    if target.exists() {
        let _ = std::fs::remove_file(&path);
        return Err(ModuleError::new("duplicate", "a module with this code is already installed"));
    }
    std::fs::rename(&path, &target)?;
    // A module never brings a source file to read: only a personal book compiled here remembers one
    // (`personal::create` writes it after this commit, with a seal of this computer).
    if let Err(e) = rusqlite::Connection::open(&target).and_then(|c| c.execute("DELETE FROM meta WHERE key IN ('source_path', 'source_mtime', 'source_size', 'source_seal')", [])) {
        let _ = std::fs::remove_file(&target);
        return Err(e.into());
    }
    let mut info = ModuleInfo {
        id: 0,
        code: p.code.clone(),
        kind: p.kind,
        format: p.format,
        title: p.title,
        short: p.short,
        lang: p.lang,
        license: p.license,
        description: p.description,
        author: p.author,
        enabled: true,
        source_name: p.source_name,
        size: p.size,
        imported_at: now_ms(),
        stats: p.stats,
    };
    drop(_w);
    let id = match store.register(&info, &file, &item.sha) {
        Ok(id) => id,
        Err(e) => {
            let _ = std::fs::remove_file(&target);
            return Err(e);
        }
    };
    info.id = id;
    // A label that is empty once cleaned (only spaces, zero-width or format characters) counts as
    // not given, like an empty one: `rename` would refuse it after the module is already installed.
    let t = title.map(|t| super::clean_label(t, 200)).filter(|t| !t.is_empty());
    let s = short.map(|s| super::clean_label(s, 16)).filter(|s| !s.is_empty());
    if t.is_some() || s.is_some() {
        let title = t.unwrap_or_else(|| info.title.clone());
        let short = s.unwrap_or_else(|| info.short.clone());
        // The module is installed and registered: a label that cannot be written (file busy) must
        // not turn the import into a failure, or the caller records no undo entry and a retry
        // reports a duplicate. The module keeps its own label then.
        match store.rename(id, &title, &short) {
            Ok(info) => return Ok(info),
            Err(e) => log::warn!("module {id}: installed, but its new label was not written: {e}"),
        }
    }
    store.info(id).ok_or_else(|| ModuleError::new("not-found", "module not installed"))
}

/// Rewrites or drops the staged items of an import (catalogue downloads: origin and licence, and
/// members that are not the module); dropped items lose their files. Returns what is left.
pub fn relabel(pending: &Pending, tok: &str, mut f: impl FnMut(&mut Staged) -> bool) -> StageResult {
    let mut map = pending.map.lock();
    let mut items = Vec::new();
    if let Some(list) = map.get_mut(tok) {
        list.retain_mut(|s| {
            let keep = f(&mut s.preview);
            if !keep {
                if let Some(p) = &s.path {
                    let _ = std::fs::remove_file(p);
                }
            }
            keep
        });
        items = list.iter().map(|s| s.preview.clone()).collect();
        if list.is_empty() {
            map.remove(tok);
        }
    }
    StageResult { token: tok.to_string(), items }
}

/// Removes the staged files of an import (all items still waiting).
pub fn discard(pending: &Pending, tok: &str) {
    if let Some(list) = pending.map.lock().remove(tok) {
        for s in list {
            if let Some(p) = s.path {
                let _ = std::fs::remove_file(p);
            }
        }
    }
}
