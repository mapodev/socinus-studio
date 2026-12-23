//! Complete backup ("Umzugspaket", FEATURES F19): everything the user made or added, in one file
//! for a USB stick, a cloud folder or a new computer. Version 1 `.szbackup` files ([`super::backup`])
//! hold only the user data; they still restore.
//!
//! Container (version 2, same extension `.szbackup`):
//! ```text
//! "SZBACKUP" | header length u32 LE | header JSON | body
//! ```
//! - Header JSON: `{ format, version, encrypted, compression: "deflate", chunk, kdf?, nonce? }`;
//!   version 3 with shows of the Live Studio (an app that does not know them says "newer version"
//!   instead of "damaged"), else 2.
//! - Body: a deflate stream of records. Encrypted, the deflated bytes are cut into chunks of `chunk`
//!   bytes, each sealed with AES-256-GCM (key from the password via Argon2id, as in version 1);
//!   nonce = 7-byte random prefix | chunk counter u32 BE | last-chunk flag; AAD = the whole header.
//!   Reordered, dropped or cut chunks fail authentication.
//! - Record: kind u8 | name length u16 LE | name | size u64 LE | data | SHA-256(data). First the
//!   manifest (`M`), then the files in manifest order (`F`), last the end record (`Z`, JSON
//!   `{entries, bytes}`). A file without the end record is truncated and rejected.
//! - Entry names have fixed forms (`user.json`, `settings.json`, `sessions.json`, `slides/<id>.json`,
//!   `live-shows/<id>.json`, `modules/<n>.db`) and are never used as paths.
//!
//! Everything streams (several GB of modules are fine); restoring extracts into a staging folder
//! and applies nothing until every hash matched.
//!
//! Contents: user data (`user.json` = the version 1 data JSON, so new [`BackupData`] fields of
//! other packages travel automatically), UI settings and layouts (`sozzini.*` local storage keys
//! handed over by the UI), sessions, slide decks, shows of the Live Studio, personal books (book
//! modules) and optionally the other imported modules. Never: content packages (`*.szdb`), key
//! material, guard counters, the undo journal, database snapshots or the Live Studio's media files
//! (they can be many GB; the dialog says so).

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::backup::{self, BackupData, KdfParams};
use super::{autobackup, Result, UserError};
use crate::live::show::{self, ShowCheck};
use crate::modules::{ModuleInfo, ModuleKind};
use crate::sessions::{self, SessionStore};

pub const MAGIC: &[u8; 8] = b"SZBACKUP";
pub const VERSION: u32 = 3;
/// Version of a backup without shows of the Live Studio: Socinus Studio 0.3 to 0.5 read it too.
const VERSION_WITHOUT_SHOWS: u32 = 2;
/// Error text of a cancelled job (the UI shows no error for it).
pub const CANCELLED: &str = "[backup:cancelled]";
/// Error text when the target ran out of space.
pub const NO_SPACE: &str = "[backup:no-space]";
/// Error text when the target's file system cannot hold a file this large (FAT32: 4 GiB).
pub const TOO_LARGE: &str = "[backup:file-too-large]";

const CHUNK: usize = 1 << 20;
const TAG: usize = 16;
const MAX_HEADER: usize = 64 * 1024;
const MAX_NAME: usize = 256;
/// The user data (`user.json`): as large as a version 1 backup file may be; parsed as a stream.
const MAX_USER_JSON: u64 = backup::MAX_FILE_BYTES;
const MAX_SESSIONS_JSON: u64 = 16 * 1024 * 1024;
/// Slide decks taken out of one backup (they are held in memory until applied).
const MAX_SLIDES: usize = 1000;
const MAX_SLIDES_BYTES: u64 = 64 * 1024 * 1024;
/// Shows taken out of one backup (held in memory like the decks).
const MAX_SHOWS: usize = 1000;
const MAX_SHOWS_BYTES: u64 = 64 * 1024 * 1024;
/// Per session: layout, link groups and bookkeeping (a whole session JSON is far smaller).
const MAX_SESSION_PART: usize = 1024 * 1024;
/// Session sequence numbers from a backup (new ids count on from the larger one).
const MAX_SESSION_SEQ: u64 = 1 << 40;
const MAX_MANIFEST: u64 = 16 * 1024 * 1024;
/// Upper bound for memory reserved up front from a size read out of a file.
const MAX_PREALLOC: u64 = 1 << 20;
const MAX_SETTINGS: u64 = 16 * 1024 * 1024;
const MAX_SLIDE: u64 = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;
const MAX_KDF_MEMORY_KIB: u32 = 256 * 1024;
const MAX_KDF_PASSES: u32 = 4;

/// Progress callback: bytes done, bytes total; `false` cancels.
pub type Progress<'a> = &'a mut dyn FnMut(u64, u64) -> bool;

fn damaged(what: &str) -> UserError {
    UserError::Format(format!("damaged or incomplete backup ({what})"))
}

fn cancelled() -> UserError {
    UserError::Invalid(CANCELLED.into())
}

/// Maps I/O errors of the container streams: failed chunk authentication is `Decrypt`, a full disk
/// is [`NO_SPACE`], cut streams and broken deflate data are "damaged".
fn io_err(e: io::Error) -> UserError {
    if e.get_ref().is_some_and(|i| i.is::<AuthFailed>()) {
        return UserError::Decrypt;
    }
    if e.get_ref().is_some_and(|i| i.is::<Cancelled>()) {
        return cancelled();
    }
    match e.kind() {
        io::ErrorKind::StorageFull => UserError::Invalid(NO_SPACE.into()),
        io::ErrorKind::FileTooLarge => UserError::Invalid(TOO_LARGE.into()),
        io::ErrorKind::UnexpectedEof | io::ErrorKind::InvalidData | io::ErrorKind::InvalidInput => damaged(&e.to_string()),
        _ => UserError::Io(e),
    }
}

#[derive(Debug)]
struct AuthFailed;
impl std::fmt::Display for AuthFailed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("chunk authentication failed")
    }
}
impl std::error::Error for AuthFailed {}

#[derive(Debug)]
struct Cancelled;
impl std::fmt::Display for Cancelled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("cancelled")
    }
}
impl std::error::Error for Cancelled {}

// ---- header and manifest -----------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct KdfHeader {
    name: String,
    #[serde(flatten)]
    params: KdfParams,
    salt: String,
}

#[derive(Serialize, Deserialize)]
struct Header {
    format: String,
    version: u32,
    encrypted: bool,
    compression: String,
    chunk: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kdf: Option<KdfHeader>,
    /// Nonce prefix (7 bytes, hex).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    nonce: Option<String>,
}

/// One file in the container.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryInfo {
    pub name: String,
    pub size: u64,
}

/// An imported module (personal books are book modules) with its index data.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleEntry {
    /// Entry name (`modules/<n>.db`).
    pub entry: String,
    pub size: u64,
    /// SHA-256 of the original import source (duplicate check on restore).
    pub sha: String,
    pub info: ModuleInfo,
}

impl ModuleEntry {
    /// Personal books (FEATURES F13: every book module is one).
    pub fn is_book(&self) -> bool {
        self.info.kind == ModuleKind::Book
    }
}

/// What a full backup holds (the first record; shown before restoring).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Manifest {
    pub format: String,
    pub version: u32,
    pub created_at: i64,
    pub app_version: String,
    pub platform: String,
    /// Amounts of user data ([`backup::Counts`]; open-ended so packages can add kinds).
    pub counts: Value,
    /// Local storage keys (settings, layouts).
    pub settings: usize,
    pub sessions: usize,
    pub slides: usize,
    /// Shows of the Live Studio (none in backups before 1.0.0).
    pub shows: usize,
    pub modules: Vec<ModuleEntry>,
    pub entries: Vec<EntryInfo>,
}

impl Manifest {
    pub fn total_bytes(&self) -> u64 {
        self.entries.iter().fold(0u64, |a, e| a.saturating_add(e.size))
    }
}

/// A module file to put into the backup.
#[derive(Debug, Clone)]
pub struct ModuleSource {
    pub info: ModuleInfo,
    pub sha: String,
    pub path: PathBuf,
}

/// Everything a full backup is written from.
#[derive(Debug, Default)]
pub struct Sources {
    pub user: BackupData,
    /// Local storage keys `sozzini.*` with their string values.
    pub settings: Option<Map<String, Value>>,
    pub sessions: Option<SessionStore>,
    /// Slide decks: id and file.
    pub slides: Vec<(String, PathBuf)>,
    /// Shows of the Live Studio: id and file.
    pub shows: Vec<(String, PathBuf)>,
    pub modules: Vec<ModuleSource>,
}

