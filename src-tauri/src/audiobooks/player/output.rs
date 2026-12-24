//! Audio output. The engine resamples to the device's own format (ADR 0011 point 6: the stream
//! always uses the device's default configuration; asking for another rate would switch it for
//! every other app on macOS) and queues interleaved f32 frames in a short ring; the device callback
//! takes them, applies the volume with a ramp and counts the frames it really played (the content
//! clock). The callback never blocks: if the engine holds the ring at that instant, it waits up to
//! `RING_WAIT` (the engine holds it for microseconds) and only then plays silence for one buffer,
//! counting nothing.
//!
//! The **null output** (debug builds and tests, `SOZZINI_AUDIO_NULL=1`) consumes the ring at real
//! time (or faster, for tests) without a device: the whole player runs, nothing is heard.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How long the callback waits for the ring before it plays silence: the engine holds it for
/// microseconds (a push, a clear), so a collision costs a short wait instead of a gap.
const RING_WAIT: Duration = Duration::from_micros(200);

/// State shared between the engine and the output callback.
pub struct Shared {
    ring: Mutex<VecDeque<f32>>,
    /// Frames in the ring: changed with it under its lock, read without it.
    queued: AtomicUsize,
    channels: usize,
    /// Frames played (popped from the ring), since the output was opened.
    played: AtomicU64,
    /// Volume 0…1 as f32 bits.
    volume: AtomicU32,
    /// A stream error (device gone, changed): the engine pauses.
    failed: AtomicBool,
}

impl Shared {
    fn new(channels: usize) -> Shared {
        Shared { ring: Mutex::new(VecDeque::new()), queued: AtomicUsize::new(0), channels: channels.max(1), played: AtomicU64::new(0), volume: AtomicU32::new(1.0f32.to_bits()), failed: AtomicBool::new(false) }
    }

