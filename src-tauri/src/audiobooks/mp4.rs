//! MP4/M4B/M4A reader: duration, codec, chapters, tags and cover range of an audiobook file, a port
//! of the Socinus Bible app's reader (`apps/mobile/src/audiobooks/mp4/{boxes,parse,chapters,
//! metadata}.ts`) with Studio's additions: ALAC besides AAC, HE-AAC detection from the decoder
//! configuration (played without SBR/PS, ADR 0011 point 2) and Audible's `aavd`/`aax` marks as DRM.
//!
//! Only box headers and the small boxes the reader needs are read; `mdat`, the sample tables of the
//! audio track and the cover are never read whole (the chapter track's tables are, bounded by the
//! chapter limit). Rules (ISO/IEC 14496-12 §4.2):
//! - Header: 32-bit size + type; size 1 → a 64-bit size follows (at least 16); size 0 → to the end
//!   of the file, only at the top level. Sizes 2–7 are errors.
//! - Every box fits into its parent (`Malformed`), top-level boxes into the file (`Truncated`).
//! - Depth ≤ [`limits::BOX_DEPTH`] (moov = 1), at most [`limits::TOP_LEVEL_BOXES`] resp.
//!   [`limits::CHILD_BOXES`] boxes per level.
//!
//! Chapters: the QuickTime chapter track (`text`/`sbtl`) the audio track names in `tref/chap` (never
//! the audio track itself or a track of chapter images), else Nero `chpl` in `moov/udta`, else none. Tags: `moov/udta/meta/ilst` (or `moov/meta`).

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use super::{clean_text, limits, ChapterSource, Chapter, Codec, Numbering, Reject, Tags};

/// Brands the reader accepts (major or compatible), as the app.
pub const ACCEPTED_BRANDS: [&[u8; 4]; 6] = [b"M4B ", b"M4A ", b"isom", b"iso2", b"mp41", b"mp42"];
/// Brands of Audible's protected formats.
const AUDIBLE_BRANDS: [&[u8; 4]; 2] = [b"aax ", b"aaxc"];
/// Sample entry types that mean protection: `drms` (FairPlay), `enca` (CENC), `aavd` (Audible).
const PROTECTED_ENTRIES: [&[u8; 4]; 3] = [b"drms", b"enca", b"aavd"];
/// Largest small box read whole (ftyp, mvhd, tkhd, mdhd, hdlr, tref/chap).
const SMALL_BOX_BYTES: u64 = 4096;
/// Largest sample description of the audio track (real files: about 130 bytes).
const STSD_BYTES: u64 = 64 * 1024;
/// Largest table of the chapter track: header + at most 12 bytes per chapter.
const MAX_TABLE_BYTES: u64 = 16 + 12 * limits::CHAPTERS as u64;
/// Largest chapter sample read: length (2) + title + byte order mark.
const MAX_SAMPLE_READ_BYTES: u64 = 2 + limits::text_bytes(limits::TITLE_CHARS) as u64 + 4;
/// Chunks up to this size are read in one access.
const CHUNK_READ_BYTES: u64 = 256 * 1024;
/// Largest `chpl`: header (9) + 255 × (8 + 1 + 255).
const MAX_CHPL_BYTES: u64 = 9 + 255 * 264;
/// Header of a `data` box: size, type, data type (4), locale (4).
const DATA_HEADER_BYTES: u64 = 16;

// ------------------------------------------------------------------------------------ byte source

/// Random access to the bytes of a file (or of memory in tests).
pub trait ByteSource {
    fn size(&self) -> u64;
    /// Exactly `len` bytes from `offset`; an error when the source ends before.
    fn read_at(&mut self, offset: u64, len: usize) -> std::io::Result<Vec<u8>>;
}

/// A file opened for reading.
pub struct FileSource {
    file: File,
    size: u64,
}

impl FileSource {
    pub fn open(path: &Path) -> std::io::Result<FileSource> {
        let file = File::open(path)?;
        let size = file.metadata()?.len();
        Ok(FileSource { file, size })
    }
}

impl ByteSource for FileSource {
    fn size(&self) -> u64 {
        self.size
    }

    fn read_at(&mut self, offset: u64, len: usize) -> std::io::Result<Vec<u8>> {
        self.file.seek(SeekFrom::Start(offset))?;
        let mut buf = vec![0u8; len];
        self.file.read_exact(&mut buf)?;
        Ok(buf)
    }
}

/// Bytes in memory (tests, crafted headers).
pub struct MemSource(pub Vec<u8>);

impl ByteSource for MemSource {
    fn size(&self) -> u64 {
        self.0.len() as u64
    }

    fn read_at(&mut self, offset: u64, len: usize) -> std::io::Result<Vec<u8>> {
        let start = usize::try_from(offset).map_err(|_| std::io::ErrorKind::UnexpectedEof)?;
        let end = start.checked_add(len).ok_or(std::io::ErrorKind::UnexpectedEof)?;
        self.0.get(start..end).map(<[u8]>::to_vec).ok_or_else(|| std::io::ErrorKind::UnexpectedEof.into())
    }
}

// ------------------------------------------------------------------------------------------ errors

/// Which limit a file exceeded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Limit {
    FileBytes,
    MoovBytes,
    Duration,
    Chapters,
    TopLevelBoxes,
    ChildBoxes,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Mp4Error {
    /// No MP4 file (no `ftyp` first, unknown brand).
    #[error("not an MP4 file: {0}")]
    NotMp4(String),
    /// The file ends inside a box.
    #[error("truncated: {0}")]
    Truncated(String),
    /// Sizes, tables or references break the rules.
    #[error("malformed: {0}")]
    Malformed(String),
    #[error("boxes nested too deep: {0}")]
    TooDeep(String),
    #[error("no moov box")]
    NoMoov,
    #[error("no audio track")]
    NoAudio,
    /// The audio track is neither AAC (`mp4a`) nor ALAC.
    #[error("unsupported codec {0}")]
    UnsupportedCodec(String),
    /// Protected (`drms`, `enca`, `aavd`, `sinf`, Audible brands).
    #[error("protected (DRM): {0}")]
    Drm(String),
    #[error("limit {0:?}: {1}")]
    Limit(Limit, String),
    #[error("read error: {0}")]
    Io(String),
}

impl Mp4Error {
    /// The reason shown to the user.
    pub fn reject(&self) -> Reject {
        match self {
            Mp4Error::NotMp4(_) | Mp4Error::NoAudio => Reject::NotAudio,
            Mp4Error::Truncated(_) => Reject::Truncated,
            Mp4Error::Malformed(_) | Mp4Error::TooDeep(_) | Mp4Error::NoMoov | Mp4Error::Io(_) => Reject::Damaged,
            Mp4Error::UnsupportedCodec(_) => Reject::Unsupported,
            Mp4Error::Drm(_) => Reject::Drm,
            Mp4Error::Limit(Limit::Duration, _) => Reject::TooLong,
            Mp4Error::Limit(Limit::Chapters, _) => Reject::TooManyChapters,
            Mp4Error::Limit(_, _) => Reject::TooLarge,
        }
    }
}

type Result<T> = std::result::Result<T, Mp4Error>;

/// Reads exactly `len` bytes; a source ending before → `Truncated`.
fn read_exact(source: &mut dyn ByteSource, offset: u64, len: u64) -> Result<Vec<u8>> {
    if len == 0 {
        return Ok(Vec::new());
    }
    let end = offset.checked_add(len).ok_or_else(|| Mp4Error::Malformed("offset overflow".into()))?;
    if end > source.size() {
        return Err(Mp4Error::Truncated(format!("file ends at {}, needed up to {end}", source.size())));
    }
    let len = usize::try_from(len).map_err(|_| Mp4Error::Malformed("read too large".into()))?;
    source.read_at(offset, len).map_err(|e| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            Mp4Error::Truncated(format!("file ends before {end}"))
        } else {
            Mp4Error::Io(e.to_string())
        }
    })
}

