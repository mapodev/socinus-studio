//! Fragmented MP4 for the recording of the program (1.0.0 package K, `docs/livestream/PLAN.md`
//! §6.4 "Recording"): an init segment (`ftyp` + `moov` with `mvex`), then one `moof` + `mdat`
//! per fragment. A file cut off after any fragment (crash, power loss, `kill -9`) still plays up to
//! that fragment; a cleanly closed file also gets its duration (`mehd`) and a random-access index
//! (`mfra`).
//!
//! Our own writer (a few hundred lines, no dependency): the samples are the H.264 access units and
//! AAC frames WebCodecs already encoded for the stream (avcC with 4-byte NAL lengths, raw AAC), so
//! nothing is re-encoded. Boxes per ISO/IEC 14496-12 (`moov`, `moof`, `mfra`), 14496-15 (`avc1`,
//! `avcC`) and 14496-14 (`mp4a`, `esds`).
//!
//! Track 1 is the video (timescale 90 kHz), track 2 the audio (timescale = sample rate). Times are
//! decode times; WebCodecs' H.264 encoders do not reorder frames (`session.rs`), so presentation
//! time = decode time and no composition offsets are written.

/// Track id of the video.
pub const VIDEO_TRACK: u32 = 1;
/// Track id of the audio.
pub const AUDIO_TRACK: u32 = 2;
/// Timescale of the video track (the MPEG convention; 3000 ticks per frame at 30 fps).
pub const VIDEO_TIMESCALE: u32 = 90_000;
/// Timescale of the movie (`mvhd`, `mehd`): milliseconds.
pub const MOVIE_TIMESCALE: u32 = 1000;
/// Samples of one AAC-LC frame.
pub const AAC_FRAME_SAMPLES: u32 = 1024;

/// Sample flags (`trun`): a sync sample that depends on no other, and a non-sync sample.
const FLAGS_SYNC: u32 = 0x0200_0000;
const FLAGS_NON_SYNC: u32 = 0x0101_0000;

/// The video track: its decoder configuration and display size.
#[derive(Debug, Clone, PartialEq)]
pub struct Video {
    /// AVCDecoderConfigurationRecord (`VideoEncoder`'s `decoderConfig.description`).
    pub avcc: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// The audio track: AAC-LC.
#[derive(Debug, Clone, PartialEq)]
pub struct Audio {
    /// Bare AudioSpecificConfig.
    pub asc: Vec<u8>,
    pub sample_rate: u32,
    pub channels: u16,
    pub kbps: u32,
}

/// An init segment and where the duration of `mehd` sits in it (patched when the file closes).
#[derive(Debug, Clone)]
pub struct Init {
    pub bytes: Vec<u8>,
    /// Byte offset of `mehd`'s 64-bit `fragment_duration` (movie timescale).
    pub duration_at: usize,
}

/// One sample of a fragment: its bytes lie in the run's data, in order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sample {
    pub duration: u32,
    pub size: u32,
    pub sync: bool,
}

/// The samples of one track in a fragment.
#[derive(Debug, Clone, Copy)]
pub struct Run<'a> {
    pub track: u32,
    /// Decode time of the first sample (track timescale).
    pub base_time: u64,
    pub samples: &'a [Sample],
    pub data: &'a [u8],
}

fn boxed(out: &mut Vec<u8>, kind: &[u8; 4], body: impl FnOnce(&mut Vec<u8>)) {
    let start = out.len();
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(kind);
    body(out);
    let size = u32::try_from(out.len() - start).expect("box under 4 GB");
    out[start..start + 4].copy_from_slice(&size.to_be_bytes());
}

fn full(out: &mut Vec<u8>, kind: &[u8; 4], version: u8, flags: u32, body: impl FnOnce(&mut Vec<u8>)) {
    boxed(out, kind, |o| {
        o.extend_from_slice(&((u32::from(version) << 24) | (flags & 0x00FF_FFFF)).to_be_bytes());
        body(o);
    });
}