    pub fn played(&self) -> u64 {
        self.played.load(Ordering::Acquire)
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    pub fn set_volume(&self, v: f32) {
        self.volume.store(v.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }

    pub fn volume(&self) -> f32 {
        f32::from_bits(self.volume.load(Ordering::Relaxed))
    }

    /// Frames waiting in the ring (without taking its lock).
    pub fn queued(&self) -> usize {
        self.queued.load(Ordering::Acquire)
    }

    /// Appends interleaved frames (device channel layout).
    pub fn push(&self, samples: &[f32]) {
        if let Ok(mut r) = self.ring.lock() {
            r.extend(samples.iter().copied());
            self.queued.store(r.len() / self.channels, Ordering::Release);
        }
    }

    /// Drops everything queued (a seek): returns the frames dropped.
    pub fn clear(&self) -> u64 {
        match self.ring.lock() {
            Ok(mut r) => {
                let n = r.len() / self.channels;
                r.clear();
                self.queued.store(0, Ordering::Release);
                n as u64
            }
            Err(_) => 0,
        }
    }

    /// The ring for the callback: waits up to `RING_WAIT` while the engine holds it.
    fn ring_for_callback(&self) -> Option<std::sync::MutexGuard<'_, VecDeque<f32>>> {
        let since = Instant::now();
        loop {
            match self.ring.try_lock() {
                Ok(ring) => return Some(ring),
                Err(std::sync::TryLockError::Poisoned(_)) => return None,
                Err(std::sync::TryLockError::WouldBlock) if since.elapsed() >= RING_WAIT => return None,
                Err(std::sync::TryLockError::WouldBlock) => std::hint::spin_loop(),
            }
        }
    }

    /// The stream failed (device gone or changed): the engine pauses.
    pub fn report_failure(&self) {
        self.failed.store(true, Ordering::Release);
    }

    /// Takes a stream error, if one happened.
    pub fn take_failure(&self) -> bool {
        self.failed.swap(false, Ordering::AcqRel)
    }

    /// Fills `out` (interleaved, `channels` wide) from the ring with the volume ramped from `*gain`;
    /// silence where the ring is empty or busy. Returns the frames played.
    fn fill<T: cpal::SizedSample + cpal::FromSample<f32>>(&self, out: &mut [T], gain: &mut f32) -> usize {
        let ch = self.channels;
        let frames = out.len() / ch;
        let target = self.volume();
        let mut taken = 0;
        if let Some(mut ring) = self.ring_for_callback() {
            taken = (ring.len() / ch).min(frames);
            let step = if taken > 0 { (target - *gain) / taken as f32 } else { 0.0 };
            for (i, s) in ring.drain(..taken * ch).enumerate() {
                if i % ch == 0 {
                    *gain += step;
                }
                out[i] = T::from_sample(s * *gain);
            }
            self.queued.store(ring.len() / ch, Ordering::Release);
            // Counted under the lock: a seek that empties the ring reads a count that matches it.
            self.played.fetch_add(taken as u64, Ordering::AcqRel);
        }
        if taken > 0 {
            *gain = target;
        }
        for s in &mut out[taken * ch..] {
            *s = T::from_sample(0.0f32);
        }
        taken
    }
}

/// An open output: its format and the shared ring.
pub trait Output {
    fn rate(&self) -> u32;
    fn shared(&self) -> &Arc<Shared>;
    fn play(&mut self) -> Result<(), String>;
    fn pause(&mut self) -> Result<(), String>;
}

/// Opens the default output device, or the null output when asked to (`null`) or in tests.
pub fn open(null: Option<f64>) -> Result<Box<dyn Output>, String> {
    match null {
        Some(pace) => Ok(Box::new(NullOutput::new(48_000, 2, pace))),
        None => Ok(Box::new(DeviceOutput::open()?)),
    }
}

/// The null output from the environment: `SOZZINI_AUDIO_NULL=1` in debug builds.
pub fn null_from_env() -> Option<f64> {
    if cfg!(debug_assertions) && std::env::var_os("SOZZINI_AUDIO_NULL").is_some_and(|v| v == "1") {
        Some(1.0)
    } else {
        None
    }
}

// ------------------------------------------------------------------------------------------ device

struct DeviceOutput {
    stream: cpal::Stream,
    rate: u32,
    shared: Arc<Shared>,
}

impl DeviceOutput {
    fn open() -> Result<DeviceOutput, String> {
        use cpal::traits::{DeviceTrait, HostTrait};
        let host = cpal::default_host();
        let device = host.default_output_device().ok_or_else(|| "no output device".to_string())?;
        let config = device.default_output_config().map_err(|e| e.to_string())?;
        let channels = usize::from(config.channels()).max(1);
        let rate = config.sample_rate();
        let shared = Arc::new(Shared::new(channels));
        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => build::<f32>(&device, config.config(), &shared),
            cpal::SampleFormat::I16 => build::<i16>(&device, config.config(), &shared),
            cpal::SampleFormat::U16 => build::<u16>(&device, config.config(), &shared),
            cpal::SampleFormat::I32 => build::<i32>(&device, config.config(), &shared),
            cpal::SampleFormat::I24 => build::<cpal::I24>(&device, config.config(), &shared),
            cpal::SampleFormat::F64 => build::<f64>(&device, config.config(), &shared),
            cpal::SampleFormat::U8 => build::<u8>(&device, config.config(), &shared),
            cpal::SampleFormat::I8 => build::<i8>(&device, config.config(), &shared),
            other => return Err(format!("sample format {other:?}")),
        }?;
        Ok(DeviceOutput { stream, rate, shared })
    }
}

fn build<T: cpal::SizedSample + cpal::FromSample<f32> + Send + 'static>(device: &cpal::Device, config: cpal::StreamConfig, shared: &Arc<Shared>) -> Result<cpal::Stream, String> {
    use cpal::traits::DeviceTrait;
    let data = Arc::clone(shared);
    let errors = Arc::clone(shared);
    let mut gain = 1.0f32;
    device
        .build_output_stream::<T, _, _>(
            config,
            move |out: &mut [T], _: &cpal::OutputCallbackInfo| {
                data.fill(out, &mut gain);
            },
            move |e: cpal::Error| match e.kind() {
                // Glitches: playback goes on.
                cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied | cpal::ErrorKind::DeviceBusy => log::debug!("audiobook output: {e}"),
                // Unplugged, rerouted (headphones out: do not go on through the speakers), gone.
                _ => {
                    log::warn!("audiobook output: {e}");
                    errors.report_failure();
                }
            },
            Some(Duration::from_secs(5)),
        )
        .map_err(|e| e.to_string())
}

impl Output for DeviceOutput {
    fn rate(&self) -> u32 {
        self.rate
    }

    fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    fn play(&mut self) -> Result<(), String> {
        use cpal::traits::StreamTrait;
        self.stream.play().map_err(|e| e.to_string())
    }

    fn pause(&mut self) -> Result<(), String> {
        use cpal::traits::StreamTrait;
        self.stream.pause().map_err(|e| e.to_string())
    }
}

// -------------------------------------------------------------------------------------------- null