/// Big-endian fields of a byte slice; reading past its end → `Malformed`.
struct Reader<'a> {
    bytes: &'a [u8],
    what: &'a str,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8], what: &'a str) -> Self {
        Reader { bytes, what }
    }

    fn len(&self) -> usize {
        self.bytes.len()
    }

    fn need(&self, at: usize, len: usize) -> Result<&'a [u8]> {
        at.checked_add(len)
            .and_then(|end| self.bytes.get(at..end))
            .ok_or_else(|| Mp4Error::Malformed(format!("{}: too short ({} bytes, needed up to {})", self.what, self.bytes.len(), at + len)))
    }

    fn u8(&self, at: usize) -> Result<u8> {
        Ok(self.need(at, 1)?[0])
    }

    fn u16(&self, at: usize) -> Result<u16> {
        let b = self.need(at, 2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }

    fn u32(&self, at: usize) -> Result<u32> {
        let b = self.need(at, 4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn u64(&self, at: usize) -> Result<u64> {
        let b = self.need(at, 8)?;
        Ok(u64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
    }

    fn fourcc(&self, at: usize) -> Result<[u8; 4]> {
        let b = self.need(at, 4)?;
        Ok([b[0], b[1], b[2], b[3]])
    }

    fn slice(&self, at: usize, len: usize) -> Result<&'a [u8]> {
        self.need(at, len)
    }
}

fn fourcc_text(t: &[u8; 4]) -> String {
    t.iter().map(|&b| b as char).collect()
}

// ------------------------------------------------------------------------------------------- boxes

/// A box: its place in the file, without its contents.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BoxHeader {
    pub kind: [u8; 4],
    pub offset: u64,
    pub header: u64,
    pub size: u64,
    /// Top-level boxes 1, their children 2, …
    pub depth: u32,
}

impl BoxHeader {
    fn payload_offset(&self) -> u64 {
        self.offset + self.header
    }

    fn payload_size(&self) -> u64 {
        self.size - self.header
    }

    fn end(&self) -> u64 {
        self.offset + self.size
    }

    fn is(&self, kind: &[u8; 4]) -> bool {
        &self.kind == kind
    }
}

fn read_box_header(source: &mut dyn ByteSource, offset: u64, end: u64, depth: u32, top_level: bool) -> Result<BoxHeader> {
    let outside = |message: String| if top_level { Mp4Error::Truncated(message) } else { Mp4Error::Malformed(message) };
    if end.saturating_sub(offset) < 8 {
        return Err(outside(format!("box at {offset}: only {} bytes to the end of the parent", end.saturating_sub(offset))));
    }
    let head = read_exact(source, offset, 8)?;
    let reader = Reader::new(&head, "box header");
    let small = reader.u32(0)? as u64;
    let kind = reader.fourcc(4)?;
    let (size, header) = match small {
        1 => {
            if end - offset < 16 {
                return Err(outside(format!("box {} at {offset}: 64-bit size missing", fourcc_text(&kind))));
            }
            let wide = read_exact(source, offset + 8, 8)?;
            let size = Reader::new(&wide, "box size").u64(0)?;
            if size < 16 {
                return Err(Mp4Error::Malformed(format!("box {} at {offset}: 64-bit size {size} < 16", fourcc_text(&kind))));
            }
            (size, 16)
        }
        0 => {
            if !top_level {
                return Err(Mp4Error::Malformed(format!("box {} at {offset}: size 0 only allowed at the top level", fourcc_text(&kind))));
            }
            (end - offset, 8)
        }
        s if s < 8 => return Err(Mp4Error::Malformed(format!("box {} at {offset}: size {s} < 8", fourcc_text(&kind)))),
        s => (s, 8),
    };
    if offset.checked_add(size).is_none_or(|box_end| box_end > end) {
        return Err(outside(format!("box {} at {offset} ({size} bytes) reaches past {end}", fourcc_text(&kind))));
    }
    Ok(BoxHeader { kind, offset, header, size, depth })
}

fn read_top_level_boxes(source: &mut dyn ByteSource) -> Result<Vec<BoxHeader>> {
    let mut boxes = Vec::new();
    let mut offset = 0;
    let size = source.size();
    while offset < size {
        if boxes.len() >= limits::TOP_LEVEL_BOXES {
            return Err(Mp4Error::Limit(Limit::TopLevelBoxes, "too many top-level boxes".into()));
        }
        let b = read_box_header(source, offset, size, 1, true)?;
        offset = b.end();
        boxes.push(b);
    }
    Ok(boxes)
}

/// Children of a box; `skip` bytes between the header and the first child (4 for the version and
/// flags of `meta`). Less than 8 bytes left over are padding (some writers append 4 zero bytes).
fn read_children(source: &mut dyn ByteSource, parent: &BoxHeader, skip: u64) -> Result<Vec<BoxHeader>> {
    let depth = parent.depth + 1;
    if depth > limits::BOX_DEPTH {
        return Err(Mp4Error::TooDeep(format!("box {} at {}: children at level {depth}", fourcc_text(&parent.kind), parent.offset)));
    }
    let end = parent.end();
    let mut offset = parent.payload_offset() + skip;
    if offset > end {
        return Err(Mp4Error::Malformed(format!("box {} at {}: too short", fourcc_text(&parent.kind), parent.offset)));
    }
    let mut children = Vec::new();
    while end - offset >= 8 {
        if children.len() >= limits::CHILD_BOXES {
            return Err(Mp4Error::Limit(Limit::ChildBoxes, format!("box {} has too many children", fourcc_text(&parent.kind))));
        }
        let child = read_box_header(source, offset, end, depth, false)?;
        offset = child.end();
        children.push(child);
    }
    Ok(children)
}

/// Payload of a box, at most `max` bytes (else `Malformed`, or the error `too_large` gives).
fn read_payload(source: &mut dyn ByteSource, b: &BoxHeader, max: u64, too_large: Option<Mp4Error>) -> Result<Vec<u8>> {
    let size = b.payload_size();
    if size > max {
        return Err(too_large.unwrap_or_else(|| Mp4Error::Malformed(format!("box {} at {}: {size} bytes > {max}", fourcc_text(&b.kind), b.offset))));
    }
    read_exact(source, b.payload_offset(), size)
}

fn small(source: &mut dyn ByteSource, b: &BoxHeader) -> Result<Vec<u8>> {
    read_payload(source, b, SMALL_BOX_BYTES, None)
}

fn find<'a>(boxes: &'a [BoxHeader], kind: &[u8; 4]) -> Option<&'a BoxHeader> {
    boxes.iter().find(|b| b.is(kind))
}

// ------------------------------------------------------------------------------------------ tracks

struct Track {
    id: u32,
    handler: [u8; 4],
    timescale: u32,
    duration: u64,
    /// `mdhd` version 0: the duration has 32 bits (it may have wrapped, [`audio_duration`]).
    short_duration: bool,
    stbl: Option<BoxHeader>,
    stsd: Option<BoxHeader>,
    chapter_refs: Vec<u32>,
}

/// Time scale and duration of `mvhd` or `mdhd` (version 0: 32 bit, version 1: 64 bit); unknown → 0.
fn timescale_and_duration(payload: &[u8]) -> Result<(u32, u64)> {
    let r = Reader::new(payload, "mvhd/mdhd");
    if r.u8(0)? == 1 {
        Ok((r.u32(20)?, r.u64(24)?))
    } else {
        let duration = r.u32(16)?;
        Ok((r.u32(12)?, if duration == u32::MAX { 0 } else { duration as u64 }))
    }
}

/// Sum of the sample durations of an `stts` table; none when it is malformed.
fn stts_total(stts: &[u8]) -> Option<u64> {
    let r = Reader::new(stts, "stts");
    let entries = r.u32(4).ok()? as usize;
    if entries.checked_mul(8)?.checked_add(8)? > r.len() {
        return None;
    }
    (0..entries).try_fold(0u64, |sum, i| sum.checked_add(u64::from(r.u32(8 + i * 8).ok()?) * u64::from(r.u32(12 + i * 8).ok()?)))
}

/// The audio track's duration in its time scale. mp4v2 writes `mdhd` as version 0 unless the file
/// was created with its 64-bit flag, whatever the length (`MP4MdhdAtom::Generate`), so a book of
/// more than 2³² samples (27 h at 44.1 kHz) has its duration wrapped there (QA2 #6). The sample
/// table decides: its sum, when longer and the same modulo 2³², is the audio's length. The movie
/// header is no witness: in the audio's time scale it wraps as well (audit C13).
fn audio_duration(source: &mut dyn ByteSource, track: &Track) -> u64 {
    if !track.short_duration {
        return track.duration;
    }
    let stts = track.stbl.and_then(|stbl| read_children(source, &stbl, 0).ok()).and_then(|tables| find(&tables, b"stts").copied());
    match stts.and_then(|b| table(source, &b).ok()).and_then(|t| stts_total(&t)) {
        Some(total) if total > track.duration && total % (1 << 32) == track.duration => total,
        _ => track.duration,
    }
}

fn read_track(source: &mut dyn ByteSource, trak: &BoxHeader) -> Result<Track> {
    let children = read_children(source, trak, 0)?;
    let (Some(tkhd), Some(mdia)) = (find(&children, b"tkhd").copied(), find(&children, b"mdia").copied()) else {
        return Err(Mp4Error::Malformed(format!("track at {} without tkhd or mdia", trak.offset)));
    };
    let tkhd_payload = small(source, &tkhd)?;
    let r = Reader::new(&tkhd_payload, "tkhd");
    let id = r.u32(if r.u8(0)? == 1 { 20 } else { 12 })?;
    let mut chapter_refs = Vec::new();
    if let Some(tref) = find(&children, b"tref").copied() {
        if let Some(chap) = find(&read_children(source, &tref, 0)?, b"chap").copied() {
            let refs = small(source, &chap)?;
            let r = Reader::new(&refs, "chap");
            let mut at = 0;
            while at + 4 <= r.len() {
                chapter_refs.push(r.u32(at)?);
                at += 4;
            }
        }
    }
    let media = read_children(source, &mdia, 0)?;
    let (Some(mdhd), Some(hdlr)) = (find(&media, b"mdhd").copied(), find(&media, b"hdlr").copied()) else {
        return Err(Mp4Error::Malformed(format!("track {id} without mdhd or hdlr")));
    };
    let mdhd_payload = small(source, &mdhd)?;
    let short_duration = Reader::new(&mdhd_payload, "mdhd").u8(0)? != 1;
    let (timescale, duration) = timescale_and_duration(&mdhd_payload)?;
    let hdlr_payload = small(source, &hdlr)?;
    let handler = Reader::new(&hdlr_payload, "hdlr").fourcc(8)?;
    let mut stbl = None;
    let mut stsd = None;
    if let Some(minf) = find(&media, b"minf").copied() {
        stbl = find(&read_children(source, &minf, 0)?, b"stbl").copied();
        if let (Some(table), b"soun") = (stbl, &handler) {
            stsd = find(&read_children(source, &table, 0)?, b"stsd").copied();
        }
    }
    Ok(Track { id, handler, timescale, duration, short_duration, stbl, stsd, chapter_refs })
}

