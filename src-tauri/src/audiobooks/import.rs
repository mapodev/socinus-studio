//! The import (ADR 0011 point 4): the paths the user chose or dropped → audio files (folders to a
//! fixed depth, ZIP archives unpacked with the bounded reader of `modules::import` into the staging
//! folder) → probe → group → recognise → a staged import the UI previews → commit (copied into the
//! audiobook store, or kept in place where the edition allows it) or discard.
//!
//! Layout under the app data folder: `audiobooks/<book id>/<n>-NNN.<ext>` (parts, `<n>` random per
//! commit so a replace never overwrites files still in use) and `cover.jpg`; staged archives in
//! `audiobooks/.staging/<token>/`. Nothing is written into the user's folders; files kept in place
//! are never deleted.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use super::canon::{self, Span};
use super::catalog::Catalog;
use super::group::group_files;
use super::mp4::{ByteSource, FileSource};
use super::probe::{self, Probed, Sniffed};
use super::recognize::{stage_books, CoverSource, LibraryBook, Origin, Plan, StagedBook, StagedDelivery};
use super::{base_name, display_name, limits, ChapterSource, Codec, Reject};
use crate::user::audiobooks::{self as db, NewBook, NewPart};
use crate::user::{Result, UserError, UserStore};

/// Folder of the audiobook store inside the app data folder.
pub const DIR_NAME: &str = "audiobooks";
const STAGING: &str = ".staging";
/// Free space kept beyond the files of a commit.
const SPACE_MARGIN: u64 = 256 * 1024 * 1024;
/// Staged imports kept at once (the oldest goes first).
const MAX_PENDING: usize = 4;
/// Longest side of a stored cover.
const COVER_SIDE: u32 = 600;
/// Longest side of a preview cover.
const PREVIEW_SIDE: u32 = 160;

/// An error with its code for the UI (`[audiobook:<code>]`, explained in DE/EN/PL by
/// `audiobookErrorKey`).
fn err(code: &'static str, detail: impl std::fmt::Display) -> UserError {
    UserError::Invalid(format!("{code} {detail}"))
}

fn io_err(e: io::Error) -> UserError {
    err("[audiobook:io]", e)
}

/// A file or folder that was not imported, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rejected {
    /// File or folder name (never a path).
    pub name: String,
    pub reason: Reject,
}

/// Progress of a stage or commit: `phase` `scan`, `unpack`, `probe`, `copy`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: &'static str,
    pub done: u64,
    pub total: u64,
}

/// The preview of a staged import.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageResult {
    pub token: String,
    pub books: Vec<StagedBook>,
    pub rejected: Vec<Rejected>,
    /// Files skipped silently (pictures, texts, PDFs next to the audio; files found twice).
    pub ignored: usize,
}

struct Pending {
    files: Vec<Probed>,
    origins: Vec<Origin>,
    books: Vec<StagedBook>,
    created: Instant,
}

fn pending() -> &'static Mutex<HashMap<String, Pending>> {
    static PENDING: OnceLock<Mutex<HashMap<String, Pending>>> = OnceLock::new();
    PENDING.get_or_init(Default::default)
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<String, Pending>> {
    pending().lock().unwrap_or_else(|e| e.into_inner())
}

/// Tokens of stages and commits still running (their staging folders are in use), with whether the
/// import was discarded meanwhile. Taken after [`lock`] where both are held.
fn running() -> std::sync::MutexGuard<'static, HashMap<String, bool>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    RUNNING.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Marks a stage or commit as running until dropped.
struct Running(String);

impl Running {
    fn new(token: &str) -> Running {
        running().insert(token.to_string(), false);
        Running(token.to_string())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        running().remove(&self.0);
    }
}

fn staging_root(root: &Path) -> PathBuf {
    root.join(STAGING)
}

fn valid_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Removes staged archives no pending or running import holds (an earlier run's, or discarded
/// ones).
pub fn clean_staging(root: &Path) {
    let Ok(entries) = fs::read_dir(staging_root(root)) else { return };
    // Both read under one lock: a commit moves its token from pending to running (and back) under
    // it.
    let map = lock();
    let held: HashSet<String> = map.keys().cloned().chain(running().keys().cloned()).collect();
    drop(map);
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !held.contains(&name) {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

// ------------------------------------------------------------------------------------- expanding

#[derive(Default)]
struct Expanded {
    files: Vec<(PathBuf, Origin)>,
    rejected: Vec<Rejected>,
    ignored: usize,
}

fn is_hidden(name: &str) -> bool {
    name.starts_with('.') || name == "__MACOSX"
}

/// Files of a folder, depth-first in name order, to [`limits::FOLDER_DEPTH`]; links are not
/// followed. `Err` when the folder holds more than [`limits::FILES`] files.
fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) -> std::result::Result<(), Reject> {
    let Ok(entries) = fs::read_dir(dir) else { return Ok(()) };
    let mut entries: Vec<(String, PathBuf, fs::FileType)> = entries.flatten().filter_map(|e| Some((e.file_name().to_string_lossy().into_owned(), e.path(), e.file_type().ok()?))).collect();
    entries.sort_by(|a, b| super::natural_compare(&a.0, &b.0));
    for (name, path, kind) in entries {
        if is_hidden(&name) || kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            if depth < limits::FOLDER_DEPTH {
                walk(&path, depth + 1, out)?;
            }
        } else if kind.is_file() {
            out.push(path);
            if out.len() > limits::FILES {
                return Err(Reject::TooManyFiles);
            }
        }
    }
    Ok(())
}

fn folder_name(path: &Path) -> Option<String> {
    path.file_name().map(|n| super::clean_text(&n.to_string_lossy(), limits::TITLE_CHARS)).filter(|n| !n.is_empty())
}

fn module_reject(e: &crate::modules::ModuleError) -> Reject {
    match e.code() {
        "encrypted" => Reject::Encrypted,
        "unsafe-archive" => Reject::UnsafeArchive,
        "too-large" => Reject::TooLarge,
        _ => Reject::Damaged,
    }
}

/// Declared unpacked size of an archive (central directory only), for the space check.
fn declared_size(zip: &Path) -> Option<u64> {
    let mut a = zip::ZipArchive::new(File::open(zip).ok()?).ok()?;
    let mut total = 0u64;
    for i in 0..a.len().min(limits::FILES * 4) {
        total = total.saturating_add(a.by_index_raw(i).ok()?.size());
    }
    Some(total)
}

/// Most refusals one stage lists (the rest are counted as ignored).
const MAX_REJECTED: usize = 500;

struct Expander<'a> {
    staging: &'a Path,
    out: Expanded,
    archives: usize,
    full: bool,
    emit: &'a dyn Fn(Progress),
}

