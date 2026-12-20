//! Decoding one part of a book: open with symphonia (the import's reader and codec registry),
//! seek sample-exactly, and hand out interleaved f32 chunks with their start in the part.
//!
//! Seeks stay cheap on long files: MP4, FLAC, Ogg and WAV jump through their indexes or compute
//! the place, Matroska uses its cues; an MP3 with a constant bitrate is placed by its byte position
//! (`SeekMode::Coarse`, within a frame for it), only a variable-bitrate MP3 is read frame by frame
//! from its start (`Accurate`; frame headers only, nothing is decoded).

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::codecs::CodecParameters;
use symphonia::core::errors::{Error as SymError, SeekErrorKind};
use symphonia::core::formats::{FormatReader, SeekMode, SeekTo, Track, TrackType};
use symphonia::core::units::{Time, Timestamp};

use super::super::probe::{codecs, open_reader};
use super::super::Container;

/// Why a part cannot be played.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeError {
    /// The file is gone (moved, deleted, a drive not mounted).
    Missing,
    /// The file no longer opens or decodes.
    Unreadable(String),
}

/// Decoded audio: interleaved samples and where they start in the part.
#[derive(Debug, Clone, PartialEq)]
pub struct Chunk {
    pub samples: Vec<f32>,
    pub rate: u32,
    pub channels: usize,
    /// Start in the part (ms).
    pub start_ms: f64,
}

impl Chunk {
    pub fn frames(&self) -> usize {
        self.samples.len() / self.channels.max(1)
    }

    pub fn end_ms(&self) -> f64 {
        self.start_ms + self.frames() as f64 * 1000.0 / f64::from(self.rate.max(1))
    }
}

/// Consecutive packets that may fail to decode before the part counts as unreadable.
const MAX_BAD_PACKETS: u32 = 50;
/// A seek that lands later than this behind its target (a reader without an index cannot go back)
/// opens the file again and seeks from its start.
const LATE_SEEK_MS: f64 = 250.0;
/// Bytes after an MP3's ID3v2 tag searched for the `Xing`/`VBRI` header of its first frame.
const MP3_HEAD_BYTES: usize = 8 * 1024;
/// A refused seek this close to the end of a track ends the part.
const END_SLACK_MS: f64 = 1_000.0;
/// Targets before this are found frame by frame also in a constant-bitrate MP3: there the byte
/// estimate (less one maximal frame) would start in the tags before the first frame and land a
/// frame late; reading the frames of the first seconds is cheap. 5 s hold a maximal frame (2,881
/// bytes) from 8 kbit/s on.
const COARSE_FROM_MS: u64 = 5_000;

pub struct PartDecoder {
    path: PathBuf,
    container: Container,
    reader: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track: Track,
    mode: SeekMode,
    /// After a seek: drop audio before this point (ms in the part).
    skip_to_ms: Option<f64>,
    /// A seek went past the end: the part is over.
    ended: bool,
    /// The reader came to the end of the file: a seek opens the file again (an MP4 reader cannot
    /// go on after its end).
    at_end: bool,
    scratch: Vec<f32>,
    bad: u32,
}

/// Whether an MP3 file has a constant bitrate with a known length: its first frame carries the
/// `Info` header (LAME and ffmpeg write it for constant bitrates, `Xing` or `VBRI` for variable
/// ones) with the exact frame count. Without a header the reader only estimates the length, and a
/// byte estimate would drift. A wrong "no" only makes seeking slower.
fn mp3_constant_bitrate(path: &Path) -> bool {
    let read = || -> std::io::Result<bool> {
        let mut f = File::open(path)?;
        let mut head = [0u8; 10];
        f.read_exact(&mut head)?;
        let mut start = 0u64;
        if &head[..3] == b"ID3" {
            let size = head[6..10].iter().fold(0u64, |a, &b| (a << 7) | u64::from(b & 0x7f));
            start = 10 + size + if head[5] & 0x10 != 0 { 10 } else { 0 };
        }
        f.seek(SeekFrom::Start(start))?;
        let mut buf = Vec::with_capacity(MP3_HEAD_BYTES);
        f.take(MP3_HEAD_BYTES as u64).read_to_end(&mut buf)?;
        let has = |tag: &[u8]| buf.windows(4).any(|w| w == tag);
        Ok(has(b"Info") && !has(b"Xing") && !has(b"VBRI"))
    };
    read().unwrap_or(false)
}

