//! Recording of the program (1.0.0 package K, `docs/livestream/PLAN.md` §12.2 and W11,
//! `docs/livestream/RECORDING.md`): the encoded H.264 and AAC chunks the session receives for the
//! stream are also written to fragmented MP4 files ([`super::fmp4`]); nothing is encoded twice.
//!
//! - One file per recorded output (the primary format, or both active formats side by side), each
//!   with the shared audio. Each file has its own writer thread with a queue bounded in fragments
//!   and bytes, so a slow disk never holds up the encoder or the stream (a fragment that does not
//!   fit is dropped and counted; only the last one waits, up to [`CLOSE_WAIT`]).
//! - A fragment ends at every key frame (2 s), so a crash or `kill -9` leaves a playable file up
//!   to the last fragment. A clean stop also writes the duration (`mehd`) and an index (`mfra`);
//!   a full disk cuts the file back to its last complete fragment and still writes the duration.
//! - A new decoder configuration (the lag fallback made the output smaller) closes the file and
//!   continues in a new part (`… (2).mp4`) at the next key frame.
//! - Pause drops everything until it resumes; the file then goes on at the next key frame with the
//!   timestamps shifted back, so the timeline has no gap.
//! - Free space is checked before the start ([`START_MIN_FREE`]) and every two seconds while
//!   recording: warned below [`LOW_FREE`], stopped cleanly below [`STOP_FREE`].
//!
//! Rust owns every path: the folder comes from the system dialog (or the default), file names
//! from the date and the sanitised show name; the window sees labels and ids only.

use std::fs::File;
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::flv;
use super::fmp4::{self, Audio, RandomAccess, Run, Sample, Video, AAC_FRAME_SAMPLES, VIDEO_TIMESCALE};
use super::session::{Entry, OutputFormat, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO};
use super::LiveError;

/// A recording does not start with less free space than this.
pub const START_MIN_FREE: u64 = 2 << 30;
/// While recording, less free space than this is reported as low …
pub const LOW_FREE: u64 = 5 << 30;
/// … and below this the recording stops (its files closed and playable).
pub const STOP_FREE: u64 = 1 << 30;
/// How often the writer looks at the free space.
const DISK_CHECK_EVERY: Duration = Duration::from_secs(2);
/// Audio timestamps closer than this to the end of the sound already laid down continue it.
const AUDIO_DRIFT_MS: i64 = 100;
/// How often written fragments are forced to the disk (power loss; a killed app loses nothing the
/// system already took).
const SYNC_EVERY: Duration = Duration::from_secs(10);
/// A fragment ends at the next key frame, or after this much media time …
const MAX_FRAGMENT_US: i64 = 4_000_000;
/// … or this many bytes of video.
const MAX_FRAGMENT_BYTES: usize = 24 << 20;
/// Fragments waiting for the disk per file (two minutes of 2-second fragments) …
const WRITE_QUEUE: usize = 64;
/// … and at most this many bytes of them: at 51 Mbit/s 64 fragments are about 800 MB, held in
/// memory while an external disk hangs.
const WRITE_QUEUE_BYTES: usize = 128 << 20;
/// A stop waits this long for all writers together to finish their files (the last fragments
/// included: they wait for room in a full queue up to then).
pub const CLOSE_WAIT: Duration = Duration::from_secs(5);
/// Files of one recording (one per encoded output).
pub const MAX_FILES: usize = 2;
/// Finished files remembered for "Show in Finder" (ids, never paths, reach the window).
const MAX_RECENT: usize = 16;
/// Characters of the show name in a file name.
const MAX_NAME_CHARS: usize = 60;
/// Folder of the default target, inside the system's video folder (`~/Movies` on macOS).
pub const DEFAULT_FOLDER_NAME: &str = "Socinus Studio";
/// Settings of the recording in the app data folder (the chosen folder).
const SETTINGS_FILE: &str = "live-record.json";

fn err(msg: impl Into<String>) -> LiveError {
    LiveError::Record(msg.into())
}

/// How free space is measured ([`free_space`]; tests put in their own).
pub type FreeFn = Arc<dyn Fn(&Path) -> Option<u64> + Send + Sync>;

/// What a writer writes a file to: a [`File`]; tests put in sinks that run full or stall.
trait Sink: Write + Seek + Send {
    fn sync_data(&mut self) -> std::io::Result<()>;
    fn sync_all(&mut self) -> std::io::Result<()>;
    fn set_len(&mut self, len: u64) -> std::io::Result<()>;
}

impl Sink for File {
    fn sync_data(&mut self) -> std::io::Result<()> {
        File::sync_data(self)
    }

    fn sync_all(&mut self) -> std::io::Result<()> {
        File::sync_all(self)
    }

    fn set_len(&mut self, len: u64) -> std::io::Result<()> {
        File::set_len(self, len)
    }
}

/// Creates the file of a part ([`create_file`]; tests put in their own).
type CreateFn = Arc<dyn Fn(&Path, &str, u32) -> std::io::Result<(Box<dyn Sink>, PathBuf)> + Send + Sync>;

// ---------------------------------------------------------------------------------------------
// Free space

/// Free bytes of the volume holding `dir` (for the user, i.e. without root's reserve).
pub fn free_space(dir: &Path) -> Option<u64> {
    #[cfg(debug_assertions)]
    if let Some(v) = qa_free_override() {
        return Some(v);
    }
    platform_free_space(dir)
}

#[cfg(unix)]
fn platform_free_space(dir: &Path) -> Option<u64> {
    crate::commands::fullbackup::space(dir).map(|(free, _)| free)
}

#[cfg(windows)]
fn platform_free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(directory: *const u16, free_to_caller: *mut u64, total: *mut u64, total_free: *mut u64) -> i32;
    }
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut free = 0u64;
    // SAFETY: `wide` is NUL-terminated; ULARGE_INTEGER is a u64; null pointers are allowed for the
    // values we do not want.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

#[cfg(not(any(unix, windows)))]
fn platform_free_space(_dir: &Path) -> Option<u64> {
    None
}

/// Debug builds with the QA hook (`qahook.rs`): `$SOZZINI_QA_DIR/live-record-free.txt` holds a
/// number of bytes that stands in for the free space while the file exists (low-disk tests).
#[cfg(debug_assertions)]
fn qa_free_override() -> Option<u64> {
    let dir = std::env::var_os("SOZZINI_QA_DIR")?;
    std::fs::read_to_string(Path::new(&dir).join("live-record-free.txt")).ok()?.trim().parse().ok()
}

/// Debug builds with the QA hook: `$SOZZINI_QA_DIR/live-record-folder.txt` names a folder that
/// "Choose folder …" takes instead of opening the system dialog (read once, then removed).
#[cfg(debug_assertions)]
pub fn qa_folder_override() -> Option<PathBuf> {
    let file = Path::new(&std::env::var_os("SOZZINI_QA_DIR")?).join("live-record-folder.txt");
    let text = std::fs::read_to_string(&file).ok()?;
    let _ = std::fs::remove_file(&file);
    Some(PathBuf::from(text.trim())).filter(|p| p.is_absolute())
}

// ---------------------------------------------------------------------------------------------
// Target folder and file names

#[derive(Debug, Default, Serialize, Deserialize)]
struct Settings {
    /// The folder the user chose; none = the default.
    folder: Option<PathBuf>,
}

fn load_settings(data_dir: &Path) -> Settings {
    crate::fileio::read_capped(&data_dir.join(SETTINGS_FILE), 64 * 1024).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// The folder recordings go to: the chosen one, else `<videos>/Socinus Studio`.
pub fn target_folder(data_dir: &Path, default: &Path) -> (PathBuf, bool) {
    match load_settings(data_dir).folder.filter(|p| p.is_absolute()) {
        Some(p) => (p, false),
        None => (default.to_path_buf(), true),
    }
}

/// Stores the chosen folder (`None`: back to the default).
pub fn set_folder(data_dir: &Path, folder: Option<&Path>) -> Result<(), LiveError> {
    if folder.is_some_and(|f| !f.is_absolute()) {
        return Err(err("folder must be absolute"));
    }
    std::fs::create_dir_all(data_dir)?;
    let bytes = serde_json::to_vec(&Settings { folder: folder.map(Path::to_path_buf) }).map_err(|e| err(e.to_string()))?;
    crate::fileio::write_durable(&data_dir.join(SETTINGS_FILE), &bytes)?;
    Ok(())
}

/// A folder as the window shows it: the home folder as `~`.
pub fn folder_label(folder: &Path) -> String {
    if let Some(home) = dirs::home_dir() {
        if let Ok(rest) = folder.strip_prefix(&home) {
            return if rest.as_os_str().is_empty() { "~".into() } else { format!("~{}{}", std::path::MAIN_SEPARATOR, rest.display()) };
        }
    }
    folder.display().to_string()
}

/// The show name as part of a file name: letters, digits and a few safe signs; others become
/// spaces; no leading dots; at most [`MAX_NAME_CHARS`]; `Live` when nothing is left.
pub fn sanitize_name(name: &str) -> String {
    let mapped: String = name.chars().map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | ',' | '(' | ')' | '\'' | '&' | '+' | '!') { c } else { ' ' }).collect();
    let words: Vec<&str> = mapped.split_whitespace().collect();
    let joined: String = words.join(" ").chars().take(MAX_NAME_CHARS).collect();
    let trimmed = joined.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if trimmed.is_empty() {
        "Live".into()
    } else {
        trimmed
    }
}

/// `2026-12-19 14-05-33` in local time (`utc_offset_min` east of UTC, from the window's clock).
pub fn date_label(unix_s: i64, utc_offset_min: i32) -> String {
    let offset = i64::from(utc_offset_min.clamp(-18 * 60, 18 * 60)) * 60;
    let t = unix_s + offset;
    let days = t.div_euclid(86_400);
    let secs = t.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {:02}-{:02}-{:02}", secs / 3600, secs % 3600 / 60, secs % 60)
}

fn gcd(a: u32, b: u32) -> u32 {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}

/// `16x9`, `9x16`, `1x1` for the usual sizes, else `1366x768`.
pub fn aspect_label(width: u32, height: u32) -> String {
    let g = gcd(width, height).max(1);
    let (w, h) = (width / g, height / g);
    if w <= 32 && h <= 32 {
        format!("{w}x{h}")
    } else {
        format!("{width}x{height}")
    }
}

/// File name of part `part` (1 = first) of a recording.
pub fn file_name(stem: &str, part: u32) -> String {
    if part <= 1 {
        format!("{stem}.mp4")
    } else {
        format!("{stem} ({part}).mp4")
    }
}

