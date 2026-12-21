//! Audiobooks (ADR 0011, plan 1.0.0 AB1): readers for every supported format (chapters, tags,
//! cover, duration), grouping of parts, recognition of the catalogue's editions with the app's
//! `bookKey` rules, the canonical timeline, and the bounded import into the audiobook store.
//!
//! Audiobook files are the user's own data: no content guard applies. Every read is still bounded
//! ([`limits`]): a file is never read whole into memory, archives go through the bounded ZIP reader
//! of `modules::import`, and folders are walked to a fixed depth and file count.
//!
//! Text rules (tags, chapter titles) and the comparison form of tags follow the Socinus Bible app
//! (`apps/mobile/src/audiobooks/mp4/metadata.ts`, `catalog.ts`, `grouping.ts`), so both programs
//! recognise and key a book the same way.

pub mod canon;
pub mod catalog;
pub mod group;
pub mod import;
pub mod mp4;
pub mod probe;
pub mod recognize;
pub mod vorbis;
// The player (AB2).
pub mod listening;
pub mod media_keys;
pub mod player;
// Sync, backups and statistics (AB4).
pub mod backup;
pub mod stats;
pub mod sync;
// Shop links and the Downloads watch (AB5).
pub mod shop;
pub mod watch;

#[cfg(test)]
mod tests_matrix;

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

/// Limits of the import: the app's `mp4/limits.ts`, plus Studio's folder and archive limits.
pub mod limits {
    /// Largest audio file.
    pub const FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
    /// Largest `moov` box of an MP4 file.
    pub const MOOV_BYTES: u64 = 64 * 1024 * 1024;
    /// Longest file and longest book.
    pub const DURATION_MS: u64 = 200 * 3_600_000;
    /// Most chapters of one file and of one book.
    pub const CHAPTERS: usize = 5_000;
    /// Longest chapter title (characters).
    pub const TITLE_CHARS: usize = 500;
    /// Longest tag value (characters).
    pub const METADATA_CHARS: usize = 2_000;
    /// Largest embedded or folder cover.
    pub const COVER_BYTES: u64 = 10 * 1024 * 1024;
    /// Deepest MP4 box nesting (`moov` = 1).
    pub const BOX_DEPTH: u32 = 8;
    /// Most boxes at the top level of an MP4 file.
    pub const TOP_LEVEL_BOXES: usize = 1_024;
    /// Most children of one MP4 box.
    pub const CHILD_BOXES: usize = 4_096;
    /// Deepest folder level below a chosen folder.
    pub const FOLDER_DEPTH: usize = 4;
    /// Most files one import looks at (folders and archives together).
    pub const FILES: usize = 2_000;
    /// Most books one import offers.
    pub const BOOKS: usize = 200;
    /// Largest unpacked contents of one ZIP archive (clamped by `modules::import` as well).
    pub const ZIP_UNPACKED: u64 = 4 * 1024 * 1024 * 1024;
    /// Largest UTF-8 form of `chars` characters.
    pub const fn text_bytes(chars: usize) -> usize {
        chars * 4
    }
}

/// Container format of a file, decided by its content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Container {
    Mp4,
    Mp3,
    Flac,
    Ogg,
    Wav,
    Matroska,
}

impl Container {
    pub fn as_str(self) -> &'static str {
        match self {
            Container::Mp4 => "mp4",
            Container::Mp3 => "mp3",
            Container::Flac => "flac",
            Container::Ogg => "ogg",
            Container::Wav => "wav",
            Container::Matroska => "matroska",
        }
    }

    pub fn parse(s: &str) -> Option<Container> {
        [Container::Mp4, Container::Mp3, Container::Flac, Container::Ogg, Container::Wav, Container::Matroska].into_iter().find(|c| c.as_str() == s)
    }

    /// Extension of a stored copy (the library never keeps the original names on disk).
    pub fn extension(self) -> &'static str {
        match self {
            Container::Mp4 => "m4b",
            Container::Mp3 => "mp3",
            Container::Flac => "flac",
            Container::Ogg => "ogg",
            Container::Wav => "wav",
            Container::Matroska => "mka",
        }
    }
}

