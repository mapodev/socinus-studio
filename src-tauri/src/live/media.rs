//! Media library of the Live Studio (`docs/livestream/SHOWS.md`): images, videos and audio files
//! the user picks in the system file dialog, copied into `live-media/<sha256>.<ext>` of the app
//! data folder (inside the sandbox container of the Mac App Store edition, too). The same file
//! imported twice is stored once.
//!
//! - The webview only ever sees media ids (the SHA-256 of the content, 64 hex digits) and
//!   metadata, never a path. The Live Studio window reads the bytes through the `livemedia:`
//!   protocol ([`serve`]): `livemedia://localhost/<id>` (Windows: `http://livemedia.localhost/<id>`)
//!   and `…/<id>.thumb` for the thumbnail of an image; byte ranges for video; every other window
//!   gets 403.
//! - The format comes from the content, not from the file name; only formats WebKit and WebView2
//!   play are taken (no SVG: it can carry scripts).
//! - Limits per file and for the whole library; failures are reported per file.
//! - Colour lookup tables for the video filters (package O): `.cube` text files have no magic
//!   bytes, so a file named `*.cube` that is text is parsed whole on import ([`check_cube`], the
//!   rules of `src/live/filters/lut.ts`) and refused as damaged when it breaks them.
//!
//! These are the user's own files: nothing here reads from the protected works.

use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::http::{header, Response, StatusCode};

use super::LiveError;

pub const DIR_NAME: &str = "live-media";
/// URI scheme of the media protocol (registered in `lib.rs`, allowed by the CSP).
pub const SCHEME: &str = "livemedia";
const INDEX_FILE: &str = "index.json";
const THUMB_DIR: &str = "thumbs";

pub const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_AUDIO_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_VIDEO_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// Largest `.cube` file (`filters/lut.ts::MAX_LUT_BYTES`; a 65³ table is about 8 MB).
pub const MAX_LUT_BYTES: u64 = 16 * 1024 * 1024;
/// Largest 3D and 1D table sizes of a `.cube` file (`filters/lut.ts`).
const MAX_LUT_3D: u64 = 65;
const MAX_LUT_1D: u64 = 4096;
pub const MAX_LIBRARY_BYTES: u64 = 20 * 1024 * 1024 * 1024;
pub const MAX_ITEMS: usize = 2000;
/// Longest side of a thumbnail (pixels).
const THUMB_SIDE: u32 = 320;
const MAX_NAME_CHARS: usize = 120;
/// Largest body of one protocol answer: longer reads are cut into ranges (media elements ask for
/// the rest), so a video is never held in memory as a whole.
const MAX_CHUNK: u64 = 4 * 1024 * 1024;
/// Files up to this size are answered whole when no range is asked for.
const MAX_WHOLE: u64 = 64 * 1024 * 1024;

/// One import, delete or index write at a time.
static LIBRARY: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
    Image,
    Video,
    Audio,
    /// A colour lookup table of the LUT filter (package O).
    Lut,
}

impl MediaKind {
    pub fn max_bytes(self) -> u64 {
        match self {
            MediaKind::Image => MAX_IMAGE_BYTES,
            MediaKind::Video => MAX_VIDEO_BYTES,
            MediaKind::Audio => MAX_AUDIO_BYTES,
            MediaKind::Lut => MAX_LUT_BYTES,
        }
    }

    /// File name extensions the open dialog offers (the content decides the format).
    pub fn dialog_extensions(self) -> &'static [&'static str] {
        match self {
            MediaKind::Image => &["png", "jpg", "jpeg", "gif", "webp"],
            MediaKind::Video => &["mp4", "m4v", "mov", "webm"],
            MediaKind::Audio => &["m4a", "mp3", "aac", "wav", "ogg", "oga", "opus", "flac"],
            MediaKind::Lut => &["cube"],
        }
    }
}

struct Format {
    ext: &'static str,
    mime: &'static str,
    kind: MediaKind,
}

const FORMATS: &[Format] = &[
    Format { ext: "png", mime: "image/png", kind: MediaKind::Image },
    Format { ext: "jpg", mime: "image/jpeg", kind: MediaKind::Image },
    Format { ext: "gif", mime: "image/gif", kind: MediaKind::Image },
    Format { ext: "webp", mime: "image/webp", kind: MediaKind::Image },
    Format { ext: "mp4", mime: "video/mp4", kind: MediaKind::Video },
    Format { ext: "mov", mime: "video/quicktime", kind: MediaKind::Video },
    Format { ext: "webm", mime: "video/webm", kind: MediaKind::Video },
    Format { ext: "m4a", mime: "audio/mp4", kind: MediaKind::Audio },
    Format { ext: "mp3", mime: "audio/mpeg", kind: MediaKind::Audio },
    Format { ext: "aac", mime: "audio/aac", kind: MediaKind::Audio },
    Format { ext: "wav", mime: "audio/wav", kind: MediaKind::Audio },
    Format { ext: "ogg", mime: "audio/ogg", kind: MediaKind::Audio },
    Format { ext: "flac", mime: "audio/flac", kind: MediaKind::Audio },
    Format { ext: "cube", mime: "text/plain; charset=utf-8", kind: MediaKind::Lut },
];

fn format(ext: &str) -> Option<&'static Format> {
    FORMATS.iter().find(|f| f.ext == ext)
}

/// The format of a file from its first bytes; `None` for anything not taken.
fn sniff(head: &[u8]) -> Option<&'static Format> {
    let at = |range: std::ops::Range<usize>| head.get(range).unwrap_or_default();
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        return format("png");
    }
    if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return format("jpg");
    }
    if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        return format("gif");
    }
    if head.starts_with(b"RIFF") {
        return match at(8..12) {
            b"WEBP" => format("webp"),
            b"WAVE" => format("wav"),
            _ => None,
        };
    }
    if at(4..8) == b"ftyp" {
        return match at(8..12) {
            b"M4A " | b"M4B " | b"M4P " | b"F4A " => format("m4a"),
            b"qt  " => format("mov"),
            // HEIF/AVIF stills and raw camera files share the box format; WebView2 shows none of them.
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis" | b"mif1" | b"msf1" | b"avif" | b"avis" | b"crx " => None,
            _ => format("mp4"),
        };
    }
    if head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        // Matroska in general is not played by WebKit; WebM is.
        return head.windows(4).any(|w| w == b"webm").then(|| format("webm")).flatten();
    }
    if head.starts_with(b"OggS") {
        return format("ogg");
    }
    if head.starts_with(b"fLaC") {
        return format("flac");
    }
    if head.starts_with(b"ID3") {
        return format("mp3");
    }
    match (head.first(), head.get(1)) {
        // ADTS (AAC): 12-bit sync, layer 00.
        (Some(0xFF), Some(b)) if b & 0xF6 == 0xF0 => format("aac"),
        // MPEG audio frame: 11-bit sync, a layer.
        (Some(0xFF), Some(b)) if b & 0xE0 == 0xE0 && b & 0x06 != 0 => format("mp3"),
        _ => None,
    }
}

/// A `.cube` file has no magic bytes: one named so whose first bytes are text is a candidate
/// ([`inspect`] parses it whole).
fn cube_candidate(path: &Path, head: &[u8]) -> Option<&'static Format> {
    let named = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("cube"));
    let text = !head.is_empty() && head.iter().all(|&b| b >= 0x20 || matches!(b, b'\t' | b'\n' | b'\r'));
    (named && text).then(|| format("cube")).flatten()
}