/// Creates the file of a part without overwriting anything: `name.mp4`, else `name - 2.mp4` ….
fn create_file(folder: &Path, stem: &str, part: u32) -> std::io::Result<(File, PathBuf)> {
    for n in 1..1000 {
        let name = if n == 1 { file_name(stem, part) } else { file_name(&format!("{stem} - {n}"), part) };
        let path = folder.join(&name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(f) => return Ok((f, path)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other("no free file name"))
}

/// [`create_file`] as the writer's [`CreateFn`].
fn create_sink(folder: &Path, stem: &str, part: u32) -> std::io::Result<(Box<dyn Sink>, PathBuf)> {
    create_file(folder, stem, part).map(|(file, path)| (Box::new(file) as Box<dyn Sink>, path))
}

// ---------------------------------------------------------------------------------------------
// Finished files ("Show in Finder")

/// A file a recording wrote.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedFile {
    /// Id for [`reveal_path`] (never the path).
    pub id: String,
    pub name: String,
    pub format: String,
    pub bytes: u64,
    pub duration_ms: u64,
    #[serde(skip)]
    path: PathBuf,
}

static RECENT: Mutex<Vec<RecordedFile>> = Mutex::new(Vec::new());

fn remember(files: &[RecordedFile]) {
    let mut recent = RECENT.lock();
    recent.extend(files.iter().cloned());
    let over = recent.len().saturating_sub(MAX_RECENT);
    recent.drain(..over);
}

/// Files of the recordings of this run, newest last.
pub fn recent() -> Vec<RecordedFile> {
    RECENT.lock().clone()
}

/// The path of a finished file by its id (only files this run wrote).
pub fn reveal_path(id: &str) -> Option<PathBuf> {
    RECENT.lock().iter().find(|f| f.id == id).map(|f| f.path.clone()).filter(|p| p.is_file())
}

fn new_id() -> String {
    use rand::RngCore;
    let mut b = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut b);
    hex::encode(b)
}

// ---------------------------------------------------------------------------------------------
// Writer thread: one file at a time (parts in a row), fragments in order.

enum Msg {
    /// Starts part `part` with this init segment.
    Open { part: u32, init: fmp4::Init },
    Fragment { bytes: Vec<u8>, sync_time: Option<u64>, end_ms: u64 },
    /// Closes the part (duration, index).
    Close,
}

/// Why a recording ended by itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StopReason {
    DiskFull,
    WriteError,
}

#[derive(Debug, Default)]
struct WriterState {
    bytes: u64,
    /// Name of the file being written.
    current: Option<String>,
    finished: Vec<RecordedFile>,
    error: Option<String>,
    stopped: Option<StopReason>,
    dropped: u64,
    /// Bytes of the fragments in the queue ([`WRITE_QUEUE_BYTES`]): booked by the sender, freed
    /// when the writer takes the fragment.
    queued: usize,
    /// Free bytes at the writer's last look ([`DISK_CHECK_EVERY`]); `None` until then or unknown.
    /// The status reads this: asking the volume can take seconds on a busy disk, and the status
    /// is read under the session lock that every `live_push` needs.
    free: Option<u64>,
}

struct OpenFile {
    file: Box<dyn Sink>,
    path: PathBuf,
    name: String,
    duration_at: u64,
    /// End of the last fragment written completely.
    pos: u64,
    end_ms: u64,
    points: Vec<RandomAccess>,
    /// A fragment write failed: the disk may hold part of it behind `pos`.
    torn: bool,
}

struct Writer {
    folder: PathBuf,
    stem: String,
    format: String,
    shared: Arc<Mutex<WriterState>>,
    free: FreeFn,
    create: CreateFn,
    file: Option<OpenFile>,
    last_check: Option<Instant>,
    last_sync: Instant,
}

