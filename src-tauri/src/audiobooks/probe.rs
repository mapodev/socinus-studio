//! Probing one audio file: container by content (never by name), codec, exact duration, chapters,
//! tags, cover, the app's file fingerprint, and two checks before anything is imported: the start
//! decodes, and the last seconds are there (an incomplete download is refused as truncated).
//!
//! MP4 files go through the ported app reader (`mp4.rs`: chapter track, `chpl`, `ilst`, DRM); all
//! formats are opened with symphonia for the decode checks, and the others take their tags, ID3/Ogg/
//! Matroska chapters and pictures from it. FLAC chapter marks come from `vorbis.rs` (symphonia drops
//! them). MP3 files without a Xing/Info/VBRI header are counted frame by frame for their duration.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use sha2::{Digest, Sha256};
use symphonia::core::codecs::audio::well_known::{CODEC_ID_AAC, CODEC_ID_ALAC, CODEC_ID_FLAC, CODEC_ID_MP3, CODEC_ID_OPUS, CODEC_ID_PCM_MULAW, CODEC_ID_PCM_S32LE, CODEC_ID_VORBIS};
use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::codecs::CodecParameters;
use symphonia::core::common::Limit as SymLimit;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, Track, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::{ChapterGroup, ChapterGroupItem, MetadataOptions, MetadataRevision, StandardTag, StandardVisualKey, Tag};
use symphonia::core::units::{Time, Timestamp};

use super::mp4::{self, ByteSource, FileSource, RawChapter};
use super::{clean_tag, display_name, limits, vorbis, ChapterSource, Chapter, Codec, Container, Numbering, Reject, Tags};

/// Bytes of the head and of the tail that make the file fingerprint (the app's
/// `FINGERPRINT_CHUNK_BYTES`).
pub const FINGERPRINT_CHUNK_BYTES: u64 = 64 * 1024;
/// The end check decodes from this far before the end.
const END_CHECK_MS: u64 = 2_000;
/// Decoding may stop this much before the declared end without the file counting as truncated.
const END_SLACK_MS: u64 = 1_000;
/// Bytes read at the start and at the end of an Ogg file looking for a second chain.
const OGG_SCAN_BYTES: u64 = 64 * 1024;

/// Where the cover of a file is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoverRef {
    /// A JPEG/PNG range in the file (MP4 `covr`, FLAC `PICTURE`).
    Range { offset: u64, length: u64, png: bool },
    /// A picture symphonia reads from the tags (ID3 `APIC`, Ogg `METADATA_BLOCK_PICTURE`, Matroska).
    Visual,
}

/// A probed audio file.
#[derive(Debug, Clone, PartialEq)]
pub struct Probed {
    pub path: PathBuf,
    /// The file name for display (never a path).
    pub name: String,
    pub size: u64,
    /// `v1:<size>:<SHA-256 of the first and last 64 KiB>` (the app's `fileFingerprint`).
    pub fingerprint: String,
    pub container: Container,
    pub codec: Codec,
    pub duration_ms: u64,
    /// Chapters local to the file (at least one).
    pub chapters: Vec<Chapter>,
    pub chapter_source: ChapterSource,
    pub tags: Tags,
    pub cover: Option<CoverRef>,
}

/// What the first bytes say about a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sniffed {
    Audio(Container),
    Zip,
    Image,
    /// Audible `.aa`.
    Drm,
    /// Audio in a format Studio does not read (CAF, AIFF, raw AAC/ADTS, MPEG layer I/II).
    Unsupported,
    Other,
}

fn mpeg_frame(h: &[u8]) -> Option<u8> {
    if h.len() < 4 || h[0] != 0xff || h[1] & 0xe0 != 0xe0 {
        return None;
    }
    let version = (h[1] >> 3) & 3;
    let layer = (h[1] >> 1) & 3;
    let bitrate = h[2] >> 4;
    let rate = (h[2] >> 2) & 3;
    (version != 1 && bitrate != 15 && rate != 3).then_some(layer)
}