impl Expander<'_> {
    fn reject(&mut self, path: &Path, reason: Reject) {
        if self.out.rejected.len() < MAX_REJECTED {
            self.out.rejected.push(Rejected { name: display_name(path), reason });
        } else {
            self.out.ignored += 1;
        }
    }

    fn total(&self) -> usize {
        self.out.files.len()
    }

    /// A file: audio is taken, an archive unpacked (unless it is inside an archive), the rest
    /// rejected (chosen directly) or ignored (found in a folder).
    fn file(&mut self, path: &Path, chosen: bool, in_archive: bool, folder: Option<String>) {
        let Ok(mut source) = FileSource::open(path) else {
            self.reject(path, Reject::Damaged);
            return;
        };
        if source.size() == 0 {
            if chosen {
                self.reject(path, Reject::Empty);
            } else {
                self.out.ignored += 1;
            }
            return;
        }
        let kind = match probe::sniff_file(&mut source) {
            Ok((kind, _)) => kind,
            Err(_) => {
                self.reject(path, Reject::Damaged);
                return;
            }
        };
        match kind {
            Sniffed::Audio(_) => {
                if self.total() < limits::FILES {
                    self.out.files.push((path.to_path_buf(), Origin { folder, from_archive: in_archive }));
                } else if !std::mem::replace(&mut self.full, true) {
                    // One refusal names the first file over the limit; the rest are counted.
                    self.reject(path, Reject::TooManyFiles);
                } else {
                    self.out.ignored += 1;
                }
            }
            Sniffed::Zip if in_archive => self.reject(path, Reject::NestedArchive),
            Sniffed::Zip => self.archive(path),
            Sniffed::Drm => self.reject(path, Reject::Drm),
            Sniffed::Unsupported => self.reject(path, Reject::Unsupported),
            Sniffed::Image | Sniffed::Other if chosen => self.reject(path, Reject::NotAudio),
            Sniffed::Image | Sniffed::Other => self.out.ignored += 1,
        }
    }

    fn archive(&mut self, zip: &Path) {
        self.archives += 1;
        let dest = self.staging.join(format!("a{}", self.archives));
        if let (Some(need), Some(free)) = (declared_size(zip), crate::live::record::free_space(self.staging)) {
            if need.min(limits::ZIP_UNPACKED) + SPACE_MARGIN > free {
                self.reject(zip, Reject::TooLarge);
                return;
            }
        }
        (self.emit)(Progress { phase: "unpack", done: 0, total: 1 });
        match crate::modules::import::unpack_limited(zip, &dest, limits::ZIP_UNPACKED) {
            Ok(_) => {
                let mut found = Vec::new();
                match walk(&dest, 0, &mut found) {
                    Err(reason) => self.reject(zip, reason),
                    Ok(()) => {
                        let stem = folder_name(&PathBuf::from(base_name(&display_name(zip))));
                        let before = (self.total(), self.out.rejected.len());
                        for p in &found {
                            let folder = p.parent().filter(|d| *d != dest).and_then(folder_name).or_else(|| stem.clone());
                            self.file(p, false, true, folder);
                        }
                        if (self.total(), self.out.rejected.len()) == before {
                            self.reject(zip, Reject::Empty);
                        }
                    }
                }
            }
            Err(e) => {
                let _ = fs::remove_dir_all(&dest);
                self.reject(zip, module_reject(&e));
            }
        }
    }

    fn folder(&mut self, dir: &Path) {
        let mut found = Vec::new();
        (self.emit)(Progress { phase: "scan", done: 0, total: 1 });
        if let Err(reason) = walk(dir, 0, &mut found) {
            self.reject(dir, reason);
            return;
        }
        let before = (self.total(), self.out.rejected.len());
        for p in &found {
            self.file(p, false, false, p.parent().and_then(folder_name));
        }
        if (self.total(), self.out.rejected.len()) == before {
            self.reject(dir, Reject::Empty);
        }
    }
}