/// Codec of the audio track.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Codec {
    Aac,
    /// HE-AAC v1/v2: played without SBR/PS, at half the audio bandwidth (ADR 0011 point 2).
    HeAac,
    Alac,
    Mp3,
    Flac,
    Vorbis,
    Opus,
    Pcm,
}

impl Codec {
    pub fn as_str(self) -> &'static str {
        match self {
            Codec::Aac => "aac",
            Codec::HeAac => "he-aac",
            Codec::Alac => "alac",
            Codec::Mp3 => "mp3",
            Codec::Flac => "flac",
            Codec::Vorbis => "vorbis",
            Codec::Opus => "opus",
            Codec::Pcm => "pcm",
        }
    }

    pub fn parse(s: &str) -> Option<Codec> {
        [Codec::Aac, Codec::HeAac, Codec::Alac, Codec::Mp3, Codec::Flac, Codec::Vorbis, Codec::Opus, Codec::Pcm].into_iter().find(|c| c.as_str() == s)
    }
}

/// Where the chapters of a file came from (ADR 0011 point 3, in this order of preference).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChapterSource {
    /// MP4 chapter track (`tref/chap`).
    Track,
    /// Nero `chpl` in `moov/udta`.
    Chpl,
    /// ID3v2 `CHAP`/`CTOC`.
    Id3,
    /// Vorbis comments `CHAPTERnnn` (Ogg, FLAC).
    Vorbis,
    /// Matroska/WebM chapters.
    Matroska,
    /// One chapter per file (no marks in the file).
    None,
}

impl ChapterSource {
    pub fn as_str(self) -> &'static str {
        match self {
            ChapterSource::Track => "track",
            ChapterSource::Chpl => "chpl",
            ChapterSource::Id3 => "id3",
            ChapterSource::Vorbis => "vorbis",
            ChapterSource::Matroska => "matroska",
            ChapterSource::None => "none",
        }
    }

    pub fn parse(s: &str) -> Option<ChapterSource> {
        [ChapterSource::Track, ChapterSource::Chpl, ChapterSource::Id3, ChapterSource::Vorbis, ChapterSource::Matroska, ChapterSource::None].into_iter().find(|c| c.as_str() == s)
    }
}

/// A chapter in milliseconds from the start of its file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub start_ms: u64,
    pub end_ms: u64,
    /// Cleaned title; empty when the file names none (the UI says "Chapter n").
    pub title: String,
}

/// Number and total of a track or disc tag; a total of 0 in the file is `None`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Numbering {
    pub number: u32,
    pub of: Option<u32>,
}

/// The tags the import uses (cleaned text, `None` when absent or empty).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tags {
    pub title: Option<String>,
    pub album: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub composer: Option<String>,
    pub date: Option<String>,
    pub genre: Option<String>,
    pub comment: Option<String>,
    pub track: Option<Numbering>,
    pub disc: Option<Numbering>,
}

impl Tags {
    /// `album_artist`, else `artist` (the app's rule for keys and authors).
    pub fn artist_for_key(&self) -> Option<&str> {
        self.album_artist.as_deref().or(self.artist.as_deref())
    }

    /// Artists to match in this order (`album_artist`, `artist`), without duplicates or empty values.
    pub fn artist_candidates(&self) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for value in [self.album_artist.as_deref(), self.artist.as_deref()].into_iter().flatten() {
            if !value.trim().is_empty() && !out.iter().any(|known| normalize_tag(known) == normalize_tag(value)) {
                out.push(value);
            }
        }
        out
    }
}

/// Why a file was refused (stable codes; the UI explains each in DE/EN/PL).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reject {
    /// Protected by DRM (Audible AAX/AA, `drms`/`enca`/`sinf`).
    Drm,
    /// A codec or container Studio does not play.
    Unsupported,
    /// The file ends before its declared end (incomplete download).
    Truncated,
    /// Unreadable or malformed.
    Damaged,
    /// Larger than the limits (file, archive).
    TooLarge,
    /// Longer than 200 hours.
    TooLong,
    /// More than 5,000 chapters.
    TooManyChapters,
    /// Not an audio file (only reported for files chosen directly).
    NotAudio,
    /// Empty file, or a folder/archive without audio files.
    Empty,
    /// Password-protected archive.
    Encrypted,
    /// Archive with links, paths outside itself, implausible compression or too many members.
    UnsafeArchive,
    /// An archive inside an archive (not unpacked).
    NestedArchive,
    /// The folder or archive holds more files than one import looks at.
    TooManyFiles,
}