/// Decides the kind of a file from its first bytes (`head`, ideally 64 KiB) and, behind an ID3v2
/// tag, the bytes at `after_id3` (the first bytes after the tag, if the caller read them).
pub fn sniff(head: &[u8], after_id3: Option<&[u8]>) -> Sniffed {
    let at = |range: std::ops::Range<usize>| head.get(range);
    if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        return Sniffed::Zip;
    }
    if mp4::sniff(head) {
        return Sniffed::Audio(Container::Mp4);
    }
    if head.starts_with(b"fLaC") {
        return Sniffed::Audio(Container::Flac);
    }
    if head.starts_with(b"OggS") {
        return Sniffed::Audio(Container::Ogg);
    }
    if (head.starts_with(b"RIFF") || head.starts_with(b"RF64")) && at(8..12) == Some(b"WAVE") {
        return Sniffed::Audio(Container::Wav);
    }
    if head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Sniffed::Audio(Container::Matroska);
    }
    if head.starts_with(b"ID3") {
        let next = after_id3.unwrap_or(&[]);
        if next.starts_with(b"fLaC") {
            return Sniffed::Audio(Container::Flac);
        }
        return match mpeg_frame(next) {
            Some(0) => Sniffed::Unsupported,
            Some(1) | None => Sniffed::Audio(Container::Mp3),
            Some(_) => Sniffed::Unsupported,
        };
    }
    match mpeg_frame(head) {
        Some(1) => return Sniffed::Audio(Container::Mp3),
        Some(_) => return Sniffed::Unsupported,
        None => {}
    }
    if at(4..8) == Some(&[0x57, 0x90, 0x75, 0x36]) {
        return Sniffed::Drm;
    }
    if head.starts_with(b"caff") || (head.starts_with(b"FORM") && matches!(at(8..12), Some(b"AIFF") | Some(b"AIFC"))) || head.starts_with(b"ADIF") {
        return Sniffed::Unsupported;
    }
    if head.starts_with(&[0xff, 0xd8, 0xff]) || head.starts_with(&[0x89, b'P', b'N', b'G']) || head.starts_with(b"GIF8") || (head.starts_with(b"RIFF") && at(8..12) == Some(b"WEBP")) {
        return Sniffed::Image;
    }
    Sniffed::Other
}

/// Reads the head of a file and sniffs it (reading behind an ID3v2 tag when needed).
pub fn sniff_file(source: &mut dyn ByteSource) -> std::io::Result<(Sniffed, Vec<u8>)> {
    let head = source.read_at(0, source.size().min(FINGERPRINT_CHUNK_BYTES) as usize)?;
    let id3 = vorbis::id3v2_size(&head);
    let after = if id3 > 0 && id3 + 4 <= source.size() { Some(source.read_at(id3, (source.size() - id3).min(16) as usize)?) } else { None };
    Ok((sniff(&head, after.as_deref()), head))
}

/// The app's file fingerprint from the head (first ≤ 64 KiB, already read) and the tail.
pub fn fingerprint(source: &mut dyn ByteSource, head: &[u8]) -> std::io::Result<String> {
    let size = source.size();
    let head_len = size.min(FINGERPRINT_CHUNK_BYTES) as usize;
    let tail_start = size.saturating_sub(FINGERPRINT_CHUNK_BYTES);
    let tail = source.read_at(tail_start, (size - tail_start) as usize)?;
    let mut h = Sha256::new();
    h.update(&head[..head_len.min(head.len())]);
    h.update(&tail);
    Ok(format!("v1:{size}:{}", hex::encode(h.finalize())))
}

/// The codec registry: symphonia's enabled codecs plus the pure-Rust Opus decoder.
pub fn codecs() -> &'static CodecRegistry {
    static REGISTRY: OnceLock<CodecRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mut r = CodecRegistry::new();
        symphonia::default::register_enabled_codecs(&mut r);
        r.register_audio_decoder::<symphonia_opus::OpusDecoder>();
        r
    })
}

/// Opens a file with symphonia (tags and pictures bounded by the import limits).
pub fn open_reader(path: &Path, container: Container) -> Result<Box<dyn FormatReader>, SymError> {
    let file = File::open(path).map_err(SymError::IoError)?;
    reader_of(MediaSourceStream::new(Box::new(file), Default::default()), container)
}

fn reader_of(mss: MediaSourceStream<'static>, container: Container) -> Result<Box<dyn FormatReader>, SymError> {
    let mut hint = Hint::new();
    hint.with_extension(match container {
        Container::Mp4 => "m4a",
        Container::Matroska => "mka",
        other => other.extension(),
    });
    let meta = MetadataOptions::default().limit_visual_bytes(SymLimit::Maximum(limits::COVER_BYTES as usize)).limit_tag_bytes(SymLimit::Maximum(limits::text_bytes(limits::METADATA_CHARS) * 4));
    symphonia::default::get_probe().probe(&hint, mss, FormatOptions::default(), meta)
}

fn is_eof(e: &SymError) -> bool {
    matches!(e, SymError::IoError(io) if io.kind() == std::io::ErrorKind::UnexpectedEof)
}

fn time_ms(track: &Track, ts: i64) -> Option<u64> {
    let t = track.time_base?.calc_time(Timestamp::new(ts.max(0)))?;
    Some(mp4::js_round(t.as_secs_f64() * 1000.0))
}

fn codec_of(id: symphonia::core::codecs::audio::AudioCodecId) -> Option<Codec> {
    match id {
        CODEC_ID_AAC => Some(Codec::Aac),
        CODEC_ID_ALAC => Some(Codec::Alac),
        CODEC_ID_MP3 => Some(Codec::Mp3),
        CODEC_ID_FLAC => Some(Codec::Flac),
        CODEC_ID_VORBIS => Some(Codec::Vorbis),
        CODEC_ID_OPUS => Some(Codec::Opus),
        other if (CODEC_ID_PCM_S32LE..=CODEC_ID_PCM_MULAW).contains(&other) => Some(Codec::Pcm),
        _ => None,
    }
}