fn u16be(o: &mut Vec<u8>, v: u16) {
    o.extend_from_slice(&v.to_be_bytes());
}

fn u32be(o: &mut Vec<u8>, v: u32) {
    o.extend_from_slice(&v.to_be_bytes());
}

fn u64be(o: &mut Vec<u8>, v: u64) {
    o.extend_from_slice(&v.to_be_bytes());
}

/// The unity matrix of `mvhd` and `tkhd`.
fn matrix(o: &mut Vec<u8>) {
    for v in [0x0001_0000u32, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000] {
        u32be(o, v);
    }
}

/// `ftyp`: ISO base media with fragments (`iso6`), AVC and MP4 brands.
fn ftyp(o: &mut Vec<u8>) {
    boxed(o, b"ftyp", |o| {
        o.extend_from_slice(b"isom");
        u32be(o, 0x200);
        for brand in [b"isom", b"iso6", b"avc1", b"mp41"] {
            o.extend_from_slice(brand);
        }
    });
}

fn mvhd(o: &mut Vec<u8>, next_track: u32) {
    full(o, b"mvhd", 0, 0, |o| {
        u32be(o, 0); // creation time
        u32be(o, 0); // modification time
        u32be(o, MOVIE_TIMESCALE);
        u32be(o, 0); // duration: in the fragments (`mehd`)
        u32be(o, 0x0001_0000); // rate 1.0
        u16be(o, 0x0100); // volume 1.0
        o.extend_from_slice(&[0; 10]);
        matrix(o);
        o.extend_from_slice(&[0; 24]); // pre_defined
        u32be(o, next_track);
    });
}

fn tkhd(o: &mut Vec<u8>, track: u32, audio: bool, width: u32, height: u32) {
    // Enabled, in the movie.
    full(o, b"tkhd", 0, 0x3, |o| {
        u32be(o, 0);
        u32be(o, 0);
        u32be(o, track);
        u32be(o, 0); // reserved
        u32be(o, 0); // duration
        o.extend_from_slice(&[0; 8]);
        u16be(o, 0); // layer
        u16be(o, 0); // alternate group
        u16be(o, if audio { 0x0100 } else { 0 });
        u16be(o, 0);
        matrix(o);
        u32be(o, width << 16);
        u32be(o, height << 16);
    });
}

fn mdhd(o: &mut Vec<u8>, timescale: u32) {
    full(o, b"mdhd", 0, 0, |o| {
        u32be(o, 0);
        u32be(o, 0);
        u32be(o, timescale);
        u32be(o, 0);
        u16be(o, 0x55C4); // language "und"
        u16be(o, 0);
    });
}

fn hdlr(o: &mut Vec<u8>, kind: &[u8; 4], name: &str) {
    full(o, b"hdlr", 0, 0, |o| {
        u32be(o, 0);
        o.extend_from_slice(kind);
        o.extend_from_slice(&[0; 12]);
        o.extend_from_slice(name.as_bytes());
        o.push(0);
    });
}

fn dinf(o: &mut Vec<u8>) {
    boxed(o, b"dinf", |o| {
        full(o, b"dref", 0, 0, |o| {
            u32be(o, 1);
            // Media data in this file.
            full(o, b"url ", 0, 1, |_| {});
        });
    });
}

/// `stbl` with the sample entry and empty tables: the samples are in the fragments.
fn stbl(o: &mut Vec<u8>, entry: impl FnOnce(&mut Vec<u8>)) {
    boxed(o, b"stbl", |o| {
        full(o, b"stsd", 0, 0, |o| {
            u32be(o, 1);
            entry(o);
        });
        full(o, b"stts", 0, 0, |o| u32be(o, 0));
        full(o, b"stsc", 0, 0, |o| u32be(o, 0));
        full(o, b"stsz", 0, 0, |o| {
            u32be(o, 0);
            u32be(o, 0);
        });
        full(o, b"stco", 0, 0, |o| u32be(o, 0));
    });
}