fn unreadable(e: impl std::fmt::Display) -> DecodeError {
    DecodeError::Unreadable(e.to_string())
}

impl PartDecoder {
    pub fn open(path: &Path, container: Container) -> Result<PartDecoder, DecodeError> {
        if !path.is_file() {
            return Err(DecodeError::Missing);
        }
        let reader = open_reader(path, container).map_err(unreadable)?;
        let track = reader.default_track(TrackType::Audio).ok_or_else(|| unreadable("no audio track"))?.clone();
        let Some(CodecParameters::Audio(params)) = &track.codec_params else { return Err(unreadable("no audio parameters")) };
        let decoder = codecs().make_audio_decoder(params, &AudioDecoderOptions::default()).map_err(unreadable)?;
        let mode = if container == Container::Mp3 && mp3_constant_bitrate(path) { SeekMode::Coarse } else { SeekMode::Accurate };
        Ok(PartDecoder { path: path.to_path_buf(), container, reader, decoder, track, mode, skip_to_ms: None, ended: false, at_end: false, scratch: Vec::new(), bad: 0 })
    }

    fn ms_of(&self, ts: i64) -> Option<f64> {
        let t = self.track.time_base?.calc_time(Timestamp::new(ts.max(0)))?;
        Some(t.as_secs_f64() * 1000.0)
    }

    /// Seeks to `ms` in the part; the next chunk starts exactly there. Returns that place (ms in
    /// the part): `ms`, or later when the reader cannot get there. At or after the end the part is
    /// over (a part shorter than its stored duration): the next read ends it.
    pub fn seek(&mut self, ms: u64) -> Result<u64, DecodeError> {
        if self.at_end {
            self.reopen()?;
        }
        let mut landed = self.seek_reader(ms)?;
        if landed.is_some_and(|at| at > ms as f64 + LATE_SEEK_MS) {
            if self.mode == SeekMode::Coarse && ms >= COARSE_FROM_MS {
                // The byte estimate overshot (the bitrate is not constant after all): frame by frame.
                self.mode = SeekMode::Accurate;
            } else {
                // A reader without an index (Matroska without cues) only goes forward: from the start.
                self.reopen()?;
            }
            landed = self.seek_reader(ms)?;
        }
        self.decoder.reset();
        self.ended = landed.is_none();
        let start = landed.map_or(ms as f64, |at| at.max(ms as f64));
        self.skip_to_ms = Some(start);
        Ok(start.round() as u64)
    }

    /// Opens the file again (the seek mode stays).
    fn reopen(&mut self) -> Result<(), DecodeError> {
        let mode = self.mode;
        *self = PartDecoder::open(&self.path, self.container)?;
        self.mode = mode;
        Ok(())
    }

    /// Moves the reader to `ms`: where it landed (ms in the part), none past the end.
    fn seek_reader(&mut self, ms: u64) -> Result<Option<f64>, DecodeError> {
        let time = Time::try_from_secs_f64(ms as f64 / 1000.0).ok_or_else(|| unreadable("seek target"))?;
        // Only the audio track moves: an MP4 reader asked for a time moves every track, and a
        // chapter or cover track that ends earlier refuses the whole seek.
        let to = |track: &Track| match track.time_base.and_then(|tb| tb.calc_timestamp(time)) {
            Some(ts) => SeekTo::Timestamp { ts, track_id: track.id },
            None => SeekTo::Time { time, track_id: Some(track.id) },
        };
        let mode = if ms < COARSE_FROM_MS { SeekMode::Accurate } else { self.mode };
        let mut result = self.reader.seek(mode, to(&self.track));
        if mode == SeekMode::Coarse && matches!(result, Err(SymError::SeekError(SeekErrorKind::Unseekable))) {
            // No length or duration to estimate the byte position: frame by frame after all.
            self.mode = SeekMode::Accurate;
            result = self.reader.seek(self.mode, to(&self.track));
        }
        match result {
            Ok(seeked) => Ok(Some(self.ms_of(seeked.actual_ts.get()).unwrap_or(ms as f64))),
            // Inside the track a refusal is the reader's (no index entry before the place): read
            // from the start up to it. At (or within a second of) its end the part is over.
            Err(SymError::SeekError(SeekErrorKind::OutOfRange)) => match self.end_ms() {
                Some(end) if ms as f64 + END_SLACK_MS < end => {
                    log::warn!("audiobook: the reader refused a seek inside the file; it reads from the start");
                    self.reopen()?;
                    Ok(Some(0.0))
                }
                _ => Ok(None),
            },
            Err(e) => Err(unreadable(e)),
        }
    }