/// Consumes the ring at `pace` × real time without a device.
pub struct NullOutput {
    rate: u32,
    shared: Arc<Shared>,
    running: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl NullOutput {
    pub fn new(rate: u32, channels: usize, pace: f64) -> NullOutput {
        let shared = Arc::new(Shared::new(channels));
        let running = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (s, r, st) = (Arc::clone(&shared), Arc::clone(&running), Arc::clone(&stop));
        let thread = std::thread::Builder::new()
            .name("audiobook-null-output".into())
            .spawn(move || {
                let mut buf: Vec<f32> = vec![0.0; 512 * s.channels];
                let mut gain = 1.0f32;
                let mut owed = 0.0f64;
                let mut last = Instant::now();
                while !st.load(Ordering::Acquire) {
                    std::thread::sleep(Duration::from_millis(5));
                    let now = Instant::now();
                    if r.load(Ordering::Acquire) {
                        owed += now.duration_since(last).as_secs_f64() * f64::from(rate) * pace;
                        while owed >= 512.0 {
                            s.fill(&mut buf, &mut gain);
                            owed -= 512.0;
                        }
                    }
                    last = now;
                }
            })
            .ok();
        NullOutput { rate, shared, running, stop, thread }
    }
}

impl Output for NullOutput {
    fn rate(&self) -> u32 {
        self.rate
    }

    fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    fn play(&mut self) -> Result<(), String> {
        self.running.store(true, Ordering::Release);
        Ok(())
    }

    fn pause(&mut self) -> Result<(), String> {
        self.running.store(false, Ordering::Release);
        Ok(())
    }
}

impl Drop for NullOutput {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

// --------------------------------------------------------------------------------------- converter

/// Source frames per resampler call.
const RESAMPLE_CHUNK: usize = 1024;

/// Source channels and rate → the device's: at most two working channels (mono files are doubled,
/// files with more channels play their first two), resampled with `rubato`, then spread over the
/// device's channels (extra ones stay silent).
pub struct Converter {
    src_channels: usize,
    work: usize,
    device_channels: usize,
    resampler: Option<rubato::Fft<f32>>,
    /// Working-channel frames waiting for a full resampler chunk.
    pending: Vec<f32>,
    out: Vec<f32>,
}

impl Converter {
    pub fn new(src_rate: u32, src_channels: usize, device_rate: u32, device_channels: usize) -> Converter {
        let work = device_channels.clamp(1, 2);
        let resampler = (src_rate != device_rate)
            .then(|| rubato::Fft::<f32>::new(src_rate as usize, device_rate as usize, RESAMPLE_CHUNK, work, rubato::FixedSync::Input).ok())
            .flatten();
        Converter { src_channels: src_channels.max(1), work, device_channels: device_channels.max(1), resampler, pending: Vec::new(), out: Vec::new() }
    }

    /// Source frames taken but not yet resampled.
    pub fn pending_frames(&self) -> usize {
        self.pending.len() / self.work
    }

    pub fn reset(&mut self) {
        self.pending.clear();
        if let Some(r) = self.resampler.as_mut() {
            use rubato::Resampler;
            r.reset();
        }
    }

    fn map_channels(&mut self, input: &[f32]) {
        let (src, work) = (self.src_channels, self.work);
        for frame in input.chunks_exact(src) {
            match (src, work) {
                (1, 1) => self.pending.push(frame[0]),
                (1, _) => self.pending.extend_from_slice(&[frame[0], frame[0]]),
                (_, 1) => self.pending.push((frame[0] + frame[1]) * 0.5),
                _ => self.pending.extend_from_slice(&frame[..2]),
            }
        }
    }

    fn spread(&self, frames: &[f32], out: &mut Vec<f32>) {
        if self.device_channels == self.work {
            out.extend_from_slice(frames);
            return;
        }
        for f in frames.chunks_exact(self.work) {
            out.extend_from_slice(f);
            out.extend(std::iter::repeat_n(0.0, self.device_channels - self.work));
        }
    }