fn audio_track(reader: &dyn FormatReader) -> Result<Track, Reject> {
    let track = reader.default_track(TrackType::Audio).ok_or(Reject::NotAudio)?;
    Ok(track.clone())
}

fn decoder(track: &Track) -> Result<Box<dyn AudioDecoder>, Reject> {
    let Some(CodecParameters::Audio(params)) = &track.codec_params else { return Err(Reject::NotAudio) };
    codecs().make_audio_decoder(params, &AudioDecoderOptions::default()).map_err(|_| Reject::Unsupported)
}

/// Decodes the first packets (up to about a second): the codec must really decode this file.
fn check_start(reader: &mut dyn FormatReader, track: &Track, decoder: &mut dyn AudioDecoder) -> Result<(), Reject> {
    let mut decoded = 0u32;
    let mut failed = 0u32;
    let mut packets = 0u32;
    while packets < 64 && decoded < 8 {
        let packet = match reader.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(e) if is_eof(&e) => return Err(Reject::Truncated),
            Err(_) => return Err(Reject::Damaged),
        };
        if packet.track_id != track.id {
            continue;
        }
        packets += 1;
        match decoder.decode(&packet) {
            Ok(_) => decoded += 1,
            Err(SymError::Unsupported(_)) => return Err(Reject::Unsupported),
            Err(_) => failed += 1,
        }
    }
    if decoded == 0 && (failed > 0 || packets == 0) {
        return Err(Reject::Damaged);
    }
    Ok(())
}

/// Seeks to shortly before the declared end and decodes to the end: a file that stops early (an
/// incomplete download) is truncated.
fn check_end(reader: &mut dyn FormatReader, track: &Track, decoder: &mut dyn AudioDecoder, duration_ms: u64) -> Result<(), Reject> {
    if duration_ms <= END_CHECK_MS + END_SLACK_MS {
        return Ok(());
    }
    let target = Time::try_from_secs_f64((duration_ms - END_CHECK_MS) as f64 / 1000.0).ok_or(Reject::Damaged)?;
    match reader.seek(SeekMode::Accurate, SeekTo::Time { time: target, track_id: Some(track.id) }) {
        Ok(_) => decoder.reset(),
        Err(e) if is_eof(&e) => return Err(Reject::Truncated),
        // Not seekable this way (some streams): no end check, the player copes with an early end.
        Err(_) => return Ok(()),
    }
    let mut last_end: Option<u64> = None;
    loop {
        let packet = match reader.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(e) if is_eof(&e) => break,
            Err(SymError::ResetRequired) => break,
            Err(_) => return Err(Reject::Damaged),
        };
        if packet.track_id != track.id {
            continue;
        }
        let end = packet.pts.get().saturating_add(packet.dur.get() as i64);
        if decoder.decode(&packet).is_ok() {
            if let Some(ms) = time_ms(track, end) {
                last_end = Some(last_end.map_or(ms, |l| l.max(ms)));
            }
        }
    }
    match last_end {
        Some(end) if end + END_SLACK_MS >= duration_ms => Ok(()),
        _ => Err(Reject::Truncated),
    }
}

/// Duration of the track in milliseconds as the container declares it, if it does.
fn declared_duration_ms(track: &Track) -> Option<u64> {
    let units = track.duration.map(|d| d.get()).or(track.num_frames)?;
    time_ms(track, i64::try_from(units).ok()?)
}

/// Counts the packets of a file for its exact duration (MP3 without an info header).
fn counted_duration_ms(path: &Path, container: Container) -> Result<u64, Reject> {
    let mut reader = open_reader(path, container).map_err(|_| Reject::Damaged)?;
    let track = audio_track(reader.as_ref())?;
    let mut end = 0i64;
    loop {
        match reader.next_packet() {
            Ok(Some(p)) if p.track_id == track.id => end = end.max(p.pts.get().saturating_add(p.dur.get() as i64)),
            Ok(Some(_)) => {}
            Ok(None) => break,
            Err(e) if is_eof(&e) => break,
            Err(_) => return Err(Reject::Damaged),
        }
    }
    time_ms(&track, end).ok_or(Reject::Damaged)
}

/// Whether the first MPEG frame (after an ID3v2 tag) carries a Xing/Info or VBRI header with the
/// frame count (then symphonia's duration is exact).
fn mp3_has_info_header(source: &mut dyn ByteSource, head: &[u8]) -> bool {
    let start = vorbis::id3v2_size(head);
    let Ok(frame) = source.read_at(start, (source.size().saturating_sub(start)).min(256) as usize) else { return false };
    // Skip padding before the first frame (some taggers add zeros).
    let Some(sync) = frame.windows(2).position(|w| w[0] == 0xff && w[1] & 0xe0 == 0xe0) else { return false };
    let h = &frame[sync..];
    if mpeg_frame(h).is_none() {
        return false;
    }
    let mpeg1 = (h[1] >> 3) & 3 == 3;
    let mono = h[3] >> 6 == 3;
    let side = match (mpeg1, mono) {
        (true, false) => 32,
        (true, true) => 17,
        (false, false) => 17,
        (false, true) => 9,
    };
    let xing = h.get(4 + side..8 + side);
    let flags = h.get(8 + side..12 + side).map(|f| f[3]);
    let vbri = h.get(36..40);
    (matches!(xing, Some(b"Xing") | Some(b"Info")) && flags.is_some_and(|f| f & 1 == 1)) || vbri == Some(b"VBRI")
}