fn avc1(o: &mut Vec<u8>, v: &Video) {
    boxed(o, b"avc1", |o| {
        o.extend_from_slice(&[0; 6]);
        u16be(o, 1); // data reference index
        o.extend_from_slice(&[0; 16]); // pre_defined, reserved
        u16be(o, v.width.min(u32::from(u16::MAX)) as u16);
        u16be(o, v.height.min(u32::from(u16::MAX)) as u16);
        u32be(o, 0x0048_0000); // 72 dpi
        u32be(o, 0x0048_0000);
        u32be(o, 0);
        u16be(o, 1); // frame count
        let name = b"Socinus Studio";
        let mut compressor = [0u8; 32];
        compressor[0] = name.len() as u8;
        compressor[1..=name.len()].copy_from_slice(name);
        o.extend_from_slice(&compressor);
        u16be(o, 0x0018); // depth
        o.extend_from_slice(&(-1i16).to_be_bytes());
        boxed(o, b"avcC", |o| o.extend_from_slice(&v.avcc));
    });
}

/// Length of an MPEG-4 descriptor (14496-1 expandable size, 4 bytes so it is never re-laid out).
fn descriptor(o: &mut Vec<u8>, tag: u8, body: &[u8]) {
    let n = u32::try_from(body.len()).expect("small descriptor");
    o.push(tag);
    o.extend_from_slice(&[0x80 | ((n >> 21) & 0x7F) as u8, 0x80 | ((n >> 14) & 0x7F) as u8, 0x80 | ((n >> 7) & 0x7F) as u8, (n & 0x7F) as u8]);
    o.extend_from_slice(body);
}

fn mp4a(o: &mut Vec<u8>, a: &Audio) {
    boxed(o, b"mp4a", |o| {
        o.extend_from_slice(&[0; 6]);
        u16be(o, 1);
        o.extend_from_slice(&[0; 8]);
        u16be(o, a.channels);
        u16be(o, 16); // sample size
        u32be(o, 0);
        // 16.16 fixed point; 48 kHz and 44.1 kHz fit in 16 bits.
        u32be(o, a.sample_rate.min(u32::from(u16::MAX)) << 16);
        full(o, b"esds", 0, 0, |o| {
            let bitrate = a.kbps.saturating_mul(1000);
            let mut config = vec![0x40, 0x15]; // AAC (14496-3), audio stream
            config.extend_from_slice(&[0, 0x18, 0]); // buffer size: 6 KB
            config.extend_from_slice(&bitrate.to_be_bytes()); // max
            config.extend_from_slice(&bitrate.to_be_bytes()); // average
            descriptor(&mut config, 0x05, &a.asc);
            let mut es = vec![0, AUDIO_TRACK as u8, 0]; // ES_ID, flags
            descriptor(&mut es, 0x04, &config);
            descriptor(&mut es, 0x06, &[0x02]); // SLConfig: MP4
            descriptor(o, 0x03, &es);
        });
    });
}

fn trex(o: &mut Vec<u8>, track: u32) {
    full(o, b"trex", 0, 0, |o| {
        u32be(o, track);
        u32be(o, 1); // sample description index
        u32be(o, 0);
        u32be(o, 0);
        u32be(o, 0);
    });
}