fn expand(paths: &[PathBuf], staging: &Path, emit: &dyn Fn(Progress)) -> Expanded {
    let mut x = Expander { staging, out: Expanded::default(), archives: 0, full: false, emit };
    for path in paths {
        // The chosen path itself may be a link (an alias the user picked); inside folders links
        // are skipped.
        match fs::metadata(path) {
            Ok(m) if m.is_dir() => x.folder(path),
            Ok(m) if m.is_file() => x.file(path, true, false, path.parent().and_then(folder_name)),
            _ => x.reject(path, Reject::Damaged),
        }
    }
    x.out
}

// ------------------------------------------------------------------------------------------ stage

fn over_limits(d: &StagedDelivery) -> Option<Reject> {
    if d.total_ms > limits::DURATION_MS {
        Some(Reject::TooLong)
    } else if d.chapters > limits::CHAPTERS {
        Some(Reject::TooManyChapters)
    } else {
        None
    }
}

/// A book over the limits of one book (sum of its parts) in its preferred delivery is refused as a
/// whole; another delivery over them is dropped, so every delivery a choice can name is within.
fn apply_limits(books: &mut Vec<StagedBook>, rejected: &mut Vec<Rejected>) {
    books.retain_mut(|b| {
        if let Some(reason) = over_limits(&b.deliveries[0]) {
            rejected.push(Rejected { name: b.title.clone(), reason });
            return false;
        }
        let mut preferred = true;
        b.deliveries.retain(|d| std::mem::take(&mut preferred) || over_limits(d).is_none());
        b.he_aac = b.deliveries.iter().any(|d| d.codecs.contains(&Codec::HeAac));
        true
    });
}

/// Reads what the user chose and stages the books found. `library` is the current library (for
/// the plan); `sandboxed`: files must be copied (App Sandbox).
pub fn stage(root: &Path, paths: &[PathBuf], library: &[LibraryBook], sandboxed: bool, emit: &dyn Fn(Progress)) -> Result<StageResult> {
    let token = crate::modules::import::new_token();
    let _running = Running::new(&token);
    clean_staging(root);
    let staging = staging_root(root).join(&token);
    fs::create_dir_all(&staging).map_err(io_err)?;
    let expanded = expand(paths, &staging, emit);
    let mut rejected = expanded.rejected;
    let mut ignored = expanded.ignored;
    let total = expanded.files.len() as u64;
    let mut files = Vec::new();
    let mut origins = Vec::new();
    let mut seen = HashSet::new();
    for (n, (path, origin)) in expanded.files.into_iter().enumerate() {
        emit(Progress { phase: "probe", done: n as u64, total });
        match probe::probe_path(&path) {
            // A file found twice (a folder and a file in it, one archive twice) is staged once.
            Ok(p) if !seen.insert(p.fingerprint.clone()) => ignored += 1,
            Ok(p) => {
                files.push(p);
                origins.push(origin);
            }
            Err(reason) => rejected.push(Rejected { name: display_name(&path), reason }),
        }
    }
    emit(Progress { phase: "probe", done: total, total });
    let mut books = stage_books(Catalog::get(), &files, &origins, group_files(&files), library, sandboxed);
    apply_limits(&mut books, &mut rejected);
    if books.len() > limits::BOOKS {
        for b in books.drain(limits::BOOKS..) {
            rejected.push(Rejected { name: b.title, reason: Reject::TooManyFiles });
        }
    }
    for (i, b) in books.iter_mut().enumerate() {
        b.index = i;
    }
    if books.is_empty() {
        let _ = fs::remove_dir_all(&staging);
    } else if fs::read_dir(&staging).is_ok_and(|mut d| d.next().is_none()) {
        // Nothing unpacked: the staging folder is not needed.
        let _ = fs::remove_dir(&staging);
    }
    let result = StageResult { token: token.clone(), books: books.clone(), rejected, ignored };
    if !books.is_empty() {
        let mut map = lock();
        while map.len() >= MAX_PENDING {
            let Some(oldest) = map.iter().min_by_key(|(_, p)| p.created).map(|(k, _)| k.clone()) else { break };
            map.remove(&oldest);
            let _ = fs::remove_dir_all(staging_root(root).join(&oldest));
        }
        map.insert(token, Pending { files, origins, books, created: Instant::now() });
    }
    Ok(result)
}

/// Drops a staged import and its unpacked files. Those of a commit running on it stay: the commit
/// removes them, also when it fails and would otherwise put the import back ([`restore`]).
pub fn discard(root: &Path, token: &str) {
    if !valid_token(token) {
        return;
    }
    let busy = {
        let mut map = lock();
        map.remove(token);
        let mut running = running();
        if let Some(discarded) = running.get_mut(token) {
            *discarded = true;
            true
        } else {
            false
        }
    };
    if !busy {
        let _ = fs::remove_dir_all(staging_root(root).join(token));
    }
}

/// A small preview (JPEG) of a staged book's cover, for books with a cover from the files.
pub fn staged_cover(token: &str, index: usize) -> Option<Vec<u8>> {
    let source = {
        let map = lock();
        let p = map.get(token)?;
        match p.books.get(index)?.cover_source.clone()? {
            CoverSource::File(i) => p.files[i].clone(),
            CoverSource::Image(path) => return image_file(&path).and_then(|b| scaled_jpeg(&b, PREVIEW_SIDE)),
            CoverSource::Catalog(_) => return None,
        }
    };
    probe::read_cover(&source).and_then(|b| scaled_jpeg(&b, PREVIEW_SIDE))
}

