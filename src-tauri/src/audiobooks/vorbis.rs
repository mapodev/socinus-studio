//! Vorbis comments: the `CHAPTERnnn`/`CHAPTERnnnNAME` chapter marks (the "Vorbis chapter
//! extension") and a bounded reader of FLAC's metadata blocks. symphonia reads the comments of Ogg
//! files with their chapters, but drops `CHAPTERnnn` of FLAC files (AB0), so FLAC files are read
//! here: `VORBIS_COMMENT` for the marks, `PICTURE` for the cover.

use std::collections::BTreeMap;

use super::mp4::{ByteSource, RawChapter};
use super::limits;

/// Largest `VORBIS_COMMENT` block read (a larger block usually carries an embedded picture).
const MAX_COMMENT_BLOCK: u64 = 4 * 1024 * 1024;
/// Most metadata blocks walked.
const MAX_BLOCKS: usize = 256;
/// Most comments read from one block; no further block is read once this many are collected.
const MAX_COMMENTS: usize = 20_000;
/// Most bytes of `VORBIS_COMMENT` blocks read from one file (later blocks are skipped).
const MAX_COMMENT_BYTES: u64 = 16 * 1024 * 1024;

/// Parses a chapter time `HH:MM:SS.mmm` (also `MM:SS.s`, `SS.sss`) into milliseconds.
pub fn parse_time_ms(value: &str) -> Option<f64> {
    let parts: Vec<&str> = value.trim().split(':').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    let mut total = 0f64;
    for (i, part) in parts.iter().enumerate() {
        let last = i + 1 == parts.len();
        let ok = !part.is_empty() && part.chars().all(|c| c.is_ascii_digit() || (last && c == '.')) && part.matches('.').count() <= 1;
        if !ok {
            return None;
        }
        let v: f64 = part.parse().ok()?;
        if !last && v.fract() != 0.0 {
            return None;
        }
        total = total * 60.0 + v;
    }
    total.is_finite().then_some(total * 1000.0)
}

/// Chapters from Vorbis comments (`CHAPTER001=00:01:02.500`, `CHAPTER001NAME=Title`), in number
/// order. Keys are case-insensitive; a mark without a parsable time is skipped.
pub fn chapters_from_comments<'a>(comments: impl IntoIterator<Item = (&'a str, &'a str)>) -> Vec<RawChapter> {
    let mut times: BTreeMap<u32, f64> = BTreeMap::new();
    let mut names: BTreeMap<u32, String> = BTreeMap::new();
    for (key, value) in comments {
        let upper = key.to_ascii_uppercase();
        let Some(rest) = upper.strip_prefix("CHAPTER") else { continue };
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        if digits.is_empty() || digits.len() > 4 {
            continue;
        }
        let Ok(number) = digits.parse::<u32>() else { continue };
        match &rest[digits.len()..] {
            "" => {
                if let Some(ms) = parse_time_ms(value) {
                    times.entry(number).or_insert(ms);
                }
            }
            "NAME" => {
                names.entry(number).or_insert_with(|| value.to_string());
            }
            _ => {}
        }
        if times.len() > limits::CHAPTERS + 1 {
            break;
        }
    }
    times.into_iter().map(|(n, start_ms)| RawChapter { start_ms, title: names.remove(&n).unwrap_or_default() }).collect()
}

/// What the FLAC metadata blocks hold.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct FlacMeta {
    /// `KEY=value` comments in file order.
    pub comments: Vec<(String, String)>,
    /// Front cover (picture type 3), else the first picture: offset, length and PNG flag.
    pub picture: Option<(u64, u64, bool)>,
}

fn le32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

/// Size of an ID3v2 tag at the start of `head` (header + body + footer), or 0.
pub fn id3v2_size(head: &[u8]) -> u64 {
    if head.len() < 10 || &head[..3] != b"ID3" {
        return 0;
    }
    let body = head[6..10].iter().fold(0u64, |acc, &b| (acc << 7) | (b & 0x7f) as u64);
    let footer = if head[5] & 0x10 != 0 { 10 } else { 0 };
    10 + body + footer
}

/// Parses a `VORBIS_COMMENT` body (little-endian lengths).
pub fn parse_comment_block(body: &[u8]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Some(vendor) = le32(body, 0) else { return out };
    let mut at = 4usize.saturating_add(vendor as usize);
    let Some(count) = le32(body, at) else { return out };
    at += 4;
    for _ in 0..(count as usize).min(MAX_COMMENTS) {
        let Some(len) = le32(body, at) else { break };
        at += 4;
        let Some(raw) = body.get(at..at.saturating_add(len as usize)) else { break };
        at += len as usize;
        let text = String::from_utf8_lossy(raw);
        if let Some((key, value)) = text.split_once('=') {
            out.push((key.to_string(), value.to_string()));
        }
    }
    out
}

