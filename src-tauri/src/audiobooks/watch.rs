//! The Downloads watch of the audiobooks (plan 1.0.0 AB5, owner decision Q7).
//!
//! Off until the user turns it on (the panel offers it once, after the first import). While on, a
//! `notify` watcher (FSEvents, ReadDirectoryChangesW, inotify) follows the Downloads folder, not its
//! subfolders. A file that appears there is looked at once it has stopped growing ([`SETTLE`]):
//! - an `.m4b` (an MP4 file, not protected by DRM) is an audiobook;
//! - a `.zip` is one when its first audio file carries the tags of a catalogue edition (the shop's
//!   MP3 delivery).
//!
//! Only tags are read (the MP4 boxes, or the first bytes of one file of the archive); nothing is
//! decoded, copied or imported. A found file is approved for the import (`commands::approved`: the
//! user turned the watch on for this folder) and announced to one workspace window, which asks
//! "New audiobook found – import?"; the import starts only with that click. When the watch is off,
//! no watcher and no thread runs.
//!
//! The setting lives in `audiobook-watch.json` in the app data folder (`enabled`, and `offered`
//! once the panel has asked). The sandboxed Mac App Store edition may not read the Downloads folder
//! without the `files.downloads.read-only` entitlement, which it does not request (docs/STORES.md):
//! there the watch reports itself unavailable. Elsewhere the folder's contents are read first when
//! the user turns the watch on, so macOS asks its "access files in your Downloads folder" question
//! then, and not when the settings merely show the switch. Debug builds watch `SOZZINI_WATCH_DIR`
//! instead when it is set (QA runs never touch the real Downloads folder).

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime};

use notify::{EventKind, RecursiveMode, Watcher};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::catalog::Catalog;
use super::mp4::{self, ByteSource, FileSource};
use super::probe::{self, Sniffed};
use super::{display_name, limits, Container, Reject, Tags};

/// Settings file in the app data folder.
pub const FILE: &str = "audiobook-watch.json";
/// Event to one workspace window: found audiobooks wait (`audiobooks_watch_take`); payload empty.
pub const FOUND_EVENT: &str = "audiobooks://found";
/// A file counts as complete when its size and time did not change for this long.
pub const SETTLE: Duration = Duration::from_millis(1500);
/// How often the waiting files are looked at.
const TICK: Duration = Duration::from_millis(400);
/// A file that never settles into an audiobook is given up after this time.
const GIVE_UP: Duration = Duration::from_secs(30 * 60);
/// A "not yet" file unchanged since is looked at again after this wait, doubling up to
/// [`MAX_RETRY`]: a lock is released without a change (a virus scanner's on Windows).
const RETRY: Duration = Duration::from_secs(5);
const MAX_RETRY: Duration = Duration::from_secs(60);
/// Files followed at once (a burst beyond this is ignored).
const MAX_CHECKS: usize = 64;
/// Found files kept until a window takes them.
const MAX_FOUND: usize = 32;
/// Files remembered as already looked at (cleared beyond this).
const MAX_SEEN: usize = 1024;
/// The bytes of an archive's first audio file read for its tags.
const ZIP_HEAD_BYTES: u64 = 4 * 1024 * 1024;
/// Audio files by name inside an archive.
const ZIP_AUDIO: [&str; 8] = ["mp3", "m4a", "m4b", "mp4", "flac", "ogg", "oga", "opus"];

/// The stored setting.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub enabled: bool,
    /// The panel offered the watch once (after the first import).
    pub offered: bool,
}

/// An audiobook that appeared in the watched folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// Absolute path (approved for the import).
    pub path: String,
    /// File name for display.
    pub name: String,
    /// Catalogue edition `<work id>:<language>` the tags name.
    pub catalog_id: Option<String>,
    /// The edition's title, else the tags' album or title.
    pub title: Option<String>,
    pub author: Option<String>,
}

/// What a settled file is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Found(Found),
    /// Unreadable as it is (still being written, locked, or damaged): looked at again when it
    /// changes, else after a growing wait.
    NotYet,
    /// Not an audiobook the watch offers.
    No,
}

fn ext_of(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default()
}

/// Names the watch follows (by extension; the content decides).
pub fn is_candidate_name(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    !name.starts_with('.') && matches!(ext_of(path).as_str(), "m4b" | "zip")
}

fn found(path: &Path, tags: &Tags, catalog: &Catalog) -> Found {
    let edition = catalog.match_tags(tags);
    Found {
        path: path.to_string_lossy().into_owned(),
        name: display_name(path),
        catalog_id: edition.map(|e| e.id()),
        title: edition.map(|e| e.edition.title.clone()).or_else(|| tags.album.clone()).or_else(|| tags.title.clone()),
        author: edition.map(|e| e.author().to_string()).or_else(|| tags.artist_for_key().map(str::to_string)),
    }
}