fn string_of(tag: &Tag) -> Option<String> {
    match &tag.std {
        Some(StandardTag::ChapterTitle(v) | StandardTag::TrackTitle(v)) => Some(v.to_string()),
        _ => match tag.raw.key.to_ascii_uppercase().as_str() {
            "TIT2" | "TITLE" | "NAME" | "CHAPTERNAME" | "CHAPSTRING" => Some(tag.raw.value.to_string()),
            _ => None,
        },
    }
}

fn collect_chapters(group: &ChapterGroup, out: &mut Vec<RawChapter>, depth: u32) {
    if depth > 8 || out.len() > limits::CHAPTERS {
        return;
    }
    for item in &group.items {
        match item {
            ChapterGroupItem::Group(sub) => collect_chapters(sub, out, depth + 1),
            ChapterGroupItem::Chapter(c) => out.push(RawChapter { start_ms: c.start_time.as_secs_f64() * 1000.0, title: c.tags.iter().find_map(string_of).unwrap_or_default() }),
        }
    }
}

fn numbering(number: Option<u64>, of: Option<u64>) -> Option<Numbering> {
    let number = u32::try_from(number?).ok().filter(|&n| n > 0)?;
    Some(Numbering { number, of: of.and_then(|o| u32::try_from(o).ok()).filter(|&o| o > 0) })
}

/// Tags of a symphonia metadata revision (media level first, then the tracks').
fn tags_of(revisions: &[&MetadataRevision]) -> Tags {
    let mut t = Tags::default();
    let (mut track, mut track_total, mut disc, mut disc_total) = (None, None, None, None);
    let set = |slot: &mut Option<String>, v: &str| {
        if slot.is_none() {
            *slot = clean_tag(v);
        }
    };
    for rev in revisions {
        let all = rev.media.tags.iter().chain(rev.per_track.iter().flat_map(|p| p.metadata.tags.iter()));
        for tag in all {
            match &tag.std {
                Some(StandardTag::TrackTitle(v)) => set(&mut t.title, v),
                Some(StandardTag::Album(v)) => set(&mut t.album, v),
                Some(StandardTag::Artist(v)) => set(&mut t.artist, v),
                Some(StandardTag::AlbumArtist(v)) => set(&mut t.album_artist, v),
                Some(StandardTag::Composer(v)) => set(&mut t.composer, v),
                Some(StandardTag::RecordingDate(v) | StandardTag::ReleaseDate(v)) => set(&mut t.date, v),
                Some(StandardTag::Genre(v)) => set(&mut t.genre, v),
                Some(StandardTag::Comment(v) | StandardTag::Description(v)) => set(&mut t.comment, v),
                Some(StandardTag::TrackNumber(n)) => track = track.or(Some(*n)),
                Some(StandardTag::TrackTotal(n)) => track_total = track_total.or(Some(*n)),
                Some(StandardTag::DiscNumber(n)) => disc = disc.or(Some(*n)),
                Some(StandardTag::DiscTotal(n)) => disc_total = disc_total.or(Some(*n)),
                _ => {}
            }
        }
    }
    t.track = numbering(track, track_total);
    t.disc = numbering(disc, disc_total);
    t
}

/// The picture to use as cover: the front cover, else the first JPEG/PNG.
fn pick_visual(revisions: &[&MetadataRevision]) -> Option<Vec<u8>> {
    let visuals: Vec<_> = revisions.iter().flat_map(|r| r.media.visuals.iter()).filter(|v| image_kind(&v.data).is_some() && v.data.len() as u64 <= limits::COVER_BYTES).collect();
    visuals.iter().find(|v| v.usage == Some(StandardVisualKey::FrontCover)).or(visuals.first()).map(|v| v.data.to_vec())
}

/// `Some(true)` for PNG, `Some(false)` for JPEG.
pub fn image_kind(bytes: &[u8]) -> Option<bool> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(false)
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some(true)
    } else {
        None
    }
}

/// The metadata revisions oldest first: the tags in front of the container (ID3v2) come first and
/// win over later ones (ID3v1 or APE at the end hold less).
fn metadata_revisions(reader: &mut dyn FormatReader) -> Vec<MetadataRevision> {
    let mut log = reader.metadata();
    let mut out = Vec::new();
    while let Some(rev) = log.pop() {
        out.push(rev);
        if out.len() > 16 {
            break;
        }
    }
    if let Some(latest) = log.current() {
        out.push(latest.clone());
    }
    out
}