/// `ftyp` + `moov` for a video track and, when known, an audio track.
pub fn init_segment(video: &Video, audio: Option<&Audio>) -> Init {
    let mut o = Vec::with_capacity(1024);
    ftyp(&mut o);
    let mut duration_at = 0;
    boxed(&mut o, b"moov", |o| {
        mvhd(o, if audio.is_some() { AUDIO_TRACK + 1 } else { VIDEO_TRACK + 1 });
        boxed(o, b"trak", |o| {
            tkhd(o, VIDEO_TRACK, false, video.width, video.height);
            boxed(o, b"mdia", |o| {
                mdhd(o, VIDEO_TIMESCALE);
                hdlr(o, b"vide", "Socinus Studio video");
                boxed(o, b"minf", |o| {
                    full(o, b"vmhd", 0, 1, |o| o.extend_from_slice(&[0; 8]));
                    dinf(o);
                    stbl(o, |o| avc1(o, video));
                });
            });
        });
        if let Some(a) = audio {
            boxed(o, b"trak", |o| {
                tkhd(o, AUDIO_TRACK, true, 0, 0);
                boxed(o, b"mdia", |o| {
                    mdhd(o, a.sample_rate);
                    hdlr(o, b"soun", "Socinus Studio audio");
                    boxed(o, b"minf", |o| {
                        full(o, b"smhd", 0, 0, |o| o.extend_from_slice(&[0; 4]));
                        dinf(o);
                        stbl(o, |o| mp4a(o, a));
                    });
                });
            });
        }
        boxed(o, b"mvex", |o| {
            full(o, b"mehd", 1, 0, |o| {
                duration_at = o.len();
                u64be(o, 0);
            });
            trex(o, VIDEO_TRACK);
            if audio.is_some() {
                trex(o, AUDIO_TRACK);
            }
        });
    });
    Init { bytes: o, duration_at }
}

/// One fragment: `moof` (sequence number `sequence`, one `traf` per non-empty run, in order) and
/// `mdat` with the runs' data in the same order.
pub fn fragment(sequence: u32, runs: &[Run<'_>]) -> Vec<u8> {
    let runs: Vec<&Run<'_>> = runs.iter().filter(|r| !r.samples.is_empty()).collect();
    let data_len: usize = runs.iter().map(|r| r.data.len()).sum();
    let mut o = Vec::with_capacity(256 + runs.iter().map(|r| r.samples.len() * 12).sum::<usize>() + data_len);
    let mut offsets = Vec::with_capacity(runs.len());
    boxed(&mut o, b"moof", |o| {
        full(o, b"mfhd", 0, 0, |o| u32be(o, sequence));
        for r in &runs {
            boxed(o, b"traf", |o| {
                // default-base-is-moof: data offsets count from the start of this `moof`.
                full(o, b"tfhd", 0, 0x02_0000, |o| u32be(o, r.track));
                full(o, b"tfdt", 1, 0, |o| u64be(o, r.base_time));
                // data offset, sample duration, size and flags present.
                full(o, b"trun", 0, 0x00_0701, |o| {
                    u32be(o, r.samples.len() as u32);
                    offsets.push(o.len());
                    u32be(o, 0);
                    for s in r.samples {
                        u32be(o, s.duration);
                        u32be(o, s.size);
                        u32be(o, if s.sync { FLAGS_SYNC } else { FLAGS_NON_SYNC });
                    }
                });
            });
        }
    });
    let mut at = o.len() + 8;
    for (r, pos) in runs.iter().zip(offsets) {
        o[pos..pos + 4].copy_from_slice(&(at as u32).to_be_bytes());
        at += r.data.len();
    }
    let mdat_size = u32::try_from(8 + data_len).expect("fragment under 4 GB");
    u32be(&mut o, mdat_size);
    o.extend_from_slice(b"mdat");
    for r in &runs {
        o.extend_from_slice(r.data);
    }
    o
}

/// A random-access point for `mfra`: a fragment whose video starts with a sync sample.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RandomAccess {
    /// Decode time of the sync sample (video timescale).
    pub time: u64,
    /// File offset of the fragment's `moof`.
    pub moof_offset: u64,
}