/// Codec and format of the audio track's sample description.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AudioEntry {
    pub codec: Codec,
    pub channels: u16,
    /// Sample rate of the sample entry (Hz).
    pub sample_rate: u32,
}

/// Child boxes of an audio sample entry start after the fixed fields: 28 bytes, QuickTime version 1
/// another 16, version 2 another 36.
fn entry_children_offset(r: &Reader, entry: usize) -> Result<usize> {
    let version = r.u16(entry + 16)?;
    Ok(entry + 8 + 28 + match version {
        1 => 16,
        2 => 36,
        _ => 0,
    })
}

/// The child boxes `(type, start, size)` of an audio sample entry, inside the `stsd` payload.
fn entry_children(r: &Reader, entry: usize, size: usize) -> Result<Vec<([u8; 4], usize, usize)>> {
    let mut at = entry_children_offset(r, entry)?;
    let end = entry + size;
    let mut out = Vec::new();
    while end.saturating_sub(at) >= 8 {
        let child = r.u32(at)? as usize;
        if child < 8 || at + child > end {
            return Err(Mp4Error::Malformed(format!("audio entry: child at {at} with size {child}")));
        }
        out.push((r.fourcc(at + 4)?, at, child));
        at += child;
    }
    Ok(out)
}

/// Reads an MPEG-4 descriptor length (1–4 bytes of 7 bits).
fn descriptor_length(r: &Reader, at: &mut usize) -> Result<usize> {
    let mut len = 0usize;
    for _ in 0..4 {
        let b = r.u8(*at)?;
        *at += 1;
        len = (len << 7) | (b & 0x7f) as usize;
        if b & 0x80 == 0 {
            return Ok(len);
        }
    }
    Ok(len)
}

/// The AudioSpecificConfig of an `esds` payload (ES_Descriptor → DecoderConfigDescriptor →
/// DecoderSpecificInfo), if present.
fn audio_specific_config(esds: &[u8]) -> Option<Vec<u8>> {
    let r = Reader::new(esds, "esds");
    let mut at = 4; // version and flags
    if r.u8(at).ok()? != 0x03 {
        return None;
    }
    at += 1;
    descriptor_length(&r, &mut at).ok()?;
    at += 2; // ES_ID
    let flags = r.u8(at).ok()?;
    at += 1;
    if flags & 0x80 != 0 {
        at += 2; // dependsOn_ES_ID
    }
    if flags & 0x40 != 0 {
        let url = r.u8(at).ok()? as usize;
        at += 1 + url;
    }
    if flags & 0x20 != 0 {
        at += 2; // OCR_ES_Id
    }
    if r.u8(at).ok()? != 0x04 {
        return None;
    }
    at += 1;
    descriptor_length(&r, &mut at).ok()?;
    at += 13; // objectTypeIndication, streamType, bufferSizeDB, maxBitrate, avgBitrate
    if r.u8(at).ok()? != 0x05 {
        return None;
    }
    at += 1;
    let len = descriptor_length(&r, &mut at).ok()?;
    r.slice(at, len.min(64)).ok().map(<[u8]>::to_vec)
}

/// Bits of a byte slice, most significant first.
struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn take(&mut self, n: usize) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n {
            let byte = *self.bytes.get(self.at / 8)?;
            v = (v << 1) | ((byte >> (7 - self.at % 8)) & 1) as u32;
            self.at += 1;
        }
        Some(v)
    }

    fn left(&self) -> usize {
        (self.bytes.len() * 8).saturating_sub(self.at)
    }
}

const AAC_RATES: [u32; 13] = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

fn audio_object_type(bits: &mut Bits) -> Option<u32> {
    let aot = bits.take(5)?;
    if aot == 31 {
        Some(32 + bits.take(6)?)
    } else {
        Some(aot)
    }
}

fn sampling_rate(bits: &mut Bits) -> Option<u32> {
    let index = bits.take(4)?;
    if index == 15 {
        bits.take(24)
    } else {
        AAC_RATES.get(index as usize).copied()
    }
}

/// Whether an AudioSpecificConfig signals SBR or PS (HE-AAC v1/v2): explicitly (object type 5 or
/// 29), through the backward-compatible extension (sync 0x2B7, object type 5, SBR present), or
/// implicitly (the sample entry's rate is twice the core rate).
pub fn is_he_aac(asc: &[u8], entry_rate: u32) -> bool {
    let mut bits = Bits { bytes: asc, at: 0 };
    let Some(aot) = audio_object_type(&mut bits) else { return false };
    if aot == 5 || aot == 29 {
        return true;
    }
    let Some(core_rate) = sampling_rate(&mut bits) else { return false };
    if aot == 2 {
        // channelConfiguration (4) + GASpecificConfig: frameLengthFlag, dependsOnCoreCoder, extensionFlag.
        if bits.take(4).is_none() {
            return false;
        }
        let Some(frame_flags) = bits.take(2) else { return false };
        if frame_flags & 1 == 1 && bits.take(14).is_none() {
            return false;
        }
        if bits.take(1).is_none() {
            return false;
        }
        if bits.left() >= 16 && bits.take(11) == Some(0x2b7) && audio_object_type(&mut bits) == Some(5) && bits.take(1) == Some(1) {
            return true;
        }
    }
    entry_rate > 0 && core_rate > 0 && entry_rate == core_rate * 2 && core_rate <= 24000
}

fn read_audio_entry(source: &mut dyn ByteSource, stsd: Option<BoxHeader>) -> Result<AudioEntry> {
    let Some(stsd) = stsd else {
        return Err(Mp4Error::Malformed("audio track without stsd".into()));
    };
    let payload = read_payload(source, &stsd, STSD_BYTES, None)?;
    let r = Reader::new(&payload, "stsd");
    let count = r.u32(4)?;
    if count == 0 {
        return Err(Mp4Error::Malformed("audio track without sample description".into()));
    }
    let mut first: Option<([u8; 4], usize, usize)> = None;
    let mut at = 8usize;
    for index in 0..count {
        let size = r.u32(at)? as usize;
        let kind = r.fourcc(at + 4)?;
        if size < 8 || at + size > r.len() {
            return Err(Mp4Error::Malformed(format!("stsd: entry {index} with size {size}")));
        }
        if PROTECTED_ENTRIES.contains(&&kind) {
            return Err(Mp4Error::Drm(format!("protected audio track ({})", fourcc_text(&kind))));
        }
        if (&kind == b"mp4a" || &kind == b"alac") && entry_children(&r, at, size)?.iter().any(|(t, _, _)| t == b"sinf") {
            return Err(Mp4Error::Drm(format!("protected audio track ({} with sinf)", fourcc_text(&kind))));
        }
        first.get_or_insert((kind, at, size));
        at += size;
    }
    let Some((kind, entry, size)) = first else {
        return Err(Mp4Error::Malformed("no sample entry".into()));
    };
    let channels = r.u16(entry + 24)?;
    let sample_rate = r.u32(entry + 32)? >> 16;
    let codec = match &kind {
        b"mp4a" => {
            let children = entry_children(&r, entry, size)?;
            let asc = children.iter().find(|(t, _, _)| t == b"esds").and_then(|&(_, start, len)| audio_specific_config(&payload[start + 8..start + len]));
            match asc {
                Some(asc) if is_he_aac(&asc, sample_rate) => Codec::HeAac,
                Some(asc) => {
                    // Only AAC object types symphonia decodes (Main/LC/LTP and the SBR/PS ones above).
                    let mut bits = Bits { bytes: &asc, at: 0 };
                    match audio_object_type(&mut bits) {
                        Some(1..=4) | None => Codec::Aac,
                        Some(other) => return Err(Mp4Error::UnsupportedCodec(format!("mp4a with audio object type {other}"))),
                    }
                }
                None => Codec::Aac,
            }
        }
        b"alac" => Codec::Alac,
        other => return Err(Mp4Error::UnsupportedCodec(fourcc_text(other))),
    };
    Ok(AudioEntry { codec, channels, sample_rate })
}

// ---------------------------------------------------------------------------------------- chapters

/// A chapter before sorting: start in milliseconds (with fraction) and raw title.
#[derive(Debug, Clone, PartialEq)]
pub struct RawChapter {
    pub start_ms: f64,
    pub title: String,
}

fn too_many_chapters(count: u64) -> Mp4Error {
    Mp4Error::Limit(Limit::Chapters, format!("{count} chapters"))
}

fn table(source: &mut dyn ByteSource, b: &BoxHeader) -> Result<Vec<u8>> {
    read_payload(source, b, MAX_TABLE_BYTES, Some(too_many_chapters(b.payload_size() / 4)))
}