/// The CRC table of the Ogg polynomial (0x04c11db7, not reflected).
const OGG_CRC_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut crc = (i as u32) << 24;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 0x8000_0000 != 0 { (crc << 1) ^ 0x04c1_1db7 } else { crc << 1 };
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

/// CRC of an Ogg page (polynomial 0x04c11db7, not reflected, over the page with its CRC field as
/// zeros), a table lookup per byte.
fn ogg_crc(page: &[u8]) -> u32 {
    #[cfg(test)]
    tests::CRC_BYTES.with(|n| n.set(n.get() + page.len()));
    let mut crc = 0u32;
    for (i, &b) in page.iter().enumerate() {
        let b = if (22..26).contains(&i) { 0 } else { b };
        crc = (crc << 8) ^ OGG_CRC_TABLE[usize::from((crc >> 24) as u8 ^ b)];
    }
    crc
}

/// The Ogg page at the start of `bytes`, if one lies there whole: capture pattern, version 0, its
/// segment table and body inside `bytes`, and a matching CRC (the bytes "OggS" inside audio data
/// are no page). Returns its stream's serial, whether it is the stream's first page, its length;
/// for no page, the bytes the CRC went over for nothing.
fn ogg_page(bytes: &[u8]) -> Result<(u32, bool, usize), usize> {
    if bytes.len() < 27 || !bytes.starts_with(b"OggS") || bytes[4] != 0 {
        return Err(0);
    }
    let table = bytes.get(27..27 + bytes[26] as usize).ok_or(0usize)?;
    let page = bytes.get(..27 + table.len() + table.iter().map(|&s| s as usize).sum::<usize>()).ok_or(0usize)?;
    if ogg_crc(page) != u32::from_le_bytes([page[22], page[23], page[24], page[25]]) {
        return Err(page.len());
    }
    Ok((u32::from_le_bytes([page[14], page[15], page[16], page[17]]), page[5] & 0x02 != 0, page.len()))
}

/// CRC work the tail scan spends on capture patterns that are no page before it gives up and the
/// file is accepted (QA2 #9: a crafted tail repeating "OggS" every few bytes cost about 90 MB of
/// CRC, up to a second per probe). A real tail needs a fraction: at most a page of false patterns
/// before the first real page.
const OGG_FALSE_PAGE_BYTES: usize = 1 << 20;

/// Whether an Ogg file chains streams one after another. symphonia reads only the first chain, so
/// the import would measure and the player play only that part, losing the rest silently.
///
/// Reads only the first and the last [`OGG_SCAN_BYTES`]: the head names the streams of the first
/// chain (its first pages come before any other page); a chain shows as a page that starts a
/// stream after pages of an earlier one (head or tail), or as a page in the tail of a stream the
/// first chain did not start. A boundary in the middle of a long file between chains with the same
/// serials stays unseen: in doubt the file is accepted.
fn ogg_chained(source: &mut dyn ByteSource) -> bool {
    let size = source.size();
    let Ok(head) = source.read_at(0, OGG_SCAN_BYTES.min(size) as usize) else { return false };
    let mut serials = Vec::new();
    let (mut at, mut in_stream) = (0, false);
    while let Ok((serial, first, len)) = ogg_page(&head[at..]) {
        if first && in_stream {
            return true;
        }
        if first {
            serials.push(serial);
        }
        in_stream |= !first;
        at += len;
    }
    if serials.is_empty() {
        return false;
    }
    let tail_at = size.saturating_sub(OGG_SCAN_BYTES);
    let Ok(tail) = source.read_at(tail_at, (size - tail_at) as usize) else { return false };
    let (mut at, mut in_stream, mut wasted) = (0, false, 0usize);
    while at + 27 <= tail.len() {
        match ogg_page(&tail[at..]) {
            Ok((serial, first, len)) => {
                if !serials.contains(&serial) || (first && in_stream) {
                    return true;
                }
                in_stream |= !first;
                at += len;
            }
            Err(cost) => {
                wasted += cost;
                if wasted > OGG_FALSE_PAGE_BYTES {
                    return false;
                }
                // On to the next capture pattern.
                match tail[at + 1..].windows(4).position(|w| w == b"OggS") {
                    Some(i) => at += 1 + i,
                    None => break,
                }
            }
        }
    }
    false
}