impl Writer {
    fn run(mut self, rx: Receiver<Msg>) {
        self.check_disk(true);
        loop {
            // The disk is looked at while nothing comes too (paused, or waiting for a key frame).
            let msg = match rx.recv_timeout(DISK_CHECK_EVERY) {
                Ok(msg) => msg,
                Err(RecvTimeoutError::Timeout) => {
                    if self.shared.lock().stopped.is_none() {
                        self.check_disk(false);
                    }
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => break,
            };
            let stopped = {
                let mut s = self.shared.lock();
                // The fragment left the queue: its bytes no longer count against the budget.
                if let Msg::Fragment { bytes, .. } = &msg {
                    s.queued = s.queued.saturating_sub(bytes.len());
                }
                s.stopped.is_some()
            };
            if stopped {
                continue;
            }
            let result = match msg {
                Msg::Open { part, init } => self.close().and_then(|()| self.open(part, &init)),
                Msg::Fragment { bytes, sync_time, end_ms } => self.write(&bytes, sync_time, end_ms),
                Msg::Close => self.close(),
            };
            if let Err(e) = result {
                log::warn!("live: recording {}: {e}", self.format);
                let _ = self.close();
                let mut s = self.shared.lock();
                s.error = Some(e.to_string());
                s.stopped = Some(StopReason::WriteError);
                continue;
            }
            self.check_disk(false);
        }
        // The recording was dropped (window closed, app exit): close what is open.
        if let Err(e) = self.close() {
            log::warn!("live: recording {}: {e}", self.format);
        }
    }

    fn open(&mut self, part: u32, init: &fmp4::Init) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.folder)?;
        let (mut file, path) = (self.create)(&self.folder, &self.stem, part)?;
        file.write_all(&init.bytes)?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        log::info!("live: recording {} to a new file (part {part})", self.format);
        {
            let mut s = self.shared.lock();
            s.bytes += init.bytes.len() as u64;
            s.current = Some(name.clone());
        }
        self.file = Some(OpenFile { file, path, name, duration_at: init.duration_at as u64, pos: init.bytes.len() as u64, end_ms: 0, points: Vec::new(), torn: false });
        self.check_disk(true);
        Ok(())
    }

    fn write(&mut self, bytes: &[u8], sync_time: Option<u64>, end_ms: u64) -> std::io::Result<()> {
        let Some(f) = self.file.as_mut() else { return Ok(()) };
        if let Err(e) = f.file.write_all(bytes) {
            f.torn = true;
            return Err(e);
        }
        // Indexed only once the disk took all of it (a fragment cut off by `close` is not).
        if let Some(time) = sync_time {
            f.points.push(RandomAccess { time, moof_offset: f.pos });
        }
        f.pos += bytes.len() as u64;
        f.end_ms = f.end_ms.max(end_ms);
        self.shared.lock().bytes += bytes.len() as u64;
        if self.last_sync.elapsed() >= SYNC_EVERY {
            f.file.sync_data()?;
            self.last_sync = Instant::now();
        }
        Ok(())
    }

    /// Finishes the open file: index at the end, duration into `mehd`, synced. A fragment the
    /// disk took only in part (it ran full, a write failed) is cut off first. The duration and the
    /// sync come even when the index does not fit, so the file stays playable and counts as
    /// finished; the first error is returned.
    ///
    /// The file is cut back only after a failed write: some mounts (network, FUSE) refuse to
    /// truncate, and cutting on every close made each close there an error without an index.
    fn close(&mut self) -> std::io::Result<()> {
        let Some(mut f) = self.file.take() else { return Ok(()) };
        self.shared.lock().current = None;
        let mfra = fmp4::mfra(&f.points);
        let pos = f.pos;
        let cut = if f.torn { f.file.set_len(pos) } else { Ok(()) };
        let indexed = cut.and_then(|()| f.file.seek(SeekFrom::Start(pos))).and_then(|_| f.file.write_all(&mfra));
        if indexed.is_err() {
            // Half an index goes too: the file ends after its last fragment.
            let _ = f.file.set_len(pos);
        }
        let patched = f.file.seek(SeekFrom::Start(f.duration_at)).and_then(|_| f.file.write_all(&f.end_ms.to_be_bytes()));
        let synced = f.file.sync_all();
        let index_len = if indexed.is_ok() { mfra.len() as u64 } else { 0 };
        let mut s = self.shared.lock();
        s.bytes += index_len;
        s.finished.push(RecordedFile { id: new_id(), name: f.name, format: self.format.clone(), bytes: pos + index_len, duration_ms: f.end_ms, path: f.path });
        indexed.and(patched).and(synced)
    }

    /// Every [`DISK_CHECK_EVERY`] (or now): free space, the low mark, the stop mark.
    fn check_disk(&mut self, now: bool) {
        if !now && self.last_check.is_some_and(|t| t.elapsed() < DISK_CHECK_EVERY) {
            return;
        }
        self.last_check = Some(Instant::now());
        let free = (self.free)(&self.folder);
        self.shared.lock().free = free;
        if free.is_some_and(|f| f < STOP_FREE) {
            log::warn!("live: recording {} stopped: less than {} MB free", self.format, STOP_FREE >> 20);
            if let Err(e) = self.close() {
                self.shared.lock().error = Some(e.to_string());
            }
            self.shared.lock().stopped = Some(StopReason::DiskFull);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Feeding one file from the session's entries

/// Samples of one track waiting for the next fragment.
#[derive(Debug, Default)]
struct Pending {
    samples: Vec<Sample>,
    data: Vec<u8>,
    first: u64,
    /// Decode time of the last sample (its duration is set when the next one arrives).
    last: Option<u64>,
}

impl Pending {
    fn push(&mut self, dts: u64, data: &[u8], sync: bool) {
        if self.samples.is_empty() {
            self.first = dts;
        }
        self.samples.push(Sample { duration: 0, size: data.len() as u32, sync });
        self.data.extend_from_slice(data);
        self.last = Some(dts);
    }

    /// Sets the duration of the last sample to reach `dts`.
    fn reach(&mut self, dts: u64) {
        if let (Some(s), Some(last)) = (self.samples.last_mut(), self.last) {
            s.duration = u32::try_from(dts.saturating_sub(last)).unwrap_or(u32::MAX);
        }
    }

    /// The last sample's duration if still open; the decode time after the last sample.
    fn finish(&mut self, nominal: u32) -> u64 {
        if let Some(s) = self.samples.last_mut() {
            if s.duration == 0 {
                s.duration = nominal;
            }
        }
        self.first + self.samples.iter().map(|s| u64::from(s.duration)).sum::<u64>()
    }

    fn span(&self) -> u64 {
        self.last.map_or(0, |l| l - self.first)
    }

    fn clear(&mut self) {
        self.samples.clear();
        self.data.clear();
        self.last = None;
    }
}

/// Microseconds of `units` at `scale` per second, saturating: one huge timestamp gap (a broken page;
/// batches allow up to i64::MAX / 2 µs) cuts the fragment instead of overflowing (QA2 #8).
fn span_us(units: u64, scale: u32) -> i64 {
    (u128::from(units) * 1_000_000 / u128::from(scale.max(1))).min(i64::MAX as u128) as i64
}

/// An open part (file) of a recorded output.
struct Part {
    /// Adjusted microseconds of decode time 0.
    origin_us: i64,
    video: Video,
    audio: Option<Audio>,
    /// The init segment went to the writer (with the first fragment).
    opened: bool,
    sequence: u32,
    v: Pending,
    a: Pending,
    /// Last video frame interval (90 kHz), for the duration of the last frame of a fragment.
    v_delta: u32,
    /// Decode time after the last written video and audio sample.
    v_end: u64,
    a_end: Option<u64>,
    /// Adjusted microseconds of the last video frame.
    last_video_us: i64,
}

impl Part {
    fn video_dts(&self, adj_us: i64) -> u64 {
        (((adj_us - self.origin_us).max(0) as i128 * i128::from(VIDEO_TIMESCALE) + 500_000) / 1_000_000) as u64
    }

    fn audio_dts(&self, adj_us: i64, rate: u32) -> u64 {
        (((adj_us - self.origin_us).max(0) as i128 * i128::from(rate) + 500_000) / 1_000_000) as u64
    }

    /// Media time written so far, in microseconds.
    fn written_us(&self) -> i64 {
        let v = self.v_end as i128 * 1_000_000 / i128::from(VIDEO_TIMESCALE);
        let a = match (&self.audio, self.a_end) {
            (Some(audio), Some(end)) => end as i128 * 1_000_000 / i128::from(audio.sample_rate.max(1)),
            _ => 0,
        };
        v.max(a) as i64
    }
}

/// What one output of the session is recorded with.
#[derive(Debug, Clone)]
pub struct FileSpec {
    pub format: OutputFormat,
    /// Batch track of its video.
    pub track: u8,
    /// Encoded size and rate (the size is read from the SPS; this is the fallback).
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_kbps: u32,
}

/// Audio settings of the session (the AudioSpecificConfig decides; these are the fallback).
#[derive(Debug, Clone, Copy)]
pub struct AudioSpec {
    pub sample_rate: u32,
    pub channels: u16,
    pub kbps: u32,
}

/// The recorder of one output: entries in, fragments to its writer.
struct FileRecorder {
    spec: FileSpec,
    audio_spec: AudioSpec,
    avcc: Option<Vec<u8>>,
    audio: Option<Audio>,
    part: Option<Part>,
    parts: u32,
    /// Microseconds the timeline was shifted back by pauses.
    shift_us: i64,
    /// Resuming: the next key frame continues the open part.
    resuming: bool,
    /// Media time of the parts already closed.
    closed_us: i64,
    tx: Option<SyncSender<Msg>>,
    /// An `Open` the full queue did not take. It goes before anything else; the fragments of its
    /// part are dropped until it went (they would land in the previous file, whose init segment
    /// may describe another frame size).
    pending_open: Option<Msg>,
    /// Closing ([`FileRecorder::close`]): until then a full queue is waited on, not given up.
    closing_by: Option<Instant>,
    shared: Arc<Mutex<WriterState>>,
    thread: Option<JoinHandle<()>>,
}

impl FileRecorder {
    fn new(spec: FileSpec, audio_spec: AudioSpec, folder: PathBuf, stem: String, free: FreeFn, create: CreateFn) -> Result<FileRecorder, LiveError> {
        let shared = Arc::new(Mutex::new(WriterState::default()));
        let (tx, rx) = sync_channel(WRITE_QUEUE);
        let writer = Writer { folder, stem, format: spec.format.as_str().to_string(), shared: shared.clone(), free, create, file: None, last_check: None, last_sync: Instant::now() };
        let thread = std::thread::Builder::new().name(format!("live-rec-{}", spec.format.as_str())).spawn(move || writer.run(rx)).map_err(LiveError::Io)?;
        Ok(FileRecorder { spec, audio_spec, avcc: None, audio: None, part: None, parts: 0, shift_us: 0, resuming: false, closed_us: 0, tx: Some(tx), pending_open: None, closing_by: None, shared, thread: Some(thread) })
    }

    fn stopped(&self) -> bool {
        self.shared.lock().stopped.is_some()
    }

    fn nominal_video_delta(&self) -> u32 {
        (f64::from(VIDEO_TIMESCALE) / self.spec.fps.max(1.0)).round() as u32
    }

    /// Hands `msg` to the writer, while recording without waiting. A full queue (slow disk: [`WRITE_QUEUE`]
    /// messages or [`WRITE_QUEUE_BYTES`] of fragments) drops fragments and counts them, so the
    /// panel shows the gap. A part's `Open` is kept and sent later together with the first
    /// fragment that starts with a key frame (a file must not begin without one), a `Close` may go
    /// (the next `Open` or the end closes the file just the same). While closing, a full queue is
    /// waited on up to the deadline ([`FileRecorder::close`]), so the last fragment is not lost.
    fn send(&mut self, msg: Msg) {
        let Some(tx) = &self.tx else { return };
        // Every `Open` waits for its part's first key fragment and goes only once that fragment's
        // bytes are booked: queued on its own it booked nothing, the fragment could then miss the
        // byte budget, and the file began without a key frame. A newer part replaces one that
        // never reached the disk.
        if matches!(msg, Msg::Open { .. }) {
            self.pending_open = Some(msg);
            return;
        }
        let len = match &msg {
            Msg::Fragment { bytes, .. } => bytes.len(),
            _ => 0,
        };
        // A fragment books its bytes first; one over the budget is dropped as by a full queue (a
        // pending `Open` waits on).
        if !self.reserve(len) {
            self.dropped_fragment();
            return;
        }
        if let Some(open) = self.pending_open.take() {
            match msg {
                // Nothing of the part reached the disk: nothing to open or close.
                Msg::Close => return,
                // The part's file would begin without a key frame: wait for one.
                Msg::Fragment { sync_time: None, .. } => {
                    self.unreserve(len);
                    self.pending_open = Some(open);
                    self.dropped_fragment();
                    return;
                }
                // A key fragment (an `Open` never gets here).
                _ => match self.put(tx, open) {
                    Ok(()) => {}
                    Err(TrySendError::Full(open)) => {
                        self.unreserve(len);
                        self.pending_open = Some(open);
                        self.dropped_fragment();
                        return;
                    }
                    Err(TrySendError::Disconnected(_)) => {
                        self.unreserve(len);
                        return;
                    }
                },
            }
        }
        match self.put(tx, msg) {
            Err(TrySendError::Full(Msg::Fragment { .. })) => {
                self.unreserve(len);
                self.dropped_fragment();
            }
            // The writer is gone (it panicked): what it never takes must not stay booked.
            Err(TrySendError::Disconnected(_)) => self.unreserve(len),
            // Taken, or a `Close` the full queue did not take.
            _ => {}
        }
    }

    /// While closing, before the deadline and with the writer still running: waits a moment for
    /// it and says so; else false at once. A writer that ended (a panic) never frees the queue,
    /// so the stop must not wait the whole [`CLOSE_WAIT`] for it.
    fn wait_for_writer(&self) -> bool {
        if !self.closing_by.is_some_and(|until| Instant::now() < until) || self.thread.as_ref().is_some_and(JoinHandle::is_finished) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(10));
        true
    }

    /// Books `len` bytes of the queue's budget ([`WRITE_QUEUE_BYTES`]); false when they do not fit.
    fn reserve(&self, len: usize) -> bool {
        loop {
            {
                let mut s = self.shared.lock();
                if s.queued + len <= WRITE_QUEUE_BYTES {
                    s.queued += len;
                    return true;
                }
            }
            if !self.wait_for_writer() {
                return false;
            }
        }
    }

    /// Gives back bytes booked for a fragment the queue did not take.
    fn unreserve(&self, len: usize) {
        let mut s = self.shared.lock();
        s.queued = s.queued.saturating_sub(len);
    }

    /// `try_send`; while closing, a full queue is waited on until the deadline.
    fn put(&self, tx: &SyncSender<Msg>, mut msg: Msg) -> Result<(), TrySendError<Msg>> {
        loop {
            match tx.try_send(msg) {
                Err(TrySendError::Full(back)) if self.wait_for_writer() => msg = back,
                other => return other,
            }
        }
    }

    fn dropped_fragment(&self) {
        self.shared.lock().dropped += 1;
        log::warn!("live: recording {}: the disk is too slow, a fragment was dropped", self.spec.format.as_str());
    }

    fn video_config(&mut self, avcc: &[u8]) {
        if flv::check_avcc(avcc).is_err() || self.avcc.as_deref() == Some(avcc) {
            return;
        }
        // Another configuration (smaller after the lag fallback): this file ends, a new part
        // starts at the next key frame.
        self.close_part();
        self.avcc = Some(avcc.to_vec());
    }

    fn audio_config(&mut self, description: &[u8]) {
        let Ok(asc) = flv::audio_specific_config(description) else { return };
        let (rate, channels) = asc_params(&asc).unwrap_or((self.audio_spec.sample_rate, self.audio_spec.channels));
        let audio = Audio { asc, sample_rate: rate, channels, kbps: self.audio_spec.kbps };
        if self.audio.as_ref() == Some(&audio) {
            return;
        }
        if self.part.as_ref().is_some_and(|p| p.audio.is_some() || p.opened) {
            self.close_part();
        }
        self.audio = Some(audio);
    }

    fn video(&mut self, ts_us: i64, key: bool, data: &[u8], paused: bool) {
        if paused || self.stopped() {
            return;
        }
        if self.resuming {
            if !key {
                return;
            }
            self.resuming = false;
            if let Some(p) = &self.part {
                // The key frame continues the timeline where the last frame ended.
                let end_us = p.last_video_us + i64::from(p.v_delta) * 1_000_000 / i64::from(VIDEO_TIMESCALE);
                self.shift_us = ts_us - end_us;
            }
        }
        let adj = ts_us - self.shift_us;
        if self.part.is_none() {
            let Some(avcc) = self.avcc.clone().filter(|_| key) else { return };
            let (width, height) = fmp4::avcc_size(&avcc).unwrap_or((self.spec.width, self.spec.height));
            self.parts += 1;
            self.part = Some(Part {
                origin_us: adj,
                video: Video { avcc, width, height },
                audio: self.audio.clone(),
                opened: false,
                sequence: 1,
                v: Pending::default(),
                a: Pending::default(),
                v_delta: self.nominal_video_delta(),
                v_end: 0,
                a_end: None,
                last_video_us: adj,
            });
        }
        let Some(p) = self.part.as_mut() else { return };
        // Never back in time, never over what a fragment already holds.
        let floor = p.v.last.map_or(p.v_end, |l| (l + 1).max(p.v_end));
        let dts = p.video_dts(adj).max(floor);
        if let Some(last) = p.v.last {
            p.v_delta = u32::try_from(dts - last).unwrap_or(p.v_delta).max(1);
            p.v.reach(dts);
        }
        let long = span_us(p.v.span(), VIDEO_TIMESCALE) >= MAX_FRAGMENT_US || p.v.data.len() >= MAX_FRAGMENT_BYTES;
        let cut = !p.v.samples.is_empty() && (key || long);
        if cut {
            self.flush();
        }
        let Some(p) = self.part.as_mut() else { return };
        p.v.push(dts, data, key);
        p.last_video_us = adj;
    }

    fn audio(&mut self, ts_us: i64, data: &[u8], paused: bool) {
        if paused || self.resuming || self.stopped() {
            return;
        }
        let adj = ts_us - self.shift_us;
        let Some(p) = self.part.as_mut() else { return };
        if p.audio.is_none() && !p.opened {
            // The audio configuration arrived after the part's first video frame.
            p.audio = self.audio.clone();
        }
        let Some(rate) = p.audio.as_ref().map(|a| a.sample_rate) else { return };
        if adj < p.origin_us {
            return;
        }
        let incoming = p.audio_dts(adj, rate);
        // AAC frames are laid end to end (1024 samples each): the encoder's timestamps jitter by
        // up to a frame. They move the timeline only when they drift further than
        // `AUDIO_DRIFT_MS` from it: later is a real gap (kept as a longer sample), earlier means
        // more sound than time, and the frame is dropped.
        let next = p.a.last.map(|l| l + u64::from(AAC_FRAME_SAMPLES)).or(p.a_end);
        let dts = match next {
            None => incoming,
            Some(next) => {
                let drift = incoming as i64 - next as i64;
                let tolerance = i64::from(rate) * AUDIO_DRIFT_MS / 1000;
                if drift < -tolerance {
                    return;
                }
                if drift > tolerance {
                    incoming
                } else {
                    next
                }
            }
        };
        if p.a.last.is_some() {
            p.a.reach(dts);
        }
        p.a.push(dts, data, true);
        // No video for a while (the output was stopped): the sound goes on in its own fragments.
        let long = span_us(p.a.span(), rate) >= MAX_FRAGMENT_US;
        if long {
            self.flush();
        }
    }

    /// Writes the pending samples as one fragment (with the init segment before the first).
    fn flush(&mut self) {
        let Some(p) = self.part.as_mut() else { return };
        if p.v.samples.is_empty() && p.a.samples.is_empty() {
            return;
        }
        let open = (!p.opened).then(|| fmp4::init_segment(&p.video, p.audio.as_ref()));
        p.opened = true;
        let v_end = if p.v.samples.is_empty() { p.v_end } else { p.v.finish(p.v_delta) };
        let a_end = if p.a.samples.is_empty() { p.a_end } else { Some(p.a.finish(AAC_FRAME_SAMPLES)) };
        let sync_time = p.v.samples.first().filter(|s| s.sync).map(|_| p.v.first);
        let mut runs = Vec::with_capacity(2);
        if !p.v.samples.is_empty() {
            runs.push(Run { track: fmp4::VIDEO_TRACK, base_time: p.v.first, samples: &p.v.samples, data: &p.v.data });
        }
        if p.audio.is_some() && !p.a.samples.is_empty() {
            runs.push(Run { track: fmp4::AUDIO_TRACK, base_time: p.a.first, samples: &p.a.samples, data: &p.a.data });
        }
        let bytes = fmp4::fragment(p.sequence, &runs);
        p.sequence += 1;
        p.v_end = v_end;
        p.a_end = a_end;
        p.v.clear();
        p.a.clear();
        let end_ms = (p.written_us() / 1000).max(0) as u64;
        let part = self.parts;
        if let Some(init) = open {
            self.send(Msg::Open { part, init });
        }
        self.send(Msg::Fragment { bytes, sync_time, end_ms });
    }

    /// Flushes and closes the open part (a new one starts at the next key frame).
    fn close_part(&mut self) {
        self.flush();
        if let Some(p) = self.part.take() {
            self.closed_us += p.written_us();
            if p.opened {
                self.send(Msg::Close);
            }
        }
    }

    /// Pause: what is pending is written now; nothing is taken until resuming.
    fn pause(&mut self) {
        self.flush();
    }

    fn resume(&mut self) {
        self.resuming = self.part.is_some();
    }

    fn elapsed_us(&self) -> i64 {
        let open = self.part.as_ref().map_or(0, |p| {
            let pending = p.v.last.map_or(0, |l| (l as i128 * 1_000_000 / i128::from(VIDEO_TIMESCALE)) as i64);
            p.written_us().max(pending)
        });
        self.closed_us + open
    }

    /// Closes the file: the last fragment waits for room in the queue up to `until` (a slow disk);
    /// only then is it dropped and counted. The writer finishes the file on its own
    /// ([`FileRecorder::join`]).
    fn close(&mut self, until: Instant) {
        self.closing_by = Some(until);
        self.close_part();
        self.tx = None;
    }

    /// Waits up to `until` for the writer; the files it finished.
    fn join(&mut self, until: Instant) -> Vec<RecordedFile> {
        if let Some(t) = self.thread.take() {
            while !t.is_finished() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(10));
            }
            if t.is_finished() {
                let _ = t.join();
            } else {
                log::warn!("live: recording {}: the writer is still closing its file", self.spec.format.as_str());
            }
        }
        std::mem::take(&mut self.shared.lock().finished)
    }
}