fn image_file(path: &Path) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > limits::COVER_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    probe::image_kind(&bytes).map(|_| bytes)
}

/// Decodes a JPEG/PNG (bounded) and writes it as JPEG with the longest side at most `side`.
pub fn scaled_jpeg(bytes: &[u8], side: u32) -> Option<Vec<u8>> {
    let mut reader = image::ImageReader::new(io::Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut lim = image::Limits::default();
    lim.max_image_width = Some(10_000);
    lim.max_image_height = Some(10_000);
    lim.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(lim);
    let img = reader.decode().ok()?;
    let img = if img.width() > side || img.height() > side { img.thumbnail(side, side) } else { img };
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85).encode_image(&img.to_rgb8()).ok()?;
    Some(out)
}

// ----------------------------------------------------------------------------------------- commit

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Action {
    Add,
    Replace,
    Skip,
}

/// The user's decision for one staged book.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    pub index: usize,
    pub action: Action,
    /// Which of the book's deliveries (default: the first, preferred).
    #[serde(default)]
    pub delivery: usize,
    /// Leave the files where they are instead of copying them.
    #[serde(default)]
    pub keep_in_place: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub title: String,
    pub error: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub added: Vec<String>,
    pub replaced: Vec<String>,
    pub skipped: usize,
    pub failed: Vec<Failure>,
}

/// Where a part's file lies.
pub fn part_path(root: &Path, book_id: &str, location: &str, stored: bool) -> PathBuf {
    if stored {
        root.join(book_id).join(location)
    } else {
        PathBuf::from(location)
    }
}

/// The book's folder in the store (only for a valid id).
pub fn book_dir(root: &Path, book_id: &str) -> Option<PathBuf> {
    db::valid_id(book_id).then(|| root.join(book_id))
}

/// Deletes the stored files of a deleted book (its folder); files kept in place stay.
pub fn delete_files(root: &Path, book_id: &str) {
    if let Some(dir) = book_dir(root, book_id) {
        if let Err(e) = fs::remove_dir_all(&dir) {
            if e.kind() != io::ErrorKind::NotFound {
                log::warn!("audiobook files not deleted: {e}");
            }
        }
    }
}

fn check_choices(books: &[StagedBook], choices: &[Choice]) -> Result<()> {
    let mut seen = vec![false; books.len()];
    for c in choices {
        let Some(book) = books.get(c.index) else { return Err(err("[audiobook:invalid]", "no such book")) };
        if std::mem::replace(&mut seen[c.index], true) {
            return Err(err("[audiobook:invalid]", "book chosen twice"));
        }
        if c.delivery >= book.deliveries.len() {
            return Err(err("[audiobook:invalid]", "no such delivery"));
        }
        if c.keep_in_place && !book.can_keep_in_place {
            return Err(err("[audiobook:invalid]", "these files cannot stay in place"));
        }
        let allowed = match (&book.plan, c.action) {
            (_, Action::Skip) => true,
            (Plan::Add, Action::Add) => true,
            (Plan::Replace { .. }, Action::Replace) => true,
            // Beside a book with the same tags but another key: a book of its own.
            (Plan::Replace { .. }, Action::Add) => true,
            _ => false,
        };
        if !allowed {
            return Err(err("[audiobook:invalid]", "action not possible for this book"));
        }
    }
    Ok(())
}

/// Whether a part stays where it is: asked for, not unpacked from an archive, a path the library can
/// store as text (UTF-8), and not inside the audiobook store (a replace or delete removes its files).
/// Otherwise it is copied.
fn stays_in_place(root: &Path, keep: bool, from_archive: bool, path: &Path) -> bool {
    let inside = || path.starts_with(root) || matches!((fs::canonicalize(root), fs::canonicalize(path)), (Ok(r), Ok(p)) if p.starts_with(&r));
    keep && !from_archive && path.to_str().is_some() && !inside()
}

fn same_file(path: &Path, fingerprint: &str) -> bool {
    let Ok(mut src) = FileSource::open(path) else { return false };
    let Ok(head) = src.read_at(0, src.size().min(probe::FINGERPRINT_CHUNK_BYTES) as usize) else { return false };
    probe::fingerprint(&mut src, &head).is_ok_and(|f| f == fingerprint)
}

/// Copies `from` to `to` in chunks, reporting the bytes; checks the size.
fn copy_file(from: &Path, to: &Path, expected: u64, progress: &mut dyn FnMut(u64)) -> io::Result<()> {
    let mut src = File::open(from)?;
    let mut dst = File::create(to)?;
    let mut buf = vec![0u8; 1 << 20];
    let mut copied = 0u64;
    loop {
        let n = src.read(&mut buf)?;
        if n == 0 {
            break;
        }
        copied += n as u64;
        if copied > expected {
            return Err(io::Error::other("the file grew since it was read"));
        }
        dst.write_all(&buf[..n])?;
        progress(n as u64);
    }
    dst.sync_all()?;
    if copied != expected {
        return Err(io::Error::other("the file changed since it was read"));
    }
    Ok(())
}