fn entry_count(r: &Reader, header: usize, entry_size: usize, what: &str) -> Result<usize> {
    let count = r.u32(header - 4)? as usize;
    if count > limits::CHAPTERS {
        return Err(too_many_chapters(count as u64));
    }
    if header + count * entry_size > r.len() {
        return Err(Mp4Error::Malformed(format!("{what}: {count} entries do not fit {} bytes", r.len())));
    }
    Ok(count)
}

fn sample_sizes(stsz: &[u8]) -> Result<Vec<u64>> {
    let r = Reader::new(stsz, "stsz");
    let constant = r.u32(4)? as u64;
    let count = r.u32(8)? as usize;
    if count > limits::CHAPTERS {
        return Err(too_many_chapters(count as u64));
    }
    if constant != 0 {
        return Ok(vec![constant; count]);
    }
    if 12 + count * 4 > r.len() {
        return Err(Mp4Error::Malformed(format!("stsz: {count} entries do not fit {} bytes", r.len())));
    }
    (0..count).map(|i| r.u32(12 + i * 4).map(u64::from)).collect()
}

fn sample_starts(stts: &[u8], samples: usize) -> Result<Vec<u64>> {
    let r = Reader::new(stts, "stts");
    let entries = entry_count(&r, 8, 8, "stts")?;
    let mut starts = Vec::with_capacity(samples);
    let mut time = 0u64;
    for entry in 0..entries {
        if starts.len() >= samples {
            break;
        }
        let count = r.u32(8 + entry * 8)? as usize;
        let delta = r.u32(12 + entry * 8)? as u64;
        for _ in 0..count.min(samples - starts.len()) {
            starts.push(time);
            time += delta;
        }
    }
    if starts.len() < samples {
        return Err(Mp4Error::Malformed(format!("stts covers only {} of {samples} samples", starts.len())));
    }
    Ok(starts)
}

fn chunk_offsets(data: &[u8], wide: bool) -> Result<Vec<u64>> {
    let r = Reader::new(data, if wide { "co64" } else { "stco" });
    let size = if wide { 8 } else { 4 };
    let count = entry_count(&r, 8, size, if wide { "co64" } else { "stco" })?;
    (0..count).map(|i| if wide { r.u64(8 + i * 8) } else { r.u32(8 + i * 4).map(u64::from) }).collect()
}

fn samples_per_chunk(stsc: &[u8], chunks: usize, samples: usize) -> Result<Vec<usize>> {
    let r = Reader::new(stsc, "stsc");
    let entries = entry_count(&r, 8, 12, "stsc")?;
    let mut per_chunk = vec![0usize; chunks];
    let mut assigned = 0usize;
    for entry in 0..entries {
        if assigned >= samples {
            break;
        }
        let first = r.u32(8 + entry * 12)? as usize;
        let per_this = r.u32(12 + entry * 12)? as usize;
        let next = if entry + 1 < entries { r.u32(8 + (entry + 1) * 12)? as usize } else { chunks + 1 };
        if first < 1 || first > chunks || next <= first {
            return Err(Mp4Error::Malformed(format!("stsc: entry {entry} with first_chunk {first} (next {next}, chunks {chunks})")));
        }
        let mut chunk = first;
        while chunk < next.min(chunks + 1) && assigned < samples {
            let take = per_this.min(samples - assigned);
            per_chunk[chunk - 1] = take;
            assigned += take;
            chunk += 1;
        }
    }
    if assigned < samples {
        return Err(Mp4Error::Malformed(format!("stsc assigns only {assigned} of {samples} samples to a chunk")));
    }
    Ok(per_chunk)
}

/// UTF-8 without failing: invalid or cut sequences become U+FFFD.
pub fn decode_utf8_lenient(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// UTF-16 (little or big endian); a single trailing byte is dropped, lone surrogates become U+FFFD.
pub fn decode_utf16(bytes: &[u8], little_endian: bool) -> String {
    let units = bytes.chunks_exact(2).map(|p| if little_endian { u16::from_le_bytes([p[0], p[1]]) } else { u16::from_be_bytes([p[0], p[1]]) });
    char::decode_utf16(units).map(|r| r.unwrap_or('\u{fffd}')).collect()
}

/// Text with a byte order mark: FE FF → UTF-16 BE, FF FE → UTF-16 LE, EF BB BF → UTF-8, else UTF-8.
pub fn decode_text_with_bom(bytes: &[u8]) -> String {
    match bytes {
        [0xfe, 0xff, rest @ ..] => decode_utf16(rest, false),
        [0xff, 0xfe, rest @ ..] => decode_utf16(rest, true),
        [0xef, 0xbb, 0xbf, rest @ ..] => decode_utf8_lenient(rest),
        _ => decode_utf8_lenient(bytes),
    }
}

/// Title of a chapter sample: 16-bit length, then the text.
fn sample_title(sample: &[u8], sample_size: u64, at: u64) -> Result<String> {
    if sample.is_empty() {
        return Ok(String::new());
    }
    let r = Reader::new(sample, "chapter sample");
    let length = r.u16(0)? as u64;
    if 2 + length > sample_size {
        return Err(Mp4Error::Malformed(format!("chapter sample at {at}: text length {length} > sample {sample_size}")));
    }
    let available = length.min(sample.len() as u64 - 2) as usize;
    let text = decode_text_with_bom(&sample[2..2 + available]);
    Ok(if (available as u64) < length { text.trim_end_matches('\u{fffd}').to_string() } else { text })
}

fn read_track_chapters(source: &mut dyn ByteSource, track: &Track) -> Result<Vec<RawChapter>> {
    let Some(stbl) = track.stbl else {
        return Err(Mp4Error::Malformed(format!("chapter track {} without stbl", track.id)));
    };
    if track.timescale == 0 {
        return Err(Mp4Error::Malformed(format!("chapter track {} with time scale 0", track.id)));
    }
    let tables = read_children(source, &stbl, 0)?;
    let co64 = find(&tables, b"co64").copied();
    let (Some(stsz), Some(stts), Some(stsc), Some(stco)) = (find(&tables, b"stsz").copied(), find(&tables, b"stts").copied(), find(&tables, b"stsc").copied(), co64.or_else(|| find(&tables, b"stco").copied())) else {
        return Err(Mp4Error::Malformed(format!("chapter track {}: stsz, stts, stsc or stco/co64 missing", track.id)));
    };
    let sizes = sample_sizes(&table(source, &stsz)?)?;
    if sizes.is_empty() {
        return Ok(Vec::new());
    }
    let starts = sample_starts(&table(source, &stts)?, sizes.len())?;
    let offsets = chunk_offsets(&table(source, &stco)?, co64.is_some())?;
    let per_chunk = samples_per_chunk(&table(source, &stsc)?, offsets.len(), sizes.len())?;
    let mut chapters = Vec::with_capacity(sizes.len());
    let mut sample = 0usize;
    for (chunk, &chunk_start) in offsets.iter().enumerate() {
        if sample >= sizes.len() {
            break;
        }
        let count = per_chunk[chunk];
        if count == 0 {
            continue;
        }
        let chunk_sizes = &sizes[sample..sample + count];
        let chunk_bytes: u64 = chunk_sizes.iter().sum();
        if chunk_start.checked_add(chunk_bytes).is_none_or(|end| end > source.size()) {
            return Err(Mp4Error::Truncated(format!("chapter chunk at {chunk_start} ({chunk_bytes} bytes) reaches past the end of the file")));
        }
        let whole = if chunk_bytes <= CHUNK_READ_BYTES && chunk_sizes.iter().all(|&s| s <= MAX_SAMPLE_READ_BYTES) { Some(read_exact(source, chunk_start, chunk_bytes)?) } else { None };
        let mut at = 0u64;
        for &size in chunk_sizes {
            let take = size.min(MAX_SAMPLE_READ_BYTES);
            let bytes = match &whole {
                Some(w) => w[at as usize..(at + take) as usize].to_vec(),
                None => read_exact(source, chunk_start + at, take)?,
            };
            chapters.push(RawChapter { start_ms: starts[sample] as f64 * 1000.0 / track.timescale as f64, title: sample_title(&bytes, size, chunk_start + at)? });
            at += size;
            sample += 1;
        }
    }
    Ok(chapters)
}

fn read_chpl_chapters(source: &mut dyn ByteSource, chpl: &BoxHeader) -> Result<Vec<RawChapter>> {
    let payload = read_payload(source, chpl, MAX_CHPL_BYTES, None)?;
    let r = Reader::new(&payload, "chpl");
    let mut at = if r.u8(0)? == 0 { 4 } else { 8 };
    let count = r.u8(at)?;
    at += 1;
    let mut chapters = Vec::with_capacity(count as usize);
    for _ in 0..count {
        let start = r.u64(at)?;
        let length = r.u8(at + 8)? as usize;
        let title = decode_utf8_lenient(r.slice(at + 9, length)?);
        chapters.push(RawChapter { start_ms: start as f64 / 10_000.0, title });
        at += 9 + length;
    }
    Ok(chapters)
}

/// Sorts (stably by start), drops chapters at or after the end, sets the ends (next start, the last
/// to the duration) and cleans the titles. Without chapters: one over the whole file. Times in whole
/// milliseconds (rounded half up, as JavaScript's `Math.round`).
pub fn normalize_chapters(raw: &[RawChapter], duration_ms: u64) -> std::result::Result<Vec<Chapter>, Mp4Error> {
    if raw.len() > limits::CHAPTERS {
        return Err(too_many_chapters(raw.len() as u64));
    }
    let mut sorted: Vec<(u64, usize, &str)> = raw
        .iter()
        .enumerate()
        .map(|(order, c)| (js_round(c.start_ms.max(0.0)), order, c.title.as_str()))
        .filter(|&(start, _, _)| start < duration_ms || (duration_ms == 0 && start == 0))
        .collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    if sorted.is_empty() {
        return Ok(vec![Chapter { start_ms: 0, end_ms: duration_ms, title: String::new() }]);
    }
    Ok(sorted
        .iter()
        .enumerate()
        .map(|(i, &(start, _, title))| Chapter { start_ms: start, end_ms: sorted.get(i + 1).map_or(duration_ms, |n| n.0), title: clean_text(title, limits::TITLE_CHARS) })
        .collect())
}

/// `Math.round` for non-negative values: half rounds up.
pub fn js_round(x: f64) -> u64 {
    if !x.is_finite() || x <= 0.0 {
        0
    } else {
        (x + 0.5).floor() as u64
    }
}

// -------------------------------------------------------------------------------------------- tags

/// Where the cover lies in the file; the bytes are read on demand ([`read_cover`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CoverRange {
    pub offset: u64,
    pub length: u64,
    pub png: bool,
}