/// A plain decimal number of a `.cube` file (no hex, no `inf`/`NaN`), as `lut.ts` takes it.
fn cube_number(token: &str) -> Option<f64> {
    let t = token.strip_prefix(['+', '-']).unwrap_or(token);
    let (mantissa, exponent) = match t.find(['e', 'E']) {
        Some(i) => (&t[..i], Some(&t[i + 1..])),
        None => (t, None),
    };
    let (int, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let mantissa_ok = digits(int) && digits(frac) && (!int.is_empty() || !frac.is_empty());
    let exponent_ok = exponent.is_none_or(|e| {
        let e = e.strip_prefix(['+', '-']).unwrap_or(e);
        !e.is_empty() && digits(e)
    });
    if !mantissa_ok || !exponent_ok {
        return None;
    }
    token.parse::<f64>().ok().filter(|v| v.is_finite())
}

/// The tokens of a `.cube` line that count: no valid line has more than four (a keyword and three
/// numbers), so a fifth only tells that there are too many, and the rest of a long line is never
/// collected (QA2 security #5: a 16 MB line of numbers was millions of slices). Every rule checks
/// exact counts up to four, so the verdicts are the same as with all tokens.
fn cube_tokens(line: &str) -> Vec<&str> {
    line.split_whitespace().take(5).collect()
}

/// Whether `text` is a `.cube` table by the rules of `src/live/filters/lut.ts` (`parseCube`):
/// keywords before the data, one `LUT_1D_SIZE` (2–4096) or `LUT_3D_SIZE` (2–65), domains with a
/// positive span, then exactly size (1D) or size³ (3D) lines of three numbers.
pub fn check_cube(text: &str) -> bool {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut expected: Option<u64> = None;
    let mut count: u64 = 0;
    let mut lo = [0.0f64; 3];
    let mut hi = [1.0f64; 3];
    let three = |args: &[&str]| -> Option<[f64; 3]> {
        if args.len() != 3 {
            return None;
        }
        Some([cube_number(args[0])?, cube_number(args[1])?, cube_number(args[2])?])
    };
    for raw in text.split("\r\n").flat_map(|l| l.split(['\n', '\r'])) {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let tokens = cube_tokens(line);
        let head = tokens[0];
        let args = &tokens[1..];
        if head.as_bytes()[0].is_ascii_alphabetic() {
            if count > 0 {
                return false;
            }
            match head {
                "LUT_1D_SIZE" | "LUT_3D_SIZE" => {
                    if expected.is_some() || args.len() != 1 {
                        return false;
                    }
                    let max = if head == "LUT_1D_SIZE" { MAX_LUT_1D } else { MAX_LUT_3D };
                    let Some(n) = cube_number(args[0]).filter(|n| n.fract() == 0.0 && *n >= 2.0 && *n <= max as f64) else { return false };
                    let n = n as u64;
                    expected = Some(if head == "LUT_1D_SIZE" { n } else { n * n * n });
                }
                "DOMAIN_MIN" | "DOMAIN_MAX" => {
                    let Some(v) = three(args) else { return false };
                    if head == "DOMAIN_MIN" { lo = v } else { hi = v }
                }
                "LUT_1D_INPUT_RANGE" | "LUT_3D_INPUT_RANGE" => {
                    let (Some(a), Some(b)) = (args.first().and_then(|a| cube_number(a)), args.get(1).and_then(|b| cube_number(b))) else { return false };
                    if args.len() != 2 {
                        return false;
                    }
                    lo = [a; 3];
                    hi = [b; 3];
                }
                _ => {}
            }
            continue;
        }
        let Some(max) = expected else { return false };
        if three(&tokens).is_none() || count >= max {
            return false;
        }
        count += 1;
    }
    expected == Some(count) && (0..3).all(|c| hi[c] > lo[c])
}

/// An item of the library (what the window gets: no path).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    /// SHA-256 of the content (64 hex digits); also the file name.
    pub id: String,
    pub kind: MediaKind,
    /// File type from the content (`png`, `mp4` …).
    pub format: String,
    /// File name it was imported from (shown in the list; not a path).
    pub name: String,
    pub bytes: u64,
    /// Picture size as displayed (rotation applied); `None` when unknown (audio, WebM).
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
    pub added_at: i64,
    /// Format of the thumbnail (`jpg`/`png`), images only; `None` without one.
    pub thumb: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Index {
    items: Vec<MediaItem>,
}

impl Index {
    fn total(&self) -> u64 {
        self.items.iter().map(|i| i.bytes).sum()
    }
}

/// The library as the window lists it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    /// Newest first.
    pub items: Vec<MediaItem>,
    pub total_bytes: u64,
    pub max_bytes: u64,
    pub max_items: usize,
}

/// Why a file was not imported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FailReason {
    Unsupported,
    TooLarge,
    LibraryFull,
    TooMany,
    Unreadable,
    /// The format is taken, but the file is cut off or its structure is broken (checked on import,
    /// so it never fails only on air).
    Damaged,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFailure {
    /// File name (not the path).
    pub name: String,
    pub reason: FailReason,
    /// The limit that was hit (bytes for `tooLarge`/`libraryFull`, items for `tooMany`).
    pub limit: Option<u64>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub added: Vec<MediaItem>,
    /// Picked files already in the library (same content).
    pub existing: Vec<MediaItem>,
    pub failed: Vec<ImportFailure>,
}

/// A media id: 64 lowercase hex digits.
pub fn valid_media_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn read_index(dir: &Path) -> Index {
    match crate::fileio::read_capped(&dir.join(INDEX_FILE), 16 * 1024 * 1024) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|e| {
            log::warn!("live: media index ignored: {e}");
            Index::default()
        }),
        Err(_) => Index::default(),
    }
}

fn write_index(dir: &Path, index: &Index) -> Result<(), LiveError> {
    let bytes = serde_json::to_vec(index).map_err(|e| LiveError::Media(e.to_string()))?;
    crate::fileio::write_durable(&dir.join(INDEX_FILE), &bytes)?;
    Ok(())
}

/// The library, newest first.
pub fn list(dir: &Path) -> Library {
    let index = read_index(dir);
    let total_bytes = index.total();
    let mut items = index.items;
    items.sort_by(|a, b| b.added_at.cmp(&a.added_at).then_with(|| a.name.cmp(&b.name)));
    Library { items, total_bytes, max_bytes: MAX_LIBRARY_BYTES, max_items: MAX_ITEMS }
}

fn display_name(path: &Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    name.chars().filter(|c| !c.is_control()).take(MAX_NAME_CHARS).collect::<String>().trim().to_string()
}

/// Reads up to `buf.len()` bytes (fewer only at the end of the file).
fn read_up_to(f: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match f.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(n)
}

fn fail(name: &str, reason: FailReason, limit: Option<u64>) -> ImportFailure {
    ImportFailure { name: name.to_string(), reason, limit }
}