/// Probes one file. `head` holds its first bytes (≤ 64 KiB) as `sniff_file` read them.
pub fn probe(path: &Path, container: Container, source: &mut dyn ByteSource, head: &[u8]) -> Result<Probed, Reject> {
    let size = source.size();
    if size == 0 {
        return Err(Reject::Empty);
    }
    if size > limits::FILE_BYTES {
        return Err(Reject::TooLarge);
    }
    let fingerprint = fingerprint(source, head).map_err(|_| Reject::Damaged)?;
    let name = display_name(path);

    let mp4_info = if container == Container::Mp4 { Some(mp4::parse(source).map_err(|e| e.reject())?) } else { None };
    if container == Container::Ogg && ogg_chained(source) {
        return Err(Reject::Unsupported);
    }

    let mut reader = open_reader(path, container).map_err(|e| match e {
        SymError::Unsupported(_) => Reject::Unsupported,
        e if is_eof(&e) => Reject::Truncated,
        _ => Reject::Damaged,
    })?;
    let track = audio_track(reader.as_ref())?;
    let mut dec = decoder(&track)?;
    let symphonia_codec = match &track.codec_params {
        Some(CodecParameters::Audio(p)) => codec_of(p.codec).ok_or(Reject::Unsupported)?,
        _ => return Err(Reject::NotAudio),
    };

    let (codec, mut duration_ms, mut raw_chapters, mut chapter_source, tags, mut cover) = match &mp4_info {
        Some(info) => (info.audio.codec, info.duration_ms, Vec::new(), info.chapter_source, info.tags.clone(), info.cover.map(|c| CoverRef::Range { offset: c.offset, length: c.length, png: c.png })),
        None => {
            let revisions = metadata_revisions(reader.as_mut());
            let refs: Vec<&MetadataRevision> = revisions.iter().collect();
            let tags = tags_of(&refs);
            let cover = pick_visual(&refs).map(|_| CoverRef::Visual);
            let mut raw = Vec::new();
            if let Some(group) = reader.chapters() {
                collect_chapters(group, &mut raw, 0);
            }
            let source_kind = match container {
                Container::Mp3 => ChapterSource::Id3,
                Container::Ogg | Container::Flac => ChapterSource::Vorbis,
                Container::Matroska => ChapterSource::Matroska,
                _ => ChapterSource::Id3,
            };
            let duration = declared_duration_ms(&track).unwrap_or(0);
            (symphonia_codec, duration, raw, if container == Container::Wav { ChapterSource::None } else { source_kind }, tags, cover)
        }
    };

    if container == Container::Flac {
        if let Some(meta) = vorbis::read_flac_meta(source) {
            if raw_chapters.is_empty() {
                raw_chapters = vorbis::chapters_from_comments(meta.comments.iter().map(|(k, v)| (k.as_str(), v.as_str())));
            }
            if let Some((offset, length, png)) = meta.picture {
                cover = Some(CoverRef::Range { offset, length, png });
            }
        }
    }

    // Exact MP3 duration: symphonia's is exact with an info header, an estimate without one.
    if container == Container::Mp3 && !mp3_has_info_header(source, head) {
        duration_ms = counted_duration_ms(path, container)?;
    } else if duration_ms == 0 {
        duration_ms = counted_duration_ms(path, container)?;
    }
    if duration_ms == 0 {
        return Err(Reject::Empty);
    }
    if duration_ms > limits::DURATION_MS {
        return Err(Reject::TooLong);
    }

    check_start(reader.as_mut(), &track, dec.as_mut())?;
    check_end(reader.as_mut(), &track, dec.as_mut(), duration_ms)?;

    let chapters = match &mp4_info {
        Some(info) => info.chapters.clone(),
        None => {
            if raw_chapters.is_empty() {
                chapter_source = ChapterSource::None;
            }
            mp4::normalize_chapters(&raw_chapters, duration_ms).map_err(|e| e.reject())?
        }
    };
    Ok(Probed { path: path.to_path_buf(), name, size, fingerprint, container, codec, duration_ms, chapters, chapter_source, tags, cover })
}

/// Probes a file from its path (opens, sniffs, probes); `Err(NotAudio)` for other files.
pub fn probe_path(path: &Path) -> Result<Probed, Reject> {
    let mut source = FileSource::open(path).map_err(|_| Reject::Damaged)?;
    if source.size() == 0 {
        return Err(Reject::Empty);
    }
    let (kind, head) = sniff_file(&mut source).map_err(|_| Reject::Damaged)?;
    match kind {
        Sniffed::Audio(container) => probe(path, container, &mut source, &head),
        Sniffed::Drm => Err(Reject::Drm),
        Sniffed::Unsupported => Err(Reject::Unsupported),
        Sniffed::Zip | Sniffed::Image | Sniffed::Other => Err(Reject::NotAudio),
    }
}

/// Only the tags of the first bytes of an audio file (the Downloads watch, AB5, reads a file of a
/// ZIP this way): nothing is decoded and no duration counted. `None` when the bytes are no audio
/// file this reader knows, or are cut before its tags end.
pub fn tags_in(bytes: Vec<u8>) -> Option<Tags> {
    let id3 = vorbis::id3v2_size(&bytes) as usize;
    let after = (id3 > 0).then(|| bytes.get(id3..).unwrap_or(&[]));
    let Sniffed::Audio(container) = sniff(&bytes, after) else { return None };
    if container == Container::Mp4 {
        return mp4::parse(&mut mp4::MemSource(bytes)).ok().map(|info| info.tags);
    }
    if id3 > bytes.len() {
        return None;
    }
    let mut reader = reader_of(MediaSourceStream::new(Box::new(std::io::Cursor::new(bytes)), Default::default()), container).ok()?;
    let revisions = metadata_revisions(reader.as_mut());
    Some(tags_of(&revisions.iter().collect::<Vec<_>>()))
}