    /// The end of the track (ms), as its container states it.
    fn end_ms(&self) -> Option<f64> {
        let d = self.track.duration?.get();
        Some(self.ms_of(self.track.start_ts.get().saturating_add(i64::try_from(d).ok()?))?)
    }

    /// The next chunk, or none at the end of the part.
    pub fn next(&mut self) -> Result<Option<Chunk>, DecodeError> {
        if self.ended {
            return Ok(None);
        }
        loop {
            let packet = match self.reader.next_packet() {
                Ok(Some(p)) => p,
                Ok(None) | Err(SymError::ResetRequired) => {
                    self.at_end = true;
                    return Ok(None);
                }
                Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                    self.at_end = true;
                    return Ok(None);
                }
                Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::NotFound => return Err(DecodeError::Missing),
                Err(e) => return Err(unreadable(e)),
            };
            if packet.track_id != self.track.id {
                continue;
            }
            let pts = packet.pts.get();
            let audio = match self.decoder.decode(&packet) {
                Ok(a) => a,
                Err(SymError::DecodeError(_)) | Err(SymError::IoError(_)) => {
                    self.bad += 1;
                    if self.bad > MAX_BAD_PACKETS {
                        return Err(unreadable("too many damaged packets"));
                    }
                    continue;
                }
                Err(e) => return Err(unreadable(e)),
            };
            self.bad = 0;
            let rate = audio.spec().rate();
            let channels = audio.spec().channels().count().max(1);
            self.scratch.clear();
            audio.copy_to_vec_interleaved(&mut self.scratch);
            if self.scratch.is_empty() || rate == 0 {
                continue;
            }
            let start_ms = self.ms_of(pts).unwrap_or(0.0);
            let mut chunk = Chunk { samples: std::mem::take(&mut self.scratch), rate, channels, start_ms };
            if let Some(skip) = self.skip_to_ms {
                if chunk.end_ms() <= skip {
                    self.scratch = chunk.samples;
                    continue;
                }
                if chunk.start_ms < skip {
                    let drop = (((skip - chunk.start_ms) * f64::from(rate) / 1000.0).round() as usize).min(chunk.frames());
                    chunk.samples.drain(..drop * channels);
                    chunk.start_ms = skip;
                }
                self.skip_to_ms = None;
            }
            if chunk.samples.is_empty() {
                continue;
            }
            return Ok(Some(chunk));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/audio").join(name)
    }

    fn decode_all(d: &mut PartDecoder) -> (f64, f64, usize) {
        let mut first = None;
        let mut end = 0.0;
        let mut chunks = 0;
        while let Some(c) = d.next().unwrap() {
            first.get_or_insert(c.start_ms);
            end = c.end_ms();
            chunks += 1;
        }
        (first.unwrap_or(-1.0), end, chunks)
    }