/// Removes temporary files an interrupted import left behind (under the library lock).
fn remove_stale_temps(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with(".import-") && name.ends_with(".tmp") {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// Copies `src` into a temporary file of `dir` while hashing it; at most `limit` bytes.
fn copy_hashed(src: &mut File, head: &[u8], dir: &Path, limit: u64) -> io::Result<Option<(PathBuf, String, u64)>> {
    let tmp = dir.join(format!(".import-{:016x}.tmp", rand::random::<u64>()));
    let mut out = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let copied = (|| {
        let mut hasher = Sha256::new();
        hasher.update(head);
        out.write_all(head)?;
        let mut total = head.len() as u64;
        let mut buf = vec![0u8; 1024 * 1024];
        loop {
            let n = match src.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            total += n as u64;
            if total > limit {
                // Grew beyond the limit while being read.
                return Ok(None);
            }
            hasher.update(&buf[..n]);
            out.write_all(&buf[..n])?;
        }
        out.sync_all()?;
        Ok(Some((hex::encode(hasher.finalize()), total)))
    })();
    drop(out);
    match copied {
        Ok(Some((id, total))) => Ok(Some((tmp, id, total))),
        other => {
            let _ = fs::remove_file(&tmp);
            other.map(|_| None)
        }
    }
}

/// Imports one file into `index` (not written yet) and notes the outcome in `result`.
fn import_one(dir: &Path, index: &mut Index, path: &Path, now_ms: i64, result: &mut ImportResult) {
    let name = display_name(path);
    let Ok((mut file, len)) = crate::fileio::open_regular(path) else {
        return result.failed.push(fail(&name, FailReason::Unreadable, None));
    };
    let mut head = [0u8; 64];
    let Ok(n) = read_up_to(&mut file, &mut head) else {
        return result.failed.push(fail(&name, FailReason::Unreadable, None));
    };
    let Some(fmt) = sniff(&head[..n]).or_else(|| cube_candidate(path, &head[..n])) else {
        return result.failed.push(fail(&name, FailReason::Unsupported, None));
    };
    let limit = fmt.kind.max_bytes();
    if len > limit {
        return result.failed.push(fail(&name, FailReason::TooLarge, Some(limit)));
    }
    let (tmp, id, bytes) = match copy_hashed(&mut file, &head[..n], dir, limit) {
        Ok(Some(copied)) => copied,
        Ok(None) => return result.failed.push(fail(&name, FailReason::TooLarge, Some(limit))),
        Err(e) => {
            log::warn!("live: media import failed: {e}");
            return result.failed.push(fail(&name, FailReason::Unreadable, None));
        }
    };
    if let Some(item) = index.items.iter().find(|i| i.id == id) {
        let _ = fs::remove_file(&tmp);
        return result.existing.push(item.clone());
    }
    if index.items.len() >= MAX_ITEMS {
        let _ = fs::remove_file(&tmp);
        return result.failed.push(fail(&name, FailReason::TooMany, Some(MAX_ITEMS as u64)));
    }
    if index.total() + bytes > MAX_LIBRARY_BYTES {
        let _ = fs::remove_file(&tmp);
        return result.failed.push(fail(&name, FailReason::LibraryFull, Some(MAX_LIBRARY_BYTES)));
    }
    // A picture's size from its header, before anything decodes it (the thumbnail here, the
    // webview on air): a small file may hold a bitmap that takes the window down.
    if fmt.kind == MediaKind::Image && image_size(&tmp).is_some_and(|(w, h)| u64::from(w) * u64::from(h) > MAX_IMAGE_PIXELS) {
        let _ = fs::remove_file(&tmp);
        return result.failed.push(fail(&name, FailReason::Unsupported, None));
    }
    // Checked before it is stored: a cut-off or broken file is refused here, not on air.
    let Some((probe, thumb)) = inspect(&tmp, fmt, &dir.join(THUMB_DIR), &id) else {
        log::info!("live: media import refused a damaged {} file", fmt.ext);
        let _ = fs::remove_file(&tmp);
        return result.failed.push(fail(&name, FailReason::Damaged, None));
    };
    let target = dir.join(format!("{id}.{}", fmt.ext));
    if let Err(e) = fs::rename(&tmp, &target) {
        log::warn!("live: media import failed: {e}");
        let _ = fs::remove_file(&tmp);
        if let Some(t) = &thumb {
            let _ = fs::remove_file(dir.join(THUMB_DIR).join(format!("{id}.{t}")));
        }
        return result.failed.push(fail(&name, FailReason::Unreadable, None));
    }
    crate::fileio::sync_parent_dir(&target);
    let item = MediaItem { id, kind: fmt.kind, format: fmt.ext.to_string(), name, bytes, width: probe.width, height: probe.height, duration_ms: probe.duration_ms, added_at: now_ms, thumb };
    index.items.push(item.clone());
    result.added.push(item);
}

/// Imports the files the user picked. Per-file problems are reported in the result; an error is
/// returned only when the library itself cannot be written.
pub fn import(dir: &Path, files: &[PathBuf], now_ms: i64) -> Result<ImportResult, LiveError> {
    let _lock = LIBRARY.lock();
    fs::create_dir_all(dir)?;
    remove_stale_temps(dir);
    let mut index = read_index(dir);
    let mut result = ImportResult::default();
    for path in files {
        import_one(dir, &mut index, path, now_ms, &mut result);
    }
    if !result.added.is_empty() {
        write_index(dir, &index)?;
    }
    Ok(result)
}

/// Removes an item, its file and its thumbnail. `false` when it was not in the library.
pub fn delete(dir: &Path, id: &str) -> Result<bool, LiveError> {
    if !valid_media_id(id) {
        return Err(LiveError::Media("invalid media id".into()));
    }
    let _lock = LIBRARY.lock();
    let mut index = read_index(dir);
    let Some(at) = index.items.iter().position(|i| i.id == id) else { return Ok(false) };
    let item = index.items.remove(at);
    write_index(dir, &index)?;
    let _ = fs::remove_file(dir.join(format!("{id}.{}", item.format)));
    if let Some(t) = item.thumb {
        let _ = fs::remove_file(dir.join(THUMB_DIR).join(format!("{id}.{t}")));
    }
    Ok(true)
}

// ---------------------------------------------------------------------------------------------
// Metadata and thumbnails (cheap: headers only; no ffmpeg, no video posters yet).

#[derive(Debug, Default, PartialEq)]
struct Probe {
    width: Option<u32>,
    height: Option<u32>,
    duration_ms: Option<u64>,
}

/// What an import learns from a file before it is stored: its metadata and, for a picture, its
/// thumbnail; `None` when the file is damaged. Headers and structure only, never a decode of video:
///
/// - **MP4, MOV, M4A**: top-level boxes back to back up to the end of the file, and a `moov` with
///   `mvhd` and at least one `trak` (a fragmented file, `mvex`, may end in a cut-off fragment: a
///   recording that crashed plays up to its last whole one).
/// - **WebM**: the EBML header followed by a `Segment` that fits into the file.
/// - **WAV**: `fmt ` (with a sample rate) and `data`.
/// - **Pictures**: the header must give a size; PNG and JPEG must decode (that makes the
///   thumbnail). GIF and WebP only need the header: a decode this crate cannot do may still show
///   in the webview.
/// - **LUTs** (`.cube`): UTF-8 text that parses whole ([`check_cube`]).
/// - Other audio (MP3, AAC, Ogg, FLAC) is taken as sniffed.
fn inspect(path: &Path, fmt: &Format, thumbs: &Path, id: &str) -> Option<(Probe, Option<String>)> {
    match (fmt.kind, fmt.ext) {
        (MediaKind::Lut, _) => fs::read_to_string(path).ok().filter(|t| check_cube(t)).map(|_| (Probe::default(), None)),
        (MediaKind::Image, ext) => {
            let (w, h) = image_size(path)?;
            let thumb = match make_thumbnail(path, thumbs, id) {
                Ok(t) => Some(t),
                Err(e) if matches!(ext, "png" | "jpg") && !matches!(e, image::ImageError::Unsupported(_)) => {
                    log::info!("live: {ext} picture does not decode: {e}");
                    return None;
                }
                Err(e) => {
                    log::warn!("live: no thumbnail for a media item: {e}");
                    None
                }
            };
            Some((Probe { width: Some(w), height: Some(h), duration_ms: None }, thumb))
        }
        (_, "mp4" | "mov" | "m4a") => {
            let mut f = File::open(path).ok()?;
            mp4_intact(&mut f).ok()?.then_some(())?;
            Some((probe_mp4(&mut f).unwrap_or_default(), None))
        }
        (_, "webm") => {
            let mut f = File::open(path).ok()?;
            webm_intact(&mut f).ok()?.then_some((Probe::default(), None))
        }
        (_, "wav") => {
            let p = File::open(path).and_then(|mut f| probe_wav(&mut f)).ok()?;
            p.duration_ms.is_some().then_some((p, None))
        }
        _ => Some((Probe::default(), None)),
    }
}

/// Most top-level boxes walked when checking an MP4 (a fragmented recording has two per 2 s).
const MAX_TOP_BOXES: usize = 1 << 20;

/// See [`inspect`]: whether an ISO BMFF file is whole.
fn mp4_intact(f: &mut (impl Read + Seek)) -> io::Result<bool> {
    let len = f.seek(SeekFrom::End(0))?;
    let mut pos = 0u64;
    let mut moov = None;
    let mut cut = false;
    for _ in 0..MAX_TOP_BOXES {
        if pos >= len {
            break;
        }
        let mut h = [0u8; 16];
        let n = read_at(f, pos, &mut h)?;
        if n < 8 {
            cut = true;
            break;
        }
        let typ = [h[4], h[5], h[6], h[7]];
        if !typ.iter().all(|b| b.is_ascii_graphic() || *b == b' ') {
            return Ok(false);
        }
        let (size, header) = match be32(&h, 0) {
            Some(0) => (len - pos, 8),
            Some(1) if n >= 16 => (be64(&h, 8).unwrap_or(0), 16),
            Some(1) => {
                cut = true;
                break;
            }
            Some(s) => (u64::from(s), 8),
            None => return Ok(false),
        };
        if size < header {
            return Ok(false);
        }
        if pos.saturating_add(size) > len {
            cut = true;
            break;
        }
        if &typ == b"moov" && moov.is_none() {
            moov = Some((pos + header, pos + size));
        }
        pos += size;
    }
    let Some((start, end)) = moov else { return Ok(false) };
    let inner = mp4_boxes(f, start, end)?;
    let has = |t: &[u8; 4]| inner.iter().any(|b| &b.0 == t);
    if !has(b"mvhd") || !has(b"trak") {
        return Ok(false);
    }
    Ok(!cut || has(b"mvex"))
}

/// An EBML variable-length integer at the start of `b`: (value, length); `None` for an invalid one.
/// `unknown` is set for the reserved "unknown size" value (all value bits 1).
fn ebml_vint(b: &[u8]) -> Option<(u64, usize, bool)> {
    let first = *b.first()?;
    let len = first.leading_zeros() as usize + 1;
    if len > 8 || b.len() < len {
        return None;
    }
    let mut v = u64::from(first) & (0xFF >> len);
    for byte in &b[1..len] {
        v = (v << 8) | u64::from(*byte);
    }
    let unknown = v == (1u64 << (7 * len)) - 1;
    Some((v, len, unknown))
}

/// See [`inspect`]: an EBML header, then a `Segment` that does not claim more than the file holds.
fn webm_intact(f: &mut (impl Read + Seek)) -> io::Result<bool> {
    let len = f.seek(SeekFrom::End(0))?;
    let mut b = [0u8; 64];
    let n = read_at(f, 0, &mut b)?;
    let b = &b[..n];
    if !b.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return Ok(false);
    }
    let Some((size, l, false)) = ebml_vint(&b[4..]) else { return Ok(false) };
    let segment = 4 + l as u64 + size;
    let mut s = [0u8; 12];
    if segment >= len || read_at(f, segment, &mut s)? < 5 || s[..4] != [0x18, 0x53, 0x80, 0x67] {
        return Ok(false);
    }
    let Some((size, l, unknown)) = ebml_vint(&s[4..]) else { return Ok(false) };
    Ok(unknown || segment + 4 + l as u64 + size <= len)
}

fn swaps_sides(o: image::metadata::Orientation) -> bool {
    use image::metadata::Orientation::*;
    matches!(o, Rotate90 | Rotate270 | Rotate90FlipH | Rotate270FlipH)
}

/// Size as displayed (EXIF rotation applied, like the webview shows it).
fn image_size(path: &Path) -> Option<(u32, u32)> {
    use image::ImageDecoder;
    let mut decoder = image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.into_decoder().ok()?;
    let (w, h) = decoder.dimensions();
    let turned = decoder.orientation().map(swaps_sides).unwrap_or(false);
    Some(if turned { (h, w) } else { (w, h) })
}

/// A thumbnail (longest side `THUMB_SIDE`, EXIF rotation applied): JPEG, or PNG when the picture
/// has transparency. An error when the picture cannot be decoded here ([`inspect`] decides whether
/// that makes it damaged).
fn make_thumbnail(path: &Path, thumbs: &Path, id: &str) -> image::ImageResult<String> {
    use image::ImageDecoder;
    (|| -> image::ImageResult<String> {
        let mut decoder = image::ImageReader::open(path)?.with_guessed_format()?.into_decoder()?;
        let orientation = decoder.orientation()?;
        let mut img = image::DynamicImage::from_decoder(decoder)?;
        img.apply_orientation(orientation);
        let thumb = img.thumbnail(THUMB_SIDE, THUMB_SIDE);
        let mut out = Vec::new();
        let ext = if thumb.color().has_alpha() {
            thumb.write_to(&mut io::Cursor::new(&mut out), image::ImageFormat::Png)?;
            "png"
        } else {
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82).encode_image(&thumb.to_rgb8())?;
            "jpg"
        };
        fs::create_dir_all(thumbs)?;
        crate::fileio::write_atomic(&thumbs.join(format!("{id}.{ext}")), &out)?;
        Ok(ext.to_string())
    })()
}