/// A `PICTURE` block at `body_at` of `len` bytes: type, MIME, description, width, height, depth,
/// colours, data length, data. Returns (picture type, data offset, data length, PNG) for a JPEG or
/// PNG picture inside the block and within the cover limit.
fn picture_block(source: &mut dyn ByteSource, body_at: u64, len: u64) -> Option<(u32, u64, u64, bool)> {
    let end = body_at.checked_add(len)?;
    let fixed = source.read_at(body_at, 8).ok()?;
    let picture_type = be32(&fixed, 0)?;
    let mime_len = be32(&fixed, 4)? as u64;
    if mime_len > 64 {
        return None;
    }
    let mime = source.read_at(body_at + 8, mime_len as usize).ok()?;
    let desc_at = body_at + 8 + mime_len;
    let desc_len = be32(&source.read_at(desc_at, 4).ok()?, 0)? as u64;
    let data_len_at = desc_at.checked_add(4 + desc_len + 16)?;
    if data_len_at + 4 > end {
        return None;
    }
    let data_len = be32(&source.read_at(data_len_at, 4).ok()?, 0)? as u64;
    let data_at = data_len_at + 4;
    let png = mime.eq_ignore_ascii_case(b"image/png");
    let image = png || mime.eq_ignore_ascii_case(b"image/jpeg") || mime.eq_ignore_ascii_case(b"image/jpg");
    (image && data_len > 0 && data_len <= limits::COVER_BYTES && data_at + data_len <= end).then_some((picture_type, data_at, data_len, png))
}

