//! Integration test against a real RTMP server (W1): FFmpeg listens as the server
//! (`ffmpeg -listen 1 -i rtmp://…`), the session publishes real H.264 + AAC to it and `ffprobe`
//! checks what arrived (codecs, size, key-frame interval, A/V start offset).
//!
//! The recording (package K) is checked the same way: the packets of a session without
//! destinations go into fragmented MP4, which `ffprobe` reads and `ffmpeg` decodes.
//!
//! Ignored by default (needs `ffmpeg` and `ffprobe` with libx264 on the PATH):
//! `cargo test --lib live::ffmpeg_tests -- --ignored --nocapture`

use std::net::TcpListener;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use super::flv::StreamMeta;
use super::record::{AudioSpec, FileSpec, RecordSpec, Recording};
use super::rtmp::Target;
use super::session::{DestinationSpec, Hooks, OutputFormat, OutputSpec, Session, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO, TRACK_VIDEO_LANDSCAPE};

const FPS: i64 = 30;
const SECONDS: i64 = 6;

fn run(cmd: &mut Command) -> Vec<u8> {
    let out = cmd.output().expect("ffmpeg/ffprobe must be installed for this test");
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    out.stdout
}

/// NAL units of an Annex-B stream (start codes 00 00 01 / 00 00 00 01).
fn nal_units(bytes: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        if bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    starts
        .iter()
        .enumerate()
        .map(|(k, &s)| {
            let mut end = starts.get(k + 1).map_or(bytes.len(), |n| n - 3);
            while end > s && bytes[end - 1] == 0 {
                end -= 1;
            }
            &bytes[s..end]
        })
        .collect()
}

/// avcC from one SPS and one PPS, 4-byte NAL lengths (as `VideoEncoder` describes it).
fn avcc(sps: &[u8], pps: &[u8]) -> Vec<u8> {
    let mut v = vec![1, sps[1], sps[2], sps[3], 0xFF, 0xE1];
    v.extend_from_slice(&(sps.len() as u16).to_be_bytes());
    v.extend_from_slice(sps);
    v.push(1);
    v.extend_from_slice(&(pps.len() as u16).to_be_bytes());
    v.extend_from_slice(pps);
    v
}

/// Access units (split at access unit delimiters) as length-prefixed NAL units + key flag.
fn access_units(nals: &[&[u8]]) -> (Vec<u8>, Vec<(Vec<u8>, bool)>) {
    let sps = nals.iter().find(|n| n[0] & 0x1F == 7).expect("SPS");
    let pps = nals.iter().find(|n| n[0] & 0x1F == 8).expect("PPS");
    let mut units = Vec::new();
    let mut cur: Vec<u8> = Vec::new();
    let mut key = false;
    for n in nals {
        match n[0] & 0x1F {
            9 => {
                if !cur.is_empty() {
                    units.push((std::mem::take(&mut cur), key));
                }
                key = false;
            }
            7 | 8 | 6 => {}
            t => {
                key |= t == 5;
                cur.extend_from_slice(&(n.len() as u32).to_be_bytes());
                cur.extend_from_slice(n);
            }
        }
    }
    if !cur.is_empty() {
        units.push((cur, key));
    }
    (avcc(sps, pps), units)
}

/// Raw AAC frames of an ADTS stream and the AudioSpecificConfig.
fn adts_frames(bytes: &[u8]) -> (Vec<u8>, Vec<&[u8]>) {
    let mut frames = Vec::new();
    let mut asc = Vec::new();
    let mut i = 0;
    while i + 7 <= bytes.len() {
        assert_eq!((bytes[i], bytes[i + 1] & 0xF0), (0xFF, 0xF0), "ADTS sync");
        let protection_absent = bytes[i + 1] & 1 == 1;
        let profile = (bytes[i + 2] >> 6) + 1;
        let sr = (bytes[i + 2] >> 2) & 0x0F;
        let ch = ((bytes[i + 2] & 1) << 2) | (bytes[i + 3] >> 6);
        let len = (usize::from(bytes[i + 3] & 0x03) << 11) | (usize::from(bytes[i + 4]) << 3) | usize::from(bytes[i + 5] >> 5);
        let header = if protection_absent { 7 } else { 9 };
        if asc.is_empty() {
            let v: u16 = (u16::from(profile) << 11) | (u16::from(sr) << 7) | (u16::from(ch) << 3);
            asc = v.to_be_bytes().to_vec();
        }
        frames.push(&bytes[i + header..i + len]);
        i += len;
    }
    (asc, frames)
}