/// Looks at a settled file: tags only, never a decode.
pub fn classify(path: &Path, catalog: &Catalog) -> Verdict {
    match ext_of(path).as_str() {
        "m4b" => classify_m4b(path, catalog),
        "zip" => classify_zip(path, catalog),
        _ => Verdict::No,
    }
}

fn classify_m4b(path: &Path, catalog: &Catalog) -> Verdict {
    // Windows keeps a file being written locked; a share violation is "not yet".
    let Ok(mut source) = FileSource::open(path) else { return Verdict::NotYet };
    if source.size() == 0 {
        return Verdict::NotYet;
    }
    if source.size() > limits::FILE_BYTES {
        return Verdict::No;
    }
    let Ok((kind, head)) = probe::sniff_file(&mut source) else { return Verdict::NotYet };
    match kind {
        Sniffed::Audio(Container::Mp4) => match mp4::parse(&mut source) {
            Ok(info) => Verdict::Found(found(path, &info.tags, catalog)),
            Err(e) if e.reject() == Reject::Drm => Verdict::No,
            // No `moov` yet (written last by some tools) or cut short: wait for the next change.
            Err(_) => Verdict::NotYet,
        },
        // A download tool may reserve the file with zeros first.
        Sniffed::Other if head.iter().all(|&b| b == 0) => Verdict::NotYet,
        _ => Verdict::No,
    }
}

fn classify_zip(path: &Path, catalog: &Catalog) -> Verdict {
    let Ok(mut file) = std::fs::File::open(path) else { return Verdict::NotYet };
    // Without its central directory (at the end) the archive is not complete yet; one too large
    // for the watch is never parsed.
    match zip_directory_fits(&mut file) {
        None => return Verdict::NotYet,
        Some(false) => return Verdict::No,
        Some(true) => {}
    }
    let Ok(mut zip) = zip::ZipArchive::new(file) else { return Verdict::NotYet };
    if zip.len() > limits::FILES {
        return Verdict::No;
    }
    let mut audio: Vec<(String, usize)> = (0..zip.len())
        .filter_map(|i| {
            let name = zip.name_for_index(i)?.ok()?.into_owned();
            ZIP_AUDIO.contains(&ext_of(Path::new(&name)).as_str()).then_some((name, i))
        })
        .collect();
    // The first by name: "…01…" of a numbered set.
    audio.sort();
    let Some((_, index)) = audio.into_iter().next() else { return Verdict::No };
    if crate::modules::import::member_encrypted(&mut zip, index) {
        return Verdict::No;
    }
    let mut head = Vec::new();
    let read = zip.by_index(index).map(|entry| entry.take(ZIP_HEAD_BYTES).read_to_end(&mut head));
    if !matches!(read, Ok(Ok(_))) {
        return Verdict::No;
    }
    match probe::tags_in(head) {
        Some(tags) if catalog.match_tags(&tags).is_some() => Verdict::Found(found(path, &tags, catalog)),
        _ => Verdict::No,
    }
}

/// The largest central directory the watch reads: on average 2 KiB per entry (name, extra field and
/// comment) for the most entries it looks at.
const ZIP_DIRECTORY_BYTES: u64 = limits::FILES as u64 * 2048;