/// Sample rate and channels of an AAC AudioSpecificConfig.
pub fn asc_params(asc: &[u8]) -> Option<(u32, u16)> {
    const RATES: [u32; 13] = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8000, 7350];
    let bits = u32::from_be_bytes([*asc.first()?, *asc.get(1)?, asc.get(2).copied().unwrap_or(0), asc.get(3).copied().unwrap_or(0)]);
    let mut pos = 5;
    if bits >> 27 == 31 {
        pos += 6;
    }
    let index = (bits >> (32 - pos - 4)) & 0x0F;
    if index == 0x0F {
        return None;
    }
    let rate = *RATES.get(index as usize)?;
    let channels = ((bits >> (32 - pos - 8)) & 0x0F) as u16;
    (channels > 0).then_some((rate, channels))
}

// ---------------------------------------------------------------------------------------------
// A recording: the files of one start, fed by the session

/// What to record, from `live_record_start`.
#[derive(Debug, Clone)]
pub struct RecordSpec {
    pub files: Vec<FileSpec>,
    pub audio: AudioSpec,
    pub folder: PathBuf,
    /// File name without the extension, sanitised (`<date> <time> <show>`).
    pub stem: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordState {
    /// Waiting for the first key frame (or for one after resuming).
    Waiting,
    Recording,
    Paused,
    /// Ended by itself (`reason`); the window stops it to collect the files.
    Stopped,
}

/// One file of a running recording.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordFileStatus {
    pub format: String,
    /// Name of the file being written (none before the first fragment).
    pub name: Option<String>,
    pub part: u32,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStatus {
    pub state: RecordState,
    pub reason: Option<StopReason>,
    /// The writer's error (with the file name, never a folder path from elsewhere).
    pub error: Option<String>,
    /// Recorded media time (pauses left out).
    pub elapsed_ms: u64,
    pub bytes: u64,
    pub free_bytes: Option<u64>,
    /// Until the stop mark at the current data rate.
    pub remaining_s: Option<u64>,
    pub low_disk: bool,
    /// Fragments the disk could not take in time.
    pub dropped_fragments: u64,
    pub folder: String,
    pub files: Vec<RecordFileStatus>,
}

pub struct Recording {
    files: Vec<FileRecorder>,
    folder: PathBuf,
    started: Instant,
    paused: bool,
    /// Data rate the outputs were set to (bytes per second), until one is measured.
    nominal_rate: u64,
}

impl Recording {
    /// Starts the writer threads; files are created with the first fragment.
    pub fn new(spec: RecordSpec) -> Result<Recording, LiveError> {
        Recording::with_free(spec, Arc::new(free_space))
    }

    /// [`Recording::new`] with another measure of the free space (tests).
    pub fn with_free(spec: RecordSpec, free: FreeFn) -> Result<Recording, LiveError> {
        Recording::with_io(spec, free, Arc::new(create_sink))
    }

    /// [`Recording::with_free`] writing to other sinks than files (tests: a disk that runs full
    /// or stalls).
    fn with_io(spec: RecordSpec, free: FreeFn, create: CreateFn) -> Result<Recording, LiveError> {
        if spec.files.is_empty() || spec.files.len() > MAX_FILES {
            return Err(err("one or two files"));
        }
        let several = spec.files.len() > 1;
        let nominal_rate = spec.files.iter().map(|f| u64::from(f.video_kbps + spec.audio.kbps) * 125).sum();
        let mut files = Vec::new();
        for f in spec.files {
            let stem = if several { format!("{} {}", spec.stem, aspect_label(f.width, f.height)) } else { spec.stem.clone() };
            files.push(FileRecorder::new(f, spec.audio, spec.folder.clone(), stem, free.clone(), create.clone())?);
        }
        Ok(Recording { files, folder: spec.folder, started: Instant::now(), paused: false, nominal_rate })
    }

    /// Video tracks of the session this recording takes (one per file).
    pub fn tracks(&self) -> Vec<(OutputFormat, u8)> {
        self.files.iter().map(|f| (f.spec.format.clone(), f.spec.track)).collect()
    }

    /// Decoder configurations the session already had (it sends each only when it changes).
    pub fn configs(&mut self, configs: &[(u8, &[u8])]) {
        for (track, data) in configs {
            self.config(*track, data);
        }
    }

    fn config(&mut self, track: u8, data: &[u8]) {
        for f in &mut self.files {
            if track == TRACK_AUDIO {
                f.audio_config(data);
            } else if track == f.spec.track {
                f.video_config(data);
            }
        }
    }