/// Slide deck ids as `commands::slides::valid_deck_id` accepts them.
pub fn valid_slide_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn entry_name_ok(name: &str) -> bool {
    if matches!(name, "user.json" | "settings.json" | "sessions.json") {
        return true;
    }
    if let Some(id) = name.strip_prefix("slides/").and_then(|r| r.strip_suffix(".json")) {
        return valid_slide_id(id);
    }
    if let Some(id) = name.strip_prefix("live-shows/").and_then(|r| r.strip_suffix(".json")) {
        return show::valid_id(id);
    }
    if let Some(n) = name.strip_prefix("modules/").and_then(|r| r.strip_suffix(".db")) {
        return !n.is_empty() && n.len() <= 6 && n.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

/// Local storage keys that travel in a full backup (the same list as `SETTINGS_KEYS` in
/// `src/panels/notes/fullBackupModel.ts`; a test keeps both equal). Machine-specific state (for
/// example the update check) stays out.
pub const SETTINGS_KEYS: &[&str] = &[
    "sozzini.settings",
    "sozzini.layouts",
    "sozzini.layout.current",
    "sozzini.lastRead",
    "sozzini.speech",
    "sozzini.markColor",
    "sozzini.markStyle",
    "sozzini.links",
    "sozzini.copyverses",
    "sozzini.slides",
    "sozzini.search.history",
    "sozzini.recent.works",
    "sozzini.palette.recent",
    "sozzini.guide.sections",
    "sozzini.contextRail",
    "sozzini.focusReading",
    "sozzini.cite",
    "sozzini.hintsDone",
    "sozzini.forumCard",
    "sozzini.bookmarks.sort",
    "sozzini.readingProgress",
    // Live Studio: hotkeys (package L) and own templates (package N).
    "sozzini.live.hotkeys",
    "sozzini.live.templates",
    // Live Studio: the verses shown last (references only).
    "sozzini.live.recentVerses",
    // Audiobooks (AB3): skip lengths and how imports keep their files.
    "sozzini.audiobooks",
];

/// Local storage keys that may be saved and restored (the allow-list above).
pub fn settings_key_ok(key: &str) -> bool {
    SETTINGS_KEYS.contains(&key)
}

// ---- encrypted chunk streams -------------------------------------------------------------------

fn chunk_nonce(prefix: &[u8; 7], counter: u32, last: bool) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[..7].copy_from_slice(prefix);
    n[7..11].copy_from_slice(&counter.to_be_bytes());
    n[11] = u8::from(last);
    n
}

struct ChunkWriter<W: Write> {
    inner: W,
    cipher: Aes256Gcm,
    prefix: [u8; 7],
    aad: Vec<u8>,
    chunk: usize,
    buf: Vec<u8>,
    counter: u32,
}

impl<W: Write> ChunkWriter<W> {
    fn seal(&mut self, last: bool) -> io::Result<()> {
        let nonce = chunk_nonce(&self.prefix, self.counter, last);
        let ct = self
            .cipher
            .encrypt(Nonce::from_slice(&nonce), Payload { msg: &self.buf, aad: &self.aad })
            .map_err(|_| io::Error::other("encryption failed"))?;
        self.inner.write_all(&ct)?;
        self.buf.clear();
        self.counter = self.counter.checked_add(1).ok_or_else(|| io::Error::other("backup too large"))?;
        Ok(())
    }

    /// Seals the last chunk (possibly empty) and returns the inner writer.
    fn finish(mut self) -> io::Result<W> {
        self.seal(true)?;
        Ok(self.inner)
    }
}

impl<W: Write> Write for ChunkWriter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let mut rest = data;
        while !rest.is_empty() {
            // A full chunk is sealed only once more data follows: the last one carries the flag.
            if self.buf.len() == self.chunk {
                self.seal(false)?;
            }
            let take = (self.chunk - self.buf.len()).min(rest.len());
            self.buf.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

struct ChunkReader<R: Read> {
    inner: R,
    cipher: Aes256Gcm,
    prefix: [u8; 7],
    aad: Vec<u8>,
    chunk: usize,
    counter: u32,
    plain: Vec<u8>,
    pos: usize,
    done: bool,
    carry: Option<u8>,
}

fn read_up_to(r: &mut impl Read, buf: &mut Vec<u8>, want: usize) -> io::Result<()> {
    let mut tmp = [0u8; 64 * 1024];
    while buf.len() < want {
        let n = (want - buf.len()).min(tmp.len());
        match r.read(&mut tmp[..n]) {
            Ok(0) => break,
            Ok(k) => buf.extend_from_slice(&tmp[..k]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

impl<R: Read> ChunkReader<R> {
    fn next_chunk(&mut self) -> io::Result<()> {
        let full = self.chunk + TAG;
        let mut ct = Vec::with_capacity(full);
        if let Some(b) = self.carry.take() {
            ct.push(b);
        }
        read_up_to(&mut self.inner, &mut ct, full)?;
        // The last chunk is the one followed by the end of the file.
        let last = if ct.len() < full {
            true
        } else {
            let mut one = Vec::with_capacity(1);
            read_up_to(&mut self.inner, &mut one, 1)?;
            match one.first() {
                None => true,
                Some(&b) => {
                    self.carry = Some(b);
                    false
                }
            }
        };
        if ct.len() < TAG {
            return Err(io::Error::new(io::ErrorKind::InvalidData, AuthFailed));
        }
        let nonce = chunk_nonce(&self.prefix, self.counter, last);
        self.plain = self
            .cipher
            .decrypt(Nonce::from_slice(&nonce), Payload { msg: &ct, aad: &self.aad })
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, AuthFailed))?;
        self.pos = 0;
        self.counter = self.counter.checked_add(1).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "too many chunks"))?;
        self.done = last;
        Ok(())
    }
}

impl<R: Read> Read for ChunkReader<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        while self.pos == self.plain.len() {
            if self.done {
                return Ok(0);
            }
            self.next_chunk()?;
        }
        let n = (self.plain.len() - self.pos).min(out.len());
        out[..n].copy_from_slice(&self.plain[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

/// The body sink below the deflate encoder.
enum Sink {
    Plain(BufWriter<File>),
    Sealed(Box<ChunkWriter<BufWriter<File>>>),
}

impl Sink {
    fn finish(self) -> io::Result<File> {
        let w = match self {
            Sink::Plain(w) => w,
            Sink::Sealed(c) => c.finish()?,
        };
        w.into_inner().map_err(|e| e.into_error())
    }
}

impl Write for Sink {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        match self {
            Sink::Plain(w) => w.write(data),
            Sink::Sealed(c) => c.write(data),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Sink::Plain(w) => w.flush(),
            Sink::Sealed(c) => c.flush(),
        }
    }
}

// ---- writing -----------------------------------------------------------------------------------

/// Sibling file a backup is written to before it gets its name.
pub fn part_path(target: &Path) -> PathBuf {
    let mut s = target.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

enum Body<'a> {
    Bytes(&'a [u8]),
    File(&'a Path),
}

fn json<T: Serialize>(v: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(v).map_err(|e| UserError::Format(e.to_string()))
}

fn write_record(w: &mut impl Write, kind: u8, name: &str, size: u64, data: &mut dyn Read, step: &mut dyn FnMut(u64) -> bool) -> Result<()> {
    w.write_all(&[kind]).map_err(io_err)?;
    w.write_all(&(name.len() as u16).to_le_bytes()).map_err(io_err)?;
    w.write_all(name.as_bytes()).map_err(io_err)?;
    w.write_all(&size.to_le_bytes()).map_err(io_err)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut left = size;
    while left > 0 {
        let want = buf.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let n = match data.read(&mut buf[..want]) {
            Ok(0) => return Err(UserError::Invalid(format!("{name} changed while it was saved"))),
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(UserError::Io(e)),
        };
        hasher.update(&buf[..n]);
        w.write_all(&buf[..n]).map_err(io_err)?;
        left -= n as u64;
        if !step(n as u64) {
            return Err(cancelled());
        }
    }
    w.write_all(&hasher.finalize()).map_err(io_err)?;
    Ok(())
}

/// Writes a full backup to `target` and gives it its name ([`write_part`] + [`commit`]; callers
/// that verify use the two steps). Returns the file size.
pub fn write(target: &Path, src: &Sources, password: Option<&str>, kdf: KdfParams, app_version: &str, progress: Progress) -> Result<u64> {
    let part = write_part(target, src, password, kdf, app_version, progress)?;
    commit(&part, target)
}

/// Writes a full backup to `<target>.part` (flushed to disk) and returns that path. An existing
/// `target` is not touched; on any error or cancel the partial file is removed. In the App Sandbox
/// the `.part` file lies in a staging folder on `target`'s volume instead of beside it
/// ([`crate::sandbox::staging_dir`]: there a save panel opens only the chosen file itself).
pub fn write_part(target: &Path, src: &Sources, password: Option<&str>, kdf: KdfParams, app_version: &str, progress: Progress) -> Result<PathBuf> {
    let part = staged_part_path(target);
    if let Err(e) = write_to(&part, src, password, kdf, app_version, progress) {
        discard(&part, target);
        return Err(e);
    }
    Ok(part)
}

/// Where [`write_part`] writes: [`part_path`], or the same name in the App Sandbox's staging folder.
fn staged_part_path(target: &Path) -> PathBuf {
    let part = part_path(target);
    match (crate::sandbox::staging_dir(target), part.file_name()) {
        (Some(dir), Some(name)) => dir.join(name),
        _ => part,
    }
}

/// Removes a `.part` file and, if it was staged apart from `target`, its staging folder.
pub fn discard(part: &Path, target: &Path) {
    let _ = std::fs::remove_file(part);
    remove_staging(part, target);
}

fn remove_staging(part: &Path, target: &Path) {
    if part.parent() != target.parent() {
        if let Some(dir) = part.parent() {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

/// Gives a written (and verified) `.part` file its name, replacing an older file of that name in
/// one step, and flushes the folder entry (USB sticks with FAT). Removes `part` on failure.
pub fn commit(part: &Path, target: &Path) -> Result<u64> {
    if let Err(e) = std::fs::rename(part, target) {
        discard(part, target);
        return Err(io_err(e));
    }
    remove_staging(part, target);
    sync_dir(target);
    Ok(std::fs::metadata(target)?.len())
}

/// Flushes the directory entry of `file` (best effort; not every file system supports it).
fn sync_dir(file: &Path) {
    #[cfg(unix)]
    if let Some(dir) = file.parent() {
        if let Ok(d) = File::open(dir) {
            let _ = d.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = file;
}

/// A folder of its own in the system temp folder (owner-only), removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self> {
        let mut unique = [0u8; 8];
        rand::rngs::OsRng.fill_bytes(&mut unique);
        let dir = std::env::temp_dir().join(format!("socinus-backup-{}-{}", std::process::id(), hex::encode(unique)));
        let mut b = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            b.mode(0o700);
        }
        b.create(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The module files as they go into the backup: copies without machine-local meta keys
/// ([`crate::modules::MACHINE_LOCAL_META`]) where a file has any, the files themselves otherwise.
fn portable_modules(modules: &[ModuleSource], scratch: &mut Option<Scratch>) -> Result<Vec<PathBuf>> {
    let mut out = Vec::with_capacity(modules.len());
    for (i, m) in modules.iter().enumerate() {
        if scratch.is_none() {
            *scratch = Some(Scratch::new()?);
        }
        let dest = scratch.as_ref().map(|s| s.0.join(format!("{i}.db"))).unwrap_or_default();
        let copied = crate::modules::portable_copy(&m.path, &dest).map_err(|e| UserError::Invalid(e.to_string()))?;
        out.push(if copied { dest } else { m.path.clone() });
    }
    Ok(out)
}

/// The show files, read whole before the first byte is written: the Live Studio saves the open show
/// again and again, and a file that changes size under the writer would fail the backup.
fn read_shows(files: &[(String, PathBuf)]) -> Result<Vec<(String, Vec<u8>)>> {
    let mut out = Vec::with_capacity(files.len());
    for (id, path) in files.iter().filter(|(id, _)| show::valid_id(id)) {
        match crate::fileio::read_capped(path, show::MAX_FILE_BYTES) {
            Ok(bytes) => out.push((id.clone(), bytes)),
            // Deleted meanwhile, or larger than the Live Studio opens itself.
            Err(e) if e.kind() == io::ErrorKind::NotFound || crate::fileio::is_too_large(&e) => log::warn!("backup: show {id} left out: {e}"),
            Err(e) => return Err(UserError::Io(e)),
        }
    }
    Ok(out)
}

fn write_to(part: &Path, src: &Sources, password: Option<&str>, kdf: KdfParams, app_version: &str, progress: Progress) -> Result<()> {
    let mut scratch = None;
    let module_files = portable_modules(&src.modules, &mut scratch)?;
    let user = json(&src.user)?;
    let settings = src.settings.as_ref().map(json).transpose()?;
    let sessions = src.sessions.as_ref().map(json).transpose()?;
    let shows = read_shows(&src.shows)?;
    let version = if shows.is_empty() { VERSION_WITHOUT_SHOWS } else { VERSION };

    let mut plan: Vec<(String, u64, Body)> = vec![("user.json".into(), user.len() as u64, Body::Bytes(&user))];
    if let Some(s) = &settings {
        plan.push(("settings.json".into(), s.len() as u64, Body::Bytes(s)));
    }
    if let Some(s) = &sessions {
        plan.push(("sessions.json".into(), s.len() as u64, Body::Bytes(s)));
    }
    let mut slides = 0;
    for (id, path) in &src.slides {
        if !valid_slide_id(id) {
            continue;
        }
        let size = std::fs::metadata(path)?.len();
        plan.push((format!("slides/{id}.json"), size, Body::File(path)));
        slides += 1;
    }
    for (id, bytes) in &shows {
        plan.push((format!("live-shows/{id}.json"), bytes.len() as u64, Body::Bytes(bytes)));
    }
    let mut modules = Vec::new();
    for (i, (m, path)) in src.modules.iter().zip(&module_files).enumerate() {
        let size = std::fs::metadata(path)?.len();
        let entry = format!("modules/{i}.db");
        modules.push(ModuleEntry { entry: entry.clone(), size, sha: m.sha.clone(), info: m.info.clone() });
        plan.push((entry, size, Body::File(path)));
    }
    let manifest = Manifest {
        format: backup::FORMAT.into(),
        version,
        created_at: super::now_ms(),
        app_version: app_version.into(),
        platform: std::env::consts::OS.into(),
        counts: serde_json::to_value(src.user.counts()).unwrap_or(Value::Null),
        settings: src.settings.as_ref().map_or(0, Map::len),
        sessions: src.sessions.as_ref().map_or(0, |s| s.sessions.len()),
        slides,
        shows: shows.len(),
        modules,
        entries: plan.iter().map(|(name, size, _)| EntryInfo { name: name.clone(), size: *size }).collect(),
    };
    let total = manifest.total_bytes();

    // Header (also the AAD of every chunk).
    let password = password.filter(|p| !p.is_empty());
    let mut key = None;
    let mut header = Header { format: backup::FORMAT.into(), version, encrypted: false, compression: "deflate".into(), chunk: CHUNK as u32, kdf: None, nonce: None };
    let mut prefix = [0u8; 7];
    if let Some(pw) = password {
        let mut salt = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut salt);
        rand::rngs::OsRng.fill_bytes(&mut prefix);
        key = Some(Zeroizing::new(backup::derive_key(pw, &salt, kdf)?));
        header.encrypted = true;
        header.kdf = Some(KdfHeader { name: "argon2id".into(), params: kdf, salt: hex::encode(salt) });
        header.nonce = Some(hex::encode(prefix));
    }
    let header_json = json(&header)?;
    let mut head = Vec::with_capacity(12 + header_json.len());
    head.extend_from_slice(MAGIC);
    head.extend_from_slice(&(header_json.len() as u32).to_le_bytes());
    head.extend_from_slice(&header_json);

    let mut out = BufWriter::with_capacity(1 << 20, File::create(part)?);
    out.write_all(&head).map_err(io_err)?;
    let sink = match key {
        None => Sink::Plain(out),
        Some(k) => Sink::Sealed(Box::new(ChunkWriter {
            inner: out,
            cipher: Aes256Gcm::new_from_slice(&k[..]).map_err(|_| UserError::Decrypt)?,
            prefix,
            aad: head.clone(),
            chunk: CHUNK,
            buf: Vec::with_capacity(CHUNK),
            counter: 0,
        })),
    };
    let mut w = DeflateEncoder::new(sink, Compression::fast());

    let manifest_json = json(&manifest)?;
    write_record(&mut w, b'M', "manifest.json", manifest_json.len() as u64, &mut &manifest_json[..], &mut |_| true)?;
    let mut done = 0u64;
    if !progress(0, total) {
        return Err(cancelled());
    }
    for (name, size, body) in &plan {
        let mut step = |n: u64| {
            done += n;
            progress(done, total)
        };
        match body {
            Body::Bytes(b) => write_record(&mut w, b'F', name, *size, &mut &b[..], &mut step)?,
            Body::File(p) => {
                let mut f = BufReader::with_capacity(1 << 20, File::open(p)?).take(*size);
                write_record(&mut w, b'F', name, *size, &mut f, &mut step)?;
            }
        }
    }
    let end = json(&serde_json::json!({ "entries": plan.len(), "bytes": total }))?;
    write_record(&mut w, b'Z', "end", end.len() as u64, &mut &end[..], &mut |_| true)?;
    let file = w.finish().map_err(io_err)?.finish().map_err(io_err)?;
    file.sync_all().map_err(io_err)?;
    Ok(())
}

// ---- reading -----------------------------------------------------------------------------------

/// What a chosen file is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FileKind {
    /// Full backup (version 2).
    Full,
    /// Anything else (version 1 JSON backup or a Socinus Bible backup; the caller decides).
    Other,
}

/// Kind of a file and whether it is encrypted (full backups only; read from the header).
pub fn sniff(path: &Path) -> Result<(FileKind, bool)> {
    let mut f = File::open(path)?;
    let mut magic = [0u8; 8];
    let mut got = Vec::with_capacity(8);
    read_up_to(&mut f, &mut got, 8)?;
    if got.len() < 8 || got[..] != MAGIC[..] {
        return Ok((FileKind::Other, false));
    }
    magic.copy_from_slice(&got);
    let (header, _) = read_header(&mut f, magic)?;
    Ok((FileKind::Full, header.encrypted))
}

fn read_header(r: &mut impl Read, magic: [u8; 8]) -> Result<(Header, Vec<u8>)> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).map_err(io_err)?;
    let n = u32::from_le_bytes(len) as usize;
    if n == 0 || n > MAX_HEADER {
        return Err(damaged("header"));
    }
    let mut json_bytes = vec![0u8; n];
    r.read_exact(&mut json_bytes).map_err(io_err)?;
    let header: Header = serde_json::from_slice(&json_bytes).map_err(|_| damaged("header"))?;
    if header.format != backup::FORMAT {
        return Err(UserError::Format("not a Socinus Studio backup".into()));
    }
    if header.version > VERSION {
        return Err(UserError::Format(format!("backup from a newer version of Socinus Studio (format {})", header.version)));
    }
    if header.compression != "deflate" {
        return Err(UserError::Format(format!("unknown compression {}", header.compression)));
    }
    let mut aad = Vec::with_capacity(12 + n);
    aad.extend_from_slice(&magic);
    aad.extend_from_slice(&len);
    aad.extend_from_slice(&json_bytes);
    Ok((header, aad))
}

/// The decompressed (and decrypted) record stream of a full backup.
fn open_stream(path: &Path, password: Option<&str>) -> Result<Box<dyn Read>> {
    let mut f = BufReader::with_capacity(1 << 20, File::open(path)?);
    let mut magic = [0u8; 8];
    f.read_exact(&mut magic).map_err(|_| UserError::Format("not a full backup".into()))?;
    if &magic != MAGIC {
        return Err(UserError::Format("not a full backup".into()));
    }
    let (header, aad) = read_header(&mut f, magic)?;
    if !header.encrypted {
        return Ok(Box::new(DeflateDecoder::new(f)));
    }
    let pw = password.filter(|p| !p.is_empty()).ok_or(UserError::PasswordRequired)?;
    let kdf = header.kdf.ok_or_else(|| damaged("key derivation"))?;
    if kdf.name != "argon2id" {
        return Err(UserError::Format(format!("unknown key derivation {}", kdf.name)));
    }
    let salt = hex::decode(&kdf.salt).map_err(|_| damaged("salt"))?;
    let prefix: [u8; 7] = hex::decode(header.nonce.unwrap_or_default()).ok().and_then(|v| v.try_into().ok()).ok_or_else(|| damaged("nonce"))?;
    let chunk = header.chunk as usize;
    if salt.len() < 8 || !(4096..=16 * CHUNK).contains(&chunk) {
        return Err(damaged("header"));
    }
    // Tighter than version 1: a file cannot make opening it cost more than 256 MiB or 4 passes.
    let p = kdf.params;
    if p.m > MAX_KDF_MEMORY_KIB || p.t > MAX_KDF_PASSES {
        return Err(UserError::Format("invalid key derivation parameters".into()));
    }
    let key = Zeroizing::new(backup::derive_key(pw, &salt, p)?);
    let reader = ChunkReader {
        inner: f,
        cipher: Aes256Gcm::new_from_slice(&key[..]).map_err(|_| UserError::Decrypt)?,
        prefix,
        aad,
        chunk,
        counter: 0,
        plain: Vec::new(),
        pos: 0,
        done: false,
        carry: None,
    };
    Ok(Box::new(DeflateDecoder::new(reader)))
}

fn read_head(r: &mut dyn Read) -> Result<(u8, String, u64)> {
    let mut kind = [0u8; 1];
    r.read_exact(&mut kind).map_err(io_err)?;
    let mut len = [0u8; 2];
    r.read_exact(&mut len).map_err(io_err)?;
    let n = u16::from_le_bytes(len) as usize;
    if n == 0 || n > MAX_NAME {
        return Err(damaged("entry name"));
    }
    let mut name = vec![0u8; n];
    r.read_exact(&mut name).map_err(io_err)?;
    let name = String::from_utf8(name).map_err(|_| damaged("entry name"))?;
    let mut size = [0u8; 8];
    r.read_exact(&mut size).map_err(io_err)?;
    Ok((kind[0], name, u64::from_le_bytes(size)))
}

/// Reads the data of a record into memory (bounded) and checks its hash.
fn read_small(r: &mut dyn Read, size: u64, max: u64) -> Result<Vec<u8>> {
    if size > max {
        return Err(damaged("entry too large"));
    }
    let mut data = Vec::with_capacity(size.min(MAX_PREALLOC) as usize);
    Read::take(&mut *r, size).read_to_end(&mut data).map_err(io_err)?;
    if data.len() as u64 != size {
        return Err(damaged("truncated"));
    }
    check_hash(r, Sha256::digest(&data).as_slice())?;
    Ok(data)
}

fn check_hash(r: &mut dyn Read, got: &[u8]) -> Result<()> {
    let mut want = [0u8; 32];
    r.read_exact(&mut want).map_err(io_err)?;
    if got != want {
        return Err(damaged("checksum"));
    }
    Ok(())
}

fn read_manifest_from(r: &mut dyn Read) -> Result<Manifest> {
    let (kind, name, size) = read_head(r)?;
    if kind != b'M' || name != "manifest.json" {
        return Err(damaged("manifest"));
    }
    let mut m: Manifest = serde_json::from_slice(&read_small(r, size, MAX_MANIFEST)?).map_err(|_| damaged("manifest"))?;
    if m.format != backup::FORMAT || m.version == 0 || m.version > VERSION {
        return Err(damaged("manifest"));
    }
    if m.entries.len() > MAX_ENTRIES || m.modules.len() > m.entries.len() || m.entries.iter().any(|e| !entry_name_ok(&e.name)) {
        return Err(damaged("manifest entries"));
    }
    if m.entries.iter().try_fold(0u64, |a, e| a.checked_add(e.size)).is_none() {
        return Err(damaged("manifest sizes"));
    }
    let sizes: HashMap<&str, u64> = m.entries.iter().map(|e| (e.name.as_str(), e.size)).collect();
    let mut module_entries = HashSet::new();
    let modules_ok = m.modules.iter().all(|me| me.entry.starts_with("modules/") && sizes.get(me.entry.as_str()) == Some(&me.size) && module_entries.insert(me.entry.as_str()));
    if sizes.len() != m.entries.len() || !modules_ok {
        return Err(damaged("manifest entries"));
    }
    // Shown before restoring and written to the module index: bounded like an import.
    for me in &mut m.modules {
        me.info = crate::modules::cleaned_info(&me.info);
        me.sha = me.sha.chars().filter(char::is_ascii_hexdigit).take(64).collect();
    }
    m.app_version = crate::modules::clean_label(&m.app_version, 40);
    m.platform = crate::modules::clean_label(&m.platform, 20);
    Ok(m)
}

/// Reads only the manifest (fast preview; decrypts the first chunk when encrypted).
pub fn read_manifest(path: &Path, password: Option<&str>) -> Result<Manifest> {
    let mut r = open_stream(path, password)?;
    read_manifest_from(&mut r)
}

struct HashingReader<'a> {
    inner: io::Take<&'a mut dyn Read>,
    hasher: Sha256,
    step: &'a mut dyn FnMut(u64) -> bool,
}

impl Read for HashingReader<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(out)?;
        self.hasher.update(&out[..n]);
        if n > 0 && !(self.step)(n as u64) {
            return Err(io::Error::other(Cancelled));
        }
        Ok(n)
    }
}

/// Reads the whole container, checks every hash and the end record, and hands each entry to
/// `sink` (which may read part of it; the rest is read and hashed here).
fn scan(path: &Path, password: Option<&str>, progress: Progress, sink: &mut dyn FnMut(&Manifest, &EntryInfo, &mut dyn Read) -> Result<()>) -> Result<Manifest> {
    let mut r = open_stream(path, password)?;
    let manifest = read_manifest_from(&mut r)?;
    let total = manifest.total_bytes();
    let mut done = 0u64;
    if !progress(0, total) {
        return Err(cancelled());
    }
    for e in &manifest.entries {
        let (kind, name, size) = read_head(&mut r)?;
        if kind != b'F' || name != e.name || size != e.size {
            return Err(damaged("entry order"));
        }
        let mut step = |n: u64| {
            done += n;
            progress(done, total)
        };
        let mut hr = HashingReader { inner: (&mut r as &mut dyn Read).take(size), hasher: Sha256::new(), step: &mut step };
        sink(&manifest, e, &mut hr)?;
        io::copy(&mut hr, &mut io::sink()).map_err(io_err)?;
        if hr.inner.limit() != 0 {
            return Err(damaged("truncated"));
        }
        let got = hr.hasher.finalize();
        check_hash(&mut r, got.as_slice())?;
    }
    let (kind, name, size) = read_head(&mut r)?;
    if kind != b'Z' || name != "end" {
        return Err(damaged("end record"));
    }
    let end: Value = serde_json::from_slice(&read_small(&mut r, size, 4096)?).map_err(|_| damaged("end record"))?;
    if end["entries"].as_u64() != Some(manifest.entries.len() as u64) || end["bytes"].as_u64() != Some(total) {
        return Err(damaged("end record"));
    }
    // Encrypted: reading on authenticates the last chunk (and finds appended data).
    let mut rest = [0u8; 1];
    if r.read(&mut rest).map_err(io_err)? != 0 {
        return Err(damaged("trailing data"));
    }
    Ok(manifest)
}

/// Reads the whole backup and checks every hash (the check after writing).
pub fn verify(path: &Path, password: Option<&str>, progress: Progress) -> Result<Manifest> {
    scan(path, password, progress, &mut |_, _, _| Ok(()))
}

/// Which modules to take out of a backup.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Want {
    pub books: bool,
    pub modules: bool,
}

/// The parts of a full backup, read and checked; module files staged on disk.
#[derive(Debug, Default)]
pub struct Extracted {
    pub manifest: Manifest,
    pub user: BackupData,
    pub settings: Option<Map<String, Value>>,
    pub sessions: Option<SessionStore>,
    pub slides: Vec<(String, Value)>,
    /// Shows of the Live Studio: id and file content (`null` when it is no JSON).
    pub shows: Vec<(String, Value)>,
    /// Module entries with their staged files (in `staging`).
    pub modules: Vec<(ModuleEntry, PathBuf)>,
}

/// Reads a full backup completely, checking every hash; module files go to `staging`. Nothing
/// outside `staging` is touched; on an error the staged files are removed.
pub fn extract(path: &Path, password: Option<&str>, staging: &Path, want: Want, progress: Progress) -> Result<Extracted> {
    std::fs::create_dir_all(staging)?;
    let mut x = Extracted::default();
    let mut staged: Vec<PathBuf> = Vec::new();
    let mut by_entry: Option<HashMap<String, usize>> = None;
    let (mut slide_bytes, mut show_bytes) = (0u64, 0u64);
    let r = scan(path, password, progress, &mut |m, e, data| {
        match e.name.as_str() {
            "user.json" => {
                if e.size > MAX_USER_JSON {
                    return Err(damaged("entry too large"));
                }
                // A read error (cancel, hash, decryption) keeps its own message.
                x.user = serde_json::from_reader(BufReader::new(data)).map_err(|e| if e.is_io() { io_err(std::io::Error::from(e)) } else { damaged("user data") })?;
            }
            "settings.json" => {
                let map: Map<String, Value> = serde_json::from_slice(&read_limited(data, e.size, MAX_SETTINGS)?).map_err(|_| damaged("settings"))?;
                x.settings = Some(map.into_iter().filter(|(k, v)| settings_key_ok(k) && v.is_string()).collect());
            }
            "sessions.json" => {
                x.sessions = Some(serde_json::from_slice(&read_limited(data, e.size, MAX_SESSIONS_JSON)?).map_err(|_| damaged("sessions"))?);
            }
            name if name.starts_with("slides/") => {
                let id = name.trim_start_matches("slides/").trim_end_matches(".json").to_string();
                // A damaged deck is skipped, not fatal (the hash still guards the container); beyond
                // the count and size limits the rest are skipped too.
                if e.size <= MAX_SLIDE && x.slides.len() < MAX_SLIDES && slide_bytes.saturating_add(e.size) <= MAX_SLIDES_BYTES {
                    slide_bytes += e.size;
                    if let Ok(v) = serde_json::from_slice::<Value>(&read_limited(data, e.size, MAX_SLIDE)?) {
                        x.slides.push((id, v));
                    }
                }
            }
            name if name.starts_with("live-shows/") => {
                let id = name.trim_start_matches("live-shows/").trim_end_matches(".json").to_string();
                // Limits as for slide decks; a damaged show is not fatal, `restore_show` reports it.
                if e.size <= show::MAX_FILE_BYTES && x.shows.len() < MAX_SHOWS && show_bytes.saturating_add(e.size) <= MAX_SHOWS_BYTES {
                    show_bytes += e.size;
                    x.shows.push((id, serde_json::from_slice(&read_limited(data, e.size, show::MAX_FILE_BYTES)?).unwrap_or(Value::Null)));
                }
            }
            name if name.starts_with("modules/") => {
                if by_entry.is_none() {
                    modules_fit(m, want, staging)?;
                }
                let index = by_entry.get_or_insert_with(|| m.modules.iter().enumerate().map(|(i, me)| (me.entry.clone(), i)).collect());
                let Some(me) = index.get(name).map(|&i| &m.modules[i]) else { return Ok(()) };
                if !(if me.is_book() { want.books } else { want.modules }) {
                    return Ok(());
                }
                let n = name.trim_start_matches("modules/").trim_end_matches(".db");
                let dest = staging.join(format!("module-{n}.db.part"));
                staged.push(dest.clone());
                let mut out = BufWriter::with_capacity(1 << 20, File::create(&dest)?);
                // Bounded by the entry size itself (the module's own limit), not only by the
                // container read around it: a module never writes more to disk than it declared.
                if io::copy(&mut data.take(me.size.saturating_add(1)), &mut out).map_err(io_err)? > me.size {
                    return Err(damaged("module entry too large"));
                }
                out.flush().map_err(io_err)?;
                x.modules.push((me.clone(), dest));
            }
            _ => {}
        }
        Ok(())
    });
    match r {
        Ok(manifest) => {
            x.manifest = manifest;
            Ok(x)
        }
        Err(e) => {
            for p in staged {
                let _ = std::fs::remove_file(p);
            }
            Err(e)
        }
    }
}

/// Largest module file taken from a backup (an import unpacks at most this much as well).
const MAX_MODULE_FILE: u64 = 4 * 1024 * 1024 * 1024;
/// Free space left over on the staging volume after the modules of a restore (QA 0.4.0 R2-N5).
const STAGING_RESERVE: u64 = 256 * 1024 * 1024;

/// Checks the modules a restore takes before the first byte is staged: at most as many as a module
/// folder holds, none larger than an import may be, and room for all of them on the staging
/// volume (where the free space can be read).
fn modules_fit(m: &Manifest, want: Want, staging: &Path) -> Result<()> {
    let wanted: Vec<u64> = m.modules.iter().filter(|e| if e.is_book() { want.books } else { want.modules }).map(|e| e.size).collect();
    if wanted.len() > crate::modules::MAX_MODULES {
        return Err(damaged("too many modules"));
    }
    if wanted.iter().any(|&s| s > MAX_MODULE_FILE) {
        return Err(damaged("module entry too large"));
    }
    let need = wanted.iter().fold(STAGING_RESERVE, |a, &s| a.saturating_add(s));
    if crate::commands::fullbackup::space(staging).is_some_and(|(free, _)| free < need) {
        return Err(UserError::Invalid(NO_SPACE.into()));
    }
    Ok(())
}

fn read_limited(data: &mut dyn Read, size: u64, max: u64) -> Result<Vec<u8>> {
    if size > max {
        return Err(damaged("entry too large"));
    }
    let mut v = Vec::with_capacity(size.min(MAX_PREALLOC) as usize);
    data.read_to_end(&mut v).map_err(io_err)?;
    Ok(v)
}

// ---- applying ----------------------------------------------------------------------------------

/// Adds the sessions of a backup that are not present (by id) as archived sessions, most recently
/// used first and only into free places (never pushing out a session of this computer); never
/// touches existing ones. Returns how many were added.
pub fn merge_sessions(store: &mut SessionStore, incoming: SessionStore, now: i64) -> usize {
    let mut free = sessions::MAX_ARCHIVED.saturating_sub(store.sessions.len());
    let mut list = incoming.sessions;
    list.sort_by_key(|s| std::cmp::Reverse(s.last_used));
    let mut n = 0;
    for mut s in list {
        if free == 0 {
            break;
        }
        if !sessions::is_session_id(&s.id) || store.get(&s.id).is_some() {
            continue;
        }
        let too_large = |v: &Option<Value>| v.as_ref().is_some_and(|v| serde_json::to_vec(v).map_or(true, |b| b.len() > MAX_SESSION_PART));
        if too_large(&s.layout) || too_large(&s.links) || too_large(&s.meta) {
            continue;
        }
        s.name = sessions::clean_name(&s.name);
        s.linked_to = None;
        s.last_used = s.last_used.min(now);
        store.sessions.push(s);
        free -= 1;
        n += 1;
    }
    store.seq = store.seq.max(incoming.seq.min(MAX_SESSION_SEQ));
    n
}

/// What became of a show of a backup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShowRestored {
    Added,
    /// The library holds another state of the show: the backup's was added beside it.
    AddedBeside,
    /// The library holds this very show (or it was added beside before).
    Present,
}

/// Puts a show of a backup made at `made_at` into the show library `dir`, checked and repaired like
/// every show written there. No show of the library is ever overwritten: the Live Studio may have
/// it open and would save over it again. Where the library holds another state of the show, the
/// backup's goes beside it, with the day of the backup in its name and an id of its own (made from
/// the content, so restoring once more adds nothing).
pub fn restore_show(dir: &Path, id: &str, file: &Value, made_at: i64) -> Result<ShowRestored> {
    let checked = match show::check_show(&file["show"]) {
        ShowCheck::Ok { show, .. } if show::valid_id(id) => show,
        ShowCheck::NewerSchema => return Err(UserError::Format("show written by a newer version of Socinus Studio".into())),
        _ => return Err(damaged("show")),
    };
    let mut name = crate::modules::clean_label(file["name"].as_str().unwrap_or_default(), show::MAX_NAME);
    let mut path = dir.join(format!("{id}.json"));
    let beside = path.exists();
    if beside {
        if show::load(dir, id).is_ok_and(|here| here.show.as_ref() == Some(&checked)) {
            return Ok(ShowRestored::Present);
        }
        let day = format!("({})", autobackup::day(made_at));
        name = crate::modules::clean_label(&name, show::MAX_NAME - day.len() - 1);
        name = format!("{name} {day}").trim_start().to_string();
        let digest = Sha256::new().chain_update(id).chain_update(json(&checked)?).finalize();
        path = dir.join(format!("{}.json", hex::encode(&digest[..16])));
        if path.exists() {
            return Ok(ShowRestored::Present);
        }
    }
    let updated_at = file["updatedAt"].as_i64().unwrap_or(0).min(super::now_ms());
    std::fs::create_dir_all(dir)?;
    crate::fileio::write_durable(&path, &json(&serde_json::json!({ "name": name, "updatedAt": updated_at, "show": checked }))?)?;
    Ok(if beside { ShowRestored::AddedBeside } else { ShowRestored::Added })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::import::{self, Pending};
    use crate::modules::ModuleStore;
    use crate::sessions::SessionRecord;
    use crate::user::{model, open_memory, Anchor};
    use std::sync::Arc;

    const FAST: KdfParams = KdfParams { m: 64, t: 1, p: 1 };

    fn tmp(name: &str) -> PathBuf {
        use std::sync::atomic::{AtomicU64, Ordering};
        static N: AtomicU64 = AtomicU64::new(0);
        let d = std::env::temp_dir().join(format!("sozzini-fullbackup-{}-{}-{name}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn user_db() -> rusqlite::Connection {
        let mut c = open_memory().unwrap();
        let v = Anchor::Bible { version: None, canon_from: 43_003_016, canon_to: 43_003_016, word_from: None, word_to: None };
        model::add_highlight(&c, &v, "green", "fill").unwrap();
        model::add_note(&mut c, &v, "Gott liebt die Welt", &["Liebe".into()]).unwrap();
        model::add_bookmark(&c, &v, "").unwrap();
        c
    }

    /// A module store with one personal book (Markdown) and one dictionary module.
    fn modules(dir: &Path) -> ModuleStore {
        let store = ModuleStore::open(&dir.join("modules")).unwrap();
        let pending = Pending::default();
        let md = dir.join("notizen.md");
        std::fs::write(&md, "---\ntitle: Meine Notizen\n---\n# Einleitung\nRöm 5,8 Liebe Gottes.\n").unwrap();
        let dict = dir.join("X.dictionary.SQLite3");
        let c = rusqlite::Connection::open(&dict).unwrap();
        c.execute_batch(
            "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE dictionary (topic TEXT, definition TEXT);
             INSERT INTO info VALUES ('description', 'Testlexikon'); INSERT INTO dictionary VALUES ('Agape', 'Liebe');",
        )
        .unwrap();
        drop(c);
        let bible = dir.join("zef.xml");
        std::fs::write(
            &bible,
            r#"<?xml version="1.0" encoding="utf-8"?><XMLBIBLE biblename="T"><INFORMATION><title>Testbibel</title><language>GER</language><identifier>TB</identifier></INFORMATION>
<BIBLEBOOK bnumber="43"><CHAPTER cnumber="3"><VERS vnumber="16">Also hat Gott die Welt geliebt.</VERS></CHAPTER></BIBLEBOOK></XMLBIBLE>"#,
        )
        .unwrap();
        for p in [md, dict, bible] {
            let r = import::stage(&store, &pending, &p, &[], Arc::new(|_| {})).unwrap();
            for it in &r.items {
                assert!(it.error.is_none(), "{:?}", it.error);
                import::commit(&store, &pending, &r.token, it.index, None, None).unwrap();
            }
        }
        store
    }

    const SHOW: &str = "0b8f6a52-6a4e-4a53-9d0e-2f1f5f3c7a11";

    /// A show with one scene of this name and an image source from the media library.
    fn a_show(scene: &str) -> Value {
        serde_json::json!({
            "schema": 1,
            "formats": [{ "id": "landscape", "name": "", "base": { "w": 1280, "h": 720 }, "output": { "w": 1280, "h": 720 }, "fps": 30, "videoKbps": 4500, "active": true }],
            "sources": [{ "id": "bild", "name": "Bild", "kind": "image", "mediaId": "a".repeat(64), "fit": "fit" }],
            "scenes": [{ "id": "szene", "name": scene, "items": [] }],
            "programSceneId": "szene",
        })
    }

    fn sources(c: &rusqlite::Connection, ms: &ModuleStore, dir: &Path) -> Sources {
        let deck = dir.join("deck.json");
        std::fs::write(&deck, br#"{"title":"Predigt","slides":[{"kind":"text","text":"Hallo"}]}"#).unwrap();
        let mut settings = Map::new();
        settings.insert("sozzini.settings".into(), Value::String(r#"{"state":{"theme":"dark"}}"#.into()));
        let mut sessions = SessionStore::default();
        sessions.create(crate::sessions::SessionSeed { name: Some("Römerbrief".into()), renamed: true, ..Default::default() }, 1);
        let library = dir.join("live-shows");
        show::save(&library, SHOW, Some("Gottesdienst"), &a_show("Kanzel"), 1_766_000_000_000).unwrap();
        Sources {
            user: backup::collect(c).unwrap(),
            settings: Some(settings),
            sessions: Some(sessions),
            slides: vec![("predigt-1".into(), deck)],
            shows: vec![(SHOW.into(), library.join(format!("{SHOW}.json")))],
            modules: ms.backup_rows().unwrap().into_iter().map(|(info, path, sha)| ModuleSource { info, sha, path }).collect(),
        }
    }

    /// QA 0.4.0 R2-N5: a backup that lists more modules than a module folder may hold is refused
    /// before its module entries are copied into the staging folder.
    #[test]
    fn restore_refuses_more_modules_than_allowed() {
        let dir = tmp("many");
        let c = user_db();
        let ms = modules(&dir);
        let mut src = sources(&c, &ms, &dir);
        let one = src.modules.remove(0);
        src.modules = (0..=crate::modules::MAX_MODULES).map(|_| ModuleSource { info: one.info.clone(), sha: one.sha.clone(), path: one.path.clone() }).collect();
        let file = dir.join("many.szbackup");
        write(&file, &src, None, FAST, "0.4.0", &mut |_, _| true).unwrap();
        let staging = dir.join("staging");
        let err = extract(&file, None, &staging, Want { books: true, modules: true }, &mut |_, _| true).unwrap_err();
        assert!(err.to_string().contains("too many modules"), "{err}");
        let left = std::fs::read_dir(&staging).map(|d| d.count()).unwrap_or(0);
        assert_eq!(left, 0, "nothing staged");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn roundtrip(password: Option<&str>) {
        let dir = tmp(if password.is_some() { "enc" } else { "plain" });
        let c = user_db();
        let ms = modules(&dir);
        assert_eq!(ms.list().len(), 3);
        let src = sources(&c, &ms, &dir);
        let file = dir.join("full.szbackup");
        let mut calls = 0;
        let size = write(&file, &src, password, FAST, "0.3.0", &mut |_, _| {
            calls += 1;
            true
        })
        .unwrap();
        assert!(size > 0 && calls > 0);
        assert!(!part_path(&file).exists());
        assert_eq!(sniff(&file).unwrap(), (FileKind::Full, password.is_some()));
        if password.is_some() {
            assert!(matches!(read_manifest(&file, None), Err(UserError::PasswordRequired)));
            assert!(matches!(read_manifest(&file, Some("falsch")), Err(UserError::Decrypt)));
            let raw = std::fs::read(&file).unwrap();
            assert!(!raw.windows(5).any(|w| w == b"Agape"), "no plain text in the encrypted file");
        }
        let m = verify(&file, password, &mut |_, _| true).unwrap();
        assert_eq!((m.settings, m.sessions, m.slides, m.shows, m.modules.len()), (1, 1, 1, 1, 3));
        assert_eq!(m.modules.iter().filter(|e| e.is_book()).count(), 1);
        assert_eq!(read_manifest(&file, password).unwrap(), m);

        // Restore on a "new computer": fresh user.db and module directory.
        let new_dir = tmp("new");
        let target = ModuleStore::open(&new_dir.join("modules")).unwrap();
        let x = extract(&file, password, &new_dir.join("staging"), Want { books: true, modules: true }, &mut |_, _| true).unwrap();
        assert_eq!(x.user.counts(), src.user.counts());
        assert_eq!(x.settings, src.settings);
        assert_eq!(x.slides[0].1["title"], "Predigt");
        // The show of the Live Studio (audit C4), with its name and time.
        let library = new_dir.join("live-shows");
        assert_eq!(restore_show(&library, &x.shows[0].0, &x.shows[0].1, m.created_at).unwrap(), ShowRestored::Added);
        let list = show::list(&library);
        assert_eq!(list.iter().map(|s| (s.id.as_str(), s.name.as_str(), s.updated_at)).collect::<Vec<_>>(), [(SHOW, "Gottesdienst", 1_766_000_000_000)]);
        assert_eq!(show::load(&library, SHOW).unwrap().show, show::load(&dir.join("live-shows"), SHOW).unwrap().show);
        let mut store = SessionStore::default();
        assert_eq!(merge_sessions(&mut store, x.sessions.clone().unwrap(), i64::MAX), 1);
        assert_eq!(store.sessions[0].name, "Römerbrief");
        assert_eq!(merge_sessions(&mut store, x.sessions.unwrap(), i64::MAX), 0, "no duplicates");
        let mut fresh = open_memory().unwrap();
        let n = backup::restore(&mut fresh, &x.user, backup::ImportMode::Merge).unwrap();
        assert_eq!((n.highlights, n.notes, n.bookmarks), (1, 1, 1));
        for (entry, staged) in &x.modules {
            assert!(target.adopt(staged, &entry.info, &entry.sha).unwrap().is_some());
            assert!(!staged.exists());
        }
        let titles: Vec<String> = target.list().into_iter().map(|m| m.title).collect();
        assert!(titles.contains(&"Meine Notizen".to_string()), "{titles:?}");
        assert_eq!(target.list().len(), 3);
        // The restored Bible is searchable (full-text index rebuilt in the fresh copy).
        let bible = target.list().into_iter().find(|m| m.kind == crate::modules::ModuleKind::Bible).unwrap();
        let hits: i64 = target.with(bible.id, |c| Ok(c.query_row(&format!("SELECT count(*) FROM fts_bible_{} WHERE fts_bible_{} MATCH 'geliebt'", bible.code.to_ascii_lowercase(), bible.code.to_ascii_lowercase()), [], |r| r.get(0))?)).unwrap();
        assert_eq!(hits, 1);
        // Restoring again installs nothing twice.
        let x = extract(&file, password, &new_dir.join("staging"), Want { books: true, modules: true }, &mut |_, _| true).unwrap();
        for (entry, staged) in &x.modules {
            assert!(target.adopt(staged, &entry.info, &entry.sha).unwrap().is_none());
            assert!(!staged.exists());
        }
        // Without modules: only the book is staged.
        let x = extract(&file, password, &new_dir.join("staging2"), Want { books: true, modules: false }, &mut |_, _| true).unwrap();
        assert_eq!(x.modules.len(), 1);
        assert!(x.modules[0].0.is_book());
    }

    #[test]
    fn full_roundtrip_plain() {
        roundtrip(None);
    }

    #[test]
    fn full_roundtrip_encrypted() {
        roundtrip(Some("geheim"));
    }

    /// Audit C4: a restore never changes a show of the library; another state of it comes in
    /// beside it, once.
    #[test]
    fn a_restored_show_never_overwrites_one_of_the_library() {
        let library = tmp("shows").join("live-shows");
        let made_at = 1_766_400_000_000; // 2025-12-22
        let file = |name: &str, scene: &str| serde_json::json!({ "name": name, "updatedAt": 5, "show": a_show(scene) });
        let names = || {
            let mut n: Vec<String> = show::list(&library).into_iter().map(|s| s.name).collect();
            n.sort();
            n
        };
        assert_eq!(restore_show(&library, SHOW, &file("Gottesdienst", "Kanzel"), made_at).unwrap(), ShowRestored::Added);
        assert_eq!(restore_show(&library, SHOW, &file("Gottesdienst", "Kanzel"), made_at).unwrap(), ShowRestored::Present);

        // Changed here since the backup.
        show::save(&library, SHOW, None, &a_show("Kanzel, neu"), 9).unwrap();
        let here = std::fs::read(library.join(format!("{SHOW}.json"))).unwrap();
        assert_eq!(restore_show(&library, SHOW, &file("Gottesdienst", "Kanzel"), made_at).unwrap(), ShowRestored::AddedBeside);
        assert_eq!(restore_show(&library, SHOW, &file("Gottesdienst", "Kanzel"), made_at).unwrap(), ShowRestored::Present, "not twice");
        assert_eq!(names(), ["Gottesdienst", "Gottesdienst (2025-12-22)"]);
        assert_eq!(std::fs::read(library.join(format!("{SHOW}.json"))).unwrap(), here, "the show here is untouched");
        let copy = show::list(&library).into_iter().find(|s| s.id != SHOW).unwrap();
        assert_eq!(show::load(&library, &copy.id).unwrap().show.unwrap()["scenes"][0]["name"], "Kanzel");
        // A name at its limit still shows the day.
        assert_eq!(restore_show(&library, SHOW, &file(&"x".repeat(show::MAX_NAME), "Altar"), made_at).unwrap(), ShowRestored::AddedBeside);
        assert!(names().iter().any(|n| n.starts_with("xxx") && n.ends_with(" (2025-12-22)") && n.chars().count() == show::MAX_NAME), "{:?}", names());

        // A file the Live Studio cannot read here is not overwritten either.
        std::fs::write(library.join("kaputt.json"), b"{").unwrap();
        assert_eq!(restore_show(&library, "kaputt", &file("Andacht", "Kanzel"), made_at).unwrap(), ShowRestored::AddedBeside);
        assert_eq!(std::fs::read(library.join("kaputt.json")).unwrap(), b"{");
        // What is no show, comes from a newer app or has a path for an id is refused.
        let newer = serde_json::json!({ "name": "n", "show": { "schema": 99 } });
        for (id, bad) in [("neu", Value::Null), ("neu", newer), ("../neu", file("n", "s"))] {
            assert!(restore_show(&library, id, &bad, made_at).is_err(), "{id} {bad}");
        }
        assert!(!library.join("neu.json").exists() && !library.join("../neu.json").exists());
    }

    /// Audit C4: only a backup with shows needs this version; one without is what 0.5.0 wrote and
    /// reads, and restores as before.
    #[test]
    fn a_backup_without_shows_keeps_the_format_of_earlier_versions() {
        let dir = tmp("format");
        let ms = modules(&dir);
        let mut src = sources(&user_db(), &ms, &dir);
        let header = |file: &Path| -> Value {
            let raw = std::fs::read(file).unwrap();
            serde_json::from_slice(&raw[12..12 + u32::from_le_bytes(raw[8..12].try_into().unwrap()) as usize]).unwrap()
        };
        let file = dir.join("b.szbackup");
        write(&file, &src, None, FAST, "1.0.0", &mut |_, _| true).unwrap();
        assert_eq!((header(&file)["version"].as_u64(), read_manifest(&file, None).unwrap().version), (Some(3), 3));

        // A show deleted while the backup starts is left out, the rest is saved.
        std::fs::remove_file(&src.shows[0].1).unwrap();
        write(&file, &src, None, FAST, "1.0.0", &mut |_, _| true).unwrap();
        assert_eq!(read_manifest(&file, None).unwrap().shows, 0);

        src.shows.clear();
        write(&file, &src, None, FAST, "0.5.0", &mut |_, _| true).unwrap();
        assert_eq!(header(&file)["version"], 2);
        let x = extract(&file, None, &dir.join("staging"), Want::default(), &mut |_, _| true).unwrap();
        assert_eq!((x.manifest.version, x.slides.len(), x.shows.len()), (2, 1, 0));
        // The manifest of 0.5.0 has no such field.
        let mut old = serde_json::to_value(&x.manifest).unwrap();
        assert!(old.as_object_mut().unwrap().remove("shows").is_some());
        assert_eq!(serde_json::from_value::<Manifest>(old).unwrap(), x.manifest);
    }

    #[test]
    fn large_entry_spans_many_chunks() {
        let dir = tmp("large");
        // Incompressible data larger than two chunks after deflate.
        let mut big = vec![0u8; 3 * CHUNK + 123];
        rand::rngs::OsRng.fill_bytes(&mut big);
        let path = dir.join("big.db");
        std::fs::write(&path, &big).unwrap();
        let info = ModuleInfo {
            id: 1,
            code: "U_0123456789".into(),
            kind: ModuleKind::Commentary,
            format: "mybible".into(),
            title: "Gross".into(),
            short: "G".into(),
            lang: "de".into(),
            license: String::new(),
            description: String::new(),
            author: String::new(),
            enabled: true,
            source_name: "g".into(),
            size: 0,
            imported_at: 0,
            stats: Default::default(),
        };
        let src = Sources { modules: vec![ModuleSource { info, sha: "ab".into(), path }], ..Default::default() };
        let file = dir.join("big.szbackup");
        write(&file, &src, Some("pw"), FAST, "t", &mut |_, _| true).unwrap();
        let x = extract(&file, Some("pw"), &dir.join("st"), Want { books: false, modules: true }, &mut |_, _| true).unwrap();
        assert_eq!(std::fs::read(&x.modules[0].1).unwrap(), big);

        // Cut at a chunk boundary (header + whole chunks): still detected.
        let raw = std::fs::read(&file).unwrap();
        let head = 12 + u32::from_le_bytes(raw[8..12].try_into().unwrap()) as usize;
        let cut = &raw[..head + 2 * (CHUNK + TAG)];
        let bad = dir.join("cut.szbackup");
        std::fs::write(&bad, cut).unwrap();
        assert!(verify(&bad, Some("pw"), &mut |_, _| true).is_err());
    }

    #[test]
    fn machine_local_meta_stays_out() {
        let dir = tmp("local-meta");
        let c = user_db();
        let ms = modules(&dir);
        let (book, book_path, book_sha) = ms.backup_rows().unwrap().into_iter().find(|(i, _, _)| i.kind == ModuleKind::Book).unwrap();
        const PATH: &str = "/Users/someone/Documents/Meine Notizen.md";
        let local = rusqlite::Connection::open(&book_path).unwrap();
        local
            .execute_batch(&format!("INSERT OR REPLACE INTO meta (key, value) VALUES ('source_path', '{PATH}'), ('source_mtime', '1765000000000'), ('source_size', '1234');"))
            .unwrap();
        drop(local);
        let keys = |p: &Path| -> i64 { rusqlite::Connection::open(p).unwrap().query_row("SELECT COUNT(*) FROM meta WHERE key LIKE 'source\\_%' ESCAPE '\\'", [], |r| r.get(0)).unwrap() };
        assert_eq!(keys(&book_path), 3);

        let file = dir.join("full.szbackup");
        write(&file, &sources(&c, &ms, &dir), None, FAST, "0.3.0", &mut |_, _| true).unwrap();
        assert_eq!(keys(&book_path), 3, "the installed book keeps its source file");
        let x = extract(&file, None, &dir.join("staging"), Want { books: true, modules: true }, &mut |_, _| true).unwrap();
        let (entry, staged) = x.modules.iter().find(|(e, _)| e.is_book()).unwrap();
        assert_eq!(keys(staged), 0);
        let raw = std::fs::read(staged).unwrap();
        assert!(!raw.windows(PATH.len()).any(|w| w == PATH.as_bytes()), "the path is overwritten, not only unlinked");
        let target = ModuleStore::open(&dir.join("new")).unwrap();
        let id = target.adopt(staged, &entry.info, &entry.sha).unwrap().unwrap();
        let n: i64 = target.with(id, |c| Ok(c.query_row("SELECT COUNT(*) FROM meta WHERE key IN ('source_path', 'source_mtime', 'source_size')", [], |r| r.get(0))?)).unwrap();
        assert_eq!(n, 0);

        // A backup written before (with the keys still in) is cleaned when restored.
        let older = ModuleStore::open(&dir.join("older")).unwrap();
        let staged = dir.join("older.db");
        std::fs::copy(&book_path, &staged).unwrap();
        let id = older.adopt(&staged, &book, &book_sha).unwrap().unwrap();
        let n: i64 = older.with(id, |c| Ok(c.query_row("SELECT COUNT(*) FROM meta WHERE key IN ('source_path', 'source_mtime', 'source_size')", [], |r| r.get(0))?)).unwrap();
        assert_eq!(n, 0);
    }

    fn sample_file(dir: &Path, password: Option<&str>) -> PathBuf {
        let c = user_db();
        let src = Sources { user: backup::collect(&c).unwrap(), ..Default::default() };
        let file = dir.join(format!("s-{}.szbackup", password.is_some()));
        write(&file, &src, password, FAST, "t", &mut |_, _| true).unwrap();
        file
    }

    #[test]
    fn corrupted_and_truncated_containers_are_rejected() {
        let dir = tmp("corrupt");
        for pw in [None, Some("pw")] {
            let file = sample_file(&dir, pw);
            let raw = std::fs::read(&file).unwrap();
            let head = 12 + u32::from_le_bytes(raw[8..12].try_into().unwrap()) as usize;
            // Flipped byte in the body.
            let mut flipped = raw.clone();
            let i = head + (raw.len() - head) / 2;
            flipped[i] ^= 0x55;
            let bad = dir.join("flipped.szbackup");
            std::fs::write(&bad, &flipped).unwrap();
            assert!(verify(&bad, pw, &mut |_, _| true).is_err(), "flipped byte, password {pw:?}");
            assert!(extract(&bad, pw, &dir.join("st"), Want::default(), &mut |_, _| true).is_err());
            // Truncated at several places.
            for cut in [raw.len() - 1, raw.len() - 20, head + 10, 20] {
                std::fs::write(&bad, &raw[..cut]).unwrap();
                assert!(verify(&bad, pw, &mut |_, _| true).is_err(), "cut at {cut}, password {pw:?}");
            }
            // Appended data.
            let mut longer = raw.clone();
            longer.extend_from_slice(b"junk");
            std::fs::write(&bad, &longer).unwrap();
            if pw.is_some() {
                assert!(verify(&bad, pw, &mut |_, _| true).is_err());
            }
            // Tampered header (AAD) breaks the encrypted body.
            if pw.is_some() {
                let mut h = raw.clone();
                let pos = raw[..head].windows(6).position(|w| w == b"\"chunk").unwrap();
                h[pos + 8] = if h[pos + 8] == b'1' { b'2' } else { b'1' };
                std::fs::write(&bad, &h).unwrap();
                assert!(verify(&bad, pw, &mut |_, _| true).is_err());
            }
        }
        // Not a backup at all.
        let junk = dir.join("junk.szbackup");
        std::fs::write(&junk, b"SZBACKUP\xff\xff\xff\xff").unwrap();
        assert!(verify(&junk, None, &mut |_, _| true).is_err());
    }

    #[test]
    fn cancel_leaves_no_partial_file() {
        let dir = tmp("cancel");
        let c = user_db();
        let src = Sources { user: backup::collect(&c).unwrap(), ..Default::default() };
        for pw in [None, Some("pw")] {
            let file = dir.join("x.szbackup");
            let r = write(&file, &src, pw, FAST, "t", &mut |_, _| false);
            assert!(matches!(&r, Err(UserError::Invalid(m)) if m == CANCELLED), "{r:?}");
            assert!(!file.exists() && !part_path(&file).exists());
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        }
        // Cancelling a restore leaves no staged files.
        let file = sample_file(&dir, None);
        let staging = dir.join("staging");
        let r = extract(&file, None, &staging, Want { books: true, modules: true }, &mut |done, _| done == 0);
        assert!(matches!(&r, Err(UserError::Invalid(m)) if m == CANCELLED), "{r:?}");
        assert_eq!(std::fs::read_dir(&staging).unwrap().count(), 0);
    }

    #[test]
    fn version_1_files_are_not_full_backups_and_still_open() {
        let dir = tmp("v1");
        let c = user_db();
        let data = backup::collect(&c).unwrap();
        for pw in [None, Some("pw")] {
            let bytes = backup::seal(&data, pw, FAST).unwrap();
            let p = dir.join("v1.szbackup");
            std::fs::write(&p, &bytes).unwrap();
            assert_eq!(sniff(&p).unwrap().0, FileKind::Other);
            assert!(read_manifest(&p, pw).is_err());
            assert_eq!(backup::open(&std::fs::read(&p).unwrap(), pw).unwrap().counts(), data.counts());
        }
    }

    #[test]
    fn restored_module_files_are_checked() {
        let dir = tmp("adopt");
        let ms = modules(&dir);
        let (info, path, sha) = ms.backup_rows().unwrap().remove(0);
        let target = ModuleStore::open(&dir.join("other")).unwrap();
        let staged = dir.join("staged.db");
        std::fs::copy(&path, &staged).unwrap();
        let c = rusqlite::Connection::open(&staged).unwrap();
        c.execute_batch("CREATE TABLE t (x); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END;").unwrap();
        drop(c);
        assert!(target.adopt(&staged, &info, &sha).is_err());
        assert!(!staged.exists(), "a rejected file is removed");
        assert!(target.list().is_empty());
    }

    #[test]
    fn crafted_module_files_are_refused() {
        let dir = tmp("crafted");
        let ms = modules(&dir);
        let rows = ms.backup_rows().unwrap();
        let target = ModuleStore::open(&dir.join("other")).unwrap();
        let crafted = [
            // Through writable_schema: names SQLite reserves for itself.
            "PRAGMA writable_schema = ON; INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('trigger', 'sqlite_x', 'meta', 0, 'CREATE TRIGGER sqlite_x AFTER INSERT ON meta BEGIN SELECT 1; END'); PRAGMA writable_schema = OFF;",
            "PRAGMA writable_schema = ON; INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('view', 'sqlite_v', 'sqlite_v', 0, 'CREATE VIEW sqlite_v AS SELECT 1'); PRAGMA writable_schema = OFF;",
            "PRAGMA writable_schema = ON; INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('table', 'sqlite_t', 'sqlite_t', 0, 'CREATE VIRTUAL TABLE sqlite_t USING fts5(x)'); PRAGMA writable_schema = OFF;",
            "CREATE VIEW v AS SELECT 1;",
            "CREATE TRIGGER tr AFTER INSERT ON meta BEGIN SELECT 1; END;",
            "CREATE VIRTUAL TABLE extra USING fts5(x);",
            "CREATE TABLE extra (x);",
            "CREATE INDEX meta_extra ON meta(value);",
        ];
        for (i, sql) in crafted.iter().enumerate() {
            for (info, path, sha) in &rows {
                let staged = dir.join(format!("staged-{i}.db"));
                std::fs::copy(path, &staged).unwrap();
                let c = rusqlite::Connection::open(&staged).unwrap();
                c.execute_batch(sql).unwrap();
                drop(c);
                assert!(target.adopt(&staged, info, sha).is_err(), "{} accepted with: {sql}", info.title);
                assert!(!staged.exists());
            }
        }
        assert!(target.list().is_empty());
        // Unchanged files go in (as a fresh copy).
        for (info, path, sha) in &rows {
            let staged = dir.join("staged-ok.db");
            std::fs::copy(path, &staged).unwrap();
            assert!(target.adopt(&staged, info, sha).unwrap().is_some(), "{}", info.title);
        }
        assert_eq!(target.list().len(), rows.len());
    }

    #[test]
    fn a_failed_check_never_replaces_the_last_good_file() {
        let dir = tmp("commit");
        let file = dir.join("b.szbackup");
        std::fs::write(&file, b"last good").unwrap();
        let src = Sources::default();
        // Written but damaged before the check: the old file stays as it was.
        let part = write_part(&file, &src, Some("pw"), FAST, "t", &mut |_, _| true).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"last good", "writing leaves the target alone");
        let raw = std::fs::read(&part).unwrap();
        std::fs::write(&part, &raw[..raw.len() - 20]).unwrap();
        assert!(verify(&part, Some("pw"), &mut |_, _| true).is_err());
        std::fs::remove_file(&part).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"last good");
        // Checked: now it replaces the old file in one step.
        let part = write_part(&file, &src, Some("pw"), FAST, "t", &mut |_, _| true).unwrap();
        verify(&part, Some("pw"), &mut |_, _| true).unwrap();
        commit(&part, &file).unwrap();
        assert!(!part.exists());
        verify(&file, Some("pw"), &mut |_, _| true).unwrap();
    }

    #[test]
    fn merged_sessions_only_fill_free_places() {
        let session = |id: &str, last_used: i64| SessionRecord { id: id.into(), last_used, ..Default::default() };
        let mut store = SessionStore::default();
        for i in 0..sessions::MAX_ARCHIVED - 2 {
            store.sessions.push(session(&format!("s-{i:03}"), 100));
        }
        let huge = SessionRecord { layout: Some(Value::String("x".repeat(MAX_SESSION_PART + 1))), ..session("s-huge", i64::MAX) };
        let incoming = SessionStore { sessions: vec![session("s-old", 5), huge, session("s-future", i64::MAX), session("s-mid", 50)], seq: u64::MAX };
        assert_eq!(merge_sessions(&mut store, incoming, 1000), 2);
        assert_eq!(store.sessions.len(), sessions::MAX_ARCHIVED);
        assert!(store.get("s-huge").is_none(), "oversized layouts stay out");
        let future = store.get("s-future").expect("the most recent one first");
        assert_eq!(future.last_used, 1000, "never in the future");
        assert!(store.get("s-mid").is_some() && store.get("s-old").is_none());
        assert_eq!(store.seq, MAX_SESSION_SEQ, "the sequence stays far from overflowing");
    }

    #[test]
    fn expensive_key_derivation_is_refused() {
        let dir = tmp("kdf");
        let file = dir.join("k.szbackup");
        write(&file, &Sources::default(), Some("pw"), FAST, "t", &mut |_, _| true).unwrap();
        let raw = std::fs::read(&file).unwrap();
        let n = u32::from_le_bytes(raw[8..12].try_into().unwrap()) as usize;
        let header = String::from_utf8(raw[12..12 + n].to_vec()).unwrap();
        let costly = header.replace("\"t\":1", "\"t\":9");
        assert_ne!(costly, header);
        let mut out = raw[..8].to_vec();
        out.extend_from_slice(&(costly.len() as u32).to_le_bytes());
        out.extend_from_slice(costly.as_bytes());
        out.extend_from_slice(&raw[12 + n..]);
        std::fs::write(&file, out).unwrap();
        assert!(matches!(read_manifest(&file, Some("pw")), Err(UserError::Format(m)) if m.contains("key derivation")));
    }

    #[test]
    fn manifest_with_foreign_entry_names_is_rejected() {
        assert!(entry_name_ok("modules/12.db") && entry_name_ok("slides/a-1.json") && entry_name_ok("live-shows/a-1.json") && entry_name_ok("user.json"));
        for bad in ["live-shows/../a.json", "live-shows/last", "live-shows/A.json", "../user.json", "modules/../x.db", "slides/A.json", "modules/x.db", "content/library.szdb", "keys.bin", "/etc/passwd"] {
            assert!(!entry_name_ok(bad), "{bad}");
        }
        assert!(settings_key_ok("sozzini.settings") && !settings_key_ok("other.key") && !settings_key_ok("sozzini.updates"));
        // Module titles from a backup: no reversed or hidden text, joiners stay.
        assert_eq!(crate::modules::clean_label("Bibel\u{202E}txt.exe\u{200B}", 40), "Bibeltxt.exe");
        assert_eq!(crate::modules::clean_label("क्\u{200D}ष", 40), "क्\u{200D}ष");
    }
}