/// The cover bytes of a probed file (JPEG or PNG, at most the cover limit).
pub fn read_cover(p: &Probed) -> Option<Vec<u8>> {
    match p.cover? {
        CoverRef::Range { offset, length, png } => {
            if length > limits::COVER_BYTES {
                return None;
            }
            let mut source = FileSource::open(&p.path).ok()?;
            let bytes = source.read_at(offset, length as usize).ok()?;
            (image_kind(&bytes) == Some(png)).then_some(bytes)
        }
        CoverRef::Visual => {
            let mut reader = open_reader(&p.path, p.container).ok()?;
            let revisions = metadata_revisions(reader.as_mut());
            let refs: Vec<&MetadataRevision> = revisions.iter().collect();
            pick_visual(&refs)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audiobooks::mp4::MemSource;

    #[test]
    fn sniffs_by_content() {
        assert_eq!(sniff(b"\0\0\0\x20ftypM4B ", None), Sniffed::Audio(Container::Mp4));
        assert_eq!(sniff(b"fLaC\0\0\0\x22", None), Sniffed::Audio(Container::Flac));
        assert_eq!(sniff(b"OggS\0\x02", None), Sniffed::Audio(Container::Ogg));
        assert_eq!(sniff(b"RIFF\x24\0\0\0WAVEfmt ", None), Sniffed::Audio(Container::Wav));
        assert_eq!(sniff(&[0x1a, 0x45, 0xdf, 0xa3, 0x01], None), Sniffed::Audio(Container::Matroska));
        assert_eq!(sniff(&[0xff, 0xfb, 0x90, 0x64], None), Sniffed::Audio(Container::Mp3));
        assert_eq!(sniff(b"ID3\x04\0\0\0\0\0\x10", Some(&[0xff, 0xfb, 0x90, 0x64])), Sniffed::Audio(Container::Mp3));
        assert_eq!(sniff(b"ID3\x04\0\0\0\0\0\x10", Some(b"fLaC")), Sniffed::Audio(Container::Flac));
        // ADTS (layer bits 00) and MPEG layer II are not imported.
        assert_eq!(sniff(&[0xff, 0xf1, 0x50, 0x80], None), Sniffed::Unsupported);
        assert_eq!(sniff(&[0xff, 0xfd, 0x90, 0x64], None), Sniffed::Unsupported);
        assert_eq!(sniff(b"caff\0\x01", None), Sniffed::Unsupported);
        assert_eq!(sniff(b"PK\x03\x04", None), Sniffed::Zip);
        assert_eq!(sniff(&[0xff, 0xd8, 0xff, 0xe0], None), Sniffed::Image);
        assert_eq!(sniff(&[0, 0, 0, 0, 0x57, 0x90, 0x75, 0x36], None), Sniffed::Drm);
        assert_eq!(sniff(b"Hello, world", None), Sniffed::Other);
    }

    #[test]
    fn a_chained_ogg_is_refused_and_a_single_stream_probes() {
        let fixture = |name: &str| Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/audio").join(name);
        for name in ["chapters.ogg", "chapters.opus"] {
            let one = std::fs::read(fixture(name)).unwrap();
            assert!(!ogg_chained(&mut MemSource(one.clone())), "{name}");
            let probed = probe_path(&fixture(name)).unwrap_or_else(|e| panic!("{name}: {e:?}"));
            assert!(probed.duration_ms > 6_000 && probed.container == Container::Ogg, "{name}: {probed:?}");
            // The same file twice: a second chain after the first (symphonia would read 7 of 14 s).
            let twice = [one.clone(), one].concat();
            assert!(ogg_chained(&mut MemSource(twice.clone())), "{name} twice");
            let path = std::env::temp_dir().join(format!("sozzini-chained-{}-{name}", std::process::id()));
            std::fs::write(&path, &twice).unwrap();
            let refused = probe_path(&path);
            let _ = std::fs::remove_file(&path);
            assert_eq!(refused.err(), Some(Reject::Unsupported), "{name} twice");
        }
        // Not an Ogg page stream (or cut inside a header): no chain found.
        assert!(!ogg_chained(&mut MemSource(b"OggS\0\x02".to_vec())));
        assert!(!ogg_chained(&mut MemSource(Vec::new())));
    }

    /// A synthetic Ogg page of `serial` whose body of `body` bytes repeats a capture pattern that is
    /// no page ("OggS", version 0, a first page of serial 99, but no matching CRC).
    fn ogg_page_bytes(serial: u32, first: bool, body: usize) -> Vec<u8> {
        let mut p = b"OggS".to_vec();
        p.extend_from_slice(&[0, if first { 0x02 } else { 0 }]);
        p.extend_from_slice(&[0u8; 8]);
        p.extend_from_slice(&serial.to_le_bytes());
        p.extend_from_slice(&[0u8; 8]); // sequence number, CRC
        let mut lacing = vec![255u8; body / 255];
        lacing.push((body % 255) as u8);
        p.push(lacing.len() as u8);
        p.extend_from_slice(&lacing);
        let mut fake = b"OggS\0\x02".to_vec();
        fake.extend_from_slice(&[0u8; 8]);
        fake.extend_from_slice(&99u32.to_le_bytes());
        p.extend(fake.iter().copied().cycle().take(body));
        let crc = ogg_crc(&p);
        p[22..26].copy_from_slice(&crc.to_le_bytes());
        p
    }

    #[test]
    fn a_chain_is_found_in_the_head_or_the_tail_without_reading_the_middle() {
        // A stream: its first page, then `pages` pages of about 4 KiB (50 pages: about 200 KiB).
        let chain = |serial: u32, pages: usize| {
            let mut out = ogg_page_bytes(serial, true, 0);
            for _ in 0..pages {
                out.extend(ogg_page_bytes(serial, false, 4000));
            }
            out
        };
        assert!(!ogg_chained(&mut MemSource(chain(1, 50))), "one stream, \"OggS\" in its data");
        // A second chain starts near the end: its first page lies in the tail.
        assert!(ogg_chained(&mut MemSource([chain(1, 50), chain(2, 2)].concat())));
        assert!(ogg_chained(&mut MemSource([chain(1, 50), chain(1, 2)].concat())), "same serial");
        // A second chain starts in the middle: the tail holds only later pages of a stream the
        // first chain did not start.
        assert!(ogg_chained(&mut MemSource([chain(1, 50), chain(2, 50)].concat())));
        // In the middle with the same serial: unseen (the middle is never read), accepted.
        assert!(!ogg_chained(&mut MemSource([chain(1, 50), chain(1, 50)].concat())));
    }

    thread_local! {
        /// Bytes the CRC went over on this thread (the cost of a scan).
        pub(super) static CRC_BYTES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    }

    /// QA2 #9: a tail that repeats "OggS" every few bytes, each a candidate of several KiB, costs
    /// a bounded amount of CRC work (it was about 90 MB, 0.5–1 s per probe).
    #[test]
    fn a_tail_full_of_capture_patterns_is_scanned_in_bounded_time() {
        let mut bytes = ogg_page_bytes(1, true, 0);
        bytes.extend(b"OggS\0".iter().copied().cycle().take(OGG_SCAN_BYTES as usize));
        CRC_BYTES.with(|n| n.set(0));
        assert!(!ogg_chained(&mut MemSource(bytes)), "in doubt the file is accepted");
        let crc = CRC_BYTES.with(|n| n.get());
        assert!(crc <= 2 << 20, "CRC over {crc} bytes");
        // A real stream still costs about its tail once.
        let mut stream = ogg_page_bytes(1, true, 0);
        for _ in 0..50 {
            stream.extend(ogg_page_bytes(1, false, 4000));
        }
        CRC_BYTES.with(|n| n.set(0));
        assert!(!ogg_chained(&mut MemSource(stream)));
        assert!(CRC_BYTES.with(|n| n.get()) <= 4 * OGG_SCAN_BYTES as usize);
    }

    /// The table-driven CRC is the one of the Ogg specification (bitwise reference).
    #[test]
    fn the_ogg_crc_matches_the_bitwise_reference() {
        let bitwise = |page: &[u8]| {
            let mut crc = 0u32;
            for (i, &b) in page.iter().enumerate() {
                crc ^= u32::from(if (22..26).contains(&i) { 0 } else { b }) << 24;
                for _ in 0..8 {
                    crc = if crc & 0x8000_0000 != 0 { (crc << 1) ^ 0x04c1_1db7 } else { crc << 1 };
                }
            }
            crc
        };
        for (size, seed) in [(0, 1), (27, 2), (300, 3), (4_096, 4), (65_307, 5)] {
            let data = lcg(size, seed);
            assert_eq!(ogg_crc(&data), bitwise(&data), "{size}");
        }
    }

    fn lcg(size: usize, seed: u32) -> Vec<u8> {
        let mut state = seed;
        (0..size)
            .map(|_| {
                state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
                (state >> 24) as u8
            })
            .collect()
    }

    #[test]
    fn fingerprint_matches_the_app() {
        for size in [0usize, 1, 1000, 65_536, 131_072, 300_000] {
            let data = lcg(size, size as u32 + 7);
            let head = &data[..size.min(65_536)];
            let tail = &data[size.saturating_sub(65_536)..];
            let mut h = Sha256::new();
            h.update(head);
            h.update(tail);
            let want = format!("v1:{size}:{}", hex::encode(h.finalize()));
            assert_eq!(fingerprint(&mut MemSource(data.clone()), head).unwrap(), want);
        }
    }
}