/// Whether a ZIP's central directory is small enough to parse, read from its end record (and the
/// ZIP64 one) before `zip` parses it, which keeps every entry in memory (QA2 security #4: a
/// download of tiny records was tens of millions of entries and several GB in the background
/// watch). It must name at most `limits::FILES` entries in at most [`ZIP_DIRECTORY_BYTES`], and
/// each of its records must lie inside it. `None`: no end record (still being written).
fn zip_directory_fits(file: &mut std::fs::File) -> Option<bool> {
    const END: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];
    const END64: [u8; 4] = [0x50, 0x4b, 0x06, 0x06];
    const LOCATOR64: [u8; 4] = [0x50, 0x4b, 0x06, 0x07];
    const RECORD: [u8; 4] = [0x50, 0x4b, 0x01, 0x02];
    let u16_at = |b: &[u8], at: usize| u16::from_le_bytes([b[at], b[at + 1]]);
    let u32_at = |b: &[u8], at: usize| u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]]);
    let u64_at = |b: &[u8], at: usize| u64::from_le_bytes(b[at..at + 8].try_into().expect("8 bytes"));
    let size = file.metadata().ok()?.len();
    let tail_at = size.saturating_sub(22 + u64::from(u16::MAX));
    let tail = read_at(file, tail_at, (size - tail_at) as usize)?;
    // The last end record whose comment ends inside the file.
    let end = (0..=tail.len().checked_sub(22)?).rev().find(|&p| tail[p..p + 4] == END && p + 22 + usize::from(u16_at(&tail, p + 20)) <= tail.len())?;
    let end_at = tail_at + end as u64;
    let r = &tail[end..];
    let mut entries = u64::from(u16_at(r, 8).max(u16_at(r, 10)));
    let mut directory_size = u64::from(u32_at(r, 12));
    let mut directory_end = end_at;
    if u16_at(r, 8) == u16::MAX || u16_at(r, 10) == u16::MAX || u32_at(r, 12) == u32::MAX || u32_at(r, 16) == u32::MAX {
        // ZIP64: the locator just before the end record names the ZIP64 end record.
        let Some(locator) = end_at.checked_sub(20).and_then(|at| read_at(file, at, 20)).filter(|l| l[..4] == LOCATOR64) else { return Some(false) };
        let named = u64_at(&locator, 8);
        let found = [Some(named), end_at.checked_sub(20 + 56)].into_iter().flatten().find_map(|at| read_at(file, at, 56).filter(|r| r[..4] == END64).map(|r| (at, r)));
        let Some((at, record)) = found else { return Some(false) };
        entries = u64_at(&record, 24).max(u64_at(&record, 32));
        directory_size = u64_at(&record, 40);
        directory_end = at;
    }
    if entries > limits::FILES as u64 || directory_size > ZIP_DIRECTORY_BYTES {
        return Some(false);
    }
    // The directory lies just before its end record; each record (46 bytes, then its name, extra
    // field and comment) inside it.
    let Some(directory) = directory_end.checked_sub(directory_size).and_then(|at| read_at(file, at, directory_size as usize)) else { return Some(false) };
    let mut at = 0usize;
    for _ in 0..entries {
        let Some(h) = directory.get(at..at + 46).filter(|h| h[..4] == RECORD) else { return Some(false) };
        at += 46 + usize::from(u16_at(h, 28)) + usize::from(u16_at(h, 30)) + usize::from(u16_at(h, 32));
        if at > directory.len() {
            return Some(false);
        }
    }
    Some(true)
}

/// `len` bytes of `file` from `at`; none when they are not all there.
fn read_at(file: &mut std::fs::File, at: u64, len: usize) -> Option<Vec<u8>> {
    file.seek(SeekFrom::Start(at)).ok()?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf).ok()?;
    Some(buf)
}

/// Size and modification time of a file (`None`: gone, or not a file).
pub type Stat = Option<(u64, Option<SystemTime>)>;

fn stat(path: &Path) -> Stat {
    let m = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    Some((m.len(), m.modified().ok()))
}

struct Check {
    last: Stat,
    since: Instant,
    first: Instant,
    /// Classified at `last` without a result ("not yet"): due again after a change, or at this
    /// time.
    retry_at: Option<Instant>,
    /// The wait before the retry after the next one.
    backoff: Duration,
}

/// The files the watch waits on until they settle (no I/O of its own: tests drive the clock).
#[derive(Default)]
pub struct Tracker {
    checks: HashMap<PathBuf, Check>,
    /// Files looked at with a final verdict, by path, size and time: a later event about the same
    /// file (Spotlight, the quarantine flag a browser sets) does not announce it again.
    seen: HashSet<(PathBuf, u64, Option<SystemTime>)>,
}

impl Tracker {
    /// Something happened to `path`.
    pub fn note(&mut self, path: PathBuf, now: Instant) {
        if self.checks.len() >= MAX_CHECKS && !self.checks.contains_key(&path) {
            return;
        }
        self.checks.entry(path).or_insert(Check { last: None, since: now, first: now, retry_at: None, backoff: RETRY });
    }

    /// Whether files are waiting.
    pub fn is_empty(&self) -> bool {
        self.checks.is_empty()
    }

    /// The files that settled since the last call (each once per state of the file, and again
    /// after a growing wait while their verdict is "not yet").
    pub fn due(&mut self, now: Instant, stat: impl Fn(&Path) -> Stat) -> Vec<PathBuf> {
        let mut out = Vec::new();
        let seen = &self.seen;
        self.checks.retain(|path, c| {
            let s = stat(path);
            let Some((size, modified)) = s else { return false };
            if now.saturating_duration_since(c.first) >= GIVE_UP {
                return false;
            }
            if seen.contains(&(path.clone(), size, modified)) {
                return false;
            }
            if c.last != s {
                c.last = s;
                c.since = now;
                c.retry_at = None;
                c.backoff = RETRY;
            } else if size > 0 && c.retry_at.map_or(now.saturating_duration_since(c.since) >= SETTLE, |at| now >= at) {
                c.retry_at = Some(now + c.backoff);
                c.backoff = (c.backoff * 2).min(MAX_RETRY);
                out.push(path.clone());
            }
            true
        });
        out
    }