/// The chapters of a part as stored: a part set without chapter marks gets one chapter per file,
/// named by the file's title (else its name).
fn part_chapters(file: &Probed, in_set: bool) -> Vec<super::Chapter> {
    let mut chapters = file.chapters.clone();
    if in_set && file.chapter_source == ChapterSource::None && chapters.len() == 1 && chapters[0].title.is_empty() {
        chapters[0].title = file.tags.title.clone().unwrap_or_else(|| base_name(&file.name).to_string());
    }
    chapters
}

/// Global chapter spans of a delivery.
fn spans(parts: &[NewPart]) -> Vec<Span> {
    let mut out = Vec::new();
    let mut offset = 0;
    for p in parts {
        for c in &p.chapters {
            out.push(Span { start_ms: offset + c.start_ms, end_ms: offset + c.end_ms });
        }
        offset += p.duration_ms;
    }
    out
}

/// Converts positions from the old delivery to the new one through their chapters (canonical
/// timeline); when the chapters do not correspond, the millisecond is kept (clamped).
fn converter(old: &[Span], new: &[Span], new_total: u64) -> impl Fn(u64) -> u64 {
    let durations = |s: &[Span]| s.iter().map(Span::len).collect::<Vec<_>>();
    let alignment = canon::align(&durations(old), &durations(new));
    let usable = old.len() >= 2 && new.len() >= 2 && alignment.pairs.len() * 2 >= old.len().min(new.len());
    let (old, new) = (old.to_vec(), new.to_vec());
    move |p: u64| if usable { canon::convert(p, &old, &new, &alignment).min(new_total) } else { p.min(new_total) }
}

struct Copied {
    created_dir: Option<PathBuf>,
    files: Vec<PathBuf>,
}