impl Reject {
    pub fn as_str(self) -> &'static str {
        match self {
            Reject::Drm => "drm",
            Reject::Unsupported => "unsupported",
            Reject::Truncated => "truncated",
            Reject::Damaged => "damaged",
            Reject::TooLarge => "too-large",
            Reject::TooLong => "too-long",
            Reject::TooManyChapters => "too-many-chapters",
            Reject::NotAudio => "not-audio",
            Reject::Empty => "empty",
            Reject::Encrypted => "encrypted",
            Reject::UnsafeArchive => "unsafe-archive",
            Reject::NestedArchive => "nested-archive",
            Reject::TooManyFiles => "too-many-files",
        }
    }
}

// ------------------------------------------------------------------------------------------ texts

/// Control, bidi and zero-width characters removed from tags and titles (the app's
/// `INVISIBLE_CHARACTERS`; ZWNJ/ZWJ stay).
fn invisible(c: char) -> bool {
    matches!(c,
        '\u{0000}'..='\u{001f}' | '\u{007f}'..='\u{009f}' | '\u{061c}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
        | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

fn line_break(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{000b}' | '\u{000c}' | '\r' | '\u{0085}' | '\u{2028}' | '\u{2029}')
}

/// Whitespace as JavaScript's `\s` (White_Space plus U+FEFF).
fn js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// Collapses runs of whitespace to one space and trims.
fn collapse_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut pending = false;
    for c in s.chars() {
        if js_space(c) {
            pending = true;
        } else {
            if pending && !out.is_empty() {
                out.push(' ');
            }
            pending = false;
            out.push(c);
        }
    }
    out
}

/// Text for display (the app's `cleanText`): NFC, line breaks to spaces, invisible characters
/// removed, whitespace collapsed and trimmed, at most `max_chars` characters.
pub fn clean_text(raw: &str, max_chars: usize) -> String {
    let nfc: String = raw.nfc().collect();
    let mut spaced = String::with_capacity(nfc.len());
    let mut in_break = false;
    for c in nfc.chars() {
        if line_break(c) {
            if !in_break {
                spaced.push(' ');
            }
            in_break = true;
        } else {
            in_break = false;
            if !invisible(c) {
                spaced.push(c);
            }
        }
    }
    let cleaned = collapse_spaces(&spaced);
    if cleaned.chars().count() > max_chars {
        cleaned.chars().take(max_chars).collect::<String>().trim_end_matches(js_space).to_string()
    } else {
        cleaned
    }
}

/// A cleaned tag value, `None` when empty.
pub fn clean_tag(raw: &str) -> Option<String> {
    let text = clean_text(raw, limits::METADATA_CHARS);
    (!text.is_empty()).then_some(text)
}

/// Comparison form of tags (the app's `normalizeTag`): NFC, lower case, dashes, apostrophes and
/// quotes unified, whitespace collapsed and trimmed.
pub fn normalize_tag(value: &str) -> String {
    let lower: String = value.nfc().collect::<String>().to_lowercase();
    let mapped: String = lower
        .chars()
        .map(|c| match c {
            '\u{2010}'..='\u{2015}' | '\u{2212}' | '\u{fe58}' | '\u{fe63}' | '\u{ff0d}' => '-',
            '\u{2018}' | '\u{2019}' | '\u{201b}' | '\u{02bc}' | '\u{2032}' => '\'',
            '\u{201c}' | '\u{201d}' | '\u{201e}' | '\u{201f}' | '\u{00ab}' | '\u{00bb}' => '"',
            other => other,
        })
        .collect();
    collapse_spaces(&mapped)
}

/// Key of album and artist for the catalogue and for grouping (the app's `tagMatchKey`).
pub fn tag_match_key(album: &str, artist: &str) -> String {
    format!("{}\u{0}{}", normalize_tag(album), normalize_tag(artist))
}

/// Runs of ASCII digits and of everything else (JavaScript's `/\d+|\D+/g`).
fn runs(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut digits: Option<bool> = None;
    for (i, c) in s.char_indices() {
        let d = c.is_ascii_digit();
        if digits.is_some_and(|prev| prev != d) {
            out.push(&s[start..i]);
            start = i;
        }
        digits = Some(d);
    }
    if start < s.len() {
        out.push(&s[start..]);
    }
    out
}

/// Compares two digit runs by value (no overflow: leading zeros stripped, then length, then text).
fn compare_numbers(x: &str, y: &str) -> Ordering {
    let (a, b) = (x.trim_start_matches('0'), y.trim_start_matches('0'));
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}

/// Natural order ("Teil 2" before "Teil 10") on the comparison form (the app's `naturalCompare`):
/// digit runs by value (equal values: the shorter spelling first), other runs by UTF-16 code units.
pub fn natural_compare(a: &str, b: &str) -> Ordering {
    let (na, nb) = (normalize_tag(a), normalize_tag(b));
    let (left, right) = (runs(&na), runs(&nb));
    for (x, y) in left.iter().zip(right.iter()) {
        if x == y {
            continue;
        }
        let x_digits = x.starts_with(|c: char| c.is_ascii_digit());
        let y_digits = y.starts_with(|c: char| c.is_ascii_digit());
        if x_digits && y_digits {
            let by_value = compare_numbers(x, y);
            if by_value != Ordering::Equal {
                return by_value;
            }
            return x.len().cmp(&y.len());
        }
        return x.encode_utf16().cmp(y.encode_utf16());
    }
    left.len().cmp(&right.len())
}

/// A file name for display: the last path component, cleaned (never a path).
pub fn display_name(path: &std::path::Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let cleaned = clean_text(&name, 255);
    if cleaned.is_empty() {
        "?".into()
    } else {
        cleaned
    }
}

/// File name without its extension (last fallback of a title).
pub fn base_name(name: &str) -> &str {
    match name.rfind('.') {
        Some(dot) if dot > 0 => &name[..dot],
        _ => name,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_text_follows_the_app() {
        assert_eq!(clean_text("  Ein\u{200b} Titel\n\nmit\tUmbruch \u{202e}", 500), "Ein Titel mit Umbruch");
        assert_eq!(clean_text("A\u{0301}", 500), "\u{00c1}");
        assert_eq!(clean_text("abc def", 5), "abc d");
        assert_eq!(clean_text("abcd  ef", 5), "abcd");
        assert_eq!(clean_text("\u{feff}x\u{00a0}\u{00a0}y", 10), "x y");
        assert_eq!(clean_tag("   "), None);
    }

    #[test]
    fn normalize_tag_unifies_marks() {
        assert_eq!(normalize_tag("  Über  den  „einen“ Gott – den Vater’s "), "über den \"einen\" gott - den vater's");
        assert_eq!(normalize_tag("A\u{2212}B\u{ff0d}C"), "a-b-c");
        assert_eq!(tag_match_key("Christliche Ethik", "Johannes Crell"), "christliche ethik\u{0}johannes crell");
    }

    #[test]
    fn natural_compare_matches_the_app_vectors() {
        assert_eq!(natural_compare("Teil 2", "Teil 10"), Ordering::Less);
        assert_eq!(natural_compare("Part 02", "Part 2"), Ordering::Greater);
        assert_eq!(natural_compare("Ä", "ä"), Ordering::Equal);
        assert_eq!(natural_compare("a", "a 1"), Ordering::Less);
        assert_eq!(natural_compare("99999999999999999999999 b", "100000000000000000000000 a"), Ordering::Less);
    }

    #[test]
    fn artist_candidates_skip_duplicates_and_blanks() {
        let tags = Tags { album_artist: Some("Johannes Crell".into()), artist: Some("johannes  crell".into()), ..Default::default() };
        assert_eq!(tags.artist_candidates(), vec!["Johannes Crell"]);
        let tags = Tags { album_artist: None, artist: Some("Johannes Crell".into()), ..Default::default() };
        assert_eq!(tags.artist_candidates(), vec!["Johannes Crell"]);
        assert_eq!(tags.artist_for_key(), Some("Johannes Crell"));
    }
}