/// Boxes of an ISO BMFF (MP4/MOV) range: (type, content start, content end).
fn mp4_boxes(f: &mut (impl Read + Seek), from: u64, to: u64) -> io::Result<Vec<([u8; 4], u64, u64)>> {
    let mut out = Vec::new();
    let mut pos = from;
    while pos + 8 <= to && out.len() < 4096 {
        f.seek(SeekFrom::Start(pos))?;
        let mut h = [0u8; 8];
        f.read_exact(&mut h)?;
        let typ = [h[4], h[5], h[6], h[7]];
        let (size, header) = match u32::from_be_bytes([h[0], h[1], h[2], h[3]]) {
            0 => (to - pos, 8),
            1 => {
                let mut large = [0u8; 8];
                f.read_exact(&mut large)?;
                (u64::from_be_bytes(large), 16)
            }
            n => (n as u64, 8),
        };
        if size < header || pos.saturating_add(size) > to {
            break;
        }
        out.push((typ, pos + header, pos + size));
        pos += size;
    }
    Ok(out)
}

fn read_at(f: &mut (impl Read + Seek), at: u64, buf: &mut [u8]) -> io::Result<usize> {
    f.seek(SeekFrom::Start(at))?;
    read_up_to(f, buf)
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

/// Duration (`moov/mvhd`) and picture size of the first track with one (`trak/tkhd`, display
/// matrix applied: phone videos store portrait as landscape turned by 90°).
fn probe_mp4(f: &mut (impl Read + Seek)) -> io::Result<Probe> {
    let len = f.seek(SeekFrom::End(0))?;
    let mut probe = Probe::default();
    let Some(&(_, moov_start, moov_end)) = mp4_boxes(f, 0, len)?.iter().find(|b| &b.0 == b"moov") else { return Ok(probe) };
    for (typ, start, end) in mp4_boxes(f, moov_start, moov_end)? {
        if &typ == b"mvhd" {
            let mut b = [0u8; 32];
            let n = read_at(f, start, &mut b[..(end - start).min(32) as usize])?;
            let b = &b[..n];
            let (scale, duration) = if b.first() == Some(&1) { (be32(b, 20), be64(b, 24)) } else { (be32(b, 12), be32(b, 16).map(u64::from)) };
            if let (Some(scale), Some(d)) = (scale, duration) {
                if scale > 0 && d != u64::MAX && d != u32::MAX as u64 {
                    probe.duration_ms = Some((d as u128 * 1000 / scale as u128) as u64);
                }
            }
        } else if &typ == b"trak" && probe.width.is_none() {
            let Some(&(_, ts, te)) = mp4_boxes(f, start, end)?.iter().find(|b| &b.0 == b"tkhd") else { continue };
            let mut b = [0u8; 96];
            let n = read_at(f, ts, &mut b[..(te - ts).min(96) as usize])?;
            let b = &b[..n];
            let matrix = if b.first() == Some(&1) { 52 } else { 40 };
            let (Some(a), Some(bb), Some(w), Some(h)) = (be32(b, matrix), be32(b, matrix + 4), be32(b, matrix + 36), be32(b, matrix + 40)) else { continue };
            let (w, h) = (w >> 16, h >> 16);
            if w > 0 && h > 0 {
                let turned = a == 0 && bb != 0;
                (probe.width, probe.height) = if turned { (Some(h), Some(w)) } else { (Some(w), Some(h)) };
            }
        }
    }
    Ok(probe)
}


/// Duration of a WAV file from its `fmt ` byte rate and `data` size.
fn probe_wav(f: &mut (impl Read + Seek)) -> io::Result<Probe> {
    let len = f.seek(SeekFrom::End(0))?;
    let (mut rate, mut data) = (None, None);
    let mut pos = 12u64;
    for _ in 0..64 {
        let mut h = [0u8; 8];
        if pos + 8 > len || read_at(f, pos, &mut h)? < 8 {
            break;
        }
        let size = u64::from(u32::from_le_bytes([h[4], h[5], h[6], h[7]]));
        match &h[..4] {
            b"fmt " => {
                let mut fmt = [0u8; 12];
                if read_at(f, pos + 8, &mut fmt)? == 12 {
                    rate = Some(u32::from_le_bytes([fmt[8], fmt[9], fmt[10], fmt[11]]));
                }
            }
            b"data" => data = Some(size.min(len.saturating_sub(pos + 8))),
            _ => {}
        }
        if rate.is_some() && data.is_some() {
            break;
        }
        pos += 8 + size + (size & 1);
    }
    let duration_ms = match (rate, data) {
        (Some(r), Some(d)) if r > 0 => Some(d * 1000 / u64::from(r)),
        _ => None,
    };
    Ok(Probe { duration_ms, ..Probe::default() })
}

// ---------------------------------------------------------------------------------------------
// The `livemedia:` protocol.

/// Origins of the app's own pages (macOS/Linux, Windows) and, in debug builds, the origin of the dev
/// server the build loads its pages from (`dev`, from `build.devUrl` as `navlock` checks it). The
/// dev server is not always `localhost:1420`: QA builds override `devUrl` with another port, and
/// a fixed port there left every CORS read of the protocol without an allowed origin (videos
/// failed with media error 4, `fetch` of pictures with a network error; QA 2026-12-20).
fn app_origin(origin: &str, dev: Option<&str>) -> bool {
    matches!(origin, "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost") || (cfg!(debug_assertions) && dev.is_some_and(|d| d == origin))
}

/// Origin (`scheme://host:port`) of the dev server the debug build loads from; none in release builds.
fn dev_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let url = app.config().build.dev_url.as_ref()?;
    let origin = url.origin();
    origin.is_tuple().then(|| origin.ascii_serialization())
}

/// The first range of a `Range: bytes=…` header within a file of `len` bytes (inclusive ends).
fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    let (a, b) = spec.split(',').next()?.trim().split_once('-')?;
    if len == 0 {
        return None;
    }
    if a.is_empty() {
        let n: u64 = b.trim().parse().ok()?;
        return (n > 0).then(|| (len - n.min(len), len - 1));
    }
    let start: u64 = a.trim().parse().ok()?;
    let end = if b.trim().is_empty() { len - 1 } else { b.trim().parse::<u64>().ok()?.min(len - 1) };
    (start < len && end >= start).then_some((start, end))
}

/// The file behind a protocol path: `<id>` (the media file) or `<id>.thumb` (its thumbnail).
fn resolve(dir: &Path, path: &str) -> Option<(PathBuf, &'static str)> {
    let p = path.trim_start_matches('/');
    let (id, thumb) = match p.strip_suffix(".thumb") {
        Some(id) => (id, true),
        None => (p, false),
    };
    if !valid_media_id(id) {
        return None;
    }
    if thumb {
        return [("jpg", "image/jpeg"), ("png", "image/png")].into_iter().map(|(ext, mime)| (dir.join(THUMB_DIR).join(format!("{id}.{ext}")), mime)).find(|(p, _)| p.is_file());
    }
    FORMATS.iter().map(|f| (dir.join(format!("{id}.{}", f.ext)), f.mime)).find(|(p, _)| p.is_file())
}

/// One answer of the `livemedia:` protocol. `from_live`: the request comes from the Live Studio
/// window (every other window gets 403). Ranges are answered with at most `MAX_CHUNK` bytes.
/// `dev`: the dev server's origin in debug builds ([`app_origin`]).
pub fn serve(dir: Option<&Path>, from_live: bool, method: &tauri::http::Method, path: &str, range: Option<&str>, origin: Option<&str>, dev: Option<&str>) -> Response<Vec<u8>> {
    use tauri::http::Method;
    let mut res = Response::builder().header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    if let Some(o) = origin.filter(|o| app_origin(o, dev)) {
        res = res
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o)
            .header(header::VARY, "Origin")
            .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Content-Length, Accept-Ranges");
    }
    let empty = |res: tauri::http::response::Builder, code: StatusCode| res.status(code).body(Vec::new()).unwrap_or_default();
    if !from_live {
        return empty(res, StatusCode::FORBIDDEN);
    }
    if *method == Method::OPTIONS {
        return empty(res.header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD").header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range"), StatusCode::NO_CONTENT);
    }
    if *method != Method::GET && *method != Method::HEAD {
        return empty(res, StatusCode::METHOD_NOT_ALLOWED);
    }
    let Some((file_path, mime)) = dir.and_then(|d| resolve(d, path)) else { return empty(res, StatusCode::NOT_FOUND) };
    let Ok((mut file, len)) = crate::fileio::open_regular(&file_path) else { return empty(res, StatusCode::NOT_FOUND) };
    res = res.header(header::CONTENT_TYPE, mime).header(header::ACCEPT_RANGES, "bytes").header(header::CACHE_CONTROL, "private, max-age=31536000, immutable");
    let (start, end, partial) = match range {
        Some(r) => match parse_range(r, len) {
            Some((s, e)) => (s, e.min(s + MAX_CHUNK - 1), true),
            None => return empty(res.header(header::CONTENT_RANGE, format!("bytes */{len}")), StatusCode::RANGE_NOT_SATISFIABLE),
        },
        None if len == 0 => return empty(res, StatusCode::OK),
        None if len <= MAX_WHOLE => (0, len - 1, false),
        // Too large for one answer: the first part, as a range (media elements continue from it).
        None => (0, MAX_CHUNK - 1, true),
    };
    let count = end - start + 1;
    let mut body = Vec::new();
    if *method == Method::GET {
        body = vec![0u8; count as usize];
        match read_at(&mut file, start, &mut body) {
            Ok(n) if n as u64 == count => {}
            _ => return empty(res, StatusCode::INTERNAL_SERVER_ERROR),
        }
    }
    if partial {
        res = res.status(StatusCode::PARTIAL_CONTENT).header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
    }
    res.header(header::CONTENT_LENGTH, count).body(body).unwrap_or_default()
}