/// Walks the metadata blocks of a FLAC file (after an optional ID3v2 tag). Returns `None` when the
/// file is no FLAC file; a damaged block ends the walk with what was read before it.
pub fn read_flac_meta(source: &mut dyn ByteSource) -> Option<FlacMeta> {
    let size = source.size();
    let head = source.read_at(0, size.min(16) as usize).ok()?;
    let start = id3v2_size(&head);
    if start + 4 > size || source.read_at(start, 4).ok()? != b"fLaC" {
        return None;
    }
    let mut meta = FlacMeta::default();
    let mut comment_bytes = 0u64;
    let mut at = start + 4;
    for _ in 0..MAX_BLOCKS {
        if at + 4 > size {
            break;
        }
        let Ok(header) = source.read_at(at, 4) else { break };
        let last = header[0] & 0x80 != 0;
        let kind = header[0] & 0x7f;
        let len = u32::from_be_bytes([0, header[1], header[2], header[3]]) as u64;
        let body_at = at + 4;
        if body_at + len > size {
            break;
        }
        match kind {
            4 if len <= MAX_COMMENT_BLOCK && comment_bytes + len <= MAX_COMMENT_BYTES && meta.comments.len() < MAX_COMMENTS => {
                comment_bytes += len;
                if let Ok(body) = source.read_at(body_at, len as usize) {
                    meta.comments.extend(parse_comment_block(&body));
                }
            }
            6 if len >= 32 => {
                if let Some((picture_type, data_at, data_len, png)) = picture_block(source, body_at, len) {
                    if meta.picture.is_none() || picture_type == 3 {
                        meta.picture = Some((data_at, data_len, png));
                    }
                }
            }
            _ => {}
        }
        at = body_at + len;
        if last {
            break;
        }
    }
    Some(meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audiobooks::mp4::MemSource;

    #[test]
    fn parses_chapter_times() {
        assert_eq!(parse_time_ms("00:00:00.000"), Some(0.0));
        assert_eq!(parse_time_ms("01:02:03.500"), Some(3_723_500.0));
        assert_eq!(parse_time_ms("2:03.25"), Some(123_250.0));
        assert_eq!(parse_time_ms("45.5"), Some(45_500.0));
        for bad in ["", "1:2:3:4", "a:00", "1.5:00", "00:00:00.0.0", "-1"] {
            assert_eq!(parse_time_ms(bad), None, "{bad}");
        }
    }

    #[test]
    fn reads_chapter_marks_in_number_order() {
        let comments = [("CHAPTER002", "00:00:20.000"), ("chapter001", "00:00:00.000"), ("CHAPTER001NAME", "Eins"), ("CHAPTER002NAME", "Zwei"), ("CHAPTER003NAME", "ohne Zeit"), ("TITLE", "x"), ("CHAPTERXNAME", "y")];
        let raw = chapters_from_comments(comments);
        assert_eq!(raw, vec![RawChapter { start_ms: 0.0, title: "Eins".into() }, RawChapter { start_ms: 20_000.0, title: "Zwei".into() }]);
    }

    fn comment_block(pairs: &[&str]) -> Vec<u8> {
        let mut b = 3u32.to_le_bytes().to_vec();
        b.extend_from_slice(b"lib");
        b.extend_from_slice(&(pairs.len() as u32).to_le_bytes());
        for p in pairs {
            b.extend_from_slice(&(p.len() as u32).to_le_bytes());
            b.extend_from_slice(p.as_bytes());
        }
        b
    }

    fn block(kind: u8, last: bool, body: &[u8]) -> Vec<u8> {
        let len = body.len() as u32;
        let mut b = vec![kind | if last { 0x80 } else { 0 }, (len >> 16) as u8, (len >> 8) as u8, len as u8];
        b.extend_from_slice(body);
        b
    }

    #[test]
    fn reads_flac_comments_and_the_front_cover() {
        let mut picture = 3u32.to_be_bytes().to_vec();
        picture.extend_from_slice(&10u32.to_be_bytes());
        picture.extend_from_slice(b"image/jpeg");
        picture.extend_from_slice(&0u32.to_be_bytes());
        picture.extend_from_slice(&[0u8; 16]);
        picture.extend_from_slice(&4u32.to_be_bytes());
        picture.extend_from_slice(&[0xff, 0xd8, 0xff, 0xe0]);
        let mut file = b"ID3\x04\x00\x00\x00\x00\x00\x02\x00\x00".to_vec();
        file.extend_from_slice(b"fLaC");
        file.extend_from_slice(&block(0, false, &[0u8; 34]));
        file.extend_from_slice(&block(4, false, &comment_block(&["CHAPTER001=00:00:01.000", "CHAPTER001NAME=Erstes", "ALBUM=Buch"])));
        file.extend_from_slice(&block(6, true, &picture));
        let picture_at = (file.len() - 4) as u64;
        file.extend_from_slice(&[0u8; 32]);
        let meta = read_flac_meta(&mut MemSource(file)).unwrap();
        assert_eq!(meta.comments.len(), 3);
        assert_eq!(meta.picture, Some((picture_at, 4, false)));
        let raw = chapters_from_comments(meta.comments.iter().map(|(k, v)| (k.as_str(), v.as_str())));
        assert_eq!(raw, vec![RawChapter { start_ms: 1000.0, title: "Erstes".into() }]);
        assert_eq!(read_flac_meta(&mut MemSource(b"OggS\0\0\0\0".to_vec())), None);
    }

    #[test]
    fn the_comments_of_a_file_are_bounded_in_bytes_and_count() {
        // 17 comment blocks of 1 MiB: 16 MiB are read, the 17th is skipped; the picture after
        // them is still found.
        const MIB: usize = 1024 * 1024;
        let mut file = b"fLaC".to_vec();
        file.extend_from_slice(&block(0, false, &[0u8; 34]));
        for i in 0..17 {
            let comment = format!("K{i:02}={}", "x".repeat(MIB - 15 - 4));
            let body = comment_block(&[&comment]);
            assert_eq!(body.len(), MIB);
            file.extend_from_slice(&block(4, false, &body));
        }
        let mut picture = 3u32.to_be_bytes().to_vec();
        picture.extend_from_slice(&9u32.to_be_bytes());
        picture.extend_from_slice(b"image/png");
        picture.extend_from_slice(&[0u8; 20]);
        picture.extend_from_slice(&4u32.to_be_bytes());
        picture.extend_from_slice(&[0x89, b'P', b'N', b'G']);
        file.extend_from_slice(&block(6, true, &picture));
        let meta = read_flac_meta(&mut MemSource(file)).unwrap();
        let keys: Vec<&str> = meta.comments.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, (0..16).map(|i| format!("K{i:02}")).collect::<Vec<_>>());
        assert!(meta.picture.is_some_and(|(_, len, png)| len == 4 && png));
        // A block that brought the comments to the limit is the last one read.
        let many: Vec<String> = (0..MAX_COMMENTS).map(|i| format!("C{i}=v")).collect();
        let mut file = b"fLaC".to_vec();
        file.extend_from_slice(&block(4, false, &comment_block(&many.iter().map(String::as_str).collect::<Vec<_>>())));
        file.extend_from_slice(&block(4, true, &comment_block(&["LATE=1"])));
        assert_eq!(read_flac_meta(&mut MemSource(file)).unwrap().comments.len(), MAX_COMMENTS);
    }

    #[test]
    fn id3_size_reads_synchsafe_lengths() {
        assert_eq!(id3v2_size(b"ID3\x04\x00\x00\x00\x00\x02\x01"), 10 + 257);
        assert_eq!(id3v2_size(b"ID3\x04\x00\x10\x00\x00\x00\x01"), 10 + 1 + 10);
        assert_eq!(id3v2_size(b"fLaC\0\0\0\0\0\0"), 0);
    }
}