const JPEG_MAGIC: [u8; 3] = [0xff, 0xd8, 0xff];
const PNG_MAGIC: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/// Children of `meta`: ISO form with version/flags (4 bytes) or QuickTime form without.
fn read_meta_children(source: &mut dyn ByteSource, meta: &BoxHeader) -> Result<Vec<BoxHeader>> {
    if meta.payload_size() >= 12 {
        let probe = read_exact(source, meta.payload_offset(), 12)?;
        let r = Reader::new(&probe, "meta");
        if &r.fourcc(4)? == b"hdlr" && r.u32(0)? >= 8 {
            return read_children(source, meta, 0);
        }
    }
    read_children(source, meta, 4)
}

/// `data` children of an `ilst` item: header and data type.
fn data_boxes(source: &mut dyn ByteSource, item: &BoxHeader) -> Result<Vec<(BoxHeader, u32)>> {
    let mut out = Vec::new();
    for child in read_children(source, item, 0)? {
        if !child.is(b"data") {
            continue;
        }
        if child.payload_size() < 8 {
            return Err(Mp4Error::Malformed(format!("data in {} at {}: too short", fourcc_text(&item.kind), child.offset)));
        }
        let head = read_exact(source, child.payload_offset(), 4)?;
        out.push((child, Reader::new(&head, "data").u32(0)? & 0x00ff_ffff));
    }
    Ok(out)
}

fn read_text_item(source: &mut dyn ByteSource, item: &BoxHeader) -> Result<Option<String>> {
    for (data, data_type) in data_boxes(source, item)? {
        if !matches!(data_type, 0..=2) {
            continue;
        }
        let value_length = data.size - DATA_HEADER_BYTES;
        let wanted = value_length.min(limits::text_bytes(limits::METADATA_CHARS) as u64);
        let bytes = read_exact(source, data.offset + DATA_HEADER_BYTES, wanted)?;
        let raw = if data_type == 2 { decode_utf16(&bytes, false) } else { decode_utf8_lenient(&bytes) };
        let raw = if wanted < value_length { raw.trim_end_matches('\u{fffd}').to_string() } else { raw };
        let text = clean_text(&raw, limits::METADATA_CHARS);
        return Ok((!text.is_empty()).then_some(text));
    }
    Ok(None)
}

/// `trkn`/`disk`: 2 free bytes, number (16 bit), total (16 bit); number 0 → none.
fn read_numbering_item(source: &mut dyn ByteSource, item: &BoxHeader) -> Result<Option<Numbering>> {
    for (data, _) in data_boxes(source, item)? {
        let value_length = data.size - DATA_HEADER_BYTES;
        if value_length < 4 {
            continue;
        }
        let bytes = read_exact(source, data.offset + DATA_HEADER_BYTES, value_length.min(8))?;
        let r = Reader::new(&bytes, "trkn/disk");
        let number = r.u16(2)? as u32;
        let of = if r.len() >= 6 { r.u16(4)? as u32 } else { 0 };
        return Ok((number != 0).then_some(Numbering { number, of: (of != 0).then_some(of) }));
    }
    Ok(None)
}