    /// The verdict on a file `due` gave out: found or refused files are done with.
    pub fn settle(&mut self, path: &Path, verdict: &Verdict, now_stat: Stat) {
        if matches!(verdict, Verdict::NotYet) {
            return;
        }
        self.checks.remove(path);
        if let Some((size, modified)) = now_stat {
            if self.seen.len() >= MAX_SEEN {
                self.seen.clear();
            }
            self.seen.insert((path.to_path_buf(), size, modified));
        }
    }
}

/// A running watch of one folder: dropping it stops the watcher, and with it the thread.
pub struct Running {
    _watcher: notify::RecommendedWatcher,
}

/// Starts watching `folder` (not its subfolders); `on_found` runs on the watch's own thread.
pub fn start(folder: &Path, catalog: &'static Catalog, on_found: impl Fn(Found) + Send + 'static) -> Result<Running, String> {
    let folder = folder.canonicalize().map_err(|e| e.to_string())?;
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let dir = folder.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if matches!(event.kind, EventKind::Access(_) | EventKind::Remove(_)) {
            return;
        }
        for path in event.paths {
            if path.parent() == Some(dir.as_path()) && is_candidate_name(&path) {
                let _ = tx.send(path);
            }
        }
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(&folder, RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;
    std::thread::Builder::new()
        .name("audiobook-watch".into())
        .spawn(move || follow(rx, |path| classify(path, catalog), on_found))
        .map_err(|e| e.to_string())?;
    Ok(Running { _watcher: watcher })
}

/// The watch's thread: collects the events, looks at settled files (`look`: [`classify`]), ends
/// with the watcher.
fn follow(rx: mpsc::Receiver<PathBuf>, look: impl Fn(&Path) -> Verdict, on_found: impl Fn(Found)) {
    let mut tracker = Tracker::default();
    loop {
        // Idle without waiting files: sleep until the next event.
        let first = if tracker.is_empty() { rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected) } else { rx.recv_timeout(TICK) };
        match first {
            Ok(path) => tracker.note(path, Instant::now()),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
        while let Ok(path) = rx.try_recv() {
            tracker.note(path, Instant::now());
        }
        for path in tracker.due(Instant::now(), stat) {
            // A panic in a reader (zip, MP4 boxes) must not end the watch while it still shows as
            // running: the file counts as no audiobook, and the watch goes on.
            let verdict = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| look(&path))).unwrap_or_else(|_| {
                log::error!("audiobook watch: looking at a file panicked; the watch goes on");
                Verdict::No
            });
            tracker.settle(&path, &verdict, stat(&path));
            if let Verdict::Found(f) = verdict {
                on_found(f);
            }
        }
    }
}

/// The folder's contents can be listed (macOS asks the user here, once, for the Downloads folder).
fn readable(folder: &Path) -> bool {
    std::fs::read_dir(folder).is_ok()
}

fn read_config(file: Option<&Path>) -> Config {
    file.and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_config(file: Option<&Path>, config: &Config) -> Result<(), String> {
    let file = file.ok_or("no app data folder")?;
    let tmp = file.with_extension("json.part");
    std::fs::write(&tmp, serde_json::to_vec(config).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, file).map_err(|e| e.to_string())
}

/// What the settings show.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchState {
    pub enabled: bool,
    /// A watcher runs now (`enabled` and started).
    pub running: bool,
    /// The folder exists and may be read (not in the sandbox without the entitlement).
    pub available: bool,
    pub offered: bool,
}

struct Inner {
    config: Config,
    running: Option<Running>,
    found: VecDeque<Found>,
}

/// The watch as app state (`install`).
pub struct Watch {
    file: Option<PathBuf>,
    folder: Option<PathBuf>,
    inner: Mutex<Inner>,
}

impl Watch {
    pub fn new(data_dir: Option<&Path>, folder: Option<PathBuf>) -> Watch {
        let file = data_dir.map(|d| d.join(FILE));
        let config = read_config(file.as_deref());
        Watch { file, folder, inner: Mutex::new(Inner { config, running: None, found: VecDeque::new() }) }
    }

    /// Whether the watch could run here, without reading the folder's contents outside the sandbox
    /// (macOS would ask for the Downloads folder before the user chose the watch).
    fn available(&self) -> bool {
        self.folder.as_deref().is_some_and(|f| if crate::sandbox::active() { readable(f) } else { f.is_dir() })
    }

    pub fn state(&self) -> WatchState {
        let g = self.inner.lock();
        WatchState { enabled: g.config.enabled, running: g.running.is_some(), available: self.available(), offered: g.config.offered }
    }