    #[test]
    fn every_format_decodes_to_its_end_and_seeks_exactly() {
        for (file, container, ms) in [
            ("chapters.m4b", Container::Mp4, 10_000.0),
            ("alac.m4a", Container::Mp4, 3_000.0),
            ("chapters.mp3", Container::Mp3, 10_000.0),
            ("no-xing.mp3", Container::Mp3, 12_000.0),
            ("vbr.mp3", Container::Mp3, 8_000.0),
            ("chapters.flac", Container::Flac, 7_000.0),
            ("chapters.ogg", Container::Ogg, 7_000.0),
            ("chapters.opus", Container::Ogg, 7_000.0),
            ("opus.webm", Container::Matroska, 3_000.0),
            ("pcm.wav", Container::Wav, 2_000.0),
        ] {
            let mut d = PartDecoder::open(&fixture(file), container).unwrap_or_else(|e| panic!("{file}: {e:?}"));
            let (start, end, chunks) = decode_all(&mut d);
            assert!(start.abs() < 1.0 && (end - ms).abs() < 150.0 && chunks > 0, "{file}: {start}..{end} in {chunks} chunks");
            // Read to its end, it starts again (a finished book played once more).
            assert_eq!(d.seek(0).unwrap(), 0, "{file}");
            let c = d.next().unwrap_or_else(|e| panic!("{file} after its end: {e:?}")).unwrap();
            assert!(c.start_ms.abs() < 0.5, "{file}: again from {}", c.start_ms);
            let mut d = PartDecoder::open(&fixture(file), container).unwrap();
            assert_eq!(d.seek(1_500).unwrap(), 1_500, "{file}");
            let c = d.next().unwrap().unwrap();
            assert!((c.start_ms - 1_500.0).abs() < 0.5, "{file}: seek landed at {}", c.start_ms);
            assert!(c.rate >= 8_000 && c.channels >= 1);
            // Back again (a reader without an index starts over).
            assert_eq!(d.seek(300).unwrap(), 300, "{file}");
            let c = d.next().unwrap().unwrap();
            assert!((c.start_ms - 300.0).abs() < 0.5, "{file}: seek back landed at {}", c.start_ms);
            // Past the end: the part is over; back from there it plays again.
            d.seek(ms as u64 + 5_000).unwrap();
            assert!(d.next().unwrap().is_none(), "{file}: past the end");
            assert_eq!(d.seek(1_000).unwrap(), 1_000, "{file}");
            let c = d.next().unwrap_or_else(|e| panic!("{file} back from past the end: {e:?}")).unwrap();
            assert!((c.start_ms - 1_000.0).abs() < 0.5, "{file}: back from past the end at {}", c.start_ms);
        }
    }

    #[test]
    fn an_mp4_seeks_its_audio_track_past_the_end_of_a_shorter_chapter_track() {
        // Chapter marks end at 6 s, the audio at 10 s.
        let mut d = PartDecoder::open(&fixture("short-chapter-track.m4b"), Container::Mp4).unwrap();
        assert_eq!(d.seek(8_000).unwrap(), 8_000);
        let c = d.next().unwrap().expect("audio after the last chapter mark");
        assert!((c.start_ms - 8_000.0).abs() < 0.5, "landed at {}", c.start_ms);
    }

    #[test]
    fn a_constant_bitrate_mp3_seeks_by_byte_position() {
        assert_eq!(PartDecoder::open(&fixture("satz-1.mp3"), Container::Mp3).unwrap().mode, SeekMode::Coarse);
        for (file, coarse) in [("chapters.mp3", true), ("no-xing.mp3", false), ("vbr.mp3", false)] {
            let mut d = PartDecoder::open(&fixture(file), Container::Mp3).unwrap();
            assert_eq!(d.mode == SeekMode::Coarse, coarse, "{file}");
            // From 5 s on by the byte estimate (constant bitrate with `Info`), otherwise frame by
            // frame: it lands on the target.
            let at = d.seek(6_000).unwrap();
            let c = d.next().unwrap().unwrap();
            assert!(at == 6_000 && (c.start_ms - 6_000.0).abs() < 0.5, "{file}: {at} / {}", c.start_ms);
            // The first seconds frame by frame, also back from later.
            assert_eq!(d.seek(0).unwrap(), 0, "{file}");
            assert!(d.next().unwrap().unwrap().start_ms.abs() < 0.5, "{file}");
        }
        assert_eq!(PartDecoder::open(&fixture("chapters.m4b"), Container::Mp4).unwrap().mode, SeekMode::Accurate);
    }

    #[test]
    fn a_missing_file_says_so() {
        assert_eq!(PartDecoder::open(&fixture("gone.mp3"), Container::Mp3).err(), Some(DecodeError::Missing));
        assert!(matches!(PartDecoder::open(&fixture("fake.mp3"), Container::Mp3), Err(DecodeError::Unreadable(_))));
    }
}