fn read_cover_item(source: &mut dyn ByteSource, item: &BoxHeader) -> Result<Option<CoverRange>> {
    for (data, data_type) in data_boxes(source, item)? {
        let offset = data.offset + DATA_HEADER_BYTES;
        let length = data.size - DATA_HEADER_BYTES;
        if length == 0 || length > limits::COVER_BYTES {
            continue;
        }
        let png = match data_type {
            13 => Some(false),
            14 => Some(true),
            0 => {
                let head = read_exact(source, offset, length.min(PNG_MAGIC.len() as u64))?;
                if head.starts_with(&JPEG_MAGIC) {
                    Some(false)
                } else if head.starts_with(&PNG_MAGIC) {
                    Some(true)
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(png) = png {
            return Ok(Some(CoverRange { offset, length, png }));
        }
    }
    Ok(None)
}

fn read_ilst(source: &mut dyn ByteSource, ilst: &BoxHeader) -> Result<(Tags, Option<CoverRange>)> {
    let mut tags = Tags::default();
    let mut cover = None;
    for item in read_children(source, ilst, 0)? {
        let field = match &item.kind {
            b"\xa9nam" => Some(&mut tags.title),
            b"\xa9alb" => Some(&mut tags.album),
            b"\xa9ART" => Some(&mut tags.artist),
            b"aART" => Some(&mut tags.album_artist),
            b"\xa9wrt" => Some(&mut tags.composer),
            b"\xa9day" => Some(&mut tags.date),
            b"\xa9gen" => Some(&mut tags.genre),
            b"\xa9cmt" => Some(&mut tags.comment),
            _ => None,
        };
        if let Some(field) = field {
            if field.is_none() {
                *field = read_text_item(source, &item)?;
            }
        } else if item.is(b"trkn") || item.is(b"disk") {
            let slot = if item.is(b"trkn") { &mut tags.track } else { &mut tags.disc };
            if slot.is_none() {
                *slot = read_numbering_item(source, &item)?;
            }
        } else if item.is(b"covr") && cover.is_none() {
            cover = read_cover_item(source, &item)?;
        }
    }
    Ok((tags, cover))
}

/// The cover bytes, checked against the limit and the format's first bytes.
pub fn read_cover(source: &mut dyn ByteSource, cover: &CoverRange) -> Result<Vec<u8>> {
    if cover.length > limits::COVER_BYTES {
        return Err(Mp4Error::Limit(Limit::FileBytes, format!("cover {} bytes", cover.length)));
    }
    let bytes = read_exact(source, cover.offset, cover.length)?;
    let ok = if cover.png { bytes.starts_with(&PNG_MAGIC) } else { bytes.starts_with(&JPEG_MAGIC) };
    if !ok {
        return Err(Mp4Error::Malformed(format!("cover at {} is not the declared image type", cover.offset)));
    }
    Ok(bytes)
}

// ------------------------------------------------------------------------------------------- parse

/// What the reader found in an MP4 file.
#[derive(Debug, Clone, PartialEq)]
pub struct Mp4Info {
    pub file_bytes: u64,
    /// `moov` after `mdat` (not "fast start").
    pub moov_at_end: bool,
    pub duration_ms: u64,
    pub audio: AudioEntry,
    pub chapters: Vec<Chapter>,
    pub chapter_source: ChapterSource,
    pub tags: Tags,
    pub cover: Option<CoverRange>,
}

/// Whether the file starts like an MP4 file (`ftyp` box first).
pub fn sniff(head: &[u8]) -> bool {
    head.len() >= 8 && &head[4..8] == b"ftyp"
}

/// Reads duration, codec, chapters, tags and cover range of an MP4/M4B/M4A file.
pub fn parse(source: &mut dyn ByteSource) -> Result<Mp4Info> {
    let size = source.size();
    if size > limits::FILE_BYTES {
        return Err(Mp4Error::Limit(Limit::FileBytes, format!("file of {size} bytes")));
    }
    if size < 8 {
        return Err(Mp4Error::NotMp4(format!("file of {size} bytes")));
    }
    if !sniff(&read_exact(source, 0, 8)?) {
        return Err(Mp4Error::NotMp4("file does not start with ftyp".into()));
    }
    let top = read_top_level_boxes(source)?;
    let ftyp = top[0];
    let brands_payload = small(source, &ftyp)?;
    let r = Reader::new(&brands_payload, "ftyp");
    let mut brands = vec![r.fourcc(0)?];
    let mut at = 8;
    while at + 4 <= r.len() {
        brands.push(r.fourcc(at)?);
        at += 4;
    }
    if brands.iter().any(|b| AUDIBLE_BRANDS.contains(&b)) {
        return Err(Mp4Error::Drm(format!("Audible file ({})", fourcc_text(&brands[0]))));
    }
    if !brands.iter().any(|b| ACCEPTED_BRANDS.contains(&b)) {
        return Err(Mp4Error::NotMp4(format!("unknown brands {}", brands.iter().map(fourcc_text).collect::<Vec<_>>().join(", "))));
    }
    let Some(moov_index) = top.iter().position(|b| b.is(b"moov")) else {
        return Err(Mp4Error::NoMoov);
    };
    let moov = top[moov_index];
    if moov.size > limits::MOOV_BYTES {
        return Err(Mp4Error::Limit(Limit::MoovBytes, format!("moov of {} bytes", moov.size)));
    }
    let moov_at_end = top[..moov_index].iter().any(|b| b.is(b"mdat"));
    let moov_children = read_children(source, &moov, 0)?;
    let Some(mvhd) = find(&moov_children, b"mvhd").copied() else {
        return Err(Mp4Error::Malformed("moov without mvhd".into()));
    };
    let mvhd_payload = small(source, &mvhd)?;
    let short_movie = Reader::new(&mvhd_payload, "mvhd").u8(0)? != 1;
    let (movie_scale, movie_duration) = timescale_and_duration(&mvhd_payload)?;
    let mut tracks = Vec::new();
    for trak in moov_children.iter().filter(|b| b.is(b"trak")) {
        tracks.push(read_track(source, trak)?);
    }
    let Some(audio_track) = tracks.iter().find(|t| &t.handler == b"soun") else {
        return Err(Mp4Error::NoAudio);
    };
    let audio = read_audio_entry(source, audio_track.stsd)?;
    // The movie lasts as long as its longest track: a chapter track running past the audio would
    // lengthen the file, so the audio track's own duration caps it.
    let audio_units = audio_duration(source, audio_track);
    // A 32-bit movie duration too small for the audio's length has wrapped: it says nothing.
    let movie_wrapped = short_movie && audio_track.timescale > 0 && u128::from(audio_units) * u128::from(movie_scale) > u128::from(u32::MAX) * u128::from(audio_track.timescale);
    let movie_ms = (movie_scale > 0 && movie_duration > 0 && !movie_wrapped).then(|| js_round(movie_duration as f64 * 1000.0 / movie_scale as f64));
    let audio_ms = (audio_track.timescale > 0 && audio_units > 0).then(|| js_round(audio_units as f64 * 1000.0 / audio_track.timescale as f64));
    let duration_ms = match (movie_ms, audio_ms) {
        (Some(movie), Some(audio)) => movie.min(audio),
        (movie, audio) => movie.or(audio).unwrap_or(0),
    };
    if duration_ms == 0 {
        return Err(Mp4Error::Malformed("no duration (mvhd and mdhd without one)".into()));
    }
    if duration_ms > limits::DURATION_MS {
        return Err(Mp4Error::Limit(Limit::Duration, format!("duration {duration_ms} ms")));
    }

    let mut raw = Vec::new();
    let mut chapter_source = ChapterSource::None;
    // `tref/chap` may also name a track of chapter images (`vide`, JPEG samples): only text counts.
    let chapter_track = audio_track.chapter_refs.iter().filter(|&&id| id != audio_track.id).find_map(|&id| tracks.iter().find(|t| t.id == id && matches!(&t.handler, b"text" | b"sbtl")));
    if let Some(track) = chapter_track {
        raw = read_track_chapters(source, track)?;
        if !raw.is_empty() {
            chapter_source = ChapterSource::Track;
        }
    }
    let udta = find(&moov_children, b"udta").copied();
    let udta_children = match udta {
        Some(u) => read_children(source, &u, 0)?,
        None => Vec::new(),
    };
    if raw.is_empty() {
        if let Some(chpl) = find(&udta_children, b"chpl").copied() {
            raw = read_chpl_chapters(source, &chpl)?;
            if !raw.is_empty() {
                chapter_source = ChapterSource::Chpl;
            }
        }
    }
    let chapters = normalize_chapters(&raw, duration_ms)?;

    let mut tags = Tags::default();
    let mut cover = None;
    if let Some(meta) = find(&udta_children, b"meta").or_else(|| find(&moov_children, b"meta")).copied() {
        if let Some(ilst) = find(&read_meta_children(source, &meta)?, b"ilst").copied() {
            (tags, cover) = read_ilst(source, &ilst)?;
        }
    }
    Ok(Mp4Info { file_bytes: size, moov_at_end, duration_ms, audio, chapters, chapter_source, tags, cover })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A box with type and payload.
    pub(crate) fn bx(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = ((payload.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    fn full(version: u8, rest: &[u8]) -> Vec<u8> {
        let mut out = vec![version, 0, 0, 0];
        out.extend_from_slice(rest);
        out
    }

    fn mvhd(scale: u32, duration: u32) -> Vec<u8> {
        let mut p = vec![0u8; 8];
        p.extend_from_slice(&scale.to_be_bytes());
        p.extend_from_slice(&duration.to_be_bytes());
        p.extend_from_slice(&[0u8; 80]);
        bx(b"mvhd", &full(0, &p))
    }

    fn tkhd(id: u32) -> Vec<u8> {
        let mut p = vec![0u8; 8];
        p.extend_from_slice(&id.to_be_bytes());
        p.extend_from_slice(&[0u8; 68]);
        bx(b"tkhd", &full(0, &p))
    }

    fn mdhd(scale: u32, duration: u32) -> Vec<u8> {
        let mut p = vec![0u8; 8];
        p.extend_from_slice(&scale.to_be_bytes());
        p.extend_from_slice(&duration.to_be_bytes());
        p.extend_from_slice(&[0u8; 4]);
        bx(b"mdhd", &full(0, &p))
    }

    fn hdlr(handler: &[u8; 4]) -> Vec<u8> {
        let mut p = vec![0u8; 4];
        p.extend_from_slice(handler);
        p.extend_from_slice(&[0u8; 13]);
        bx(b"hdlr", &full(0, &p))
    }

    /// An audio sample entry of `kind` with `children` after the fixed fields.
    fn audio_entry(kind: &[u8; 4], rate: u32, children: &[u8]) -> Vec<u8> {
        let mut p = vec![0u8; 6];
        p.extend_from_slice(&1u16.to_be_bytes()); // data reference index
        p.extend_from_slice(&[0u8; 8]); // version, revision, vendor
        p.extend_from_slice(&2u16.to_be_bytes()); // channels
        p.extend_from_slice(&16u16.to_be_bytes()); // sample size
        p.extend_from_slice(&[0u8; 4]); // compression id, packet size
        p.extend_from_slice(&(rate << 16).to_be_bytes());
        p.extend_from_slice(children);
        bx(kind, &p)
    }

    fn stsd(entry: &[u8]) -> Vec<u8> {
        let mut p = full(0, &1u32.to_be_bytes());
        p.extend_from_slice(entry);
        bx(b"stsd", &p)
    }

    fn esds(asc: &[u8]) -> Vec<u8> {
        let mut dsi = vec![0x05, asc.len() as u8];
        dsi.extend_from_slice(asc);
        let mut dcd = vec![0x04, (13 + dsi.len()) as u8, 0x40, 0x15];
        dcd.extend_from_slice(&[0u8; 11]);
        dcd.extend_from_slice(&dsi);
        let mut es = vec![0x03, (3 + dcd.len()) as u8, 0, 1, 0];
        es.extend_from_slice(&dcd);
        bx(b"esds", &full(0, &es))
    }

    fn trak(id: u32, handler: &[u8; 4], scale: u32, duration: u32, stbl_children: &[u8], tref: Option<&[u32]>) -> Vec<u8> {
        let mut minf = Vec::new();
        minf.extend_from_slice(&bx(b"stbl", stbl_children));
        let mut mdia = mdhd(scale, duration);
        mdia.extend_from_slice(&hdlr(handler));
        mdia.extend_from_slice(&bx(b"minf", &minf));
        let mut t = tkhd(id);
        if let Some(refs) = tref {
            let ids: Vec<u8> = refs.iter().flat_map(|r| r.to_be_bytes()).collect();
            t.extend_from_slice(&bx(b"tref", &bx(b"chap", &ids)));
        }
        t.extend_from_slice(&bx(b"mdia", &mdia));
        bx(b"trak", &t)
    }

    fn ftyp(major: &[u8; 4]) -> Vec<u8> {
        let mut p = major.to_vec();
        p.extend_from_slice(&[0, 0, 2, 0]);
        p.extend_from_slice(b"isomM4A mp42");
        bx(b"ftyp", &p)
    }

    fn file(major: &[u8; 4], entry: &[u8], extra_moov: &[u8]) -> Vec<u8> {
        let mut moov = mvhd(1000, 90_000);
        moov.extend_from_slice(&trak(1, b"soun", 44100, 90 * 44100, &stsd(entry), None));
        moov.extend_from_slice(extra_moov);
        let mut out = ftyp(major);
        out.extend_from_slice(&bx(b"moov", &moov));
        out.extend_from_slice(&bx(b"mdat", &[0u8; 16]));
        out
    }

    fn parse_bytes(bytes: Vec<u8>) -> Result<Mp4Info> {
        parse(&mut MemSource(bytes))
    }

    const LC_44100_STEREO: [u8; 2] = [0x12, 0x10];

    #[test]
    fn reads_duration_codec_and_one_chapter_without_marks() {
        let info = parse_bytes(file(b"M4A ", &audio_entry(b"mp4a", 44100, &esds(&LC_44100_STEREO)), &[])).unwrap();
        assert_eq!(info.duration_ms, 90_000);
        assert_eq!(info.audio, AudioEntry { codec: Codec::Aac, channels: 2, sample_rate: 44100 });
        assert_eq!(info.chapter_source, ChapterSource::None);
        assert_eq!(info.chapters, vec![Chapter { start_ms: 0, end_ms: 90_000, title: String::new() }]);
        assert!(!info.moov_at_end);
    }

    #[test]
    fn refuses_drm_entries_sinf_and_audible_brands() {
        for kind in [b"drms", b"enca", b"aavd"] {
            let e = parse_bytes(file(b"M4B ", &audio_entry(kind, 44100, &[]), &[])).unwrap_err();
            assert_eq!(e.reject(), Reject::Drm, "{kind:?}");
        }
        let sinf = bx(b"sinf", &bx(b"frma", b"mp4a"));
        let e = parse_bytes(file(b"M4B ", &audio_entry(b"mp4a", 44100, &sinf), &[])).unwrap_err();
        assert_eq!(e.reject(), Reject::Drm);
        let e = parse_bytes(file(b"aax ", &audio_entry(b"mp4a", 44100, &[]), &[])).unwrap_err();
        assert_eq!(e.reject(), Reject::Drm);
    }

    #[test]
    fn accepts_alac_and_refuses_other_codecs() {
        let info = parse_bytes(file(b"M4A ", &audio_entry(b"alac", 44100, &[]), &[])).unwrap();
        assert_eq!(info.audio.codec, Codec::Alac);
        let e = parse_bytes(file(b"M4A ", &audio_entry(b"ac-3", 48000, &[]), &[])).unwrap_err();
        assert_eq!(e.reject(), Reject::Unsupported);
        // xHE-AAC (USAC, object type 42) is not decoded.
        let usac = [0xf9, 0x40];
        let e = parse_bytes(file(b"M4A ", &audio_entry(b"mp4a", 44100, &esds(&usac)), &[])).unwrap_err();
        assert_eq!(e.reject(), Reject::Unsupported);
    }

    #[test]
    fn detects_he_aac_explicit_backward_compatible_and_implicit() {
        // The real sample of the AB0 spike: AOT 2 at 22,050 Hz, then sync 0x2B7, AOT 5, SBR present.
        assert!(is_he_aac(&[0x13, 0x88, 0x56, 0xe5, 0xa0], 44100));
        // Explicit hierarchical signalling: AOT 5 first.
        assert!(is_he_aac(&[0x2b, 0x92, 0x08, 0x00], 44100));
        // Implicit: LC at 22,050 Hz in an entry of 44,100 Hz.
        assert!(is_he_aac(&[0x13, 0x88], 44100));
        assert!(!is_he_aac(&LC_44100_STEREO, 44100));
        assert!(!is_he_aac(&[0x13, 0x88], 22050));
        let info = parse_bytes(file(b"M4A ", &audio_entry(b"mp4a", 44100, &esds(&[0x13, 0x88, 0x56, 0xe5, 0xa0])), &[])).unwrap();
        assert_eq!(info.audio.codec, Codec::HeAac);
    }

    #[test]
    fn refuses_files_that_are_not_mp4_or_end_early() {
        assert_eq!(parse_bytes(b"ID3\x04\0\0\0\0\0\0".to_vec()).unwrap_err().reject(), Reject::NotAudio);
        let mut cut = file(b"M4B ", &audio_entry(b"mp4a", 44100, &[]), &[]);
        let mdat_header = cut.len() - 24;
        cut[mdat_header..mdat_header + 4].copy_from_slice(&4096u32.to_be_bytes());
        assert_eq!(parse_bytes(cut).unwrap_err().reject(), Reject::Truncated);
        // A QuickTime movie without any MP4 brand is no audiobook file.
        let mut bad = bx(b"ftyp", b"qt  \0\0\0\0qt  ");
        bad.extend_from_slice(&bx(b"moov", &[]));
        assert!(matches!(parse_bytes(bad), Err(Mp4Error::NotMp4(_))));
    }

    #[test]
    fn reads_chpl_and_ilst() {
        // chpl version 1 with two chapters (100 ns units), one of them past the end.
        let mut chpl = vec![1, 0, 0, 0, 0, 0, 0, 0, 3];
        for (start, title) in [(0u64, "Eins"), (300_000_000u64, "Zwei\u{200b}"), (950_000_000u64, "Zu spät")] {
            chpl.extend_from_slice(&start.to_be_bytes());
            chpl.push(title.len() as u8);
            chpl.extend_from_slice(title.as_bytes());
        }
        let text = |kind: &[u8; 4], value: &str| {
            let mut d = 1u32.to_be_bytes().to_vec();
            d.extend_from_slice(&[0u8; 4]);
            d.extend_from_slice(value.as_bytes());
            bx(kind, &bx(b"data", &d))
        };
        let mut items = text(b"\xa9nam", "Ein Titel");
        items.extend_from_slice(&text(b"\xa9alb", "Ein Album"));
        items.extend_from_slice(&text(b"\xa9ART", "Ein Autor"));
        let mut trkn = 0u32.to_be_bytes().to_vec();
        trkn.extend_from_slice(&[0u8; 4]);
        trkn.extend_from_slice(&[0, 0, 0, 2, 0, 5, 0, 0]);
        items.extend_from_slice(&bx(b"trkn", &bx(b"data", &trkn)));
        let mut covr = 13u32.to_be_bytes().to_vec();
        covr.extend_from_slice(&[0u8; 4]);
        covr.extend_from_slice(&[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
        items.extend_from_slice(&bx(b"covr", &bx(b"data", &covr)));
        let mut meta = full(0, &hdlr(b"mdir"));
        meta.extend_from_slice(&bx(b"ilst", &items));
        let mut udta = bx(b"chpl", &chpl);
        udta.extend_from_slice(&bx(b"meta", &meta));
        let bytes = file(b"M4B ", &audio_entry(b"mp4a", 44100, &[]), &bx(b"udta", &udta));
        let info = parse_bytes(bytes.clone()).unwrap();
        assert_eq!(info.chapter_source, ChapterSource::Chpl);
        assert_eq!(info.chapters, vec![Chapter { start_ms: 0, end_ms: 30_000, title: "Eins".into() }, Chapter { start_ms: 30_000, end_ms: 90_000, title: "Zwei".into() }]);
        assert_eq!(info.tags.title.as_deref(), Some("Ein Titel"));
        assert_eq!(info.tags.album.as_deref(), Some("Ein Album"));
        assert_eq!(info.tags.artist.as_deref(), Some("Ein Autor"));
        assert_eq!(info.tags.track, Some(Numbering { number: 2, of: Some(5) }));
        let cover = info.cover.unwrap();
        assert!(!cover.png);
        assert_eq!(read_cover(&mut MemSource(bytes), &cover).unwrap(), vec![0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    }

    /// Sample tables of a track whose samples (`sizes`) lie in one chunk at `offset`: an empty
    /// `stsd`, `stts` from (count, delta) pairs, `stsc`, `stsz`, `stco`.
    fn sample_table(sizes: &[u32], deltas: &[(u32, u32)], offset: u32) -> Vec<u8> {
        let mut stts = full(0, &(deltas.len() as u32).to_be_bytes());
        for (count, delta) in deltas {
            stts.extend_from_slice(&count.to_be_bytes());
            stts.extend_from_slice(&delta.to_be_bytes());
        }
        let mut stsc = full(0, &1u32.to_be_bytes());
        for v in [1, sizes.len() as u32, 1] {
            stsc.extend_from_slice(&v.to_be_bytes());
        }
        let mut stsz = full(0, &0u32.to_be_bytes());
        stsz.extend_from_slice(&(sizes.len() as u32).to_be_bytes());
        stsz.extend(sizes.iter().flat_map(|s| s.to_be_bytes()));
        let mut stco = full(0, &1u32.to_be_bytes());
        stco.extend_from_slice(&offset.to_be_bytes());
        let mut stbl = bx(b"stsd", &full(0, &0u32.to_be_bytes()));
        for (kind, payload) in [(b"stts", stts), (b"stsc", stsc), (b"stsz", stsz), (b"stco", stco)] {
            stbl.extend_from_slice(&bx(kind, &payload));
        }
        stbl
    }

    /// An M4B whose 90 s audio track names `refs` in `tref/chap`: text track 2 with the chapters
    /// "Anfang" (0 s), "Mitte" (10 s) and "Ende" (30 s), lasting `text_ms`; video track 3 with one
    /// JPEG chapter image. The movie lasts as long as the longest track.
    fn chapter_file(refs: &[u32], text_ms: u32) -> Vec<u8> {
        let titles: Vec<Vec<u8>> = ["Anfang", "Mitte", "\u{feff}Ende"]
            .iter()
            .map(|t| {
                let mut s = (t.len() as u16).to_be_bytes().to_vec();
                s.extend_from_slice(t.as_bytes());
                s
            })
            .collect();
        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 16, b'J', b'F'];
        let sizes: Vec<u32> = titles.iter().map(|s| s.len() as u32).collect();
        let text_bytes: u32 = sizes.iter().sum();
        // The chunk offsets are patched after the layout is known.
        let build = |mdat_at: u32| {
            let mut moov = mvhd(1000, text_ms.max(90_000));
            moov.extend_from_slice(&trak(1, b"soun", 44100, 90 * 44100, &stsd(&audio_entry(b"mp4a", 44100, &[])), Some(refs)));
            moov.extend_from_slice(&trak(2, b"text", 1000, text_ms, &sample_table(&sizes, &[(1, 10_000), (2, (text_ms - 10_000) / 2)], mdat_at), None));
            moov.extend_from_slice(&trak(3, b"vide", 1000, text_ms, &sample_table(&[jpeg.len() as u32], &[(1, text_ms)], mdat_at + text_bytes), None));
            let mut out = ftyp(b"M4B ");
            out.extend_from_slice(&bx(b"moov", &moov));
            let at = out.len() as u32 + 8;
            let mut mdat = titles.concat();
            mdat.extend_from_slice(&jpeg);
            out.extend_from_slice(&bx(b"mdat", &mdat));
            (out, at)
        };
        let (_, at) = build(0);
        build(at).0
    }

    fn chapter_starts(info: &Mp4Info) -> Vec<(u64, &str)> {
        info.chapters.iter().map(|c| (c.start_ms, c.title.as_str())).collect()
    }

    #[test]
    fn reads_the_chapter_track_before_chpl() {
        // Chapter samples of 10 s, 20 s and 20 s.
        let info = parse_bytes(chapter_file(&[2], 50_000)).unwrap();
        assert_eq!(info.chapter_source, ChapterSource::Track);
        assert_eq!(chapter_starts(&info), vec![(0, "Anfang"), (10_000, "Mitte"), (30_000, "Ende")]);
        assert_eq!(info.chapters[2].end_ms, 90_000);
    }

    #[test]
    fn a_chapter_image_track_named_first_is_not_read_as_titles() {
        // Its JPEG sample read as a title (length 0xffd8) would refuse the file as damaged.
        let info = parse_bytes(chapter_file(&[3, 2], 50_000)).unwrap();
        assert_eq!(info.chapter_source, ChapterSource::Track);
        assert_eq!(chapter_starts(&info), vec![(0, "Anfang"), (10_000, "Mitte"), (30_000, "Ende")]);
        // Only an image track: no chapter track (and no chpl).
        assert_eq!(parse_bytes(chapter_file(&[3], 50_000)).unwrap().chapter_source, ChapterSource::None);
    }

    #[test]
    fn a_chapter_track_longer_than_the_audio_does_not_lengthen_the_file() {
        // The text track (and with it mvhd) runs to 120 s; the audio ends at 90 s.
        let info = parse_bytes(chapter_file(&[2], 120_000)).unwrap();
        assert_eq!(info.duration_ms, 90_000);
        assert_eq!(info.chapters.last().map(|c| c.end_ms), Some(90_000));
        // The movie header still decides when it is the shorter one (an edit list trims the audio).
        let mut moov = mvhd(1000, 89_950);
        moov.extend_from_slice(&trak(1, b"soun", 44100, 90 * 44100, &stsd(&audio_entry(b"mp4a", 44100, &[])), None));
        let mut bytes = ftyp(b"M4A ");
        bytes.extend_from_slice(&bx(b"moov", &moov));
        assert_eq!(parse_bytes(bytes).unwrap().duration_ms, 89_950);
    }

    /// QA2 #6: mp4v2 writes `mdhd` as version 0 unless the file was created with its 64-bit flag,
    /// whatever the duration (`MP4MdhdAtom::Generate`), so a book longer than 2³² samples
    /// (27 h at 44.1 kHz) gets its duration wrapped there, while `mvhd` (milliseconds) holds it.
    /// Audit C13: in the audio's time scale `mvhd` wraps too. The sample table (`stts`) tells the
    /// audio's real length.
    #[test]
    fn a_wrapped_32_bit_audio_duration_does_not_shorten_a_long_book() {
        let book_in = |audio_scale: u32, movie_scale: u32, movie_duration: u32, audio_samples: u64, chapter_ms: Option<u32>| {
            let mut moov = mvhd(movie_scale, movie_duration);
            // AAC frames of 1024 samples, the last one shorter.
            let (frames, rest) = ((audio_samples / 1024) as u32, (audio_samples % 1024) as u32);
            let mut times = full(0, &2u32.to_be_bytes());
            for (count, delta) in [(frames, 1024u32), (1, rest)] {
                times.extend_from_slice(&count.to_be_bytes());
                times.extend_from_slice(&delta.to_be_bytes());
            }
            let mut table = stsd(&audio_entry(b"mp4a", 44100, &esds(&LC_44100_STEREO)));
            table.extend_from_slice(&bx(b"stts", &times));
            moov.extend_from_slice(&trak(1, b"soun", audio_scale, audio_samples as u32, &table, None));
            if let Some(ms) = chapter_ms {
                moov.extend_from_slice(&trak(2, b"text", 1000, ms, &[], None));
            }
            let mut bytes = ftyp(b"M4B ");
            bytes.extend_from_slice(&bx(b"moov", &moov));
            parse_bytes(bytes).unwrap().duration_ms
        };
        let book = |movie_scale: u32, movie_duration: u32, audio_samples: u64, chapter_ms: Option<u32>| book_in(44100, movie_scale, movie_duration, audio_samples, chapter_ms);
        let long = |movie_ms: u32, audio_samples: u64, chapter_ms: Option<u32>| book(1000, movie_ms, audio_samples, chapter_ms);
        let hours = |h: u64| h * 3_600_000;
        // 30 h: 4,762,800,000 samples, wrapped to 467,832,704 (2 h 57 min).
        assert_eq!(long(hours(30) as u32, 30 * 3600 * 44100, None), hours(30));
        // An edit list trims the priming samples: the movie is a little shorter than the audio.
        assert_eq!(long(hours(30) as u32 - 46, 30 * 3600 * 44100, None), hours(30) - 46);
        // A chapter track a little longer than the audio lengthens the movie, not the book.
        assert_eq!(long(hours(30) as u32 + 5_000, 30 * 3600 * 44100, Some(hours(30) as u32 + 5_000)), hours(30));
        // 60 h wrap twice.
        assert_eq!(long(hours(60) as u32, 60 * 3600 * 44100, None), hours(60));
        // A short audio track in a long movie that fits 32 bits stays as it is.
        assert_eq!(long(hours(30) as u32, 2 * 3600 * 44100, Some(hours(30) as u32)), hours(2));
        // The movie header in the audio's time scale wraps with it, once or twice, also when an
        // edit list trims the priming samples.
        for h in [30, 60] {
            let samples = h * 3600 * 44100;
            assert_eq!(book(44100, samples as u32, samples, None), hours(h));
            assert_eq!(book(44100, (samples - 2112) as u32, samples, None), hours(h));
        }
        // Below the wrap it still trims the audio.
        assert_eq!(book(44100, 2 * 3600 * 44100 - 44100, 2 * 3600 * 44100, None), hours(2) - 1000);
        // An audio track without a time scale says nothing about the length: the movie's counts.
        assert_eq!(book_in(0, 1000, hours(2) as u32, 2 * 3600 * 44100, None), hours(2));
    }

    #[test]
    fn normalize_chapters_sorts_drops_and_rounds() {
        let raw = vec![
            RawChapter { start_ms: 2000.5, title: "b".into() },
            RawChapter { start_ms: 0.4, title: "a".into() },
            RawChapter { start_ms: 2000.5, title: "c".into() },
            RawChapter { start_ms: 9000.0, title: "late".into() },
        ];
        let out = normalize_chapters(&raw, 9000).unwrap();
        assert_eq!(out.iter().map(|c| (c.start_ms, c.end_ms, c.title.as_str())).collect::<Vec<_>>(), vec![(0, 2001, "a"), (2001, 2001, "b"), (2001, 9000, "c")]);
        assert!(normalize_chapters(&vec![RawChapter { start_ms: 0.0, title: String::new() }; limits::CHAPTERS + 1], 1000).is_err());
    }

    #[test]
    fn box_rules_hold() {
        // Size 0 inside moov is malformed; a 64-bit size below 16 too; depth beyond the limit.
        let mut bad = ftyp(b"M4A ");
        bad.extend_from_slice(&bx(b"moov", &[0, 0, 0, 0, b'm', b'v', b'h', b'd']));
        assert!(matches!(parse_bytes(bad), Err(Mp4Error::Malformed(_))));
        let mut nested = bx(b"free", &[]);
        for _ in 0..10 {
            nested = bx(b"udta", &nested);
        }
        let mut deep = mvhd(1000, 1000);
        deep.extend_from_slice(&nested);
        let mut bytes = ftyp(b"M4A ");
        bytes.extend_from_slice(&bx(b"moov", &deep));
        // The audio track is missing, but the reader stops at the nesting only if it walks it: udta is
        // read for chapters after the track check, so this file fails as "no audio".
        assert!(matches!(parse_bytes(bytes), Err(Mp4Error::NoAudio)));
        // Walking such a nesting stops at the depth limit.
        let mut source = MemSource(nested);
        let mut level = read_top_level_boxes(&mut source).unwrap().remove(0);
        let mut failed = None;
        for _ in 0..12 {
            match read_children(&mut source, &level, 0) {
                Ok(children) if !children.is_empty() => level = children[0],
                Ok(_) => break,
                Err(e) => {
                    failed = Some(e);
                    break;
                }
            }
        }
        assert!(matches!(failed, Some(Mp4Error::TooDeep(_))), "{failed:?}");
    }
}