    /// Converts `input` (source layout) and appends the device frames to `out`. `flush` pushes out
    /// what the resampler still holds (the end of the book).
    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>, flush: bool) {
        use rubato::audioadapter_buffers::direct::InterleavedSlice;
        use rubato::Resampler;
        self.map_channels(input);
        let work = self.work;
        let Some(r) = self.resampler.as_mut() else {
            let frames = std::mem::take(&mut self.pending);
            self.spread(&frames, out);
            return;
        };
        if flush && !self.pending.is_empty() {
            // Pad to a whole chunk, and one chunk of silence to empty the resampler's delay.
            let want = r.input_frames_next().max(1);
            let have = self.pending.len() / work;
            if have % want != 0 {
                self.pending.resize((have + want - have % want) * work, 0.0);
            }
            self.pending.extend(std::iter::repeat_n(0.0, want * work));
        }
        let mut produced: Vec<f32> = Vec::new();
        loop {
            let need = r.input_frames_next();
            if self.pending.len() / work < need {
                break;
            }
            let out_max = r.output_frames_max();
            self.out.resize(out_max * work, 0.0);
            let (Ok(inp), Ok(mut outp)) = (InterleavedSlice::new(&self.pending[..need * work], work, need), InterleavedSlice::new_mut(&mut self.out[..], work, out_max)) else { break };
            match r.process_into_buffer(&inp, &mut outp, None) {
                Ok((used, made)) => {
                    produced.extend_from_slice(&self.out[..made * work]);
                    self.pending.drain(..used * work);
                }
                Err(e) => {
                    log::warn!("audiobook resampler: {e}");
                    self.pending.clear();
                    break;
                }
            }
        }
        if flush {
            self.pending.clear();
        }
        self.spread(&produced, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::budget::scaled;

    #[test]
    fn the_callback_counts_only_what_it_played_and_ramps_the_volume() {
        let s = Shared::new(2);
        s.push(&[0.5; 8]);
        let mut out = [1.0f32; 12];
        let mut gain = 1.0;
        s.set_volume(0.0);
        assert_eq!(s.fill(&mut out, &mut gain), 4);
        assert_eq!(s.played(), 4);
        // Ramped from 1 to 0 over the 4 frames, then silence.
        assert!(out[0] > out[6] && out[6] >= 0.0);
        assert_eq!(&out[8..], &[0.0; 4]);
        assert_eq!(gain, 0.0);
        // Empty ring: silence, nothing counted.
        assert_eq!(s.fill(&mut out, &mut gain), 0);
        assert_eq!(s.played(), 4);
        s.push(&[0.1; 6]);
        assert_eq!(s.queued(), 3);
        assert_eq!(s.clear(), 3);
    }

    #[test]
    fn integer_devices_get_converted_samples() {
        let s = Shared::new(1);
        s.push(&[1.0, -1.0, 0.0]);
        let mut out = [0i16; 3];
        let mut gain = 1.0;
        s.fill(&mut out, &mut gain);
        assert_eq!((out[0], out[2]), (i16::MAX, 0));
        assert!(out[1] <= -i16::MAX);
    }

    #[test]
    fn the_converter_maps_channels_and_resamples() {
        // Mono 44.1 kHz → stereo 48 kHz device: one second in, about one second out.
        let mut c = Converter::new(44_100, 1, 48_000, 2);
        let mut out = Vec::new();
        let input: Vec<f32> = (0..44_100).map(|i| (i as f32 * 0.01).sin() * 0.5).collect();
        for chunk in input.chunks(4_000) {
            c.process(chunk, &mut out, false);
        }
        c.process(&[], &mut out, true);
        let frames = out.len() / 2;
        assert!((48_000..=48_000 + 3 * 1_200).contains(&frames), "{frames}");
        assert!(out.chunks(2).all(|f| f[0] == f[1]), "mono doubled");
        assert_eq!(c.pending_frames(), 0);
        // Same rate, 4-channel device: copied, the extra channels silent.
        let mut c = Converter::new(48_000, 2, 48_000, 4);
        let mut out = Vec::new();
        c.process(&[0.1, 0.2, 0.3, 0.4], &mut out, false);
        assert_eq!(out, vec![0.1, 0.2, 0.0, 0.0, 0.3, 0.4, 0.0, 0.0]);
        // Six channels to a mono device: the first two averaged.
        let mut c = Converter::new(48_000, 6, 48_000, 1);
        let mut out = Vec::new();
        c.process(&[0.2, 0.4, 9.0, 9.0, 9.0, 9.0], &mut out, false);
        assert!((out[0] - 0.3).abs() < 1e-6 && out.len() == 1);
    }

    #[test]
    fn the_null_output_plays_at_its_pace_only_while_running() {
        let since = Instant::now();
        let mut o = NullOutput::new(48_000, 2, 1.0);
        o.shared().push(&vec![0.0; 48_000 * 2]);
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(o.shared().played(), 0);
        o.play().unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while o.shared().played() < 9_600 {
            assert!(Instant::now() < until, "0.2 s played");
            std::thread::sleep(Duration::from_millis(5));
        }
        // Not faster than the clock, however late this thread looks.
        let (played, passed) = (o.shared().played(), since.elapsed());
        assert!(played as f64 <= passed.as_secs_f64() * 48_000.0 + 512.0, "{played} in {passed:?}");
        o.pause().unwrap();
        // A buffer begun before the pause still counts.
        std::thread::sleep(scaled(Duration::from_millis(60)));
        let played = o.shared().played();
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(o.shared().played(), played);
    }
}