/// Handler of the `livemedia:` protocol (`lib.rs`): reads on the blocking pool.
pub fn protocol<R: tauri::Runtime>(ctx: tauri::UriSchemeContext<'_, R>, request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    use tauri::Manager;
    let from_live = ctx.webview_label() == super::WINDOW_LABEL;
    let dir = ctx.app_handle().path().app_data_dir().ok().map(|d| d.join(DIR_NAME));
    let dev = dev_origin(ctx.app_handle());
    tauri::async_runtime::spawn_blocking(move || {
        let text = |name: header::HeaderName| request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
        let (range, origin) = (text(header::RANGE), text(header::ORIGIN));
        responder.respond(serve(dir.as_deref(), from_live, request.method(), request.uri().path(), range.as_deref(), origin.as_deref(), dev.as_deref()));
    });
}

// ---------------------------------------------------------------------------------------------
// Pictures handed over as bytes (`live_media_put`, livestream PLAN §13.3 "Pictures").

/// Largest picture [`import_bytes`] takes.
pub const MAX_PUT_BYTES: usize = 16 * 1024 * 1024;
/// Longest side of a picture [`import_bytes`] takes (a small file may decode to a huge bitmap).
pub const MAX_PUT_SIDE: u32 = 8192;
/// Most pixels of any picture in the library, picked or put: the decoded size of a
/// [`MAX_PUT_SIDE`] square (256 MB as RGBA). A side limit alone would refuse the 45–61 MP photos
/// of current cameras (8256–9504 pixels wide); a 1 GB bitmap from a small WebP is what it stops.
pub const MAX_IMAGE_PIXELS: u64 = MAX_PUT_SIDE as u64 * MAX_PUT_SIDE as u64;