/// `mfra` with one `tfra` for the video track (the video `traf` is the first of each fragment).
pub fn mfra(points: &[RandomAccess]) -> Vec<u8> {
    let mut o = Vec::with_capacity(32 + points.len() * 19);
    boxed(&mut o, b"mfra", |o| {
        full(o, b"tfra", 1, 0, |o| {
            u32be(o, VIDEO_TRACK);
            u32be(o, 0); // traf, trun and sample numbers in one byte each
            u32be(o, points.len() as u32);
            for p in points {
                u64be(o, p.time);
                u64be(o, p.moof_offset);
                o.extend_from_slice(&[1, 1, 1]);
            }
        });
        let size = o.len() + 16; // this `mfro` included
        full(o, b"mfro", 0, 0, |o| u32be(o, size as u32));
    });
    o
}

/// Display size from the first SPS of an avcC (cropping applied); `None` when it cannot be read.
pub fn avcc_size(avcc: &[u8]) -> Option<(u32, u32)> {
    if avcc.len() < 8 || avcc[0] != 1 || avcc[5] & 0x1F == 0 {
        return None;
    }
    let len = usize::from(u16::from_be_bytes([avcc[6], avcc[7]]));
    let sps = avcc.get(8..8 + len)?;
    sps_size(sps)
}

/// RBSP of a NAL unit without its header byte (emulation prevention bytes removed).
fn rbsp(nal: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(nal.len());
    let mut zeros = 0;
    for &b in nal.iter().skip(1) {
        if zeros >= 2 && b == 3 {
            zeros = 0;
            continue;
        }
        zeros = if b == 0 { zeros + 1 } else { 0 };
        out.push(b);
    }
    out
}

struct Bits<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Bits<'_> {
    fn bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.pos / 8)?;
        let v = (byte >> (7 - self.pos % 8)) & 1;
        self.pos += 1;
        Some(u32::from(v))
    }

    fn bits(&mut self, n: u32) -> Option<u32> {
        (0..n).try_fold(0u32, |acc, _| Some((acc << 1) | self.bit()?))
    }

    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some(((1u64 << zeros) - 1 + u64::from(self.bits(zeros)?)) as u32)
    }

    fn se(&mut self) -> Option<i32> {
        let k = self.ue()?;
        let v = k.div_ceil(2) as i32;
        Some(if k % 2 == 1 { v } else { -v })
    }
}