    /// Starts the watcher if it is turned on and not running.
    fn ensure<R: Runtime>(&self, app: &AppHandle<R>) {
        let mut g = self.inner.lock();
        if !g.config.enabled || g.running.is_some() {
            return;
        }
        let Some(folder) = self.folder.clone() else { return };
        let handle = app.clone();
        match start(&folder, Catalog::get(), move |f| announce(&handle, f)) {
            Ok(r) => {
                log::info!("audiobook watch: watching the Downloads folder");
                g.running = Some(r);
            }
            Err(e) => log::warn!("audiobook watch: not started: {e}"),
        }
    }

    /// Turns the watch on or off (stored); off stops the watcher at once.
    pub fn set<R: Runtime>(&self, app: &AppHandle<R>, enabled: bool) -> Result<WatchState, String> {
        if enabled && !self.folder.as_deref().is_some_and(readable) {
            return Err("[audiobook:watch] the Downloads folder cannot be read".into());
        }
        let stopped = {
            let mut g = self.inner.lock();
            let config = Config { enabled, offered: true };
            write_config(self.file.as_deref(), &config)?;
            g.config = config;
            if enabled { None } else { g.running.take() }
        };
        if stopped.is_some() {
            log::info!("audiobook watch: stopped");
        }
        drop(stopped);
        self.ensure(app);
        Ok(self.state())
    }

    /// True once: the watch is off, was never offered and could run. Marks it offered.
    pub fn offer(&self) -> bool {
        if !self.available() {
            return false;
        }
        let mut g = self.inner.lock();
        if g.config.enabled || g.config.offered {
            return false;
        }
        let config = Config { offered: true, ..g.config };
        if write_config(self.file.as_deref(), &config).is_err() {
            return false;
        }
        g.config = config;
        true
    }

    fn push(&self, f: Found) {
        let mut g = self.inner.lock();
        g.found.retain(|x| x.path != f.path);
        if g.found.len() >= MAX_FOUND {
            g.found.pop_front();
        }
        g.found.push_back(f);
    }

    /// The found audiobooks waiting for a window.
    pub fn take(&self) -> Vec<Found> {
        self.inner.lock().found.drain(..).collect()
    }
}

/// A found audiobook: approved for the import, queued, and announced to the focused (or first)
/// workspace window; with no window open it waits for the next one.
fn announce<R: Runtime>(app: &AppHandle<R>, f: Found) {
    crate::commands::approved::approve(&[PathBuf::from(&f.path)]);
    log::info!("audiobook watch: found {}", f.name);
    app.state::<Watch>().push(f);
    if let Some(label) = crate::windows::menu_target(app) {
        if let Err(e) = app.emit_to(label.as_str(), FOUND_EVENT, ()) {
            log::warn!("audiobook watch: not announced: {e}");
        }
    }
}

/// The folder to watch: the user's Downloads folder (debug builds: `SOZZINI_WATCH_DIR` if set).
fn watched_folder<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        if let Some(dir) = std::env::var_os("SOZZINI_WATCH_DIR").filter(|d| !d.is_empty()) {
            return Some(PathBuf::from(dir));
        }
    }
    app.path().download_dir().ok()
}