    /// Takes a batch the session accepted (entries sorted by time).
    pub fn feed(&mut self, entries: &[Entry<'_>]) {
        for e in entries {
            if e.flags & FLAG_CONFIG != 0 {
                self.config(e.track, e.data);
                continue;
            }
            let paused = self.paused;
            for f in &mut self.files {
                if e.track == TRACK_AUDIO {
                    f.audio(e.ts_us, e.data, paused);
                } else if e.track == f.spec.track {
                    f.video(e.ts_us, e.flags & FLAG_KEY != 0, e.data, paused);
                }
            }
        }
    }

    /// Pauses or resumes; true when the encoder must send a key frame (resuming).
    pub fn set_paused(&mut self, paused: bool) -> bool {
        if paused == self.paused {
            return false;
        }
        self.paused = paused;
        for f in &mut self.files {
            if paused {
                f.pause();
            } else {
                f.resume();
            }
        }
        !paused
    }

    pub fn paused(&self) -> bool {
        self.paused
    }

    /// Only reads what the writers measured: no system call, so it is cheap under the session lock.
    pub fn status(&self) -> RecordStatus {
        let mut bytes = 0;
        let mut free: Option<u64> = None;
        let mut dropped = 0;
        let mut reason = None;
        let mut error = None;
        let mut files = Vec::new();
        for f in &self.files {
            let s = f.shared.lock();
            bytes += s.bytes;
            dropped += s.dropped;
            free = match (free, s.free) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            reason = reason.or(s.stopped);
            error = error.or_else(|| s.error.clone());
            files.push(RecordFileStatus { format: f.spec.format.as_str().to_string(), name: s.current.clone().or_else(|| s.finished.last().map(|x| x.name.clone())), part: f.parts, bytes: s.bytes });
        }
        let low = free.is_some_and(|f| f < LOW_FREE);
        let elapsed_us = self.files.first().map_or(0, FileRecorder::elapsed_us).max(0);
        let measured = (elapsed_us > 5_000_000).then(|| (bytes as u128 * 1_000_000 / elapsed_us as u128) as u64);
        let rate = measured.unwrap_or(self.nominal_rate).max(1);
        let state = if reason.is_some() {
            RecordState::Stopped
        } else if self.paused {
            RecordState::Paused
        } else if self.files.iter().any(|f| f.part.is_none() || f.resuming) {
            RecordState::Waiting
        } else {
            RecordState::Recording
        };
        RecordStatus {
            state,
            reason,
            error,
            elapsed_ms: (elapsed_us / 1000) as u64,
            bytes,
            free_bytes: free,
            remaining_s: free.map(|f| f.saturating_sub(STOP_FREE) / rate),
            low_disk: low,
            dropped_fragments: dropped,
            folder: folder_label(&self.folder),
            files,
        }
    }

    /// Seconds since the start (wall clock, pauses included).
    pub fn running_s(&self) -> u64 {
        self.started.elapsed().as_secs()
    }

    /// Ends the recording: every file closed (index and duration written), the writers waited
    /// for up to [`CLOSE_WAIT`]. The finished files, also kept for [`reveal_path`].
    ///
    /// Every file gets its last fragment before any writer is waited for: one after the other, a
    /// slow first disk used up the shared deadline, and the second file's last fragment got a
    /// single try and the file was missing from the list.
    pub fn finish(mut self) -> Vec<RecordedFile> {
        let until = Instant::now() + CLOSE_WAIT;
        for f in &mut self.files {
            f.close(until);
        }
        let files: Vec<RecordedFile> = self.files.iter_mut().flat_map(|f| f.join(until)).collect();
        remember(&files);
        log::info!("live: recording finished ({} file(s))", files.len());
        files
    }
}

impl Drop for Recording {
    /// Dropped without `finish` (the session ended): the writers close their files on their own.
    fn drop(&mut self) {
        for f in &mut self.files {
            if f.tx.is_some() {
                f.close_part();
                f.tx = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::budget::scaled;
    use crate::live::flv::tests::{AVCC, WEBKIT_ESDS};
    use crate::live::session::TRACK_VIDEO_LANDSCAPE;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sstudio-rec-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A recorder of one output that sends to `tx`; no writer takes from it unless the test starts one.
    fn bare_recorder(tx: SyncSender<Msg>, shared: Arc<Mutex<WriterState>>) -> FileRecorder {
        let spec = FileSpec { format: OutputFormat::Portrait, track: 2, width: 720, height: 1280, fps: 30.0, video_kbps: 4500 };
        FileRecorder { spec, audio_spec: AudioSpec { sample_rate: 48_000, channels: 2, kbps: 160 }, avcc: None, audio: None, part: None, parts: 1, shift_us: 0, resuming: false, closed_us: 0, tx: Some(tx), pending_open: None, closing_by: None, shared, thread: None }
    }

    #[test]
    fn a_full_queue_never_loses_the_open_of_a_part() {
        // A slow disk: two fragments wait, the next part's Open finds the queue full. Before the
        // fix it was dropped like a fragment, and the new part's fragments went into the old file.
        let (tx, rx) = sync_channel(2);
        let shared = Arc::new(Mutex::new(WriterState::default()));
        let mut r = bare_recorder(tx, shared.clone());
        let frag = |n: u8| Msg::Fragment { bytes: vec![n], sync_time: None, end_ms: 0 };
        let key = |n: u8| Msg::Fragment { bytes: vec![n], sync_time: Some(0), end_ms: 0 };
        r.send(frag(1));
        r.send(frag(2));
        r.send(Msg::Close);
        r.send(Msg::Open { part: 2, init: fmp4::Init { bytes: vec![0xAA], duration_at: 0 } });
        r.send(key(3));
        assert_eq!(shared.lock().dropped, 1, "the fragment of the part without its Open");
        let seen = |rx: &Receiver<Msg>| -> Vec<String> {
            std::iter::from_fn(|| rx.try_recv().ok())
                .map(|m| match m {
                    Msg::Open { part, .. } => format!("open {part}"),
                    Msg::Fragment { bytes, .. } => format!("fragment {}", bytes[0]),
                    Msg::Close => "close".into(),
                })
                .collect()
        };
        assert_eq!(seen(&rx), vec!["fragment 1", "fragment 2"]);
        // The disk caught up, but the file must begin with a key frame: a fragment without one
        // is dropped, the Open goes with the next key frame.
        r.send(frag(4));
        assert!(seen(&rx).is_empty());
        r.send(key(5));
        assert_eq!(seen(&rx), vec!["open 2", "fragment 5"]);
        assert_eq!(shared.lock().dropped, 2);
        // A part whose Open never went is not closed either (no empty file).
        r.send(frag(6));
        r.send(frag(7));
        r.send(Msg::Open { part: 3, init: fmp4::Init { bytes: vec![0xBB], duration_at: 0 } });
        r.send(Msg::Close);
        assert_eq!(seen(&rx), vec!["fragment 6", "fragment 7"]);
        assert!(r.pending_open.is_none());
    }

    #[test]
    fn a_new_part_opens_only_with_a_key_fragment_that_fits_the_byte_budget() {
        // The queue has room for messages, but its byte budget is full. Before the fix the Open
        // (no bytes of its own) went at once, its key fragment did not fit, and the new file began
        // with whatever fragment fitted next.
        let (tx, rx) = sync_channel(WRITE_QUEUE);
        let shared = Arc::new(Mutex::new(WriterState::default()));
        let mut r = bare_recorder(tx, shared.clone());
        shared.lock().queued = WRITE_QUEUE_BYTES;
        r.send(Msg::Open { part: 2, init: fmp4::Init { bytes: vec![0xAA], duration_at: 0 } });
        r.send(Msg::Fragment { bytes: vec![1], sync_time: Some(0), end_ms: 0 });
        assert!(rx.try_recv().is_err(), "no Open without its key fragment");
        assert_eq!(shared.lock().dropped, 1);
        // The disk caught up: a fragment without a key frame still cannot begin the file.
        shared.lock().queued = 0;
        r.send(Msg::Fragment { bytes: vec![2], sync_time: None, end_ms: 0 });
        assert!(rx.try_recv().is_err());
        r.send(Msg::Fragment { bytes: vec![3], sync_time: Some(0), end_ms: 0 });
        assert!(matches!(rx.try_recv(), Ok(Msg::Open { part: 2, .. })));
        assert!(matches!(rx.try_recv(), Ok(Msg::Fragment { sync_time: Some(_), ref bytes, .. }) if bytes[..] == [3u8][..]), "the file begins with the key fragment");
        let s = shared.lock();
        assert_eq!((s.dropped, s.queued), (2, 1));
    }

    #[test]
    fn a_writer_that_is_gone_does_not_hold_up_the_stop() {
        // The writer panicked: its receiver is dropped, its thread ended, and the bytes of the
        // fragments it held stay booked. Before the fix a refused message's bytes stayed booked
        // too, and the last fragment waited the whole deadline for room that never came.
        let (tx, rx) = sync_channel(WRITE_QUEUE);
        drop(rx);
        let shared = Arc::new(Mutex::new(WriterState::default()));
        let mut r = bare_recorder(tx, shared.clone());
        let writer = std::thread::spawn(|| {});
        while !writer.is_finished() {
            std::thread::sleep(Duration::from_millis(1));
        }
        r.thread = Some(writer);
        r.send(Msg::Fragment { bytes: vec![0; 100], sync_time: Some(0), end_ms: 0 });
        r.send(Msg::Open { part: 2, init: fmp4::Init { bytes: vec![0xAA], duration_at: 0 } });
        r.send(Msg::Fragment { bytes: vec![0; 100], sync_time: Some(0), end_ms: 0 });
        assert_eq!(shared.lock().queued, 0, "nothing the writer never takes stays booked");
        shared.lock().queued = WRITE_QUEUE_BYTES - 10;
        r.video_config(&AVCC);
        r.video(0, true, &[0, 0, 0, 2, 0x65, 0x88], false);
        // The deadline is scaled with the bound, so waiting for it fails the test at every scale.
        let wait = scaled(CLOSE_WAIT);
        let start = Instant::now();
        r.close(start + wait);
        let files = r.join(start + wait);
        assert!(start.elapsed() < wait / 5, "the stop took {:?}", start.elapsed());
        assert!(files.is_empty());
        assert_eq!(shared.lock().dropped, 1, "the last fragment is counted as dropped");
    }

    fn spec(folder: &Path, files: usize) -> RecordSpec {
        let landscape = FileSpec { format: OutputFormat::Landscape, track: TRACK_VIDEO_LANDSCAPE, width: 1280, height: 720, fps: 30.0, video_kbps: 4500 };
        let portrait = FileSpec { format: OutputFormat::Portrait, track: 2, width: 720, height: 1280, fps: 30.0, video_kbps: 4500 };
        RecordSpec { files: [landscape, portrait].into_iter().take(files).collect(), audio: AudioSpec { sample_rate: 48_000, channels: 2, kbps: 160 }, folder: folder.to_path_buf(), stem: "2026-12-19 10-00-00 Test".into() }
    }

    fn e(track: u8, flags: u8, ts_us: i64, data: &'static [u8]) -> Entry<'static> {
        Entry { track, flags, ts_us, data }
    }

    /// Frames at 30 fps with a key frame every 2 s (frame numbers count from time 0) and the AAC
    /// frames of the same time, from `from_us` for `seconds`, one batch per frame.
    fn feed_seconds(r: &mut Recording, video_tracks: &[u8], from_us: i64, seconds: i64) {
        let first = from_us * 30 / 1_000_000;
        let mut audio_n = from_us * 48_000 / 1024 / 1_000_000;
        for n in first..first + seconds * 30 {
            let ts = n * 1_000_000 / 30;
            let mut entries = Vec::new();
            for &t in video_tracks {
                let key = n % 60 == 0;
                entries.push(e(t, if key { FLAG_KEY } else { 0 }, ts, if key { &[0, 0, 0, 2, 0x65, 0x88] } else { &[0, 0, 0, 2, 0x41, 0x9A] }));
            }
            loop {
                let ats = audio_n * 1024 * 1_000_000 / 48_000;
                if ats >= ts + 1_000_000 / 30 {
                    break;
                }
                if ats >= from_us {
                    entries.push(e(TRACK_AUDIO, 0, ats, &[0x21, 0x10, 0x04]));
                }
                audio_n += 1;
            }
            entries.sort_by_key(|x| x.ts_us);
            r.feed(&entries);
        }
    }

    fn configs(r: &mut Recording, tracks: &[u8]) {
        let mut list: Vec<(u8, &[u8])> = tracks.iter().map(|&t| (t, &AVCC[..])).collect();
        list.push((TRACK_AUDIO, &WEBKIT_ESDS[..]));
        r.configs(&list);
    }

    /// Top-level boxes of a file.
    fn top_boxes(bytes: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        let mut pos = 0;
        while pos + 8 <= bytes.len() {
            let size = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
            out.push(String::from_utf8_lossy(&bytes[pos + 4..pos + 8]).into_owned());
            if size < 8 {
                break;
            }
            pos += size;
        }
        out
    }

    #[test]
    fn names_and_labels() {
        assert_eq!(sanitize_name("Bibelstunde: Joh 3/16 *live*"), "Bibelstunde Joh 3 16 live");
        assert_eq!(sanitize_name("../../etc/passwd"), "etc passwd");
        assert_eq!(sanitize_name("  ...  "), "Live");
        assert_eq!(sanitize_name("Wykład \u{202E}gnp.exe"), "Wykład gnp.exe");
        assert_eq!(sanitize_name(&"x".repeat(200)).chars().count(), MAX_NAME_CHARS);
        assert_eq!(date_label(0, 0), "1970-01-01 00-00-00");
        // 2026-12-19 13:05:33 UTC, an hour east (CET) and 5 hours west.
        assert_eq!(date_label(1_797_685_533, 60), "2026-12-19 14-05-33");
        assert_eq!(date_label(1_797_685_533, -300), "2026-12-19 08-05-33");
        assert_eq!(date_label(1_709_164_800, 0), "2024-02-29 00-00-00", "leap day");
        assert_eq!(aspect_label(1920, 1080), "16x9");
        assert_eq!(aspect_label(1080, 1920), "9x16");
        assert_eq!(aspect_label(1080, 1080), "1x1");
        assert_eq!(aspect_label(1366, 768), "1366x768");
        assert_eq!(file_name("a", 1), "a.mp4");
        assert_eq!(file_name("a", 3), "a (3).mp4");
        assert_eq!(asc_params(&[0x11, 0x90]), Some((48_000, 2)));
        assert_eq!(asc_params(&[0x12, 0x10]), Some((44_100, 2)));
        assert_eq!(asc_params(&[0x11]), None);
    }

    #[test]
    fn existing_files_are_never_overwritten() {
        let dir = temp_dir("names");
        std::fs::write(dir.join("rec.mp4"), b"keep").unwrap();
        let (_, path) = create_file(&dir, "rec", 1).unwrap();
        assert_eq!(path.file_name().unwrap(), "rec - 2.mp4");
        assert_eq!(std::fs::read(dir.join("rec.mp4")).unwrap(), b"keep");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_setting_round_trip() {
        let data = temp_dir("settings");
        let default = data.join("Movies").join(DEFAULT_FOLDER_NAME);
        assert_eq!(target_folder(&data, &default), (default.clone(), true));
        set_folder(&data, Some(&data.join("rec"))).unwrap();
        assert_eq!(target_folder(&data, &default), (data.join("rec"), false));
        assert!(set_folder(&data, Some(Path::new("relative"))).is_err());
        set_folder(&data, None).unwrap();
        assert_eq!(target_folder(&data, &default), (default, true));
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn records_fragments_from_the_first_key_frame() {
        let dir = temp_dir("basic");
        let mut r = Recording::new(spec(&dir, 1)).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        // Starts mid-GOP at 1.5 s: frames before the first key frame (2 s) are skipped.
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 1_500_000, 7);
        let status = r.status();
        assert_eq!(status.state, RecordState::Recording);
        assert!((6_400..=6_500).contains(&status.elapsed_ms), "{}", status.elapsed_ms);
        let files = r.finish();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].name, "2026-12-19 10-00-00 Test.mp4");
        let bytes = std::fs::read(dir.join(&files[0].name)).unwrap();
        assert_eq!(files[0].bytes, bytes.len() as u64);
        let boxes = top_boxes(&bytes);
        assert_eq!(&boxes[..2], ["ftyp", "moov"]);
        assert_eq!(boxes.last().map(String::as_str), Some("mfra"));
        // Fragments 2–4, 4–6, 6–8 s, cut at the key frames, and 8–8.5 s at the stop.
        assert_eq!(boxes.iter().filter(|b| *b == "moof").count(), 4);
        assert!((6_450..=6_550).contains(&files[0].duration_ms), "{}", files[0].duration_ms);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_configuration_starts_a_new_part() {
        let dir = temp_dir("parts");
        let mut r = Recording::new(spec(&dir, 1)).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 3);
        let mut smaller = AVCC.to_vec();
        smaller[3] = 0x1E; // another level: another configuration
        let smaller: &'static [u8] = Box::leak(smaller.into_boxed_slice());
        r.feed(&[e(TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 4_000_000, smaller)]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 4_000_000, 3);
        assert_eq!(r.status().files[0].part, 2);
        let files = r.finish();
        let names: Vec<&str> = files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["2026-12-19 10-00-00 Test.mp4", "2026-12-19 10-00-00 Test (2).mp4"]);
        for f in &files {
            assert_eq!(top_boxes(&std::fs::read(dir.join(&f.name)).unwrap()).last().map(String::as_str), Some("mfra"));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_formats_give_two_files_with_their_size_in_the_name() {
        let dir = temp_dir("two");
        let mut r = Recording::new(spec(&dir, 2)).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE, 2]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE, 2], 0, 3);
        let mut names: Vec<String> = r.finish().into_iter().map(|f| f.name).collect();
        names.sort();
        assert_eq!(names, ["2026-12-19 10-00-00 Test 16x9.mp4", "2026-12-19 10-00-00 Test 9x16.mp4"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pause_leaves_no_gap() {
        let dir = temp_dir("pause");
        let mut r = Recording::new(spec(&dir, 1)).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 4);
        assert!(!r.set_paused(true));
        assert_eq!(r.status().state, RecordState::Paused);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 4_000_000, 10);
        assert!(r.set_paused(false), "resuming asks for a key frame");
        assert_eq!(r.status().state, RecordState::Waiting);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 14_000_000, 4);
        assert_eq!(r.status().state, RecordState::Recording);
        let files = r.finish();
        // 4 s before the pause, 4 s after it; the 10 s paused are not in the file.
        assert!((7_800..=8_200).contains(&files[0].duration_ms), "{}", files[0].duration_ms);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn jittery_audio_is_laid_end_to_end_and_real_gaps_stay() {
        let dir = temp_dir("jitter");
        let mut r = Recording::new(spec(&dir, 1)).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        r.feed(&[e(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 0, &[0, 0, 0, 2, 0x65, 0x88])]);
        // WebKit's AAC timestamps: up to ±18 ms off the 21.3 ms grid; from frame 20 on, 300 ms later.
        let jitter = [0i64, 15_000, -12_000, 18_000, -9_000, 4_000];
        for i in 0..40i64 {
            let gap = if i >= 20 { 300_000 } else { 0 };
            let ts = (i * 1024 * 1_000_000 / 48_000 + jitter[i as usize % 6] + gap).max(0);
            r.feed(&[e(TRACK_AUDIO, 0, ts, &[0x21, 0x10, 0x04])]);
        }
        let durations: Vec<u32> = r.files[0].part.as_ref().unwrap().a.samples.iter().map(|s| s.duration).collect();
        assert_eq!(durations.len(), 40, "no frame dropped");
        assert!(durations[..19].iter().chain(&durations[20..39]).all(|d| *d == 1024), "{durations:?}");
        // Frame 20 came 300 ms − 12 ms late: the frame before it lasts until then.
        assert_eq!(durations[19], 1024 + (300_000 - 12_000) * 48 / 1000);
        // Far ahead of the timeline (a repeated frame): dropped.
        r.feed(&[e(TRACK_AUDIO, 0, 200_000, &[0x21, 0x10, 0x04])]);
        assert_eq!(r.files[0].part.as_ref().unwrap().a.samples.len(), 40);
        drop(r);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QA2 #8: one huge timestamp gap (only a broken page sends one; batches allow up to
    /// i64::MAX / 2 µs) cuts the fragment instead of overflowing the span's microseconds.
    #[test]
    fn a_huge_timestamp_gap_cuts_the_fragment_without_overflow() {
        let dir = temp_dir("gap");
        let mut r = Recording::new(spec(&dir, 1)).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        r.feed(&[e(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 0, &[0, 0, 0, 2, 0x65, 0x88])]);
        r.feed(&[e(TRACK_AUDIO, 0, 0, &[0x21, 0x10, 0x04])]);
        r.feed(&[e(TRACK_AUDIO, 0, i64::MAX / 2, &[0x21, 0x10, 0x04])]);
        r.feed(&[e(TRACK_VIDEO_LANDSCAPE, 0, i64::MAX / 2, &[0, 0, 0, 2, 0x41, 0x9A])]);
        let part = r.files[0].part.as_ref().unwrap();
        assert!(part.v.samples.len() <= 1 && part.a.samples.is_empty(), "the gap cut the fragments");
        drop(r);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn low_disk_is_reported_and_the_stop_mark_closes_the_file() {
        let dir = temp_dir("disk");
        let free = Arc::new(std::sync::atomic::AtomicU64::new(LOW_FREE - 1));
        let f = free.clone();
        let mut r = Recording::with_free(spec(&dir, 1), Arc::new(move |_: &Path| Some(f.load(std::sync::atomic::Ordering::SeqCst)))).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 3);
        let s = status_with_free(&r);
        assert!(s.low_disk && s.state == RecordState::Recording, "{s:?}");
        free.store(STOP_FREE - 1, std::sync::atomic::Ordering::SeqCst);
        // The writer looks again at the next fragment (2 s on) once its check interval passed.
        std::thread::sleep(DISK_CHECK_EVERY + Duration::from_millis(100));
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 3_000_000, 4);
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while r.status().state != RecordState::Stopped {
            assert!(Instant::now() < until, "the stop mark did not stop the recording");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(r.status().reason, Some(StopReason::DiskFull));
        let bytes_then = r.status().bytes;
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 7_000_000, 4);
        let files = r.finish();
        assert_eq!(files.len(), 1, "the file was closed, not lost");
        assert_eq!(files[0].bytes, bytes_then, "nothing written after the stop");
        let bytes = std::fs::read(dir.join(&files[0].name)).unwrap();
        assert_eq!(top_boxes(&bytes).last().map(String::as_str), Some("mfra"), "closed cleanly");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_estimates_the_remaining_time() {
        let dir = temp_dir("status");
        let mut r = Recording::new(spec(&dir, 1)).unwrap();
        assert_eq!(r.status().state, RecordState::Waiting, "no key frame yet");
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 3);
        let s = status_with_free(&r);
        // Nominal rate before 5 s: (4500 + 160) kbit/s.
        let want = s.free_bytes.unwrap().saturating_sub(STOP_FREE) / ((4500 + 160) * 125);
        assert_eq!(s.remaining_s, Some(want));
        assert_eq!(s.files[0].format, "landscape");
        r.finish();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The status once the writer has looked at the disk (it does so when it starts, on its thread).
    fn status_with_free(r: &Recording) -> RecordStatus {
        let until = Instant::now() + scaled(Duration::from_secs(5));
        loop {
            let s = r.status();
            if s.free_bytes.is_some() {
                return s;
            }
            assert!(Instant::now() < until, "the writer never measured the free space");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn a_paused_recording_still_stops_at_the_disk_mark() {
        let dir = temp_dir("pausedisk");
        let free = Arc::new(std::sync::atomic::AtomicU64::new(START_MIN_FREE));
        let f = free.clone();
        let mut r = Recording::with_free(spec(&dir, 1), Arc::new(move |_: &Path| Some(f.load(std::sync::atomic::Ordering::SeqCst)))).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 3);
        r.set_paused(true);
        // The writer runs on its own thread: the disk fills up only once it opened the file (on a
        // loaded machine it had not yet, and no file was left to close).
        let opened = Instant::now() + scaled(Duration::from_secs(10));
        while r.status().bytes == 0 {
            assert!(Instant::now() < opened, "the writer never opened the file");
            std::thread::sleep(Duration::from_millis(10));
        }
        // Nothing reaches the writer while paused; it looks at the disk on its own.
        free.store(STOP_FREE - 1, std::sync::atomic::Ordering::SeqCst);
        let until = Instant::now() + scaled(DISK_CHECK_EVERY * 3);
        while r.status().state != RecordState::Stopped {
            assert!(Instant::now() < until, "the stop mark did not stop the paused recording");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(r.status().reason, Some(StopReason::DiskFull));
        assert_eq!(r.status().free_bytes, Some(STOP_FREE - 1));
        let files = r.finish();
        assert_eq!(files.len(), 1);
        let bytes = std::fs::read(dir.join(&files[0].name)).unwrap();
        assert_eq!(top_boxes(&bytes).last().map(String::as_str), Some("mfra"), "closed cleanly");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The state of an in-memory disk ([`Disk`]).
    #[derive(Default)]
    struct DiskState {
        data: Vec<u8>,
        writes: usize,
        /// The write (counted from 1) in which the disk runs full: it takes half of its bytes, the
        /// rest fails with "no space left", as a real file does.
        full_at: Option<usize>,
        /// Length the file cannot grow past once the disk is full.
        cap: Option<usize>,
        /// Space freed by cutting the file is taken by another program at once.
        stays_full: bool,
        /// Writes wait while set (a stalling disk) …
        stalled: bool,
        /// … and one does now.
        waiting: bool,
        /// Every write takes this long (a slow disk).
        delay: Duration,
        /// Truncating fails, as on some network and FUSE mounts.
        no_truncate: bool,
        syncs: usize,
    }

    /// A disk in memory for the writer: one file ([`Disk::create`]) that can run full or stall.
    #[derive(Clone, Default)]
    struct Disk(Arc<(Mutex<DiskState>, parking_lot::Condvar)>);

    impl Disk {
        fn with(set: impl FnOnce(&mut DiskState)) -> Disk {
            let disk = Disk::default();
            set(&mut *disk.state());
            disk
        }

        fn state(&self) -> parking_lot::MutexGuard<'_, DiskState> {
            self.0 .0.lock()
        }

        fn resume(&self) {
            self.state().stalled = false;
            self.0 .1.notify_all();
        }

        fn create(&self) -> CreateFn {
            let disk = self.clone();
            Arc::new(move |folder: &Path, stem: &str, part: u32| Ok((Box::new(MemFile { disk: disk.clone(), pos: 0 }) as Box<dyn Sink>, folder.join(file_name(stem, part)))))
        }

        /// Waits up to 10 s ([`scaled`]) for `what` of the disk.
        fn wait_for(&self, what: &str, done: impl Fn(&DiskState) -> bool) {
            let until = Instant::now() + scaled(Duration::from_secs(10));
            while !done(&*self.state()) {
                assert!(Instant::now() < until, "the disk never saw {what}");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }

    struct MemFile {
        disk: Disk,
        pos: usize,
    }

    impl Write for MemFile {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            let delay = self.disk.state().delay;
            std::thread::sleep(delay);
            let (lock, stall) = &*self.disk.0;
            let mut d = lock.lock();
            while d.stalled {
                d.waiting = true;
                stall.wait(&mut d);
            }
            d.waiting = false;
            d.writes += 1;
            if d.full_at == Some(d.writes) {
                d.cap = Some(self.pos + buf.len() / 2);
            }
            let n = buf.len().min(d.cap.map_or(usize::MAX, |cap| cap.saturating_sub(self.pos)));
            if n == 0 && !buf.is_empty() {
                return Err(std::io::Error::new(std::io::ErrorKind::StorageFull, "no space left on device"));
            }
            let end = self.pos + n;
            if d.data.len() < end {
                d.data.resize(end, 0);
            }
            d.data[self.pos..end].copy_from_slice(&buf[..n]);
            self.pos = end;
            Ok(n)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Seek for MemFile {
        fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
            let len = self.disk.state().data.len() as i64;
            let pos = match to {
                SeekFrom::Start(p) => p as i64,
                SeekFrom::End(d) => len + d,
                SeekFrom::Current(d) => self.pos as i64 + d,
            };
            self.pos = usize::try_from(pos).map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
            Ok(self.pos as u64)
        }
    }

    impl Sink for MemFile {
        fn sync_data(&mut self) -> std::io::Result<()> {
            Ok(())
        }

        fn sync_all(&mut self) -> std::io::Result<()> {
            self.disk.state().syncs += 1;
            Ok(())
        }

        fn set_len(&mut self, len: u64) -> std::io::Result<()> {
            let mut d = self.disk.state();
            if d.no_truncate {
                return Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "operation not supported"));
            }
            d.data.resize(len as usize, 0);
            if d.stays_full && d.cap.is_some() {
                d.cap = Some(len as usize);
            }
            Ok(())
        }
    }

    fn no_free_check() -> FreeFn {
        Arc::new(|_: &Path| None)
    }

    /// Top-level boxes of a whole file as (type, offset, size); they must fill it exactly.
    fn box_layout(bytes: &[u8]) -> Vec<(String, usize, usize)> {
        let mut out = Vec::new();
        let mut pos = 0;
        while pos + 8 <= bytes.len() {
            let size = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
            assert!(size >= 8, "box size at {pos}");
            out.push((String::from_utf8_lossy(&bytes[pos + 4..pos + 8]).into_owned(), pos, size));
            pos += size;
        }
        assert_eq!(pos, bytes.len(), "the boxes fill the file exactly (no cut-off fragment)");
        out
    }

    #[test]
    fn a_hung_disk_holds_at_most_the_byte_budget_and_reports_the_gap() {
        // Nothing takes from the queue (the disk hangs). Before the fix only the number of
        // fragments was capped: 64 fragments of a 51 Mbit/s stream are about 800 MB per file.
        let (tx, rx) = sync_channel(WRITE_QUEUE);
        let shared = Arc::new(Mutex::new(WriterState::default()));
        let mut r = Recording { files: vec![bare_recorder(tx, shared.clone())], folder: PathBuf::new(), started: Instant::now(), paused: false, nominal_rate: 1 };
        // A third of the budget each (zeroed memory the test never touches).
        let third = || Msg::Fragment { bytes: vec![0; WRITE_QUEUE_BYTES / 3], sync_time: Some(0), end_ms: 0 };
        for _ in 0..4 {
            r.files[0].send(third());
        }
        assert_eq!(r.status().dropped_fragments, 1, "the fourth is over the budget, and the panel shows the gap");
        assert_eq!(shared.lock().queued, WRITE_QUEUE_BYTES / 3 * 3);
        // The disk is back: the writer takes the fragments and frees the budget.
        let dir = temp_dir("budget");
        let writer = Writer { folder: dir.clone(), stem: "budget".into(), format: "portrait".into(), shared: shared.clone(), free: no_free_check(), create: Disk::default().create(), file: None, last_check: None, last_sync: Instant::now() };
        let thread = std::thread::spawn(move || writer.run(rx));
        let until = Instant::now() + scaled(Duration::from_secs(10));
        while shared.lock().queued > 0 {
            assert!(Instant::now() < until, "the writer never freed the budget");
            std::thread::sleep(Duration::from_millis(5));
        }
        r.files[0].send(third());
        assert_eq!(r.status().dropped_fragments, 1, "room again");
        drop(r);
        thread.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_full_disk_cuts_the_file_back_to_whole_fragments() {
        // The disk runs full in the third fragment. Before the fix the half fragment stayed, the
        // index went behind it, and when the index did not fit either, the duration was never
        // written, nothing was synced and the file was missing from the list.
        for stays_full in [false, true] {
            let dir = temp_dir(&format!("full-{stays_full}"));
            let disk = Disk::with(|d| {
                d.full_at = Some(4); // the init segment, two fragments, then the third
                d.stays_full = stays_full;
            });
            let mut r = Recording::with_io(spec(&dir, 1), no_free_check(), disk.create()).unwrap();
            configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
            feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 9);
            let until = Instant::now() + scaled(Duration::from_secs(10));
            while r.status().state != RecordState::Stopped {
                assert!(Instant::now() < until, "the full disk did not stop the recording");
                std::thread::sleep(Duration::from_millis(5));
            }
            let status = r.status();
            assert_eq!(status.reason, Some(StopReason::WriteError));
            assert!(status.error.is_some());
            let files = r.finish();
            assert_eq!(files.len(), 1, "the file counts as finished");
            let d = disk.state();
            let boxes = box_layout(&d.data);
            let names: Vec<&str> = boxes.iter().map(|b| b.0.as_str()).collect();
            let whole = ["ftyp", "moov", "moof", "mdat", "moof", "mdat"];
            if stays_full {
                assert_eq!(names, whole, "no room for the index: the file ends after its last whole fragment");
            } else {
                assert_eq!(names[..6], whole);
                assert_eq!(names[6..], ["mfra"]);
                // The index holds the two whole fragments, not the one cut off.
                let at = boxes[6].1;
                assert_eq!(u32::from_be_bytes(d.data[at + 28..at + 32].try_into().unwrap()), 2);
                for k in 0..2 {
                    let e = at + 32 + k * 19;
                    let moof = u64::from_be_bytes(d.data[e + 8..e + 16].try_into().unwrap()) as usize;
                    assert!(boxes.iter().any(|b| b.0 == "moof" && b.1 == moof), "entry {k} points at a moof");
                }
            }
            assert_eq!(files[0].bytes, d.data.len() as u64);
            // The duration of the two whole fragments is in `mehd` (version 1: 64 bits after the flags).
            let mehd = d.data.windows(4).position(|w| w == b"mehd").unwrap();
            let duration = u64::from_be_bytes(d.data[mehd + 8..mehd + 16].try_into().unwrap());
            assert_eq!(duration, files[0].duration_ms);
            assert!((3_900..=4_100).contains(&duration), "{duration}");
            assert!(d.syncs >= 1, "synced");
            drop(d);
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn the_last_fragment_waits_for_a_slow_disk() {
        // The disk stalls with the queue full when the recording stops. Before the fix the last
        // fragment was dropped at once, even when the disk came back a moment later.
        for disk_returns in [true, false] {
            let dir = temp_dir(&format!("slow-{disk_returns}"));
            let disk = Disk::with(|d| d.stalled = true);
            let mut r = Recording::with_io(spec(&dir, 1), no_free_check(), disk.create()).unwrap();
            configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
            // The first fragment opens the file; the writer hangs in its first write.
            feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 3);
            disk.wait_for("the first write", |d| d.waiting);
            // Fragments of 2 s up to 128 s: 64 wait, the queue is full; 128–130 s are pending.
            feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 3_000_000, 127);
            assert_eq!(r.status().dropped_fragments, 0);
            let shared = r.files[0].shared.clone();
            let mut f = r.files.remove(0);
            let wait = if disk_returns { CLOSE_WAIT } else { Duration::from_millis(400) };
            if disk_returns {
                let disk = disk.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(200));
                    disk.resume();
                });
            }
            let start = Instant::now();
            let closing = std::thread::spawn(move || {
                f.close(start + wait);
                f.join(start + wait)
            });
            let mut first_drop = None;
            while !closing.is_finished() {
                if first_drop.is_none() && shared.lock().dropped > 0 {
                    first_drop = Some(start.elapsed());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            let files = closing.join().unwrap();
            if disk_returns {
                assert_eq!(shared.lock().dropped, 0, "the last fragment waited for the disk");
                assert_eq!(files.len(), 1);
                let d = disk.state();
                let names: Vec<String> = box_layout(&d.data).into_iter().map(|b| b.0).collect();
                assert_eq!(names.iter().filter(|n| *n == "moof").count(), 65, "64 queued and the last");
                assert_eq!(names.last().map(String::as_str), Some("mfra"));
                assert_eq!(shared.lock().queued, 0, "every booked byte freed");
            } else {
                assert!(first_drop.is_none_or(|t| t >= wait), "dropped before the deadline: {first_drop:?}");
                assert!(start.elapsed() >= wait);
                assert_eq!(shared.lock().dropped, 1, "dropped at the deadline and counted");
                assert!(files.is_empty(), "the writer still hangs");
                // The disk comes back: the writer closes the file on its own.
                disk.resume();
                disk.wait_for("the file closed", |d| d.syncs >= 1);
            }
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn the_last_fragment_waits_for_room_in_the_byte_budget() {
        // Fragments of half the byte budget (a high bit rate) and a stalled disk: two fill the
        // budget while the queue still has room for many messages, so the last fragment of the
        // stop waits in `reserve`, not in `put`. It arrives once the disk is back.
        let dir = temp_dir("budget-close");
        let disk = Disk::with(|d| d.stalled = true);
        let (tx, rx) = sync_channel(WRITE_QUEUE);
        let shared = Arc::new(Mutex::new(WriterState::default()));
        let mut r = bare_recorder(tx, shared.clone());
        let writer = Writer { folder: dir.clone(), stem: "budget-close".into(), format: "portrait".into(), shared: shared.clone(), free: no_free_check(), create: disk.create(), file: None, last_check: None, last_sync: Instant::now() };
        r.thread = Some(std::thread::spawn(move || writer.run(rx)));
        // Zeroed memory, marked in its first byte.
        let fragment = |mark: u8, len: usize| {
            let mut bytes = vec![0; len];
            bytes[0] = mark;
            Msg::Fragment { bytes, sync_time: Some(0), end_ms: 0 }
        };
        r.send(Msg::Open { part: 1, init: fmp4::Init { bytes: vec![0xAA], duration_at: 0 } });
        r.send(fragment(1, WRITE_QUEUE_BYTES / 2));
        disk.wait_for("the first write", |d| d.waiting);
        r.send(fragment(2, WRITE_QUEUE_BYTES / 2));
        assert_eq!(shared.lock().queued, WRITE_QUEUE_BYTES, "the budget is full");
        let back = disk.clone();
        let resume = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            back.resume();
        });
        let until = Instant::now() + CLOSE_WAIT;
        r.closing_by = Some(until);
        r.send(fragment(3, 1024));
        assert_eq!(shared.lock().dropped, 0, "the last fragment waited for room");
        r.close(until);
        let files = r.join(until);
        resume.join().unwrap();
        assert_eq!(files.len(), 1);
        let d = disk.state();
        assert_eq!(d.data[1 + WRITE_QUEUE_BYTES], 3, "the last fragment follows the two large ones");
        assert_eq!(files[0].bytes, d.data.len() as u64);
        assert_eq!(shared.lock().queued, 0, "every booked byte freed");
        drop(d);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn every_file_gets_its_last_fragment_before_a_writer_is_waited_for() {
        // Two slow disks; the first takes about 4 s for its file. Before the fix the second
        // file's last fragment went only once the first writer was done, and the second writer,
        // 1.8 s of writes behind, missed the shared deadline: the file was not in the list.
        let dir = temp_dir("two-slow");
        let first = Disk::with(|d| d.delay = Duration::from_millis(800));
        let second = Disk::with(|d| d.delay = Duration::from_millis(600));
        let (a, b) = (first.create(), second.create());
        let create: CreateFn = Arc::new(move |folder: &Path, stem: &str, part: u32| if stem.ends_with("16x9") { a(folder, stem, part) } else { b(folder, stem, part) });
        let mut r = Recording::with_io(spec(&dir, 2), no_free_check(), create).unwrap();
        let tracks = [TRACK_VIDEO_LANDSCAPE, 2];
        configs(&mut r, &tracks);
        // Five writes per file: the init segment, a fragment at the key frame at 2 s, the last
        // fragment from the stop, the index and the duration.
        feed_seconds(&mut r, &tracks, 0, 3);
        let shared: Vec<_> = r.files.iter().map(|f| f.shared.clone()).collect();
        let files = r.finish();
        assert_eq!(files.len(), 2, "both files finished within the shared wait");
        for (disk, shared) in [&first, &second].into_iter().zip(&shared) {
            assert_eq!(shared.lock().dropped, 0);
            let names: Vec<String> = box_layout(&disk.state().data).into_iter().map(|b| b.0).collect();
            assert_eq!(names, ["ftyp", "moov", "moof", "mdat", "moof", "mdat", "mfra"], "the last fragment and the index arrived");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_disk_that_cannot_truncate_still_closes_a_healthy_file() {
        // Some network and FUSE mounts refuse ftruncate. Before the fix every close cut the file
        // back first, so there each file ended without its index and with an error.
        let dir = temp_dir("no-truncate");
        let disk = Disk::with(|d| d.no_truncate = true);
        let mut r = Recording::with_io(spec(&dir, 1), no_free_check(), disk.create()).unwrap();
        configs(&mut r, &[TRACK_VIDEO_LANDSCAPE]);
        feed_seconds(&mut r, &[TRACK_VIDEO_LANDSCAPE], 0, 5);
        let shared = r.files[0].shared.clone();
        let files = r.finish();
        assert_eq!(files.len(), 1);
        assert_eq!(shared.lock().error, None);
        let d = disk.state();
        let names: Vec<String> = box_layout(&d.data).into_iter().map(|b| b.0).collect();
        assert_eq!(names.last().map(String::as_str), Some("mfra"), "indexed: {names:?}");
        assert_eq!(files[0].bytes, d.data.len() as u64);
        drop(d);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