/// Width and height of an H.264 sequence parameter set (ITU-T H.264 §7.3.2.1.1).
pub fn sps_size(sps: &[u8]) -> Option<(u32, u32)> {
    if sps.first()? & 0x1F != 7 {
        return None;
    }
    let data = rbsp(sps);
    let mut b = Bits { data: &data, pos: 0 };
    let profile = b.bits(8)?;
    b.bits(16)?; // constraint flags, level
    b.ue()?; // seq_parameter_set_id
    let mut chroma = 1;
    let mut separate_planes = false;
    if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135) {
        chroma = b.ue()?;
        if chroma == 3 {
            separate_planes = b.bit()? == 1;
        }
        b.ue()?; // bit depth luma
        b.ue()?; // bit depth chroma
        b.bit()?; // qpprime_y_zero_transform_bypass
        if b.bit()? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if b.bit()? == 1 {
                    let size = if i < 6 { 16 } else { 64 };
                    let (mut last, mut next) = (8i32, 8i32);
                    for _ in 0..size {
                        if next != 0 {
                            // delta_scale is -128..=127; a broken SPS must not overflow.
                            next = (last + b.se()?.clamp(-128, 127) + 256) % 256;
                        }
                        if next != 0 {
                            last = next;
                        }
                    }
                }
            }
        }
    }
    b.ue()?; // log2_max_frame_num_minus4
    match b.ue()? {
        0 => {
            b.ue()?;
        }
        1 => {
            b.bit()?;
            b.se()?;
            b.se()?;
            for _ in 0..b.ue()?.min(255) {
                b.se()?;
            }
        }
        _ => {}
    }
    b.ue()?; // max_num_ref_frames
    b.bit()?; // gaps_in_frame_num_value_allowed
    let width_mbs = b.ue()?.checked_add(1)?;
    let height_units = b.ue()?.checked_add(1)?;
    let frame_mbs_only = b.bit()?;
    if frame_mbs_only == 0 {
        b.bit()?; // mb_adaptive_frame_field
    }
    b.bit()?; // direct_8x8_inference
    let (mut left, mut right, mut top, mut bottom) = (0, 0, 0, 0);
    if b.bit()? == 1 {
        left = b.ue()?;
        right = b.ue()?;
        top = b.ue()?;
        bottom = b.ue()?;
    }
    let (sub_w, sub_h) = match (chroma, separate_planes) {
        (0, _) | (3, true) => (1, 1),
        (1, _) => (2, 2),
        (2, _) => (2, 1),
        _ => (1, 1),
    };
    let crop_x = sub_w;
    let crop_y = sub_h * (2 - frame_mbs_only);
    // Checked: the values come from the encoder, but a broken SPS must give `None`, not a panic.
    let width = width_mbs.checked_mul(16)?.checked_sub(left.checked_add(right)?.checked_mul(crop_x)?)?;
    let height = height_units.checked_mul(16 * (2 - frame_mbs_only))?.checked_sub(top.checked_add(bottom)?.checked_mul(crop_y)?)?;
    (width > 0 && height > 0 && width <= 16_384 && height <= 16_384).then_some((width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Writes bits MSB first (test SPS).
    #[derive(Default)]
    struct BitWriter {
        bytes: Vec<u8>,
        n: usize,
    }
    impl BitWriter {
        fn bit(&mut self, b: u32) {
            if self.n.is_multiple_of(8) {
                self.bytes.push(0);
            }
            if b != 0 {
                *self.bytes.last_mut().unwrap() |= 0x80 >> (self.n % 8);
            }
            self.n += 1;
        }
        fn bits(&mut self, v: u64, n: u32) {
            (0..n).rev().for_each(|i| self.bit(((v >> i) & 1) as u32));
        }
        fn ue(&mut self, v: u64) {
            let len = 64 - (v + 1).leading_zeros();
            self.bits(0, len - 1);
            self.bits(v + 1, len);
        }
    }

    #[test]
    fn a_broken_sps_gives_none_instead_of_overflowing() {
        // Baseline profile, then the largest values Exp-Golomb can hold for the frame size and
        // the cropping (QA 2026-12-19: debug builds panicked on `+ 1` and `* 16`).
        let sps = |width_minus1: u64, crop: u64| {
            let mut w = BitWriter::default();
            w.bits(0x67, 8);
            w.bits(66, 8);
            w.bits(0, 16);
            w.ue(0); // sps id
            w.ue(0); // log2_max_frame_num_minus4
            w.ue(2); // pic_order_cnt_type
            w.ue(1); // max_num_ref_frames
            w.bit(0); // gaps
            w.ue(width_minus1);
            w.ue(44); // height in map units - 1
            w.bit(1); // frame_mbs_only
            w.bit(1); // direct_8x8
            w.bit(1); // cropping
            for _ in 0..4 {
                w.ue(crop);
            }
            w.bit(1);
            w.bytes
        };
        assert_eq!(sps_size(&sps(79, 0)), Some((1280, 720)));
        assert_eq!(sps_size(&sps(u64::from(u32::MAX) - 1, 0)), None);
        assert_eq!(sps_size(&sps(79, u64::from(u32::MAX) - 1)), None);
    }
    use crate::live::flv::tests::AVCC;

    /// Top-level boxes: (type, size).
    fn boxes(bytes: &[u8]) -> Vec<(String, usize)> {
        let mut out = Vec::new();
        let mut pos = 0;
        while pos + 8 <= bytes.len() {
            let size = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
            out.push((String::from_utf8_lossy(&bytes[pos + 4..pos + 8]).into_owned(), size));
            assert!(size >= 8, "box size");
            pos += size;
        }
        assert_eq!(pos, bytes.len(), "boxes fill the buffer exactly");
        out
    }

    /// The body of the first box `path` (nested types) in `bytes`.
    fn find<'a>(bytes: &'a [u8], path: &[&str]) -> Option<&'a [u8]> {
        let mut cur = bytes;
        for (depth, want) in path.iter().enumerate() {
            let mut pos = 0;
            let mut found = None;
            while pos + 8 <= cur.len() {
                let size = u32::from_be_bytes(cur[pos..pos + 4].try_into().unwrap()) as usize;
                if &cur[pos + 4..pos + 8] == want.as_bytes() {
                    found = Some(&cur[pos + 8..pos + size]);
                    break;
                }
                pos += size.max(8);
            }
            cur = found?;
            // Containers holding entries after a header: `stsd` (full box + count).
            if *want == "stsd" && depth + 1 < path.len() {
                cur = &cur[8..];
            }
        }
        Some(cur)
    }

    fn audio() -> Audio {
        Audio { asc: vec![0x11, 0x90], sample_rate: 48_000, channels: 2, kbps: 160 }
    }

    #[test]
    fn sps_sizes() {
        assert_eq!(avcc_size(&AVCC), Some((1280, 720)));
        assert_eq!(avcc_size(&[1, 2, 3]), None);
        assert_eq!(avcc_size(&AVCC[..12]), None, "SPS cut off");
        // 1920×1080 from x264 (High; 68 macroblock rows, the last 8 lines cropped).
        let x264 = [0x67, 0x64, 0x00, 0x28, 0xAC, 0xB2, 0x00, 0xF0, 0x04, 0x4F, 0xCB, 0x80, 0x88, 0x00, 0x00, 0x03, 0x00, 0x08, 0x00, 0x00, 0x03, 0x01, 0xE0, 0x78, 0xC1, 0x92, 0x40];
        assert_eq!(sps_size(&x264), Some((1920, 1080)));
        // 1080×1920 from VideoToolbox (the Mac's encoder behind WebKit's `VideoEncoder`; 8 columns cropped).
        let vt = [0x27, 0x64, 0x00, 0x28, 0xAC, 0x56, 0x80, 0x44, 0x03, 0xC7, 0x97, 0x40];
        assert_eq!(sps_size(&vt), Some((1080, 1920)));
        assert_eq!(sps_size(&[0x68, 0xEE]), None, "a PPS is no SPS");
    }

    #[test]
    fn init_segment_layout() {
        let video = Video { avcc: AVCC.to_vec(), width: 1280, height: 720 };
        let init = init_segment(&video, Some(&audio()));
        let top = boxes(&init.bytes);
        assert_eq!(top.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>(), ["ftyp", "moov"]);
        let moov = find(&init.bytes, &["moov"]).unwrap();
        let traks: Vec<_> = boxes(moov).into_iter().map(|(t, _)| t).collect();
        assert_eq!(traks, ["mvhd", "trak", "trak", "mvex"]);
        let avcc = find(&init.bytes, &["moov", "trak", "mdia", "minf", "stbl", "stsd", "avc1"]).unwrap();
        assert_eq!(u16::from_be_bytes([avcc[24], avcc[25]]), 1280);
        assert_eq!(u16::from_be_bytes([avcc[26], avcc[27]]), 720);
        assert!(avcc.windows(AVCC.len()).any(|w| w == AVCC), "avcC carries the record as given");
        let mehd = find(&init.bytes, &["moov", "mvex", "mehd"]).unwrap();
        assert_eq!(mehd, &[1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "version 1, duration 0 until closed");
        assert_eq!(&init.bytes[init.duration_at..init.duration_at + 8], &[0; 8]);
        // The esds holds the AudioSpecificConfig in a DecoderSpecificInfo (tag 5).
        let esds_at = init.bytes.windows(4).position(|w| w == b"esds").unwrap();
        let tail = &init.bytes[esds_at..];
        let dsi = tail.windows(6).position(|w| w == [0x05, 0x80, 0x80, 0x80, 0x02, 0x11]).unwrap();
        assert_eq!(tail[dsi + 6], 0x90);
        // Without audio: one track, the next track id follows the video.
        let video_only = init_segment(&video, None);
        let moov = find(&video_only.bytes, &["moov"]).unwrap();
        assert_eq!(boxes(moov).into_iter().map(|(t, _)| t).collect::<Vec<_>>(), ["mvhd", "trak", "mvex"]);
        let mvhd = find(&video_only.bytes, &["moov", "mvhd"]).unwrap();
        assert_eq!(&mvhd[mvhd.len() - 4..], &2u32.to_be_bytes());
    }

    #[test]
    fn fragment_offsets_point_at_the_samples() {
        let v = [Sample { duration: 3000, size: 3, sync: true }, Sample { duration: 3000, size: 2, sync: false }];
        let a = [Sample { duration: 1024, size: 4, sync: true }];
        let frag = fragment(7, &[Run { track: VIDEO_TRACK, base_time: 90_000, samples: &v, data: &[1, 2, 3, 4, 5] }, Run { track: AUDIO_TRACK, base_time: 48_000, samples: &a, data: &[9, 9, 9, 9] }, Run { track: 3, base_time: 0, samples: &[], data: &[] }]);
        let top = boxes(&frag);
        assert_eq!(top.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>(), ["moof", "mdat"]);
        let moof_len = top[0].1;
        let moof = find(&frag, &["moof"]).unwrap();
        assert_eq!(boxes(moof).into_iter().map(|(t, _)| t).collect::<Vec<_>>(), ["mfhd", "traf", "traf"], "empty runs get no traf");
        assert_eq!(&find(&frag, &["moof", "mfhd"]).unwrap()[4..], &7u32.to_be_bytes());
        let tfdt = find(&frag, &["moof", "traf", "tfdt"]).unwrap();
        assert_eq!(&tfdt[4..], &90_000u64.to_be_bytes());
        let trun = find(&frag, &["moof", "traf", "trun"]).unwrap();
        assert_eq!(u32::from_be_bytes(trun[4..8].try_into().unwrap()), 2);
        let offset = u32::from_be_bytes(trun[8..12].try_into().unwrap()) as usize;
        assert_eq!(offset, moof_len + 8);
        assert_eq!(&frag[offset..offset + 5], &[1, 2, 3, 4, 5]);
        assert_eq!(&trun[12..24], &[0, 0, 0x0B, 0xB8, 0, 0, 0, 3, 0x02, 0, 0, 0], "duration, size, sync flags");
        assert_eq!(&trun[32..36], &[0x01, 0x01, 0, 0], "a non-sync sample");
        // The audio run follows the video data.
        let second_traf = &moof[moof.windows(4).rposition(|w| w == b"traf").unwrap() - 4..];
        let trun = find(second_traf, &["traf", "trun"]).unwrap();
        let offset = u32::from_be_bytes(trun[8..12].try_into().unwrap()) as usize;
        assert_eq!(&frag[offset..offset + 4], &[9, 9, 9, 9]);
    }

    #[test]
    fn mfra_indexes_the_fragments() {
        let m = mfra(&[RandomAccess { time: 0, moof_offset: 700 }, RandomAccess { time: 180_000, moof_offset: 9000 }]);
        assert_eq!(boxes(&m), vec![("mfra".to_string(), m.len())]);
        let mfro = find(&m, &["mfra", "mfro"]).unwrap();
        assert_eq!(&mfro[4..], &(m.len() as u32).to_be_bytes(), "mfro names the size of the whole mfra");
        let tfra = find(&m, &["mfra", "tfra"]).unwrap();
        assert_eq!(u32::from_be_bytes(tfra[12..16].try_into().unwrap()), 2);
        assert_eq!(&tfra[16..32], &[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x02, 0xBC]);
    }
}