/// Manages the watch and starts it when it is turned on (called in `setup`).
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    let watch = Watch::new(app.path().app_data_dir().ok().as_deref(), watched_folder(app));
    app.manage(watch);
    app.state::<Watch>().ensure(app);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::budget::scaled;

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/audio").join(name)
    }

    /// The bundled catalogue with its first edition renamed to the tags of the synthetic MP3 set.
    fn catalog_with_mp3_set() -> &'static Catalog {
        static C: std::sync::OnceLock<Catalog> = std::sync::OnceLock::new();
        C.get_or_init(|| {
            let json = include_str!("../../data/audiobooks.json")
                .replacen("\"album\": \"Rakower Katechismus\"", "\"album\": \"Testbuch MP3-Satz\"", 1)
                .replacen("\"albumArtist\": \"Valentin Schmalz, Johannes Völkel, Hieronymus Moskorzowski\"", "\"albumArtist\": \"Testautor\"", 1);
            Catalog::parse(&json).expect("test catalogue")
        })
    }

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sozzini-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn follows_m4b_and_zip_files_only() {
        for (name, yes) in [("a.m4b", true), ("B.M4B", true), ("c.zip", true), ("d.mp3", false), ("e.m4b.part", false), ("f.m4b.crdownload", false), (".g.m4b", false), ("h", false)] {
            assert_eq!(is_candidate_name(Path::new(name)), yes, "{name}");
        }
    }

    #[test]
    fn an_m4b_is_found_with_its_tags_and_drm_or_other_files_are_not() {
        let c = Catalog::get();
        let Verdict::Found(f) = classify(&fixture("chapters.m4b"), c) else { panic!("chapters.m4b") };
        assert_eq!((f.name.as_str(), f.title.as_deref(), f.author.as_deref(), f.catalog_id), ("chapters.m4b", Some("Testbuch Kapitelspur"), Some("Testautor"), None));
        assert!(Path::new(&f.path).is_absolute());
        assert_eq!(classify(&fixture("drm-drms.m4b"), c), Verdict::No);
        assert_eq!(classify(&fixture("aax-brand.m4b"), c), Verdict::No);
        assert_eq!(classify(&fixture("chapters.mp3"), c), Verdict::No, "only .m4b and .zip are looked at");
        let d = scratch("classify");
        // Still being written: no moov yet, or only zeros so far.
        let half = std::fs::read(fixture("chapters.m4b")).unwrap();
        std::fs::write(d.join("cut.m4b"), &half[..half.len() / 2]).unwrap();
        std::fs::write(d.join("zeros.m4b"), vec![0u8; 4096]).unwrap();
        std::fs::write(d.join("empty.m4b"), b"").unwrap();
        std::fs::write(d.join("text.m4b"), b"%PDF-1.7 not audio").unwrap();
        for (name, v) in [("cut.m4b", Verdict::NotYet), ("zeros.m4b", Verdict::NotYet), ("empty.m4b", Verdict::NotYet), ("text.m4b", Verdict::No), ("missing.m4b", Verdict::NotYet)] {
            assert_eq!(classify(&d.join(name), c), v, "{name}");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_zip_is_found_only_when_its_audio_names_a_catalogue_edition() {
        let shop = catalog_with_mp3_set();
        let Verdict::Found(f) = classify(&fixture("book.zip"), shop) else { panic!("book.zip") };
        let first = shop.editions().next().unwrap();
        assert_eq!(f.catalog_id, Some(first.id()));
        assert_eq!(f.title.as_deref(), Some(first.edition.title.as_str()));
        assert_eq!(f.name, "book.zip");
        // The same archive against the real catalogue: a foreign MP3 set is not announced.
        assert_eq!(classify(&fixture("book.zip"), Catalog::get()), Verdict::No);
        for name in ["encrypted.zip", "nested.zip", "bomb.zip"] {
            assert_eq!(classify(&fixture(name), shop), Verdict::No, "{name}");
        }
        let d = scratch("zip");
        let zip = std::fs::read(fixture("book.zip")).unwrap();
        std::fs::write(d.join("half.zip"), &zip[..zip.len() / 2]).unwrap();
        assert_eq!(classify(&d.join("half.zip"), shop), Verdict::NotYet, "no central directory yet");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// QA2 security #4: the central directory's size is checked from the archive's end record
    /// before the directory is parsed. One of more entries than the watch looks at, or larger
    /// than they need, is never read into memory (tens of millions of tiny records were several
    /// GB in the background watch).
    #[test]
    fn a_zip_directory_too_large_for_the_watch_is_refused_before_it_is_read() {
        let shop = catalog_with_mp3_set();
        let d = scratch("zip-directory");
        let zip = std::fs::read(fixture("book.zip")).unwrap();
        let end = zip.windows(4).rposition(|w| w == [0x50, 0x4b, 0x05, 0x06]).expect("end record");
        let with = |at: usize, value: &[u8]| {
            let mut z = zip.clone();
            z[end + at..end + at + value.len()].copy_from_slice(value);
            z
        };
        let cases = [
            ("many.zip", with(8, &[[0xD1, 0x07], [0xD1, 0x07]].concat())),
            ("large.zip", with(12, &(64u32 << 20).to_le_bytes())),
            ("zip64.zip", with(8, &[0xFF; 12])),
        ];
        for (name, bytes) in &cases {
            std::fs::write(d.join(name), bytes).unwrap();
            assert_eq!(classify(&d.join(name), shop), Verdict::No, "{name}");
        }
        // A record that runs past the directory's declared size (a name of 60 KiB) is no
        // directory either.
        let first = end - u32::from_le_bytes(zip[end + 12..end + 16].try_into().unwrap()) as usize;
        assert_eq!(zip[first..first + 4], [0x50, 0x4b, 0x01, 0x02], "the directory lies before its end record");
        let mut long_name = zip.clone();
        long_name[first + 28..first + 30].copy_from_slice(&60_000u16.to_le_bytes());
        std::fs::write(d.join("long-name.zip"), &long_name).unwrap();
        assert_eq!(classify(&d.join("long-name.zip"), shop), Verdict::No);
        assert!(matches!(classify(&fixture("book.zip"), shop), Verdict::Found(_)));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_tags_of_an_archived_file_are_read_from_its_first_bytes() {
        let mp3 = std::fs::read(fixture("satz-1.mp3")).unwrap();
        let tags = probe::tags_in(mp3).unwrap();
        assert_eq!((tags.album.as_deref(), tags.album_artist.as_deref(), tags.title.as_deref()), (Some("Testbuch MP3-Satz"), Some("Testautor"), Some("Teil 1")));
        let m4b = std::fs::read(fixture("chapters.m4b")).unwrap();
        assert_eq!(probe::tags_in(m4b).unwrap().album.as_deref(), Some("Testbuch Kapitelspur"));
        assert_eq!(probe::tags_in(b"PK\x03\x04 not audio".to_vec()), None);
        assert_eq!(probe::tags_in(Vec::new()), None);
    }

    #[test]
    fn a_file_is_due_once_it_stopped_changing() {
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let p = PathBuf::from("/d/a.m4b");
        let size = std::cell::Cell::new(Some((10u64, None)));
        let mut t = Tracker::default();
        t.note(p.clone(), at(0));
        assert!(t.due(at(0), |_| size.get()).is_empty(), "first look: state recorded");
        size.set(Some((20, None)));
        assert!(t.due(at(1000), |_| size.get()).is_empty(), "still growing");
        assert!(t.due(at(2000), |_| size.get()).is_empty(), "settling");
        assert_eq!(t.due(at(2600), |_| size.get()), vec![p.clone()]);
        assert!(t.due(at(5000), |_| size.get()).is_empty(), "due once per state");
        // "Not yet": due again only after a change.
        t.settle(&p, &Verdict::NotYet, size.get());
        size.set(Some((30, None)));
        assert!(t.due(at(6000), |_| size.get()).is_empty());
        assert_eq!(t.due(at(7600), |_| size.get()), vec![p.clone()]);
        // Found: done with, and a later event about the same file announces nothing.
        t.settle(&p, &Verdict::No, size.get());
        assert!(t.is_empty());
        t.note(p.clone(), at(8000));
        assert!(t.due(at(8000), |_| size.get()).is_empty());
        assert!(t.is_empty(), "the same file in the same state is not looked at again");
        // Empty files wait, vanished ones are dropped, and nothing waits forever.
        let q = PathBuf::from("/d/b.m4b");
        t.note(q.clone(), at(0));
        assert!(t.due(at(0), |_| Some((0, None))).is_empty());
        assert!(t.due(at(5000), |_| Some((0, None))).is_empty(), "an empty file is never due");
        assert!(t.due(at(6000), |_| None).is_empty());
        assert!(t.is_empty(), "gone");
        t.note(q.clone(), at(0));
        let _ = t.due(at(0), |_| Some((0, None)));
        let _ = t.due(GIVE_UP.checked_add(Duration::from_secs(1)).map(|d| t0 + d).unwrap(), |_| Some((0, None)));
        assert!(t.is_empty(), "given up");
    }

    #[test]
    fn a_not_yet_file_is_looked_at_again_without_a_change() {
        // A lock released without a change of size or time (a virus scanner): retried after a
        // growing wait, at most MAX_RETRY apart.
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let p = PathBuf::from("/d/locked.m4b");
        let s = |_: &Path| Some((10u64, None));
        let mut t = Tracker::default();
        t.note(p.clone(), at(0));
        assert!(t.due(at(0), s).is_empty());
        assert_eq!(t.due(at(1500), s), vec![p.clone()]);
        t.settle(&p, &Verdict::NotYet, s(&p));
        assert!(t.due(at(6000), s).is_empty(), "not before the first wait");
        assert_eq!(t.due(at(6500), s), vec![p.clone()], "after 5 s");
        t.settle(&p, &Verdict::NotYet, s(&p));
        assert!(t.due(at(16_000), s).is_empty());
        assert_eq!(t.due(at(16_500), s), vec![p.clone()], "after 10 s");
        let mut last = 16_500;
        for _ in 0..6 {
            t.settle(&p, &Verdict::NotYet, s(&p));
            last = (last + 500..=last + 60_000).step_by(500).find(|&ms| !t.due(at(ms), s).is_empty()).expect("retried within a minute");
        }
        assert!(t.due(at(last + 59_000), s).is_empty(), "the wait stays at a minute");
        assert_eq!(t.due(at(last + 60_000), s), vec![p.clone()]);
        // Readable now: done with.
        t.settle(&p, &Verdict::No, s(&p));
        assert!(t.is_empty());
    }

    /// A reader that panics on one file leaves the watch running for the next.
    #[test]
    fn a_panic_while_looking_at_a_file_does_not_end_the_watch() {
        let d = scratch("panic");
        let (bad, good) = (d.join("bad.m4b"), d.join("good.m4b"));
        std::fs::write(&bad, b"bad").unwrap();
        std::fs::write(&good, b"good").unwrap();
        let (events, rx) = mpsc::channel();
        let (looked_tx, looked) = mpsc::channel();
        let (found_tx, found_rx) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            let look = move |path: &Path| {
                let _ = looked_tx.send(path.to_path_buf());
                if path.ends_with("bad.m4b") {
                    panic!("a reader bug");
                }
                Verdict::Found(Found { path: path.to_string_lossy().into_owned(), name: display_name(path), catalog_id: None, title: None, author: None })
            };
            follow(rx, look, move |f| {
                let _ = found_tx.send(f);
            });
        });
        events.send(bad.clone()).unwrap();
        assert_eq!(looked.recv_timeout(scaled(Duration::from_secs(10))).unwrap(), bad);
        let _ = events.send(good.clone());
        let f = found_rx.recv_timeout(scaled(Duration::from_secs(10))).expect("the watch goes on after a panic");
        assert_eq!(Path::new(&f.path), good);
        drop(events);
        thread.join().unwrap();
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_burst_of_files_is_bounded() {
        let t0 = Instant::now();
        let mut t = Tracker::default();
        for i in 0..(MAX_CHECKS + 10) {
            t.note(PathBuf::from(format!("/d/{i}.zip")), t0);
        }
        assert_eq!(t.checks.len(), MAX_CHECKS);
    }

    /// The real watcher: a synthetic M4B copied into a scratch folder is announced within 10 s;
    /// a text file and files of a subfolder are not; dropping the watch stops it.
    #[test]
    fn the_watcher_announces_a_new_audiobook_within_ten_seconds() {
        let d = scratch("live");
        std::fs::create_dir_all(d.join("sub")).unwrap();
        let (tx, rx) = mpsc::channel();
        let running = start(&d, Catalog::get(), move |f| {
            let _ = tx.send(f);
        })
        .expect("watcher");
        // FSEvents starts delivering shortly after the stream starts.
        std::thread::sleep(scaled(Duration::from_millis(300)));
        std::fs::write(d.join("notes.txt"), b"x").unwrap();
        std::fs::copy(fixture("chapters.m4b"), d.join("sub").join("deep.m4b")).unwrap();
        let t0 = Instant::now();
        std::fs::copy(fixture("chapters.m4b"), d.join("Neu – Hörbuch.m4b")).unwrap();
        let f = rx.recv_timeout(scaled(Duration::from_secs(10))).expect("announced within 10 s");
        assert!(t0.elapsed() < scaled(Duration::from_secs(10)));
        assert_eq!(f.title.as_deref(), Some("Testbuch Kapitelspur"));
        assert!(f.name.ends_with(".m4b") && f.name.starts_with("Neu"), "{}", f.name);
        assert!(rx.recv_timeout(Duration::from_secs(3)).is_err(), "nothing else: no subfolder, no repeat");
        drop(running);
        std::fs::copy(fixture("chapters.m4b"), d.join("after.m4b")).unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(4)).is_err(), "stopped with the watch");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_setting_is_stored_and_offered_once() {
        let d = scratch("config");
        let downloads = d.join("Downloads");
        std::fs::create_dir_all(&downloads).unwrap();
        let w = Watch::new(Some(&d), Some(downloads.clone()));
        assert_eq!(w.state(), WatchState { enabled: false, running: false, available: true, offered: false });
        assert!(w.offer(), "offered once");
        assert!(!w.offer(), "only once");
        assert!(Watch::new(Some(&d), Some(downloads.clone())).state().offered, "kept");
        assert_eq!(read_config(Some(&d.join(FILE))), Config { enabled: false, offered: true });
        // A folder that cannot be read (the sandbox without the entitlement): unavailable, never offered.
        let none = Watch::new(Some(&scratch("config-none")), Some(d.join("missing")));
        assert!(!none.state().available);
        assert!(!none.offer());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn found_files_wait_for_a_window_without_duplicates() {
        let w = Watch::new(None, None);
        let f = |p: &str| Found { path: p.into(), name: p.into(), catalog_id: None, title: None, author: None };
        w.push(f("/a.m4b"));
        w.push(f("/b.m4b"));
        w.push(f("/a.m4b"));
        assert_eq!(w.take().iter().map(|x| x.path.as_str()).collect::<Vec<_>>(), ["/b.m4b", "/a.m4b"]);
        assert!(w.take().is_empty());
        for i in 0..(MAX_FOUND + 5) {
            w.push(f(&format!("/{i}.m4b")));
        }
        assert_eq!(w.take().len(), MAX_FOUND);
    }
}