fn entry(out: &mut Vec<u8>, track: u8, flags: u8, ts_us: i64, data: &[u8]) {
    out.push(track);
    out.push(flags);
    out.extend_from_slice(&ts_us.to_le_bytes());
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
}

fn probe(path: &Path, args: &[&str]) -> String {
    let mut cmd = Command::new("ffprobe");
    cmd.args(["-v", "error"]).args(args).arg(path);
    String::from_utf8(run(&mut cmd)).unwrap()
}

#[test]
#[ignore = "needs ffmpeg/ffprobe; run with --ignored"]
fn publishes_h264_and_aac_that_ffmpeg_accepts() {
    let dir = std::env::temp_dir().join(format!("sstudio-live-ffmpeg-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (h264, aac, received) = (dir.join("in.h264"), dir.join("in.aac"), dir.join("received.flv"));
    // Source material like WebCodecs produces it: H.264 High without B-frames, a key frame every
    // 2 s; AAC-LC 48 kHz stereo.
    run(Command::new("ffmpeg").args(["-y", "-v", "error", "-f", "lavfi", "-i", &format!("testsrc2=size=1280x720:rate={FPS}"), "-t", &SECONDS.to_string()]).args([
        "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-bf", "0", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-x264-params", "aud=1", "-f", "h264",
    ]).arg(&h264));
    run(Command::new("ffmpeg")
        .args(["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", &SECONDS.to_string(), "-ac", "2", "-c:a", "aac", "-b:a", "128k", "-f", "adts"])
        .arg(&aac));
    let h264_bytes = std::fs::read(&h264).unwrap();
    let aac_bytes = std::fs::read(&aac).unwrap();
    let (avcc, units) = access_units(&nal_units(&h264_bytes));
    let (asc, frames) = adts_frames(&aac_bytes);
    assert_eq!(units.len() as i64, FPS * SECONDS);

    let port = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let mut server = Command::new("ffmpeg")
        .args(["-y", "-v", "error", "-listen", "1", "-timeout", "20", "-i", &format!("rtmp://127.0.0.1:{port}/live/test-key"), "-c", "copy"])
        .arg(&received)
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let meta = StreamMeta { width: 1280, height: 720, fps: FPS as f64, video_kbps: 4500, audio_kbps: 128, sample_rate: 48_000, channels: 2 };
    let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "test-key").unwrap();
    let mut session = Session::start(&[OutputSpec { format: OutputFormat::Landscape, track: TRACK_VIDEO_LANDSCAPE, meta }], vec![DestinationSpec { id: "ffmpeg".into(), output: OutputFormat::Landscape, target }], Hooks::network(Box::new(|| {}))).unwrap();
    let until = Instant::now() + crate::budget::scaled(Duration::from_secs(15));
    while session.status().destinations[0].state != super::session::DestState::Live {
        assert!(Instant::now() < until, "ffmpeg did not accept the stream: {:?}", session.status().destinations[0]);
        std::thread::sleep(Duration::from_millis(50));
    }

    // Worker-like batches: one per video frame with the audio frames of that period; the clock
    // starts at an arbitrary origin as `performance.now()` would.
    let origin = 7_000_000i64;
    let mut audio = frames.iter().enumerate().peekable();
    let mut first = true;
    for (i, (au, key)) in units.iter().enumerate() {
        let ts = origin + i as i64 * 1_000_000 / FPS;
        let mut b = Vec::new();
        if first {
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, ts, &avcc);
            entry(&mut b, TRACK_AUDIO, FLAG_CONFIG, ts, &asc);
            first = false;
        }
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, if *key { FLAG_KEY } else { 0 }, ts, au);
        while let Some((n, f)) = audio.peek() {
            let ats = origin + (*n as i64) * 1024 * 1_000_000 / 48_000;
            if ats >= ts + 1_000_000 / FPS {
                break;
            }
            entry(&mut b, TRACK_AUDIO, 0, ats, f);
            audio.next();
        }
        session.push_batch(&b).unwrap();
        std::thread::sleep(Duration::from_millis(5));
    }
    // `stop` does not drain the queue: give the pump time to send the last frames.
    std::thread::sleep(crate::budget::scaled(Duration::from_millis(500)));
    session.stop();
    let until = Instant::now() + crate::budget::scaled(Duration::from_secs(20));
    loop {
        if let Some(status) = server.try_wait().unwrap() {
            assert!(status.success(), "ffmpeg server failed");
            break;
        }
        assert!(Instant::now() < until, "ffmpeg did not finish");
        std::thread::sleep(Duration::from_millis(100));
    }

    let streams = probe(&received, &["-show_entries", "stream=codec_type,codec_name,width,height,sample_rate,channels,start_time", "-of", "csv=p=0"]);
    println!("{streams}");
    let video = streams.lines().find(|l| l.starts_with("h264")).expect("H.264 stream");
    let audio = streams.lines().find(|l| l.starts_with("aac")).expect("AAC stream");
    assert!(video.contains("1280,720"), "{video}");
    assert!(audio.contains("48000") && audio.contains(",2,"), "{audio}");
    let start = |l: &str| l.rsplit(',').next().unwrap().trim().parse::<f64>().unwrap();
    let drift_ms = (start(video) - start(audio)).abs() * 1000.0;
    assert!(drift_ms < 40.0, "A/V start offset {drift_ms} ms");
    let keys = probe(&received, &["-select_streams", "v", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0"]);
    let key_times: Vec<f64> = keys.lines().filter(|l| l.contains('K')).map(|l| l.split(',').next().unwrap().parse().unwrap()).collect();
    let frames_received = keys.lines().count() as i64;
    println!("video packets {frames_received}, key frames at {key_times:?}");
    assert!(frames_received >= FPS * SECONDS - 1, "{frames_received} video packets");
    assert!(key_times.len() >= 3);
    for w in key_times.windows(2) {
        assert!((w[1] - w[0] - 2.0).abs() < 0.05, "key frame interval {:?}", w);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// H.264 (High, no B-frames, key frame every 2 s, with access unit delimiters) and AAC-LC 48 kHz
/// stereo of `seconds`, as WebCodecs produces them: avcC, access units, ASC, raw AAC frames.
/// avcC and the access units with their key flag.
type VideoMaterial = (Vec<u8>, Vec<(Vec<u8>, bool)>);
/// AudioSpecificConfig and the raw AAC frames.
type AudioMaterial = (Vec<u8>, Vec<Vec<u8>>);

fn source_material(dir: &Path, seconds: i64) -> (VideoMaterial, AudioMaterial) {
    let (h264, aac) = (dir.join("in.h264"), dir.join("in.aac"));
    run(Command::new("ffmpeg").args(["-y", "-v", "error", "-f", "lavfi", "-i", &format!("testsrc2=size=1280x720:rate={FPS}"), "-t", &seconds.to_string()]).args([
        "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-bf", "0", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-x264-params", "aud=1", "-f", "h264",
    ]).arg(&h264));
    run(Command::new("ffmpeg")
        .args(["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", &seconds.to_string(), "-ac", "2", "-c:a", "aac", "-b:a", "128k", "-f", "adts"])
        .arg(&aac));
    let h264_bytes = std::fs::read(&h264).unwrap();
    let aac_bytes = std::fs::read(&aac).unwrap();
    let video = access_units(&nal_units(&h264_bytes));
    let (asc, frames) = adts_frames(&aac_bytes);
    (video, (asc, frames.into_iter().map(<[u8]>::to_vec).collect()))
}

/// Recording through a session without destinations (record-only): a file `ffprobe` reads with
/// the right codecs, size, rate, frame count and duration and `ffmpeg` decodes without an error;
/// a copy taken while recording (as after a crash) plays up to its last fragment.
#[test]
#[ignore = "needs ffmpeg/ffprobe; run with --ignored"]
fn records_fragmented_mp4_that_ffmpeg_reads() {
    const SECS: i64 = 9;
    let dir = std::env::temp_dir().join(format!("sstudio-live-record-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let folder = dir.join("rec");
    std::fs::create_dir_all(&folder).unwrap();
    let ((avcc, units), (asc, frames)) = source_material(&dir, SECS);
    assert_eq!(units.len() as i64, FPS * SECS);

    let meta = StreamMeta { width: 1280, height: 720, fps: FPS as f64, video_kbps: 4500, audio_kbps: 128, sample_rate: 48_000, channels: 2 };
    let mut session = Session::start_encoding(&[OutputSpec { format: OutputFormat::Landscape, track: TRACK_VIDEO_LANDSCAPE, meta }], Hooks::network(Box::new(|| {}))).unwrap();
    let spec = RecordSpec {
        files: vec![FileSpec { format: OutputFormat::Landscape, track: TRACK_VIDEO_LANDSCAPE, width: 1280, height: 720, fps: FPS as f64, video_kbps: 4500 }],
        audio: AudioSpec { sample_rate: 48_000, channels: 2, kbps: 128 },
        folder: folder.clone(),
        stem: "test".into(),
    };
    session.attach_recording(Recording::new(spec).unwrap()).unwrap();

    let origin = 7_000_000i64;
    let mut audio = frames.iter().enumerate().peekable();
    let crash_copy = dir.join("crash.mp4");
    for (i, (au, key)) in units.iter().enumerate() {
        let ts = origin + i as i64 * 1_000_000 / FPS;
        let mut b = Vec::new();
        if i == 0 {
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, ts, &avcc);
            entry(&mut b, TRACK_AUDIO, FLAG_CONFIG, ts, &asc);
        }
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, if *key { FLAG_KEY } else { 0 }, ts, au);
        while let Some((n, f)) = audio.peek() {
            let ats = origin + (*n as i64) * 1024 * 1_000_000 / 48_000;
            if ats >= ts + 1_000_000 / FPS {
                break;
            }
            entry(&mut b, TRACK_AUDIO, 0, ats, f);
            audio.next();
        }
        session.push_batch(&b).unwrap();
        // At 6.5 s the fragments up to 6 s are on disk: copy the file as a crash would leave it.
        if i as i64 == FPS * 13 / 2 {
            std::thread::sleep(crate::budget::scaled(Duration::from_millis(300)));
            let name = session.recording_status().unwrap().files[0].name.clone().expect("file open");
            std::fs::copy(folder.join(name), &crash_copy).unwrap();
        }
    }
    let files = session.take_recording().unwrap().finish();
    session.stop();
    assert_eq!(files.len(), 1, "{files:?}");
    let path = folder.join(&files[0].name);
    assert_eq!(std::fs::metadata(&path).unwrap().len(), files[0].bytes);

    let streams = probe(&path, &["-count_packets", "-show_entries", "stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,start_time,nb_read_packets", "-of", "csv=p=0"]);
    let duration: f64 = probe(&path, &["-show_entries", "format=duration", "-of", "csv=p=0"]).trim().parse().unwrap();
    println!("{streams}duration {duration} s, {} bytes", files[0].bytes);
    let video = streams.lines().find(|l| l.starts_with("h264")).expect("H.264 stream");
    let audio = streams.lines().find(|l| l.starts_with("aac")).expect("AAC stream");
    assert!(video.contains("1280,720") && video.contains("30/1"), "{video}");
    assert!(audio.contains("48000") && audio.contains(",2,"), "{audio}");
    let field = |l: &str, from_end: usize| l.rsplit(',').nth(from_end).unwrap().trim().parse::<f64>().unwrap();
    assert_eq!(field(video, 0) as i64, FPS * SECS, "every video frame: {video}");
    assert!((field(video, 1) - field(audio, 1)).abs() < 0.04, "A/V start: {video} / {audio}");
    assert!((duration - SECS as f64).abs() < 0.1, "duration {duration}");
    assert!((files[0].duration_ms as f64 / 1000.0 - SECS as f64).abs() < 0.1, "{files:?}");
    // Decodes without an error.
    let out = Command::new("ffmpeg").args(["-v", "error", "-i"]).arg(&path).args(["-f", "null", "-"]).output().unwrap();
    assert!(out.status.success() && out.stderr.is_empty(), "{}", String::from_utf8_lossy(&out.stderr));

    let crash: f64 = probe(&crash_copy, &["-show_entries", "format=duration", "-of", "csv=p=0"]).trim().parse().unwrap();
    let crash_frames = probe(&crash_copy, &["-count_packets", "-select_streams", "v", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0"]);
    println!("crash copy: {crash} s, {} video frames", crash_frames.trim());
    assert!((crash - 6.0).abs() < 0.15, "a crash keeps the fragments written: {crash} s");
    assert_eq!(crash_frames.trim(), (FPS * 6).to_string());
    let _ = std::fs::remove_dir_all(&dir);
}