impl Copied {
    fn undo(&self) {
        for f in &self.files {
            let _ = fs::remove_file(f);
        }
        if let Some(dir) = &self.created_dir {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

fn commit_book(root: &Path, store: &UserStore, p: &Pending, book: &StagedBook, choice: &Choice, copied_bytes: &mut dyn FnMut(u64)) -> Result<(Action, String)> {
    let delivery = &book.deliveries[choice.delivery];
    let (action, id) = match (choice.action, &book.plan) {
        (Action::Replace, Plan::Replace { id, .. }) => (Action::Replace, id.clone()),
        _ => (Action::Add, db::new_id()),
    };
    let dir = book_dir(root, &id).ok_or_else(|| err("[audiobook:invalid]", "book id"))?;
    let created = !dir.exists();
    fs::create_dir_all(&dir).map_err(io_err)?;
    let mut copied = Copied { created_dir: created.then(|| dir.clone()), files: Vec::new() };
    let mut new_cover = None;
    let result = (|| -> Result<NewBook> {
        let prefix = &db::new_id()[..6];
        // Read before the parts are moved out of the staging folder.
        let jpeg = match &book.cover_source {
            Some(CoverSource::File(i)) => probe::read_cover(&p.files[*i]),
            Some(CoverSource::Image(path)) => image_file(path),
            Some(CoverSource::Catalog(_)) | None => None,
        }
        .and_then(|b| scaled_jpeg(&b, COVER_SIDE));
        let in_set = delivery.files.len() > 1;
        let mut parts = Vec::new();
        for (n, &fi) in delivery.files.iter().enumerate() {
            let file = &p.files[fi];
            let from_archive = p.origins[fi].from_archive;
            let (location, stored, path) = if stays_in_place(root, choice.keep_in_place, from_archive, &file.path) {
                (file.path.to_string_lossy().into_owned(), false, file.path.clone())
            } else {
                let name = format!("{prefix}-{:03}.{}", n + 1, file.container.extension());
                let target = dir.join(&name);
                copied.files.push(target.clone());
                if from_archive && fs::rename(&file.path, &target).is_ok() {
                    copied_bytes(file.size);
                } else {
                    copy_file(&file.path, &target, file.size, copied_bytes).map_err(|e| err("[audiobook:copy]", e))?;
                }
                (name, true, target)
            };
            // The file is still the one probed (its fingerprint: size, first and last 64 KiB).
            if !same_file(&path, &file.fingerprint) {
                return Err(err("[audiobook:changed]", "the file changed since it was read"));
            }
            parts.push(NewPart {
                file_fp: file.fingerprint.clone(),
                duration_ms: file.duration_ms,
                size_bytes: file.size,
                file_name: file.name.clone(),
                location,
                stored,
                container: file.container.as_str().into(),
                codec: file.codec.as_str().into(),
                chapters: part_chapters(file, in_set),
            });
        }
        let cover = match (&book.cover_source, jpeg) {
            (Some(CoverSource::Catalog(_)), _) => Some("catalog".to_string()),
            // Written beside the cover in use; it takes its place once the book is written.
            (_, Some(jpeg)) => {
                let target = dir.join(format!("{prefix}-cover.jpg"));
                copied.files.push(target.clone());
                let written = crate::fileio::write_atomic(&target, &jpeg).is_ok();
                if written {
                    new_cover = Some(target);
                }
                written.then(|| "file".to_string())
            }
            _ => None,
        };
        Ok(NewBook {
            id: id.clone(),
            book_key: book.book_key.clone(),
            delivery_key: delivery.delivery_key.clone(),
            match_key: book.match_key.clone(),
            catalog_id: book.catalog_id.clone(),
            work_slug: book.work_slug.clone(),
            lang: book.lang.clone(),
            title: book.title.clone(),
            author: book.author.clone(),
            delivery: match delivery.kind {
                super::group::DeliveryKind::Complete => "complete".into(),
                super::group::DeliveryKind::Parts => "parts".into(),
            },
            chapter_source: delivery.chapter_source.as_str().into(),
            cover,
            parts,
        })
    })();
    let new_book = match result {
        Ok(b) => b,
        Err(e) => {
            copied.undo();
            return Err(e);
        }
    };
    let written = store.with(|c| {
        let tx = c.transaction()?;
        if action == Action::Add {
            let taken: Option<String> = tx.query_row("SELECT title FROM audiobook WHERE book_key = ?1", [&new_book.book_key], |r| r.get(0)).optional()?;
            if let Some(title) = taken {
                return Err(err("[audiobook:exists]", format!("the library has this book already ({title})")));
            }
        }
        let old = match action {
            Action::Replace => {
                let old_chapters = db::chapters_of(&tx, &id)?;
                let old_spans: Vec<Span> = old_chapters.iter().map(|ch| Span { start_ms: ch.global_start_ms, end_ms: ch.global_start_ms + ch.end_ms.saturating_sub(ch.start_ms) }).collect();
                let position = db::get(&tx, &id)?.position_ms;
                let convert = converter(&old_spans, &spans(&new_book.parts), new_book.total_ms());
                db::replace_delivery(&tx, &new_book, convert(position), &convert)?
            }
            _ => {
                db::insert_book(&tx, &new_book)?;
                Vec::new()
            }
        };
        tx.commit()?;
        Ok(old)
    });
    match written {
        Ok(old) => {
            if let Some(cover) = &new_cover {
                if let Err(e) = fs::rename(cover, dir.join("cover.jpg")) {
                    log::warn!("audiobook cover not stored: {e}");
                    let _ = fs::remove_file(cover);
                }
            }
            for part in old.iter().filter(|part| part.stored) {
                if !new_book.parts.iter().any(|n| n.stored && n.location == part.location) {
                    let _ = fs::remove_file(part_path(root, &id, &part.location, true));
                }
            }
            Ok((action, id))
        }
        Err(e) => {
            // A replace keeps the old files and the folder; an add leaves nothing behind.
            copied.undo();
            Err(e)
        }
    }
}

/// The library books a commit of these choices would replace (the player lets go of them first).
pub fn replace_targets(token: &str, choices: &[Choice]) -> Vec<String> {
    let pending = lock();
    let Some(p) = pending.get(token) else { return Vec::new() };
    choices
        .iter()
        .filter(|c| c.action == Action::Replace)
        .filter_map(|c| match p.books.get(c.index).map(|b| &b.plan) {
            Some(Plan::Replace { id, .. }) => Some(id.clone()),
            _ => None,
        })
        .collect()
}

/// Puts back an import a commit took and did not start on (still held as running), unless it was
/// discarded meanwhile: then it goes with its unpacked files.
fn restore(root: &Path, token: &str, p: Pending) {
    let mut map = lock();
    if running().get(token).copied().unwrap_or(false) {
        drop(map);
        let _ = fs::remove_dir_all(staging_root(root).join(token));
    } else {
        map.insert(token.to_string(), p);
    }
}

/// Commits the user's decisions on a staged import. Books are written one by one (each in its own
/// transaction); a failing book is reported and the others go on.
pub fn commit(root: &Path, store: &UserStore, token: &str, choices: &[Choice], emit: &dyn Fn(Progress)) -> Result<CommitResult> {
    if !valid_token(token) {
        return Err(err("[audiobook:expired]", "the import is no longer staged"));
    }
    // Running for the whole commit, so neither a stage cleaning the staging folder nor a discard
    // removes the files being moved.
    let (p, _running) = {
        let mut map = lock();
        let p = map.remove(token).ok_or_else(|| err("[audiobook:expired]", "the import is no longer staged"))?;
        (p, Running::new(token))
    };
    if let Err(e) = check_choices(&p.books, choices) {
        restore(root, token, p);
        return Err(e);
    }
    // Space for every file that is copied (archives are moved within the store).
    let need: u64 = choices
        .iter()
        .filter(|c| c.action != Action::Skip)
        .flat_map(|c| p.books[c.index].deliveries[c.delivery].files.iter().map(move |&i| (c, i)))
        .filter(|&(c, i)| !p.origins[i].from_archive && !stays_in_place(root, c.keep_in_place, false, &p.files[i].path))
        .map(|(_, i)| p.files[i].size)
        .sum();
    if let Err(e) = fs::create_dir_all(root) {
        restore(root, token, p);
        return Err(io_err(e));
    }
    if let Some(free) = crate::live::record::free_space(root) {
        if need + SPACE_MARGIN > free {
            restore(root, token, p);
            return Err(err("[audiobook:no-space]", format!("{} MB needed, {} MB free", (need + SPACE_MARGIN) >> 20, free >> 20)));
        }
    }
    let mut result = CommitResult::default();
    let mut done = 0u64;
    let total = need.max(1);
    for c in choices {
        let book = &p.books[c.index];
        if c.action == Action::Skip {
            result.skipped += 1;
            continue;
        }
        let mut report = |n: u64| {
            done += n;
            emit(Progress { phase: "copy", done: done.min(total), total });
        };
        match commit_book(root, store, &p, book, c, &mut report) {
            Ok((Action::Replace, id)) => result.replaced.push(id),
            Ok((_, id)) => result.added.push(id),
            Err(e) => result.failed.push(Failure { title: book.title.clone(), error: e.to_string() }),
        }
    }
    result.skipped += p.books.len() - choices.len();
    let _ = fs::remove_dir_all(staging_root(root).join(token));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walk_is_bounded_and_skips_hidden_files_and_links() {
        let dir = std::env::temp_dir().join(format!("sz-ab-walk-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let deep = (0..7).fold(dir.clone(), |d, i| d.join(format!("d{i}")));
        fs::create_dir_all(&deep).unwrap();
        fs::write(dir.join("b.mp3"), b"x").unwrap();
        fs::write(dir.join("a 10.mp3"), b"x").unwrap();
        fs::write(dir.join("a 9.mp3"), b"x").unwrap();
        fs::write(dir.join(".hidden.mp3"), b"x").unwrap();
        fs::write(deep.join("too-deep.mp3"), b"x").unwrap();
        fs::write(dir.join("d0").join("d1").join("ok.mp3"), b"x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join("b.mp3"), dir.join("link.mp3")).unwrap();
        let mut out = Vec::new();
        walk(&dir, 0, &mut out).unwrap();
        let names: Vec<String> = out.iter().map(|p| p.strip_prefix(&dir).unwrap().to_string_lossy().replace('\\', "/")).collect();
        assert_eq!(names, vec!["a 9.mp3", "a 10.mp3", "b.mp3", "d0/d1/ok.mp3"]);
        for i in 0..limits::FILES {
            fs::write(dir.join(format!("f{i}")), b"").unwrap();
        }
        assert_eq!(walk(&dir, 0, &mut Vec::new()), Err(Reject::TooManyFiles));
        fs::remove_dir_all(&dir).unwrap();
    }

    fn delivery(total_ms: u64, chapters: usize, codecs: Vec<Codec>) -> StagedDelivery {
        StagedDelivery {
            kind: crate::audiobooks::group::DeliveryKind::Complete,
            files: vec![0],
            names: vec!["a".into()],
            total_ms,
            size_bytes: 1,
            chapters,
            chapter_source: ChapterSource::None,
            containers: vec![],
            codecs,
            delivery_key: "k".into(),
            matches_catalog: false,
        }
    }

    fn staged(title: &str, plan: Plan, keep: bool, deliveries: Vec<StagedDelivery>) -> StagedBook {
        StagedBook {
            index: 0,
            title: title.into(),
            author: None,
            lang: None,
            catalog_id: None,
            work_slug: None,
            recognized_by: None,
            book_key: "k".into(),
            match_key: None,
            he_aac: deliveries.iter().any(|d| d.codecs.contains(&Codec::HeAac)),
            deliveries,
            problems: vec![],
            plan,
            cover: None,
            catalog_cover: None,
            cover_source: None,
            can_keep_in_place: keep,
        }
    }

    #[test]
    fn choices_are_checked_against_the_plan() {
        let book = |plan: Plan, keep: bool| staged("t", plan, keep, vec![delivery(1, 1, vec![])]);
        let choice = |action: Action, delivery: usize, keep: bool| Choice { index: 0, action, delivery, keep_in_place: keep };
        let dup = Plan::Duplicate { id: "x".into(), title: "x".into() };
        let rep = Plan::Replace { id: "x".into(), title: "x".into() };
        assert!(check_choices(&[book(Plan::Add, true)], &[choice(Action::Add, 0, true)]).is_ok());
        assert!(check_choices(&[book(Plan::Add, false)], &[choice(Action::Add, 0, true)]).is_err(), "keep in place refused");
        assert!(check_choices(&[book(Plan::Add, true)], &[choice(Action::Add, 1, false)]).is_err(), "no such delivery");
        assert!(check_choices(&[book(Plan::Add, true)], &[choice(Action::Replace, 0, false)]).is_err());
        assert!(check_choices(&[book(dup.clone(), true)], &[choice(Action::Add, 0, false)]).is_err());
        assert!(check_choices(&[book(dup, true)], &[choice(Action::Skip, 0, false)]).is_ok());
        assert!(check_choices(&[book(rep.clone(), true)], &[choice(Action::Replace, 0, false)]).is_ok());
        assert!(check_choices(&[book(rep, true)], &[choice(Action::Skip, 0, false), choice(Action::Skip, 0, false)]).is_err(), "twice");
        assert!(check_choices(&[], &[choice(Action::Skip, 0, false)]).is_err());
    }

    #[test]
    fn deliveries_over_the_limits_cannot_be_chosen() {
        let ok = delivery(1_000, 3, vec![Codec::Aac]);
        let long = delivery(limits::DURATION_MS + 1, 3, vec![Codec::HeAac]);
        let marks = delivery(1_000, limits::CHAPTERS + 1, vec![Codec::Mp3]);
        let mut books = vec![staged("a", Plan::Add, true, vec![ok.clone(), long.clone(), marks.clone()]), staged("b", Plan::Add, true, vec![long, ok.clone()]), staged("c", Plan::Add, true, vec![marks, ok])];
        let mut rejected = Vec::new();
        apply_limits(&mut books, &mut rejected);
        assert_eq!(books.len(), 1);
        assert_eq!((books[0].title.as_str(), books[0].deliveries.len(), books[0].he_aac), ("a", 1, false), "the other deliveries dropped");
        assert_eq!(rejected, vec![Rejected { name: "b".into(), reason: Reject::TooLong }, Rejected { name: "c".into(), reason: Reject::TooManyChapters }], "preferred over the limits: the whole book");
        let choice = |delivery: usize| Choice { index: 0, action: Action::Add, delivery, keep_in_place: false };
        assert!(check_choices(&books, &[choice(0)]).is_ok());
        assert!(check_choices(&books, &[choice(1)]).is_err(), "the long delivery is gone");
    }

    /// QA1 M1 on the audiobook path: a ZIP64 member declaring 2^64-5 bytes unpacked and 2^63 bytes
    /// compressed (more than the archive holds) is refused as unsafe before a byte of it is written.
    /// On a disk with less free space than an archive may unpack to, the space check refuses it
    /// first.
    #[test]
    fn a_zip64_member_declaring_more_than_the_archive_holds_is_refused() {
        use crate::modules::tests_limits::{bytes_below, zip64, Member};
        let dir = std::env::temp_dir().join(format!("sz-ab-zip64-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let zip = dir.join("Hörbuch.zip");
        let mut big = Member::honest("b.bin", &vec![0u8; 4 << 20]);
        big.declared = u64::MAX - 4;
        big.compressed = 1 << 63;
        fs::write(&zip, zip64(&[Member::honest("01.mp3", b"ID3"), big])).unwrap();
        let root = dir.join(DIR_NAME);
        let staged = stage(&root, &[zip], &[], false, &|_: Progress| {}).unwrap();
        let roomy = crate::live::record::free_space(&dir).is_none_or(|f| f >= limits::ZIP_UNPACKED + SPACE_MARGIN);
        let reasons: Vec<Reject> = staged.rejected.iter().map(|r| r.reason).collect();
        assert!(reasons == [Reject::UnsafeArchive] || (!roomy && reasons == [Reject::TooLarge]), "{:?}", staged.rejected);
        assert!(staged.books.is_empty());
        assert!(bytes_below(&staging_root(&root)) <= 3, "nothing beyond the honest member is written");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A commit takes the import (as `commit` does) and fails its early checks: the import comes
    /// back, unless it was discarded meanwhile; then it goes with its unpacked files.
    #[test]
    fn an_import_discarded_during_a_failing_commit_does_not_come_back() {
        let root = std::env::temp_dir().join(format!("sz-ab-restore-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let zip = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/audio/book.zip");
        let take = |token: &str| (lock().remove(token).unwrap(), Running::new(token));
        for discarded in [false, true] {
            let staged = stage(&root, std::slice::from_ref(&zip), &[], false, &|_: Progress| {}).unwrap();
            let unpacked = staging_root(&root).join(&staged.token);
            assert!(unpacked.is_dir());
            let (p, running) = take(&staged.token);
            if discarded {
                discard(&root, &staged.token);
                assert!(unpacked.is_dir(), "kept while the commit runs");
            }
            restore(&root, &staged.token, p);
            drop(running);
            assert_eq!((lock().contains_key(&staged.token), unpacked.is_dir()), (!discarded, !discarded), "discarded: {discarded}");
            discard(&root, &staged.token);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn only_text_paths_outside_the_store_stay_in_place() {
        let root = std::env::temp_dir().join(format!("sz-ab-stays-{}", std::process::id()));
        let outside = std::env::temp_dir().join("Hörbücher").join("a.m4b");
        assert!(stays_in_place(&root, true, false, &outside));
        assert!(!stays_in_place(&root, false, false, &outside), "not asked for");
        assert!(!stays_in_place(&root, true, true, &outside), "unpacked");
        assert!(!stays_in_place(&root, true, false, &root.join("0".repeat(32)).join("a-001.m4b")), "a file of the store");
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            let raw = std::env::temp_dir().join(std::ffi::OsStr::from_bytes(b"Kapitel \xff.mp3"));
            assert!(!stays_in_place(&root, true, false, &raw), "not UTF-8: copied");
        }
    }

    #[test]
    fn positions_convert_through_chapters_or_stay() {
        let old = canon::spans_from_durations(&[15_000, 600_000, 600_000, 30_000]);
        let new = canon::spans_from_durations(&[600_500, 600_300]);
        let f = converter(&old, &new, 1_200_800);
        assert_eq!(f(15_000 + 100_000), 100_000);
        assert_eq!(f(615_000 + 5_000), 600_500 + 5_000);
        assert_eq!(f(5_000), 0, "announcement → start of the first chapter");
        // Unrelated chapters: the millisecond stays, clamped.
        let g = converter(&canon::spans_from_durations(&[1_000, 2_000, 3_000]), &canon::spans_from_durations(&[50_000, 70_000]), 120_000);
        assert_eq!(g(2_500), 2_500);
        assert_eq!(g(500_000), 120_000);
    }

    #[test]
    fn covers_are_scaled_and_bounded() {
        let img = image::RgbImage::from_fn(1200, 800, |x, y| image::Rgb([(x % 255) as u8, (y % 255) as u8, 90]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgb8(img).write_to(&mut io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let jpeg = scaled_jpeg(&png, COVER_SIDE).unwrap();
        let back = image::load_from_memory(&jpeg).unwrap();
        assert_eq!((back.width(), back.height()), (600, 400));
        assert!(scaled_jpeg(b"not an image", COVER_SIDE).is_none());
    }
}