/// One picture handed over as bytes by a workspace window (map snapshots, livestream PLAN §13.3):
/// PNG or JPEG of at most [`MAX_PUT_BYTES`] and [`MAX_PUT_SIDE`] pixels per side (read from the
/// header), then the same path as a picked file (format from the content, library limits,
/// thumbnail, stored once). `name` is shown in the library list (cut
/// like a file name; never a path on disk).
pub(crate) fn import_bytes(dir: &Path, name: &str, bytes: &[u8], now_ms: i64) -> Result<ImportResult, LiveError> {
    let fmt = sniff(&bytes[..bytes.len().min(64)]).filter(|f| matches!(f.ext, "png" | "jpg"));
    let mut name: String = name.chars().filter(|c| !c.is_control()).take(MAX_NAME_CHARS).collect::<String>().trim().to_string();
    if name.is_empty() {
        name = format!("snapshot.{}", fmt.map_or("png", |f| f.ext));
    }
    let mut result = ImportResult::default();
    if bytes.len() > MAX_PUT_BYTES {
        result.failed.push(fail(&name, FailReason::TooLarge, Some(MAX_PUT_BYTES as u64)));
        return Ok(result);
    }
    if fmt.is_none() {
        result.failed.push(fail(&name, FailReason::Unsupported, None));
        return Ok(result);
    }
    let _lock = LIBRARY.lock();
    fs::create_dir_all(dir)?;
    remove_stale_temps(dir);
    // A temporary file the stale-file sweep removes after a crash; then the import of a picked file.
    let tmp = dir.join(format!(".import-{:016x}.tmp", rand::random::<u64>()));
    let written = fs::OpenOptions::new().write(true).create_new(true).open(&tmp).and_then(|mut f| f.write_all(bytes));
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    if !image_size(&tmp).is_some_and(|(w, h)| w <= MAX_PUT_SIDE && h <= MAX_PUT_SIDE) {
        let _ = fs::remove_file(&tmp);
        result.failed.push(fail(&name, FailReason::Unsupported, None));
        return Ok(result);
    }
    let mut index = read_index(dir);
    import_one(dir, &mut index, &tmp, now_ms, &mut result);
    let _ = fs::remove_file(&tmp);
    for f in &mut result.failed {
        f.name = name.clone();
    }
    if let Some(item) = result.added.first_mut() {
        item.name = name.clone();
        if let Some(stored) = index.items.iter_mut().find(|i| i.id == item.id) {
            stored.name = name;
        }
        write_index(dir, &index)?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::http::Method;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sstudio-live-media-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn png(w: u32, h: u32, seed: u8) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x % 256) as u8, (y % 256) as u8, seed]));
        let mut out = Vec::new();
        image::DynamicImage::ImageRgb8(img).write_to(&mut io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
        out
    }

    fn mp4_box(typ: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut b = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        b.extend_from_slice(typ);
        b.extend_from_slice(body);
        b
    }

    /// ftyp + moov(mvhd v0, trak(tkhd v0)) with the given display matrix (a, b).
    fn mp4(brand: &[u8; 4], w: u32, h: u32, a: u32, b: u32) -> Vec<u8> {
        let mut mvhd = vec![0u8; 100];
        mvhd[12..16].copy_from_slice(&600u32.to_be_bytes());
        mvhd[16..20].copy_from_slice(&3000u32.to_be_bytes());
        let mut tkhd = vec![0u8; 84];
        tkhd[40..44].copy_from_slice(&a.to_be_bytes());
        tkhd[44..48].copy_from_slice(&b.to_be_bytes());
        tkhd[76..80].copy_from_slice(&(w << 16).to_be_bytes());
        tkhd[80..84].copy_from_slice(&(h << 16).to_be_bytes());
        let mut ftyp = brand.to_vec();
        ftyp.extend_from_slice(&[0, 0, 2, 0]);
        let mut out = mp4_box(b"ftyp", &ftyp);
        out.extend(mp4_box(b"mdat", &[0u8; 32]));
        let mut moov = mp4_box(b"mvhd", &mvhd);
        moov.extend(mp4_box(b"trak", &mp4_box(b"tkhd", &tkhd)));
        out.extend(mp4_box(b"moov", &moov));
        out
    }

    fn wav(seconds: u32) -> Vec<u8> {
        let rate = 44_100u32 * 4;
        let data = rate * seconds;
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(&(36 + data).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&[1, 0, 2, 0]);
        out.extend_from_slice(&44_100u32.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&[4, 0, 16, 0]);
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data.to_le_bytes());
        out.resize(out.len() + data as usize, 0);
        out
    }

    #[test]
    fn the_content_decides_the_format() {
        let cases: &[(&[u8], Option<&str>)] = &[
            (b"\x89PNG\r\n\x1a\n....", Some("png")),
            (&[0xFF, 0xD8, 0xFF, 0xE0], Some("jpg")),
            (b"GIF89a..", Some("gif")),
            (b"RIFF\0\0\0\0WEBPVP8 ", Some("webp")),
            (b"RIFF\0\0\0\0WAVEfmt ", Some("wav")),
            (b"RIFF\0\0\0\0AVI LIST", None),
            (b"\0\0\0\x18ftypisom\0\0\0\0", Some("mp4")),
            (b"\0\0\0\x18ftypM4A \0\0\0\0", Some("m4a")),
            (b"\0\0\0\x14ftypqt  \0\0\0\0", Some("mov")),
            (b"\0\0\0\x18ftypheic\0\0\0\0", None),
            (b"\x1a\x45\xdf\xa3\x01\0\0\0\0\0\0\x1f\x42\x86\x81\x01\x42\x82\x84webm", Some("webm")),
            (b"\x1a\x45\xdf\xa3\x01\0\0\0\0\0\0\x1f\x42\x86\x81\x01\x42\x82\x88matroska", None),
            (b"OggS\0\x02", Some("ogg")),
            (b"fLaC\0\0\0\x22", Some("flac")),
            (b"ID3\x04\0\0", Some("mp3")),
            (&[0xFF, 0xFB, 0x90, 0x00], Some("mp3")),
            (&[0xFF, 0xF1, 0x50, 0x80], Some("aac")),
            (b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script/>", None),
            (b"%PDF-1.7", None),
            (b"", None),
        ];
        for (head, want) in cases {
            assert_eq!(sniff(head).map(|f| f.ext), *want, "{:?}", String::from_utf8_lossy(head));
        }
    }

    /// [`inspect`] of `bytes` as a file of format `ext`: metadata, or `None` when damaged.
    fn inspected(bytes: &[u8], ext: &str) -> Option<Probe> {
        let dir = temp_dir(&format!("probe-{ext}-{}", rand::random::<u32>()));
        let p = dir.join("x");
        fs::write(&p, bytes).unwrap();
        let r = inspect(&p, format(ext).unwrap(), &dir.join(THUMB_DIR), "x").map(|(probe, _)| probe);
        let _ = fs::remove_dir_all(&dir);
        r
    }

    #[test]
    fn reads_duration_and_display_size_of_mp4_and_wav() {
        let landscape = inspected(&mp4(b"isom", 1920, 1080, 0x10000, 0), "mp4").unwrap();
        assert_eq!(landscape, Probe { width: Some(1920), height: Some(1080), duration_ms: Some(5000) });
        // A phone video: stored 1920×1080, turned by 90° for display.
        let portrait = inspected(&mp4(b"qt  ", 1920, 1080, 0, 0x10000), "mov").unwrap();
        assert_eq!((portrait.width, portrait.height), (Some(1080), Some(1920)));
        assert_eq!(inspected(&wav(2), "wav").unwrap().duration_ms, Some(2000));
        assert_eq!(inspected(&png(64, 32, 1), "png").unwrap(), Probe { width: Some(64), height: Some(32), duration_ms: None });
    }

    /// EBML element: id bytes, a 1-byte size and the body (bodies under 127 bytes).
    fn ebml(id: &[u8], body: &[u8]) -> Vec<u8> {
        let mut out = id.to_vec();
        out.push(0x80 | body.len() as u8);
        out.extend_from_slice(body);
        out
    }

    fn webm(segment: &[u8]) -> Vec<u8> {
        let mut out = ebml(&[0x1A, 0x45, 0xDF, 0xA3], &ebml(&[0x42, 0x82], b"webm"));
        out.extend(ebml(&[0x18, 0x53, 0x80, 0x67], segment));
        out
    }

    /// A broken file is refused on import (`FailReason::Damaged`), before it is stored; intact
    /// files of every checked format pass (QA 2026-12-19: a broken video was taken and failed on air).
    #[test]
    fn damaged_files_are_refused_on_import() {
        let good = mp4(b"isom", 1280, 720, 0x10000, 0);
        // moov at the end, cut off: no moov.
        let cut = &good[..good.len() - 10];
        // ftyp, then noise.
        let mut noise = good[..20].to_vec();
        noise.extend((0..400u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 13) as u8));
        // moov without a track.
        let mut mvhd = vec![0u8; 100];
        mvhd[12..16].copy_from_slice(&600u32.to_be_bytes());
        let mut no_track = mp4_box(b"ftyp", b"isom\0\0\x02\0");
        no_track.extend(mp4_box(b"moov", &mp4_box(b"mvhd", &mvhd)));
        // moov first (fast start), mdat cut off: the samples it points to are missing.
        let moov_at = good.windows(4).position(|w| w == b"moov").unwrap() - 4;
        let mut fast = good[..16].to_vec();
        fast.extend_from_slice(&good[moov_at..]);
        let mut fast_cut = fast.clone();
        fast_cut.extend(mp4_box(b"mdat", &[7u8; 64]));
        let full_fast = fast_cut.clone();
        fast_cut.truncate(fast_cut.len() - 20);
        // A fragmented recording cut in its last fragment (a crash) still plays up to there.
        let mut frag_moov = mp4_box(b"mvhd", &mvhd);
        frag_moov.extend(mp4_box(b"trak", &mp4_box(b"tkhd", &[0u8; 84])));
        frag_moov.extend(mp4_box(b"mvex", &mp4_box(b"trex", &[0u8; 24])));
        let mut fragmented = mp4_box(b"ftyp", b"isom\0\0\x02\0");
        fragmented.extend(mp4_box(b"moov", &frag_moov));
        fragmented.extend(mp4_box(b"moof", &[0u8; 16]));
        fragmented.extend(mp4_box(b"mdat", &[1u8; 64]));
        fragmented.truncate(fragmented.len() - 30);
        let mut wav_no_data = wav(1);
        wav_no_data.truncate(36);
        let png_cut = {
            let p = png(64, 64, 3);
            p[..p.len() / 2].to_vec()
        };
        let jpg = {
            let mut out = Vec::new();
            let img = image::RgbImage::from_fn(64, 64, |x, y| image::Rgb([(x * 4) as u8, (y * 4) as u8, 90]));
            image::DynamicImage::ImageRgb8(img).write_to(&mut io::Cursor::new(&mut out), image::ImageFormat::Jpeg).unwrap();
            out
        };
        let webm_good = webm(&ebml(&[0x15, 0x49, 0xA9, 0x66], &[0u8; 8]));
        let mut webm_cut = webm_good.clone();
        webm_cut.truncate(webm_good.len() - 4);
        let mut webm_live = ebml(&[0x1A, 0x45, 0xDF, 0xA3], &ebml(&[0x42, 0x82], b"webm"));
        // A live recording: the segment's size is "unknown".
        webm_live.extend_from_slice(&[0x18, 0x53, 0x80, 0x67, 0xFF]);
        webm_live.extend_from_slice(&[0u8; 32]);
        let mut gif_odd = b"GIF89a\x10\0\x10\0\0\0\0".to_vec();
        gif_odd.extend_from_slice(b"not really frames");
        let cases: &[(&str, &[u8], bool)] = &[
            ("mp4", &good, true),
            ("mp4", cut, false),
            ("mp4", &noise, false),
            ("mp4", &no_track, false),
            ("mp4", &full_fast, true),
            ("mp4", &fast_cut, false),
            ("mp4", &fragmented, true),
            ("wav", &wav(1), true),
            ("wav", &wav_no_data, false),
            ("png", &png(64, 64, 3), true),
            ("png", &png_cut, false),
            ("jpg", &jpg, true),
            ("jpg", &jpg[..40], false),
            ("webm", &webm_good, true),
            ("webm", &webm_cut, false),
            ("webm", &webm_live, true),
            ("webm", b"\x1a\x45\xdf\xa3\x84webm", false),
            // GIF and WebP need only their header here.
            ("gif", &gif_odd, true),
            ("gif", b"GIF89a", false),
        ];
        for (i, (ext, bytes, ok)) in cases.iter().enumerate() {
            assert_eq!(inspected(bytes, ext).is_some(), *ok, "case {i} ({ext})");
        }
        // Through the import: refused with its reason, nothing stored.
        let src = temp_dir("damaged-src");
        let dir = temp_dir("damaged-lib");
        fs::write(src.join("broken.mp4"), &noise).unwrap();
        fs::write(src.join("half.png"), &png_cut).unwrap();
        fs::write(src.join("fine.mp4"), &good).unwrap();
        let r = import(&dir, &[src.join("broken.mp4"), src.join("half.png"), src.join("fine.mp4")], 1).unwrap();
        assert_eq!(r.failed, vec![fail("broken.mp4", FailReason::Damaged, None), fail("half.png", FailReason::Damaged, None)]);
        assert_eq!(r.added.len(), 1);
        let names: Vec<String> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names.iter().filter(|n| n.ends_with(".mp4") || n.ends_with(".png") || n.ends_with(".tmp")).count(), 1, "{names:?}");
        assert!(!dir.join(THUMB_DIR).exists() || fs::read_dir(dir.join(THUMB_DIR)).unwrap().count() == 0);
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A 3D `.cube` table of edge `n` (identity), with `extra` lines before the data.
    fn cube(n: usize, extra: &str) -> String {
        let mut t = format!("# test table\nTITLE \"identity\"\n{extra}LUT_3D_SIZE {n}\n");
        for b in 0..n {
            for g in 0..n {
                for r in 0..n {
                    let v = |i: usize| i as f64 / (n - 1) as f64;
                    t.push_str(&format!("{:.6} {:.6} {:.6}\n", v(r), v(g), v(b)));
                }
            }
        }
        t
    }

    /// QA2 security #5: a long line is judged by its first tokens, with the same verdicts.
    #[test]
    fn a_long_cube_line_is_judged_by_its_first_tokens() {
        let long = "0.5 ".repeat(2_000_000);
        assert_eq!(cube_tokens(&long).len(), 5, "the rest of the line is not collected");
        assert!(!check_cube(&format!("LUT_1D_SIZE 2\n{long}\n1 1 1\n")));
        assert!(!check_cube("LUT_1D_SIZE 2 2 2 2 2\n0 0 0\n1 1 1\n"));
        assert!(!check_cube("DOMAIN_MIN 0 0 0 0 0 0\nLUT_1D_SIZE 2\n0 0 0\n1 1 1\n"));
        assert!(!check_cube("LUT_1D_SIZE 2\n0 0 0 0 0 0\n1 1 1\n"));
        assert!(check_cube(&format!("TITLE {}\nLUT_1D_SIZE 2\n0 0 0\n1 1 1\n", "\"long title\" ".repeat(1_000))));
    }

    #[test]
    fn checks_cube_tables_like_the_window_parses_them() {
        assert!(check_cube(&cube(2, "")));
        assert!(check_cube(&format!("\u{feff}{}", cube(17, "DOMAIN_MIN 0 0 0\r\nDOMAIN_MAX 1 1 1\r\n"))));
        assert!(check_cube("LUT_1D_SIZE 2\n0 0 0\n1 1 1\n"));
        assert!(check_cube("LUT_1D_INPUT_RANGE 0 2\nLUT_1D_SIZE 3\n0 0 0\n.5 .5 .5\n1. 1e0 +1\n"));
        // Size: missing, twice, out of range, fractional.
        assert!(!check_cube("0 0 0\n"));
        assert!(!check_cube("LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n"));
        assert!(!check_cube(&cube(2, "").replace("LUT_3D_SIZE 2", "LUT_3D_SIZE 66")));
        assert!(!check_cube("LUT_3D_SIZE 1\n0 0 0\n"));
        assert!(!check_cube("LUT_1D_SIZE 2.5\n0 0 0\n1 1 1\n"));
        // Data: too few or too many lines, not three numbers, odd numbers.
        let mut short = cube(2, "");
        short.truncate(short.trim_end().rfind('\n').unwrap());
        assert!(!check_cube(&short));
        assert!(!check_cube(&format!("{}0 0 0\n", cube(2, ""))));
        assert!(!check_cube("LUT_1D_SIZE 2\n0 0\n1 1 1\n"));
        for bad in ["inf", "NaN", "0x1", "1e", ".", "1.2.3", "1e999"] {
            assert!(!check_cube(&format!("LUT_1D_SIZE 2\n0 0 {bad}\n1 1 1\n")), "{bad}");
        }
        // Keywords after the data, an empty domain.
        assert!(!check_cube(&format!("{}TITLE late\n", cube(2, ""))));
        assert!(!check_cube(&cube(2, "DOMAIN_MIN 1 0 0\n")));
        assert!(!check_cube(&cube(2, "DOMAIN_MAX 1 1\n")));
    }

    #[test]
    fn imports_cube_tables_by_name_and_content() {
        let src = temp_dir("src-lut");
        let dir = temp_dir("lib-lut");
        fs::write(src.join("Warm.CUBE"), cube(9, "")).unwrap();
        fs::write(src.join("broken.cube"), "LUT_3D_SIZE 9\n0 0 0\n").unwrap();
        fs::write(src.join("binary.cube"), [0u8, 1, 2, 3]).unwrap();
        fs::write(src.join("table.txt"), cube(2, "")).unwrap();
        let files: Vec<PathBuf> = ["Warm.CUBE", "broken.cube", "binary.cube", "table.txt"].iter().map(|n| src.join(n)).collect();
        let r = import(&dir, &files, 7).unwrap();
        assert_eq!(r.added.len(), 1);
        let lut = &r.added[0];
        assert_eq!((lut.kind, lut.format.as_str(), lut.width, lut.thumb.as_deref()), (MediaKind::Lut, "cube", None, None));
        assert_eq!(r.failed, vec![fail("broken.cube", FailReason::Damaged, None), fail("binary.cube", FailReason::Unsupported, None), fail("table.txt", FailReason::Unsupported, None)]);
        let served = serve(Some(&dir), true, &tauri::http::Method::GET, &format!("/{}", lut.id), None, None, None);
        assert_eq!(served.status(), StatusCode::OK);
        assert_eq!(served.headers()[header::CONTENT_TYPE], "text/plain; charset=utf-8");
        assert!(check_cube(std::str::from_utf8(served.body()).unwrap()));
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn imports_copies_once_makes_thumbnails_and_deletes() {
        let src = temp_dir("src");
        let dir = temp_dir("lib");
        fs::write(src.join("Photo.PNG"), png(640, 360, 7)).unwrap();
        fs::write(src.join("same content.png"), png(640, 360, 7)).unwrap();
        fs::write(src.join("clip.mp4"), mp4(b"isom", 1280, 720, 0x10000, 0)).unwrap();
        fs::write(src.join("notes.txt"), b"just text").unwrap();
        let files: Vec<PathBuf> = ["Photo.PNG", "same content.png", "clip.mp4", "notes.txt", "missing.png"].iter().map(|n| src.join(n)).collect();
        let r = import(&dir, &files, 42).unwrap();
        assert_eq!(r.added.len(), 2);
        assert_eq!(r.existing.len(), 1);
        assert_eq!(r.failed, vec![fail("notes.txt", FailReason::Unsupported, None), fail("missing.png", FailReason::Unreadable, None)]);
        let photo = &r.added[0];
        assert!(valid_media_id(&photo.id));
        assert_eq!((photo.kind, photo.format.as_str(), photo.name.as_str()), (MediaKind::Image, "png", "Photo.PNG"));
        assert_eq!((photo.width, photo.height, photo.added_at), (Some(640), Some(360), 42));
        assert_eq!(photo.thumb.as_deref(), Some("jpg"));
        assert_eq!(fs::read(dir.join(format!("{}.png", photo.id))).unwrap(), png(640, 360, 7));
        let thumb = image::open(dir.join(THUMB_DIR).join(format!("{}.jpg", photo.id))).unwrap();
        assert_eq!((thumb.width(), thumb.height()), (320, 180));
        assert_eq!(r.added[1].kind, MediaKind::Video);
        assert_eq!(r.added[1].duration_ms, Some(5000));
        // The same file again: nothing new; the list has both, newest first.
        let again = import(&dir, &files[..1], 43).unwrap();
        assert!(again.added.is_empty() && again.existing.len() == 1);
        let lib = list(&dir);
        assert_eq!(lib.items.len(), 2);
        assert_eq!(lib.total_bytes, photo.bytes + r.added[1].bytes);
        // No temporary files stay; the index names no path.
        let names: Vec<String> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(names.iter().all(|n| !n.ends_with(".tmp")), "{names:?}");
        assert!(!fs::read_to_string(dir.join(INDEX_FILE)).unwrap().contains(src.to_string_lossy().as_ref()));
        // Delete: file, thumbnail and entry are gone.
        assert!(delete(&dir, &photo.id).unwrap());
        assert!(!delete(&dir, &photo.id).unwrap());
        assert!(!dir.join(format!("{}.png", photo.id)).exists() && !dir.join(THUMB_DIR).join(format!("{}.jpg", photo.id)).exists());
        assert_eq!(list(&dir).items.len(), 1);
        assert!(delete(&dir, "../index").is_err());
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_files_over_the_limits() {
        let src = temp_dir("big-src");
        let dir = temp_dir("big-lib");
        // Sparse: the size counts, not the disk space.
        let big = src.join("huge.png");
        fs::write(&big, png(8, 8, 1)).unwrap();
        File::options().write(true).open(&big).unwrap().set_len(MAX_IMAGE_BYTES + 1).unwrap();
        let r = import(&dir, &[big], 1).unwrap();
        assert_eq!(r.failed, vec![fail("huge.png", FailReason::TooLarge, Some(MAX_IMAGE_BYTES))]);
        // A library at its limits refuses more (index entries stand in for real files).
        let filler = |n: usize, bytes: u64| Index { items: (0..n).map(|i| MediaItem { id: format!("{i:064x}"), kind: MediaKind::Video, format: "mp4".into(), name: String::new(), bytes, width: None, height: None, duration_ms: None, added_at: 0, thumb: None }).collect() };
        fs::write(src.join("a.png"), png(8, 8, 2)).unwrap();
        write_index(&dir, &filler(MAX_ITEMS, 1)).unwrap();
        assert_eq!(import(&dir, &[src.join("a.png")], 1).unwrap().failed[0].reason, FailReason::TooMany);
        write_index(&dir, &filler(2, MAX_LIBRARY_BYTES / 2)).unwrap();
        assert_eq!(import(&dir, &[src.join("a.png")], 1).unwrap().failed[0], fail("a.png", FailReason::LibraryFull, Some(MAX_LIBRARY_BYTES)));
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dir);
    }

    /// QA1 #17: a picked picture whose header announces a huge bitmap is refused before anything
    /// decodes it (a GIF or WebP of a few bytes may stand for gigabytes in the webview).
    #[test]
    fn pictures_with_huge_bitmaps_are_refused_from_the_header() {
        // A 1×1 frame on a logical screen of `w` × `h` (the size decoders allocate for).
        let gif = |w: u16, h: u16| {
            let mut b = b"GIF89a".to_vec();
            b.extend(w.to_le_bytes());
            b.extend(h.to_le_bytes());
            b.extend([0x80, 0, 0, 0, 0, 0, 255, 255, 255, 0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3B]);
            b
        };
        let src = temp_dir("huge-src");
        let dir = temp_dir("huge-lib");
        fs::write(src.join("small.gif"), gif(64, 64)).unwrap();
        fs::write(src.join("huge.gif"), gif(30_000, 30_000)).unwrap();
        let r = import(&dir, &[src.join("small.gif"), src.join("huge.gif")], 1).unwrap();
        assert_eq!(r.added.iter().map(|i| (i.width, i.height)).collect::<Vec<_>>(), vec![(Some(64), Some(64))]);
        assert_eq!(r.failed, vec![fail("huge.gif", FailReason::Unsupported, None)]);
        assert_eq!(list(&dir).items.len(), 1, "nothing of the huge picture is stored");
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ranges_are_parsed_like_http() {
        assert_eq!(parse_range("bytes=0-1", 10), Some((0, 1)));
        assert_eq!(parse_range("bytes=4-", 10), Some((4, 9)));
        assert_eq!(parse_range("bytes=-3", 10), Some((7, 9)));
        assert_eq!(parse_range("bytes=-30", 10), Some((0, 9)));
        assert_eq!(parse_range("bytes=2-99", 10), Some((2, 9)));
        assert_eq!(parse_range("bytes=0-0, 5-6", 10), Some((0, 0)));
        for bad in ["bytes=10-", "bytes=5-2", "bytes=-0", "items=0-1", "bytes=a-b", "bytes=0-1"] {
            let len = if bad == "bytes=0-1" { 0 } else { 10 };
            assert_eq!(parse_range(bad, len), None, "{bad}");
        }
    }

    #[test]
    fn serves_only_the_live_window_by_id_with_ranges() {
        let src = temp_dir("serve-src");
        let dir = temp_dir("serve-lib");
        fs::write(src.join("p.png"), png(100, 50, 3)).unwrap();
        let item = import(&dir, &[src.join("p.png")], 1).unwrap().added.remove(0);
        let get = |from_live: bool, path: &str, range: Option<&str>| serve(Some(&dir), from_live, &Method::GET, path, range, Some("tauri://localhost"), None);
        let whole = get(true, &format!("/{}", item.id), None);
        assert_eq!(whole.status(), StatusCode::OK);
        assert_eq!(whole.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(whole.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "tauri://localhost");
        assert_eq!(whole.body().len() as u64, item.bytes);
        let part = get(true, &format!("/{}", item.id), Some("bytes=1-3"));
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.body(), b"PNG");
        assert_eq!(part.headers()[header::CONTENT_RANGE], format!("bytes 1-3/{}", item.bytes));
        assert_eq!(get(true, &format!("/{}", item.id), Some("bytes=999999-")).status(), StatusCode::RANGE_NOT_SATISFIABLE);
        let thumb = get(true, &format!("/{}.thumb", item.id), None);
        assert_eq!(thumb.status(), StatusCode::OK);
        assert_eq!(thumb.headers()[header::CONTENT_TYPE], "image/jpeg");
        // Other windows, other paths, other methods, foreign origins.
        assert_eq!(get(false, &format!("/{}", item.id), None).status(), StatusCode::FORBIDDEN);
        for path in ["/index.json", "/../index.json", "/thumbs", &format!("/{}.png", item.id), &format!("/{}", "f".repeat(64)), "/"] {
            assert_eq!(get(true, path, None).status(), StatusCode::NOT_FOUND, "{path}");
        }
        assert_eq!(serve(Some(&dir), true, &Method::POST, &format!("/{}", item.id), None, None, None).status(), StatusCode::METHOD_NOT_ALLOWED);
        let head = serve(Some(&dir), true, &Method::HEAD, &format!("/{}", item.id), None, None, None);
        assert!(head.status() == StatusCode::OK && head.body().is_empty());
        let foreign = serve(Some(&dir), true, &Method::GET, &format!("/{}", item.id), None, Some("https://example.com"), None);
        assert!(foreign.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
        assert_eq!(serve(Some(&dir), true, &Method::OPTIONS, "/x", None, Some("tauri://localhost"), None).status(), StatusCode::NO_CONTENT);
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dir);
    }

    /// QA 2026-12-20: a debug build whose dev server is not on port 1420 (QA builds override
    /// `devUrl`) got no `Access-Control-Allow-Origin`, so `<video crossorigin>` failed with media
    /// error 4. Every app origin and the configured dev server get CORS on a video range request,
    /// with what WebKit's media loader needs (206, type, ranges); nothing else does.
    #[test]
    fn video_ranges_carry_cors_for_the_app_and_its_dev_server() {
        let dir = temp_dir("serve-cors");
        let id = "c".repeat(64);
        fs::write(dir.join(format!("{id}.mp4")), mp4(b"isom", 16, 16, 0x10000, 0)).unwrap();
        let get = |origin: &str, dev: Option<&str>| serve(Some(&dir), true, &Method::GET, &format!("/{id}"), Some("bytes=0-1"), Some(origin), dev);
        let dev_servers = [("http://localhost:5191", Some("http://localhost:5191")), ("http://localhost:1420", Some("http://localhost:1420"))];
        let app = [("tauri://localhost", None), ("http://tauri.localhost", None), ("https://tauri.localhost", None)];
        // The dev server counts in debug builds only (the release tests run in the release profile).
        for (origin, dev) in app.into_iter().chain(dev_servers.into_iter().filter(|_| cfg!(debug_assertions))) {
            let r = get(origin, dev);
            assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT, "{origin}");
            assert_eq!(r.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], origin, "{origin}");
            assert_eq!(r.headers()[header::CONTENT_TYPE], "video/mp4");
            assert_eq!(r.headers()[header::ACCEPT_RANGES], "bytes");
            assert_eq!(r.headers()[header::CONTENT_LENGTH], "2");
            assert!(r.headers()[header::CONTENT_RANGE].to_str().unwrap().starts_with("bytes 0-1/"));
        }
        // No fixed dev port any more, and a dev server only as configured.
        for (origin, dev) in [("http://localhost:1420", None), ("http://localhost:5191", Some("http://localhost:1420")), ("https://example.com", Some("http://localhost:1420")), ("null", None)] {
            assert!(get(origin, dev).headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none(), "{origin} with {dev:?}");
        }
        for (origin, dev) in dev_servers.into_iter().filter(|_| !cfg!(debug_assertions)) {
            assert!(get(origin, dev).headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none(), "{origin} in a release build");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    /// QA 2026-12-20: WebM plays from a `blob:` URL (its frames are foreign through `livemedia:`,
    /// `sources/video.ts`), which `media-src` refused in every build with an embedded frontend
    /// (release included): media error 4. Release and dev CSP allow the library's videos both ways.
    #[test]
    fn the_csp_lets_library_videos_play_from_livemedia_and_blob() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        for key in ["csp", "devCsp"] {
            let csp = conf["app"]["security"][key].as_str().unwrap();
            let directive = |name: &str| csp.split(';').map(str::trim).find(|d| d.starts_with(&format!("{name} "))).unwrap_or_else(|| panic!("{name} missing in {key}")).to_string();
            let media = directive("media-src");
            for source in ["'self'", "blob:", "livemedia:", "http://livemedia.localhost"] {
                assert!(media.split(' ').any(|s| s == source), "{source} missing in {key} {media}");
            }
            let connect = directive("connect-src");
            assert!(connect.contains("livemedia:") && connect.contains("http://livemedia.localhost"), "{key} {connect}");
        }
    }

    #[test]
    fn large_files_are_answered_in_parts() {
        let dir = temp_dir("serve-big");
        let id = "e".repeat(64);
        let path = dir.join(format!("{id}.mp4"));
        fs::write(&path, mp4(b"isom", 16, 16, 0x10000, 0)).unwrap();
        File::options().write(true).open(&path).unwrap().set_len(MAX_WHOLE + 10).unwrap();
        let whole = serve(Some(&dir), true, &Method::GET, &format!("/{id}"), None, None, None);
        assert_eq!(whole.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(whole.body().len() as u64, MAX_CHUNK);
        let open = serve(Some(&dir), true, &Method::GET, &format!("/{id}"), Some("bytes=100-"), None, None);
        assert_eq!(open.headers()[header::CONTENT_RANGE], format!("bytes 100-{}/{}", 100 + MAX_CHUNK - 1, MAX_WHOLE + 10));
        let _ = fs::remove_dir_all(&dir);
    }

    /// `live_media_put` (livestream PLAN §13.5 S1 no. 6): PNG and JPEG only, at most 16 MB, with a
    /// thumbnail, the same picture stored once, the name never a path.
    #[test]
    fn pictures_put_as_bytes_are_checked_and_stored_once() {
        let dir = temp_dir("put");
        let p = png(200, 100, 9);
        let r = import_bytes(&dir, "Atlas – Raków\n", &p, 5).unwrap();
        assert_eq!(r.added.len(), 1, "{r:?}");
        let item = &r.added[0];
        assert_eq!((item.name.as_str(), item.format.as_str(), item.thumb.as_deref()), ("Atlas – Raków", "png", Some("jpg")));
        assert_eq!((item.width, item.height), (Some(200), Some(100)));
        assert_eq!(fs::read(dir.join(format!("{}.png", item.id))).unwrap(), p);
        assert!(dir.join(THUMB_DIR).join(format!("{}.jpg", item.id)).is_file());
        assert_eq!(list(&dir).items[0].name, "Atlas – Raków");
        // The same picture again: stored once.
        let again = import_bytes(&dir, "", &p, 6).unwrap();
        assert!(again.added.is_empty() && again.failed.is_empty());
        assert_eq!(again.existing[0].id, item.id);
        assert_eq!(list(&dir).items.len(), 1);
        // JPEG passes and gets a default name.
        let mut jpg = Vec::new();
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(16, 8, image::Rgb([200, 10, 10]))).write_to(&mut io::Cursor::new(&mut jpg), image::ImageFormat::Jpeg).unwrap();
        let j = import_bytes(&dir, "  ", &jpg, 7).unwrap();
        assert_eq!((j.added[0].format.as_str(), j.added[0].name.as_str()), ("jpg", "snapshot.jpg"));
        // SVG, HEIC, a renamed text file, other picture formats and 17 MB are refused.
        let reason = |bytes: &[u8]| import_bytes(&dir, "x.png", bytes, 8).unwrap().failed.first().map(|f| (f.reason, f.name.clone()));
        let unsupported = Some((FailReason::Unsupported, "x.png".to_string()));
        assert_eq!(reason(b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script/></svg>"), unsupported);
        assert_eq!(reason(b"\0\0\0\x18ftypheic\0\0\0\0\0\0\0\0"), unsupported);
        assert_eq!(reason(b"just text, renamed to .png"), unsupported);
        assert_eq!(reason(b"GIF89a\x01\0\x01\0"), unsupported);
        assert_eq!(reason(b""), unsupported);
        // A header that does not decode, and a picture wider than 8192 pixels.
        assert_eq!(reason(b"\x89PNG\r\n\x1a\n broken"), unsupported);
        assert_eq!(reason(&png(MAX_PUT_SIDE + 1, 2, 1)), unsupported);
        let mut big = p.clone();
        big.resize(17 * 1024 * 1024, 0);
        assert_eq!(reason(&big), Some((FailReason::TooLarge, "x.png".to_string())));
        assert_eq!(list(&dir).items.len(), 2);
        let names: Vec<String> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(names.iter().all(|n| !n.ends_with(".tmp")), "{names:?}");
        let _ = fs::remove_dir_all(&dir);
    }
}
