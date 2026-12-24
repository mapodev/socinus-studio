//! A live session (PLAN §6.2 "Fan-out"): encoded chunks from the compositor worker arrive as
//! batches ([`parse_batch`]), become FLV tag bodies and go to every destination of their output.
//! Each destination has its own thread, connection and bounded queue; when a queue overflows it
//! drops until the next key frame, so one slow destination never blocks the encoder or the
//! others. A queue takes packets only while its connection is up. A lost connection reconnects
//! with backoff (1 s → 30 s), resends metadata and sequence headers and resumes at a key frame.
//!
//! Outputs: one per active canvas format of the show (dual output: YouTube 16:9 and TikTok 9:16
//! in one session). Each carries its video on its own batch track ([`OutputSpec`]); destinations
//! name the format they take and get that output's video plus the shared audio.
//!
//! Recording (package K, [`super::record`]): a session may also feed a recording, and runs
//! without destinations for a recording alone ([`Session::start_encoding`]). Streaming and
//! recording start and stop independently: [`Session::join_stream`] puts a recording session on
//! air, [`Session::end_stream`] takes it off air while the recording goes on.

use std::borrow::Cow;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};

use super::flv::{self, StreamMeta};
use super::fmp4;
use super::record::{RecordStatus, Recording};
use super::rtmp::{self, Publisher, Target, MSG_AUDIO, MSG_DATA_AMF0, MSG_VIDEO};
use super::LiveError;

/// Track ids of the batch format (`src/live/batch.ts`, `assignTracks` of the show model): the
/// landscape output's video on 0, audio on 1, portrait on 2, other formats from 3.
pub const TRACK_VIDEO_LANDSCAPE: u8 = 0;
pub const TRACK_AUDIO: u8 = 1;
pub const TRACK_VIDEO_PORTRAIT: u8 = 2;
/// Track ids are below this.
pub const MAX_TRACKS: u8 = 16;
/// Entry flags: key frame; decoder configuration (avcC / AAC description) instead of a frame.
pub const FLAG_KEY: u8 = 1;
pub const FLAG_CONFIG: u8 = 2;

const ENTRY_HEADER: usize = 1 + 1 + 8 + 4;
pub const MAX_BATCH_BYTES: usize = 16 << 20;
const MAX_ENTRY_BYTES: usize = 8 << 20;
const MAX_ENTRIES: usize = 2048;

/// A destination queue holds at most this much stream time …
const MAX_QUEUE_MS: u32 = 3000;
/// … and this many bytes.
const MAX_QUEUE_BYTES: usize = 24 << 20;
/// Connecting and publishing to one destination, all addresses and TLS included, ends by then.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// `stop` waits this long for the destinations to unpublish; a thread still blocked in a
/// connect or a write after that ends on its own (its stop flag is set) without holding up the UI.
/// Such a thread that still reaches `Publish.Start` unpublishes at once (the pump checks the flag
/// first); a new session started in that moment may get "stream key in use" once and connects
/// on its next attempt (backoff 1 s).
pub const STOP_WAIT: Duration = Duration::from_secs(2);
const BACKOFF_MAX: Duration = Duration::from_secs(30);
/// A destination that has not been live for this long stops retrying (PLAN W9: up to 10 min).
const RETRY_TOTAL: Duration = Duration::from_secs(10 * 60);
/// A server that refuses the stream this many times in a row (wrong or expired stream key) is not
/// asked again: the destination stops and keeps the error for the UI. "Stream key in use"
/// ([`rtmp::in_use`]) is no refusal in this sense: it is retried like a lost connection.
const MAX_REJECTIONS: u32 = 3;
/// A connection counts as working once it stayed live this long: only then do the backoff and the
/// give-up clock start again. A server that takes the stream and drops it at once (a full ingest,
/// a key some platforms check only after publishing) otherwise got a new connection and a forced
/// key frame for every output every second, for ever (QA 2026-12-19).
const STABLE_LIVE: Duration = Duration::from_secs(10);
/// Overflowing destination queues ask the encoder for a key frame at most this often.
const KEY_REQUEST_EVERY: Duration = Duration::from_secs(1);
/// Skipped batch entries are logged at most this often.
const SKIP_LOG_EVERY: Duration = Duration::from_secs(10);

/// One entry of a batch: `[track u8, flags u8, ts_us i64 LE, len u32 LE, bytes…]`.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry<'a> {
    pub track: u8,
    pub flags: u8,
    pub ts_us: i64,
    pub data: &'a [u8],
}

impl Entry<'_> {
    /// Track and time within range. An entry that fails is skipped on its own, not its batch.
    pub fn check(&self) -> Result<(), LiveError> {
        if self.track >= MAX_TRACKS {
            return Err(LiveError::Protocol(format!("unknown track {}", self.track)));
        }
        if !(0..=i64::MAX / 2).contains(&self.ts_us) {
            return Err(LiveError::Protocol("timestamp out of range".into()));
        }
        Ok(())
    }
}

/// Parses the framing of a batch; every length is bounded and checked against the buffer. Track
/// and time are checked per entry ([`Entry::check`]).
pub fn parse_batch(bytes: &[u8]) -> Result<Vec<Entry<'_>>, LiveError> {
    if bytes.len() > MAX_BATCH_BYTES {
        return Err(LiveError::Protocol("batch too large".into()));
    }
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < bytes.len() {
        if out.len() >= MAX_ENTRIES {
            return Err(LiveError::Protocol("too many entries in a batch".into()));
        }
        let h = bytes.get(pos..pos + ENTRY_HEADER).ok_or_else(|| LiveError::Protocol("batch entry header truncated".into()))?;
        let track = h[0];
        let flags = h[1];
        let ts_us = i64::from_le_bytes(h[2..10].try_into().expect("8 bytes"));
        let len = u32::from_le_bytes(h[10..14].try_into().expect("4 bytes")) as usize;
        if len == 0 || len > MAX_ENTRY_BYTES {
            return Err(LiveError::Protocol(format!("batch entry of {len} bytes")));
        }
        pos += ENTRY_HEADER;
        let data = bytes.get(pos..pos + len).ok_or_else(|| LiveError::Protocol("batch entry data truncated".into()))?;
        pos += len;
        out.push(Entry { track, flags, ts_us, data });
    }
    Ok(out)
}

/// Picture format of an output: the id of a canvas format of the show (`CanvasFormat.id`,
/// `[a-z0-9-]{1,32}`; well-known `landscape`, `portrait`, `square`). Destinations name the format
/// they take; `live.json` stores it as that string.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct OutputFormat(Cow<'static, str>);

// Named like the variants of the former enum, which `live.json` and its callers still use.
#[allow(non_upper_case_globals)]
impl OutputFormat {
    pub const Landscape: OutputFormat = OutputFormat(Cow::Borrowed("landscape"));
    pub const Portrait: OutputFormat = OutputFormat(Cow::Borrowed("portrait"));

    /// The format with id `id`; `None` unless it is 1–32 of `a-z`, `0-9` and `-`.
    pub fn new(id: &str) -> Option<OutputFormat> {
        let valid = (1..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        valid.then(|| OutputFormat(Cow::Owned(id.to_owned())))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for OutputFormat {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let id = String::deserialize(d)?;
        OutputFormat::new(&id).ok_or_else(|| serde::de::Error::custom("invalid output format id"))
    }
}

/// An encoded output of a session: its format, the batch track of its video and its metadata.
#[derive(Debug, Clone)]
pub struct OutputSpec {
    pub format: OutputFormat,
    pub track: u8,
    pub meta: StreamMeta,
}

impl OutputSpec {
    /// Whether `track` can carry an output's video (not audio, within [`MAX_TRACKS`]).
    pub fn video_track(track: u8) -> bool {
        track != TRACK_AUDIO && track < MAX_TRACKS
    }
}

/// An FLV tag body ready for RTMP.
#[derive(Debug)]
pub struct Packet {
    pub type_id: u8,
    pub ts_ms: u32,
    pub key: bool,
    /// Sequence header or metadata: never dropped.
    pub header: bool,
    pub body: Vec<u8>,
}

/// What a converted batch entry is: a frame, or a header to keep for reconnects.
enum Kind {
    Frame,
    /// New metadata of output `n` (its picture size changed).
    Meta(usize),
    /// AVC sequence header of output `n` (index into the session's outputs).
    Avc(usize),
    Aac,
}

/// Metadata and sequence headers, resent on every (re)connect.
#[derive(Debug, Default, Clone)]
struct HeaderSet {
    /// Per output, in the session's order.
    video: Vec<OutputHeaders>,
    aac: Option<Arc<Packet>>,
}

#[derive(Debug, Clone)]
struct OutputHeaders {
    format: OutputFormat,
    meta: Arc<Packet>,
    avc: Option<Arc<Packet>>,
}

#[derive(Debug, Default)]
struct QueueState {
    items: VecDeque<Arc<Packet>>,
    bytes: usize,
    /// The destination's connection is up ([`Queue::restart`] after it published, until
    /// [`Queue::disconnect`]): only then does the queue take packets.
    connected: bool,
    waiting_key: bool,
    dropped: u64,
    closed: bool,
}

/// Bounded queue of one destination with the drop-to-key-frame policy.
#[derive(Debug, Default)]
pub struct Queue {
    state: Mutex<QueueState>,
    ready: Condvar,
}

impl Queue {
    /// Queues a packet; true when the queue overflowed and now waits for a key frame (the caller
    /// asks the encoder for one). Without a connection nothing is queued and nothing overflows: a
    /// destination that (re)connects gets the latest headers from the session's [`HeaderSet`] and
    /// starts at the next key frame. Queues of connecting destinations used to overflow every 3 s
    /// and force a key frame on every encoder for up to [`RETRY_TOTAL`] (QA1 #5).
    pub fn push(&self, p: Arc<Packet>) -> bool {
        let mut s = self.state.lock();
        if s.closed || !s.connected {
            return false;
        }
        if s.waiting_key && !p.header {
            if p.type_id == MSG_VIDEO && p.key {
                s.waiting_key = false;
            } else {
                s.dropped += 1;
                return false;
            }
        }
        s.bytes += p.body.len();
        s.items.push_back(p);
        let overflowed = span(&s.items) > MAX_QUEUE_MS || s.bytes > MAX_QUEUE_BYTES;
        if overflowed {
            let before = s.items.len();
            s.items.retain(|p| p.header);
            s.dropped += (before - s.items.len()) as u64;
            s.bytes = s.items.iter().map(|p| p.body.len()).sum();
            s.waiting_key = true;
        }
        drop(s);
        self.ready.notify_one();
        overflowed
    }

    pub fn pop(&self, timeout: Duration) -> Option<Arc<Packet>> {
        let mut s = self.state.lock();
        if s.items.is_empty() && !s.closed {
            self.ready.wait_for(&mut s, timeout);
        }
        let p = s.items.pop_front()?;
        s.bytes -= p.body.len();
        Some(p)
    }

    /// After a (re)connect: forget what is queued, take packets from now on and start at the next
    /// key frame.
    pub fn restart(&self) {
        let mut s = self.state.lock();
        let n = s.items.len() as u64;
        s.items.clear();
        s.bytes = 0;
        s.dropped += n;
        s.waiting_key = true;
        s.connected = true;
    }

    /// The connection ended: what is queued is lost, and nothing is queued until the next
    /// [`Queue::restart`].
    pub fn disconnect(&self) {
        let mut s = self.state.lock();
        s.dropped += s.items.len() as u64;
        s.items.clear();
        s.bytes = 0;
        s.connected = false;
    }

    pub fn close(&self) {
        self.state.lock().closed = true;
        self.ready.notify_all();
    }

    pub fn dropped(&self) -> u64 {
        self.state.lock().dropped
    }

    /// Stream time waiting in the queue.
    pub fn span_ms(&self) -> u32 {
        span(&self.state.lock().items)
    }
}

/// Stream time between the first and the last frame; headers carry no time of their own.
fn span(items: &VecDeque<Arc<Packet>>) -> u32 {
    let mut frames = items.iter().filter(|p| !p.header);
    match (frames.next(), items.iter().rev().find(|p| !p.header)) {
        (Some(a), Some(b)) => b.ts_ms.saturating_sub(a.ts_ms),
        _ => 0,
    }
}

/// A destination of a session: its target holds the stream key (only in memory, while live).
#[derive(Debug, Clone)]
pub struct DestinationSpec {
    pub id: String,
    pub output: OutputFormat,
    pub target: Target,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DestState {
    Connecting,
    Live,
    Reconnecting,
    /// Gave up (refused key, no connection for [`RETRY_TOTAL`]); the error stays.
    Stopped,
    /// Turned off by the user while the session goes on ([`Session::stop_destination`]).
    Off,
}

/// Health of one destination (PLAN §2.6 "Health").
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DestStatus {
    pub id: String,
    pub state: DestState,
    /// Last error, with the stream key redacted.
    pub error: Option<String>,
    pub kbps: u32,
    pub bytes_sent: u64,
    pub queue_ms: u32,
    pub dropped: u64,
    pub reconnects: u32,
    pub uptime_s: u64,
}

#[derive(Debug)]
struct DestStats {
    state: DestState,
    error: Option<String>,
    bytes_sent: u64,
    kbps: u32,
    reconnects: u32,
    live_since: Option<Instant>,
}

struct Dest {
    spec: DestinationSpec,
    queue: Queue,
    stats: Mutex<DestStats>,
    stop: AtomicBool,
    /// Stopped by the user ([`Session::stop_destination`]): it ends as [`DestState::Off`].
    off: AtomicBool,
    /// Frames an earlier run of this destination dropped (restarted while live), counted on.
    dropped_before: u64,
}

impl Dest {
    /// A stopped destination never becomes live, connecting or reconnecting again: the stop is read
    /// under the stats lock, so a [`Session::halt_destination`] or [`Session::stop_destination`]
    /// (stop, then state and error under this lock) never has its state overwritten by a worker
    /// that went on just before the stop.
    fn set_state(&self, state: DestState) {
        let mut s = self.stats.lock();
        if matches!(state, DestState::Live | DestState::Connecting | DestState::Reconnecting) && self.stop.load(Ordering::SeqCst) {
            return;
        }
        s.state = state;
        if state == DestState::Live {
            s.live_since = Some(Instant::now());
            s.error = None;
        } else {
            s.live_since = None;
        }
    }

    /// Records a failed attempt; false (nothing recorded) once the destination was stopped: a halt
    /// keeps its own reason (the stop is read under the stats lock, as in [`Dest::set_state`]).
    fn fail(&self, e: &LiveError) -> bool {
        let text = rtmp::redact(&e.to_string(), &self.spec.target.stream);
        let mut s = self.stats.lock();
        if self.stop.load(Ordering::SeqCst) {
            return false;
        }
        log::warn!("live: destination {} ({}): {text}", self.spec.id, self.spec.target.host);
        s.error = Some(text);
        s.live_since = None;
        true
    }

    fn status(&self) -> DestStatus {
        let s = self.stats.lock();
        DestStatus {
            id: self.spec.id.clone(),
            state: s.state,
            error: s.error.clone(),
            // The meter keeps its last value once the worker ends; nothing is sent any more.
            kbps: if matches!(s.state, DestState::Off | DestState::Stopped) { 0 } else { s.kbps },
            bytes_sent: s.bytes_sent,
            queue_ms: self.queue.span_ms(),
            dropped: self.dropped_before + self.queue.dropped(),
            reconnects: s.reconnects,
            uptime_s: s.live_since.map_or(0, |t| t.elapsed().as_secs()),
        }
    }
}

/// How a session connects and asks for key frames (replaced in tests).
pub struct Hooks {
    /// Connects and publishes; the flag is the destination's stop: once set, it does not publish.
    pub connect: Box<dyn Fn(&Target, &AtomicBool) -> Result<Publisher, LiveError> + Send + Sync>,
    pub request_key: Box<dyn Fn() + Send + Sync>,
}

impl Hooks {
    /// Network connection (TCP/TLS) with the given key-frame request.
    pub fn network(request_key: Box<dyn Fn() + Send + Sync>) -> Hooks {
        Hooks {
            connect: Box::new(|target, stop| rtmp::connect(target, CONNECT_TIMEOUT, stop)),
            request_key,
        }
    }
}

/// Health of the whole session.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStatus {
    pub uptime_s: u64,
    pub video_frames: u64,
    pub audio_frames: u64,
    /// Encoded bitrate arriving from the worker over the last seconds.
    pub input_kbps: u32,
    pub destinations: Vec<DestStatus>,
    /// Video bitrate of each output over the last seconds (the stats dock, package P).
    pub outputs: Vec<OutputRate>,
}

/// Video bitrate of one output (its format id) as it arrives from the worker.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputRate {
    pub format: String,
    pub kbps: u32,
}

/// A running session.
pub struct Session {
    outputs: Vec<OutputFormat>,
    /// Batch track of each output's video (same order as `outputs`).
    tracks: Vec<u8>,
    /// What each output's `onMetaData` announces (same order as `outputs`).
    metas: Vec<StreamMeta>,
    headers: Arc<Mutex<HeaderSet>>,
    dests: Vec<Arc<Dest>>,
    workers: Vec<JoinHandle<()>>,
    hooks: Arc<Hooks>,
    /// Last key-frame request after a queue overflow (rate limit, [`KEY_REQUEST_EVERY`]).
    last_key_request: Option<Instant>,
    start_us: Option<i64>,
    last_ts: [u32; MAX_TRACKS as usize],
    started: Instant,
    video_frames: u64,
    audio_frames: u64,
    rate: RateMeter,
    /// Video bytes per output (same order as `outputs`).
    out_rates: Vec<RateMeter>,
    reorder_warned: bool,
    /// Batch entries skipped as unusable ([`Session::push_batch`]), and when that was last logged.
    skipped: u64,
    skip_logged: Option<Instant>,
    /// On air: started with destinations or joined by [`Session::join_stream`]; false for a
    /// recording alone (and after [`Session::end_stream`]).
    streaming: bool,
    /// The last decoder configuration per track (the worker sends each only when it changes): a
    /// recording that starts later needs them.
    configs: Vec<(u8, Vec<u8>)>,
    recording: Option<Recording>,
}

/// A meter without input for longer than this reports what came in its window (falling to 0),
/// not the rate of its last full window.
const RATE_STALE: Duration = Duration::from_secs(2);

/// Bytes per second over a sliding one-second window.
#[derive(Debug)]
struct RateMeter {
    window_start: Instant,
    bytes: u64,
    kbps: u32,
}

impl RateMeter {
    fn new() -> Self {
        RateMeter { window_start: Instant::now(), bytes: 0, kbps: 0 }
    }

    fn add(&mut self, n: usize) {
        self.bytes += n as u64;
        let elapsed = self.window_start.elapsed();
        if elapsed >= Duration::from_secs(1) {
            self.kbps = (self.bytes * 8 / 1000).saturating_mul(1000).checked_div(elapsed.as_millis() as u64).unwrap_or(0) as u32;
            self.bytes = 0;
            self.window_start = Instant::now();
        }
    }

    /// The rate now: the last full window's, or once the meter has had no input for
    /// [`RATE_STALE`], the bytes of its open window over its length (an output whose video
    /// stalled while audio keeps the session fed shows the stall).
    fn current(&self) -> u32 {
        let elapsed = self.window_start.elapsed();
        if elapsed <= RATE_STALE {
            return self.kbps;
        }
        // bits per millisecond = kbit/s
        (self.bytes.saturating_mul(8) / (elapsed.as_millis() as u64).max(1)).min(u64::from(u32::MAX)) as u32
    }
}

impl Session {
    /// Starts the destination threads; they connect at once and wait for the first key frame.
    pub fn start(outputs: &[OutputSpec], destinations: Vec<DestinationSpec>, hooks: Hooks) -> Result<Session, LiveError> {
        if outputs.is_empty() || destinations.is_empty() {
            return Err(LiveError::Config("no output or no destination".into()));
        }
        Session::open(outputs, destinations, hooks)
    }

    /// A session that encodes without destinations, for a recording alone (record-only mode).
    pub fn start_encoding(outputs: &[OutputSpec], hooks: Hooks) -> Result<Session, LiveError> {
        if outputs.is_empty() {
            return Err(LiveError::Config("no output".into()));
        }
        Session::open(outputs, Vec::new(), hooks)
    }

    fn open(outputs: &[OutputSpec], destinations: Vec<DestinationSpec>, hooks: Hooks) -> Result<Session, LiveError> {
        for (i, o) in outputs.iter().enumerate() {
            let taken = outputs[..i].iter().any(|p| p.format == o.format || p.track == o.track);
            if taken || !OutputSpec::video_track(o.track) {
                return Err(LiveError::Config(format!("output {} on track {}", o.format.as_str(), o.track)));
            }
        }
        let video = outputs.iter().map(|o| OutputHeaders { format: o.format.clone(), meta: Arc::new(Packet { type_id: MSG_DATA_AMF0, ts_ms: 0, key: false, header: true, body: flv::set_data_frame(&o.meta) }), avc: None });
        let headers = HeaderSet { video: video.collect(), aac: None };
        let formats: Vec<OutputFormat> = outputs.iter().map(|o| o.format.clone()).collect();
        if let Some(d) = destinations.iter().find(|d| !formats.contains(&d.output)) {
            return Err(LiveError::Config(format!("destination {} has no output of its format", d.id)));
        }
        let headers = Arc::new(Mutex::new(headers));
        let hooks = Arc::new(hooks);
        let mut session = Session {
            outputs: formats,
            tracks: outputs.iter().map(|o| o.track).collect(),
            metas: outputs.iter().map(|o| o.meta.clone()).collect(),
            headers: headers.clone(),
            dests: Vec::new(),
            workers: Vec::new(),
            hooks: hooks.clone(),
            last_key_request: None,
            start_us: None,
            last_ts: [0; MAX_TRACKS as usize],
            started: Instant::now(),
            video_frames: 0,
            audio_frames: 0,
            rate: RateMeter::new(),
            out_rates: outputs.iter().map(|_| RateMeter::new()).collect(),
            reorder_warned: false,
            skipped: 0,
            skip_logged: None,
            streaming: !destinations.is_empty(),
            configs: Vec::new(),
            recording: None,
        };
        for spec in destinations {
            let dest = Arc::new(Dest {
                spec,
                queue: Queue::default(),
                stats: Mutex::new(DestStats { state: DestState::Connecting, error: None, bytes_sent: 0, kbps: 0, reconnects: 0, live_since: None }),
                stop: AtomicBool::new(false),
                off: AtomicBool::new(false),
                dropped_before: 0,
            });
            let (d, h, k) = (dest.clone(), headers.clone(), hooks.clone());
            // On failure `session` drops here and stops the destinations already running.
            let worker = std::thread::Builder::new().name(format!("live-{}", dest.spec.id)).spawn(move || run_destination(&d, &h, &k)).map_err(LiveError::Io)?;
            session.dests.push(dest);
            session.workers.push(worker);
        }
        log::info!("live: session started with {} destination(s)", session.dests.len());
        Ok(session)
    }

    /// Queues `p` for every destination of output `output` (index into `outputs`; `None`: all);
    /// true when a queue overflowed.
    fn dispatch(&self, output: Option<usize>, p: &Arc<Packet>) -> bool {
        let format = output.map(|i| &self.outputs[i]);
        let mut overflowed = false;
        for d in &self.dests {
            if format.is_none_or(|f| d.spec.output == *f) {
                overflowed |= d.queue.push(p.clone());
            }
        }
        overflowed
    }

    /// Asks the encoder for a key frame after a queue overflow, at most every [`KEY_REQUEST_EVERY`].
    fn request_key(&mut self) {
        if self.last_key_request.is_some_and(|t| t.elapsed() < KEY_REQUEST_EVERY) {
            return;
        }
        self.last_key_request = Some(Instant::now());
        (self.hooks.request_key)();
    }

    /// Takes one batch from the worker. A batch whose framing is broken is refused whole. An entry
    /// that cannot be used (unknown track, time out of range, a description that does not parse,
    /// video of an output that is not running) is skipped on its own and counted: one bad entry
    /// used to cost the whole batch, a new avcC in it included, which the worker never sends again
    /// (QA1 #11).
    pub fn push_batch(&mut self, bytes: &[u8]) -> Result<(), LiveError> {
        let mut entries = parse_batch(bytes)?;
        // Interleave audio and video by time; configs keep their place before their frame.
        entries.sort_by_key(|e| e.ts_us);
        let mut kept = Vec::with_capacity(entries.len());
        let mut planned: Vec<(Option<usize>, Kind, Packet)> = Vec::with_capacity(entries.len());
        let mut reordered = false;
        let mut skipped: Option<(u64, LiveError)> = None;
        for e in entries {
            match self.plan(&e, &mut planned) {
                Ok(backwards) => {
                    reordered |= backwards;
                    kept.push(e);
                }
                Err(err) => match &mut skipped {
                    Some((n, _)) => *n += 1,
                    None => skipped = Some((1, err)),
                },
            }
        }
        self.rate.add(bytes.len());
        if reordered && !self.reorder_warned {
            self.reorder_warned = true;
            log::warn!("live: video timestamps go backwards (encoder reorders frames); composition time 0 is wrong for this encoder");
        }
        if let Some((n, first)) = skipped {
            self.skipped += n;
            if self.skip_logged.is_none_or(|t| t.elapsed() >= SKIP_LOG_EVERY) {
                self.skip_logged = Some(Instant::now());
                log::warn!("live: skipped {n} unusable batch entries ({first}); {} in this session", self.skipped);
            }
        }
        let mut overflowed = false;
        for (output, kind, p) in planned {
            let p = Arc::new(p);
            match kind {
                Kind::Frame if p.type_id == MSG_VIDEO => {
                    self.video_frames += 1;
                    if let Some(rate) = output.and_then(|o| self.out_rates.get_mut(o)) {
                        rate.add(p.body.len());
                    }
                }
                Kind::Frame => self.audio_frames += 1,
                Kind::Meta(output) => self.headers.lock().video[output].meta = p.clone(),
                Kind::Avc(output) => self.headers.lock().video[output].avc = Some(p.clone()),
                Kind::Aac => self.headers.lock().aac = Some(p.clone()),
            }
            overflowed |= self.dispatch(output, &p);
        }
        if overflowed {
            self.request_key();
        }
        for e in kept.iter().filter(|e| e.flags & FLAG_CONFIG != 0) {
            match self.configs.iter_mut().find(|(t, _)| *t == e.track) {
                Some((_, data)) => *data = e.data.to_vec(),
                None => self.configs.push((e.track, e.data.to_vec())),
            }
        }
        // The same packets, unconverted, to the recording (the entries that were kept).
        if let Some(r) = &mut self.recording {
            r.feed(&kept);
        }
        Ok(())
    }

    /// Converts one entry into the packets it becomes; on failure nothing changes (the entry is
    /// skipped). True when a video time went backwards.
    fn plan(&mut self, e: &Entry, planned: &mut Vec<(Option<usize>, Kind, Packet)>) -> Result<bool, LiveError> {
        e.check()?;
        let config = e.flags & FLAG_CONFIG != 0;
        let key = e.flags & FLAG_KEY != 0;
        let output = match e.track {
            TRACK_AUDIO => None,
            track => Some(self.tracks.iter().position(|&t| t == track).ok_or_else(|| LiveError::Protocol("video for an output that is not running".into()))?),
        };
        // WebCodecs hands out frames in decode order with presentation times and never a decode
        // time. The H.264 encoders of WebKit and Chromium do not reorder (no B-frames:
        // VideoToolbox runs with AllowFrameReordering off, Media Foundation's output is matched to
        // input order), so decode time == presentation time and the composition time is 0. A time
        // going backwards would mean reordering: the frame keeps the clamped time and it is logged.
        let body = match (output, config) {
            (None, true) => flv::aac_sequence_header(&flv::audio_specific_config(e.data)?),
            (None, false) => flv::aac_frame(e.data),
            (Some(_), true) => flv::avc_sequence_header(e.data)?,
            (Some(_), false) => flv::avc_frame(e.data, key, 0),
        };
        let start = *self.start_us.get_or_insert(e.ts_us);
        let ms = ((e.ts_us - start).max(0) / 1000).min(i64::from(u32::MAX)) as u32;
        let track = usize::from(e.track);
        let ts_ms = ms.max(self.last_ts[track]);
        self.last_ts[track] = ts_ms;
        match output {
            None => planned.push((None, if config { Kind::Aac } else { Kind::Frame }, Packet { type_id: MSG_AUDIO, ts_ms, key: false, header: config, body })),
            Some(n) if config => {
                if let Some(meta) = self.resized(n, e.data) {
                    planned.push((Some(n), Kind::Meta(n), Packet { type_id: MSG_DATA_AMF0, ts_ms, key: false, header: true, body: flv::set_data_frame(&meta) }));
                }
                planned.push((Some(n), Kind::Avc(n), Packet { type_id: MSG_VIDEO, ts_ms, key: true, header: true, body }));
            }
            Some(n) => {
                planned.push((Some(n), Kind::Frame, Packet { type_id: MSG_VIDEO, ts_ms, key, header: false, body }));
                return Ok(ms < ts_ms);
            }
        }
        Ok(false)
    }

    /// Output `n`'s metadata with the picture size of a new avcC, when that differs from what was
    /// announced: the lag fallback reconfigures a running encoder to a smaller size. FLV allows
    /// `onMetaData` again at any point of a stream and ingests keep the latest, so destinations get
    /// it before the new sequence header and reconnects resend it.
    fn resized(&mut self, n: usize, avcc: &[u8]) -> Option<StreamMeta> {
        let (width, height) = fmp4::avcc_size(avcc)?;
        let meta = &mut self.metas[n];
        if (meta.width, meta.height) == (width, height) {
            return None;
        }
        meta.width = width;
        meta.height = height;
        Some(meta.clone())
    }

    pub fn status(&self) -> SessionStatus {
        SessionStatus {
            // Since going on air (a session that recorded first went on air later).
            uptime_s: self.started.elapsed().as_secs(),
            video_frames: self.video_frames,
            audio_frames: self.audio_frames,
            input_kbps: self.rate.current(),
            destinations: self.dests.iter().map(|d| d.status()).collect(),
            outputs: self.outputs.iter().zip(&self.out_rates).map(|(f, r)| OutputRate { format: f.as_str().to_owned(), kbps: r.current() }).collect(),
        }
    }

    /// Tells every destination to unpublish and close (idempotent, does not wait).
    fn signal_stop(&self) {
        for d in &self.dests {
            d.stop.store(true, Ordering::SeqCst);
            d.queue.close();
        }
    }

    /// Stops every destination (`FCUnpublish`/`deleteStream`) and waits up to [`STOP_WAIT`] for
    /// the threads; one still blocked in a connect or write finishes on its own.
    pub fn stop(mut self) {
        self.signal_stop();
        // The recording closes its files (bounded by `record::CLOSE_WAIT`) while the destinations
        // unpublish.
        if let Some(r) = self.recording.take() {
            r.finish();
        }
        let until = Instant::now() + stop_wait();
        let mut workers = std::mem::take(&mut self.workers);
        while !workers.is_empty() && Instant::now() < until {
            let (done, running): (Vec<_>, Vec<_>) = workers.into_iter().partition(JoinHandle::is_finished);
            for w in done {
                let _ = w.join();
            }
            workers = running;
            if !workers.is_empty() {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        if workers.is_empty() {
            log::info!("live: session stopped");
        } else {
            log::warn!("live: session stopped; {} destination(s) still closing in the background", workers.len());
        }
    }
}

/// At most this many destinations in a session (`config::MAX_DESTINATIONS`).
const MAX_SESSION_DESTINATIONS: usize = 16;

/// Destinations on and off while live (PLAN W9): one destination stops or (re)starts without
/// touching the encoder or the other destinations.
impl Session {
    /// Turns a destination off: it unpublishes and stays in the status as [`DestState::Off`].
    /// False when the session has no destination with this id.
    pub fn stop_destination(&mut self, id: &str) -> bool {
        let Some(d) = self.dests.iter().find(|d| d.spec.id == id) else { return false };
        d.off.store(true, Ordering::SeqCst);
        d.stop.store(true, Ordering::SeqCst);
        d.queue.close();
        d.set_state(DestState::Off);
        log::info!("live: destination {id} turned off");
        true
    }

    /// Stops a destination whose restart with new settings failed (no key for its new server, a
    /// format that is not on air, …): its earlier run must not go on with the old settings. It
    /// stays in the status as [`DestState::Stopped`] with `error` (the Live Studio shows the error
    /// and a retry; a key entered again restarts it). False when the session has no such id.
    pub fn halt_destination(&mut self, id: &str, error: &str) -> bool {
        let Some(d) = self.dests.iter().find(|d| d.spec.id == id) else { return false };
        // Not "off": its worker, if it still runs, ends as stopped and keeps the error.
        d.off.store(false, Ordering::SeqCst);
        d.stop.store(true, Ordering::SeqCst);
        d.queue.close();
        d.set_state(DestState::Stopped);
        let text = rtmp::redact(error, &d.spec.target.stream);
        log::warn!("live: destination {id} stopped: {text}");
        d.stats.lock().error = Some(text);
        true
    }

    /// Starts a destination while live, or restarts the one with this id (turned on again, new
    /// key or server, retry after giving up). A restarted destination keeps its counters. It
    /// connects at once, gets the stream headers and resumes at the next key frame.
    pub fn start_destination(&mut self, spec: DestinationSpec) -> Result<(), LiveError> {
        // A session that only records starts no destination (only `join_stream` puts it on air).
        if !self.streaming {
            return Err(LiveError::Config("not live".into()));
        }
        if !self.outputs.contains(&spec.output) {
            let e = LiveError::Config(format!("destination {} has no output of its format", spec.id));
            // A running destination moved to a format that is not on air: its earlier run must not
            // go on in the old format. It stops and its status says why.
            self.halt_destination(&spec.id, &e.to_string());
            return Err(e);
        }
        let old = self.dests.iter().position(|d| d.spec.id == spec.id);
        if old.is_none() && self.dests.len() >= MAX_SESSION_DESTINATIONS {
            return Err(LiveError::Config(format!("at most {MAX_SESSION_DESTINATIONS} destinations")));
        }
        let mut stats = DestStats { state: DestState::Connecting, error: None, bytes_sent: 0, kbps: 0, reconnects: 0, live_since: None };
        let mut dropped_before = 0;
        if let Some(prev) = old.map(|i| &self.dests[i]) {
            // The earlier run unpublishes and ends on its own thread.
            prev.stop.store(true, Ordering::SeqCst);
            prev.queue.close();
            let s = prev.stats.lock();
            stats.bytes_sent = s.bytes_sent;
            stats.reconnects = s.reconnects;
            dropped_before = prev.dropped_before + prev.queue.dropped();
        }
        let dest = Arc::new(Dest { spec, queue: Queue::default(), stats: Mutex::new(stats), stop: AtomicBool::new(false), off: AtomicBool::new(false), dropped_before });
        let (d, h, k) = (dest.clone(), self.headers.clone(), self.hooks.clone());
        let worker = std::thread::Builder::new().name(format!("live-{}", dest.spec.id)).spawn(move || run_destination(&d, &h, &k)).map_err(LiveError::Io)?;
        log::info!("live: destination {} {}", dest.spec.id, if old.is_some() { "restarted" } else { "added" });
        match old {
            Some(i) => self.dests[i] = dest,
            None => self.dests.push(dest),
        }
        // Threads of earlier runs that have ended are joined; one still closing ends on its own.
        let (done, running): (Vec<_>, Vec<_>) = std::mem::take(&mut self.workers).into_iter().partition(JoinHandle::is_finished);
        for w in done {
            let _ = w.join();
        }
        self.workers = running;
        self.workers.push(worker);
        Ok(())
    }

    /// Ids and states of the session's destinations.
    pub fn destination_states(&self) -> Vec<(String, DestState)> {
        self.dests.iter().map(|d| (d.spec.id.clone(), d.stats.lock().state)).collect()
    }
}

/// Recording and going on and off air while the encoder runs (package K).
impl Session {
    /// On air (destinations started and not ended with [`Session::end_stream`]).
    pub fn streaming(&self) -> bool {
        self.streaming
    }

    /// Formats and batch tracks of the encoded outputs.
    pub fn outputs(&self) -> Vec<(OutputFormat, u8)> {
        self.outputs.iter().cloned().zip(self.tracks.iter().copied()).collect()
    }

    /// Puts a session that only records on air: every destination starts (none when one of them
    /// has no output of its format). The on-air time counts from now.
    pub fn join_stream(&mut self, destinations: Vec<DestinationSpec>) -> Result<(), LiveError> {
        if self.streaming {
            return Err(LiveError::Config("already live".into()));
        }
        if destinations.is_empty() {
            return Err(LiveError::Config("no destination".into()));
        }
        if let Some(d) = destinations.iter().find(|d| !self.outputs.contains(&d.output)) {
            return Err(LiveError::Config(format!("destination {} has no output of its format", d.id)));
        }
        self.dests.clear();
        self.streaming = true;
        for spec in destinations {
            if let Err(e) = self.start_destination(spec) {
                self.end_stream();
                return Err(e);
            }
        }
        self.started = Instant::now();
        log::info!("live: a recording session went live with {} destination(s)", self.dests.len());
        Ok(())
    }

    /// Takes the session off air while it keeps encoding for the recording: every destination
    /// unpublishes on its own thread (joined by `stop`), none is left in the status.
    pub fn end_stream(&mut self) {
        self.signal_stop();
        self.dests.clear();
        self.streaming = false;
        log::info!("live: stream ended, the recording goes on");
    }

    /// Adds a recording of outputs this session encodes; it starts at their next key frame (one
    /// is asked for).
    pub fn attach_recording(&mut self, mut recording: Recording) -> Result<(), LiveError> {
        if self.recording.is_some() {
            return Err(LiveError::Record("already recording".into()));
        }
        let outputs = self.outputs();
        if let Some((format, _)) = recording.tracks().into_iter().find(|t| !outputs.contains(t)) {
            return Err(LiveError::Record(format!("{} is not encoded in this session", format.as_str())));
        }
        let configs: Vec<(u8, &[u8])> = self.configs.iter().map(|(t, d)| (*t, d.as_slice())).collect();
        recording.configs(&configs);
        self.recording = Some(recording);
        (self.hooks.request_key)();
        Ok(())
    }

    pub fn recording(&self) -> bool {
        self.recording.is_some()
    }

    pub fn recording_status(&self) -> Option<RecordStatus> {
        self.recording.as_ref().map(Recording::status)
    }

    /// Pauses or resumes the recording (false without one); resuming asks for a key frame.
    pub fn pause_recording(&mut self, paused: bool) -> bool {
        let Some(r) = &mut self.recording else { return false };
        if r.set_paused(paused) {
            (self.hooks.request_key)();
        }
        true
    }

    /// Detaches the recording; the caller finishes it off the session's lock
    /// ([`Recording::finish`] waits for the files to close).
    pub fn take_recording(&mut self) -> Option<Recording> {
        self.recording.take()
    }
}

impl Drop for Session {
    /// A session dropped without `stop` (start error, app exit) still closes its destinations.
    fn drop(&mut self) {
        self.signal_stop();
    }
}

/// [`STOP_WAIT`]; in tests × the timing scale, so a slow runner's worker threads still leave
/// within it (the tests compare with this, not with the constant).
fn stop_wait() -> Duration {
    #[cfg(test)]
    return crate::budget::scaled(STOP_WAIT);
    #[cfg(not(test))]
    STOP_WAIT
}

fn sleep_unless_stopped(dest: &Dest, total: Duration) {
    let until = Instant::now() + total;
    while Instant::now() < until && !dest.stop.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Whether a destination stops retrying: the server refused the stream [`MAX_REJECTIONS`] times
/// in a row ("in use" not counted, [`counts_as_refusal`]), or it has not been live for
/// [`RETRY_TOTAL`].
fn gives_up(rejections: u32, failing_for: Duration) -> bool {
    rejections >= MAX_REJECTIONS || failing_for >= RETRY_TOTAL
}

/// Records a failed attempt and waits out the backoff; false when the destination gives up (it
/// stays stopped with its error, its queue closed).
fn after_failure(dest: &Dest, e: &LiveError, rejections: &mut u32, failing_since: Instant, backoff: &mut Duration) -> bool {
    // Stopped meanwhile (turned off, halted with its own error, session end): nothing to record.
    if dest.stop.load(Ordering::SeqCst) {
        return false;
    }
    *rejections = if counts_as_refusal(e) { *rejections + 1 } else { 0 };
    // Stopped since the check: the halt's reason stays.
    if !dest.fail(e) {
        return false;
    }
    if gives_up(*rejections, failing_since.elapsed()) {
        log::warn!("live: destination {} gives up after {} s without a connection", dest.spec.id, failing_since.elapsed().as_secs());
        dest.queue.close();
        return false;
    }
    sleep_unless_stopped(dest, *backoff);
    *backoff = (*backoff * 2).min(BACKOFF_MAX);
    true
}

/// A refusal of the stream key. "Stream key in use" is none: after a key or settings restart the
/// ingest may still hold the earlier stream, and three such answers in a few seconds stopped the
/// destination for good (QA1 #10); it is retried like a lost connection, within [`RETRY_TOTAL`].
fn counts_as_refusal(e: &LiveError) -> bool {
    matches!(e, LiveError::Rejected(text) if !rtmp::in_use(text))
}

fn run_destination(dest: &Dest, headers: &Mutex<HeaderSet>, hooks: &Hooks) {
    let mut backoff = Duration::from_secs(1);
    let mut first = true;
    // Since when the destination has not been live, and how often in a row it was refused.
    let mut failing_since = Instant::now();
    let mut rejections = 0u32;
    while !dest.stop.load(Ordering::SeqCst) {
        dest.set_state(if first { DestState::Connecting } else { DestState::Reconnecting });
        if !first {
            dest.stats.lock().reconnects += 1;
        }
        first = false;
        let mut publisher = match (hooks.connect)(&dest.spec.target, &dest.stop) {
            Ok(p) => p,
            Err(_) if dest.stop.load(Ordering::SeqCst) => break,
            Err(e) => {
                if !after_failure(dest, &e, &mut rejections, failing_since, &mut backoff) {
                    break;
                }
                continue;
            }
        };
        // The queue starts taking packets and the headers are copied under the header lock. The
        // session updates the header set under that lock before it queues the header, and queues
        // a frame only after every header before it: so every frame in the queue comes after the
        // headers copied here (a later header is queued too). Restarting first and copying after
        // let an old-size key frame into the queue behind a new avcC in the copy. Lock order:
        // headers, then queue; the session never holds both.
        let set = {
            let headers = headers.lock();
            dest.queue.restart();
            headers.clone()
        };
        // Turned off or halted while it connected or up to here: no headers, no key frame, no
        // "live" (QA1 #18). A stop after this check may still cost a key frame and the headers,
        // then drains and unpublishes ([`pump`]); it never shows as live ([`Dest::set_state`]).
        if dest.stop.load(Ordering::SeqCst) {
            publisher.close();
            break;
        }
        (hooks.request_key)();
        let own = set.video.iter().find(|h| h.format == dest.spec.output);
        let initial: Vec<Arc<Packet>> = [own.map(|h| h.meta.clone()), own.and_then(|h| h.avc.clone()), set.aac.clone()].into_iter().flatten().collect();
        let mut conn = Connection::new();
        let mut live_since = None;
        let result = initial.iter().try_for_each(|p| conn.send(dest, &mut publisher, p)).and_then(|()| {
            dest.set_state(DestState::Live);
            live_since = Some(Instant::now());
            pump(dest, &mut publisher, &mut conn)
        });
        match result {
            Ok(()) => {
                publisher.close();
                break;
            }
            Err(e) => {
                dest.queue.disconnect();
                if live_since.is_some_and(|t: Instant| t.elapsed() >= STABLE_LIVE) {
                    failing_since = Instant::now();
                    rejections = 0;
                    backoff = Duration::from_secs(1);
                }
                if !after_failure(dest, &e, &mut rejections, failing_since, &mut backoff) {
                    break;
                }
            }
        }
    }
    dest.set_state(if dest.off.load(Ordering::SeqCst) { DestState::Off } else { DestState::Stopped });
}

/// Timestamps of one connection: rebased to start at 0, never decreasing per message type.
struct Connection {
    base: Option<u32>,
    last: [u32; 3],
    rate: RateMeter,
}

impl Connection {
    fn new() -> Self {
        Connection { base: None, last: [0; 3], rate: RateMeter::new() }
    }

    fn send(&mut self, dest: &Dest, p: &mut Publisher, pkt: &Packet) -> Result<(), LiveError> {
        let slot = match pkt.type_id {
            MSG_VIDEO => 0,
            MSG_AUDIO => 1,
            _ => 2,
        };
        let ts = if pkt.header && slot == 2 {
            // The data slot only ever carries headers (`onMetaData`): one resent mid-stream goes
            // out at the media's time, not at 0.
            self.last.into_iter().max().unwrap_or(0)
        } else if pkt.header {
            self.last[slot]
        } else {
            let base = *self.base.get_or_insert(pkt.ts_ms);
            pkt.ts_ms.saturating_sub(base).max(self.last[slot])
        };
        self.last[slot] = ts;
        let before = p.bytes_out();
        p.send(pkt.type_id, ts, &pkt.body)?;
        let sent = p.bytes_out() - before;
        self.rate.add(sent as usize);
        let mut s = dest.stats.lock();
        s.bytes_sent += sent;
        s.kbps = self.rate.kbps;
        Ok(())
    }
}

/// How long an ending destination still sends what is queued before it unpublishes (within
/// [`STOP_WAIT`]).
const DRAIN_WAIT: Duration = Duration::from_millis(1500);

fn pump(dest: &Dest, p: &mut Publisher, conn: &mut Connection) -> Result<(), LiveError> {
    let mut last_poll = Instant::now();
    loop {
        if dest.stop.load(Ordering::SeqCst) {
            return drain(dest, p, conn);
        }
        if let Some(pkt) = dest.queue.pop(Duration::from_millis(50)) {
            conn.send(dest, p, &pkt)?;
        }
        if last_poll.elapsed() >= Duration::from_millis(100) {
            p.poll()?;
            last_poll = Instant::now();
        }
    }
}

/// The destination ends: what already reached its queue still goes out, at most [`DRAIN_WAIT`],
/// so a stream ends with its last frames instead of losing the ones still queued (QA 2026-12-19).
fn drain(dest: &Dest, p: &mut Publisher, conn: &mut Connection) -> Result<(), LiveError> {
    let until = Instant::now() + DRAIN_WAIT;
    while Instant::now() < until {
        let Some(pkt) = dest.queue.pop(Duration::ZERO) else { break };
        conn.send(dest, p, &pkt)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::budget::scaled;
    use crate::live::flv::tests::{AVCC, WEBKIT_ESDS};
    use crate::live::rtmp::tests::{mock_server, Mode};
    use crate::live::rtmp::MSG_DATA_AMF0;

    fn entry(out: &mut Vec<u8>, track: u8, flags: u8, ts_us: i64, data: &[u8]) {
        out.push(track);
        out.push(flags);
        out.extend_from_slice(&ts_us.to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(data);
    }

    fn meta() -> StreamMeta {
        StreamMeta { width: 1280, height: 720, fps: 30.0, video_kbps: 4500, audio_kbps: 160, sample_rate: 48_000, channels: 2 }
    }

    fn landscape() -> OutputSpec {
        OutputSpec { format: OutputFormat::Landscape, track: TRACK_VIDEO_LANDSCAPE, meta: meta() }
    }

    #[test]
    fn batch_round_trip_and_bounds() {
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 33_333, &[1, 2, 3]);
        entry(&mut b, TRACK_AUDIO, 0, 21_333, &[9]);
        let e = parse_batch(&b).unwrap();
        assert_eq!(e, vec![
            Entry { track: 0, flags: 1, ts_us: 33_333, data: &[1, 2, 3] },
            Entry { track: 1, flags: 0, ts_us: 21_333, data: &[9] },
        ]);
        assert!(parse_batch(&b[..b.len() - 1]).is_err(), "data truncated");
        assert!(parse_batch(&b[..5]).is_err(), "header truncated");
        // Track and time are checked per entry, so one bad entry does not cost its batch.
        let mut bad = Vec::new();
        entry(&mut bad, MAX_TRACKS, 0, 0, &[1]);
        assert!(parse_batch(&bad).unwrap()[0].check().is_err(), "unknown track");
        let mut other = Vec::new();
        entry(&mut other, 3, 0, 0, &[1]);
        assert_eq!(parse_batch(&other).unwrap()[0].track, 3, "a third format's track");
        let mut bad = Vec::new();
        entry(&mut bad, 0, 0, -5, &[1]);
        assert!(parse_batch(&bad).unwrap()[0].check().is_err(), "negative timestamp");
        let mut huge = vec![0u8, 0];
        huge.extend_from_slice(&0i64.to_le_bytes());
        huge.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(parse_batch(&huge).is_err(), "announced length beyond the limit");
        assert!(parse_batch(&[]).unwrap().is_empty());
    }

    fn pkt(type_id: u8, ts_ms: u32, key: bool, header: bool) -> Arc<Packet> {
        Arc::new(Packet { type_id, ts_ms, key, header, body: vec![0; 10] })
    }

    #[test]
    fn queue_waits_for_a_key_frame_after_restart() {
        let q = Queue::default();
        q.restart();
        q.push(pkt(MSG_AUDIO, 0, false, false));
        q.push(pkt(MSG_VIDEO, 0, false, false));
        q.push(pkt(MSG_VIDEO, 33, false, true)); // header passes
        q.push(pkt(MSG_VIDEO, 66, true, false));
        q.push(pkt(MSG_AUDIO, 70, false, false));
        assert_eq!(q.dropped(), 2);
        let got: Vec<(u32, bool)> = std::iter::from_fn(|| q.pop(Duration::from_millis(1))).map(|p| (p.ts_ms, p.header)).collect();
        assert_eq!(got, vec![(33, true), (66, false), (70, false)]);
    }

    #[test]
    fn overflowing_queue_drops_to_the_next_key_frame_but_keeps_headers() {
        let q = Queue::default();
        q.restart();
        q.push(pkt(MSG_VIDEO, 0, true, false));
        q.push(pkt(MSG_AUDIO, 0, false, true));
        for i in 1..=100u32 {
            q.push(pkt(MSG_VIDEO, i * 33, false, false));
        }
        // 3.3 s of stream time: everything but the header went, and it waits for a key frame.
        assert!(q.dropped() > 90);
        assert_eq!(q.span_ms(), 0);
        q.push(pkt(MSG_VIDEO, 3400, false, false));
        q.push(pkt(MSG_VIDEO, 3433, true, false));
        let got: Vec<(u32, bool)> = std::iter::from_fn(|| q.pop(Duration::from_millis(1))).map(|p| (p.ts_ms, p.key)).collect();
        assert_eq!(got, vec![(0, false), (3433, true)]);
    }

    #[test]
    fn closed_queue_returns_at_once() {
        let q = Queue::default();
        q.close();
        let t = Instant::now();
        assert!(q.pop(scaled(Duration::from_secs(5))).is_none());
        assert!(t.elapsed() < scaled(Duration::from_secs(1)));
    }

    #[test]
    fn session_streams_headers_and_frames_to_the_mock_server() {
        let (port, server) = mock_server(Mode::Accept);
        let keys = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let k = keys.clone();
        let hooks = Hooks::network(Box::new(move || {
            k.fetch_add(1, Ordering::SeqCst);
        }));
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "session-key").unwrap();
        let mut session = Session::start(&[landscape()], vec![DestinationSpec { id: "yt".into(), output: OutputFormat::Landscape, target }], hooks).unwrap();
        // Wait until the destination is live (connected and published).
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while session.status().destinations[0].state != DestState::Live {
            assert!(Instant::now() < until, "destination did not go live: {:?}", session.status().destinations[0]);
            std::thread::sleep(Duration::from_millis(10));
        }
        let t0 = 5_000_000i64;
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, t0, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, t0, &[0, 0, 0, 2, 0x65, 0x88]);
        entry(&mut b, TRACK_AUDIO, FLAG_CONFIG, t0 + 1000, &WEBKIT_ESDS);
        entry(&mut b, TRACK_AUDIO, 0, t0 + 1000, &[0x21, 0x10]);
        session.push_batch(&b).unwrap();
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, 0, t0 + 33_333, &[0, 0, 0, 2, 0x41, 0x9A]);
        entry(&mut b, TRACK_AUDIO, 0, t0 + 22_333, &[0x21, 0x11]);
        session.push_batch(&b).unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while session.status().destinations[0].bytes_sent < 100 {
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(10));
        }
        // Wait until every packet was taken before counting (not a fixed time; `stop` would send
        // the rest too, `stop_sends_what_is_queued_before_unpublishing`). The server's ping may
        // still be unread then: `Publisher::close` reads it before unpublishing.
        while !session.dests[0].queue.state.lock().items.is_empty() {
            assert!(Instant::now() < until, "the queue was not sent");
            std::thread::sleep(Duration::from_millis(10));
        }
        let status = session.status();
        assert_eq!((status.video_frames, status.audio_frames), (2, 2));
        session.stop();
        let seen = server.join().unwrap();
        assert!(keys.load(Ordering::SeqCst) >= 1, "a key frame was requested after connecting");
        let summary: Vec<(u8, u32, Vec<u8>)> = seen.media.iter().map(|m| (m.type_id, m.timestamp, m.payload[..2.min(m.payload.len())].to_vec())).collect();
        // Metadata first; the sequence headers arrive through the queue (none existed when it
        // connected), then the frames rebased to 0 ms.
        assert_eq!(summary[0].0, MSG_DATA_AMF0);
        let rest: Vec<(u8, u32, Vec<u8>)> = summary[1..].to_vec();
        assert_eq!(rest, vec![
            (MSG_VIDEO, 0, vec![0x17, 0x00]),
            (MSG_VIDEO, 0, vec![0x17, 0x01]),
            (MSG_AUDIO, 0, vec![0xAF, 0x00]),
            (MSG_AUDIO, 1, vec![0xAF, 0x01]),
            (MSG_AUDIO, 22, vec![0xAF, 0x01]),
            (MSG_VIDEO, 33, vec![0x27, 0x01]),
        ]);
        assert_eq!(&seen.media[3].payload[2..], &[0x11, 0x90], "WebKit's ES_Descriptor became the bare AudioSpecificConfig");
        let names: Vec<&str> = seen.commands.iter().map(|c| c[0].as_str().unwrap()).collect();
        assert_eq!(names.last(), Some(&"deleteStream"));
    }

    /// A stop right after the last push still sends every frame that reached the queue before the
    /// stream is deleted (QA 2026-12-19: closing while live lost the end of the stream).
    #[test]
    fn stop_sends_what_is_queued_before_unpublishing() {
        let (port, server) = mock_server(Mode::Accept);
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "drain-key").unwrap();
        let mut session = Session::start(&[landscape()], vec![DestinationSpec { id: "yt".into(), output: OutputFormat::Landscape, target }], Hooks::network(Box::new(|| {}))).unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while session.status().destinations[0].state != DestState::Live {
            assert!(Instant::now() < until, "destination did not go live");
            std::thread::sleep(Duration::from_millis(10));
        }
        let t0 = 5_000_000i64;
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, t0, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, t0, &[0, 0, 0, 2, 0x65, 0x88]);
        // Two seconds of frames: within the queue's bound (`MAX_QUEUE_MS`), so none is dropped.
        for n in 1..60i64 {
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, 0, t0 + n * 33_333, &[0, 0, 0, 2, 0x41, n as u8]);
        }
        session.push_batch(&b).unwrap();
        // Stopped at once: the frames are queued, most not sent yet.
        session.stop();
        let seen = server.join().unwrap();
        let frames = seen.media.iter().filter(|m| m.type_id == MSG_VIDEO && m.payload.get(1) == Some(&0x01)).count();
        assert_eq!(frames, 60, "every queued frame reached the server");
        let names: Vec<&str> = seen.commands.iter().map(|c| c[0].as_str().unwrap()).collect();
        assert_eq!(names.last(), Some(&"deleteStream"));
    }

    #[test]
    fn failing_destination_reconnects_and_reports_without_the_key() {
        let hooks = Hooks { connect: Box::new(|_, _| Err(LiveError::Rejected("NetStream.Publish.BadName: hidden-key-77".into()))), request_key: Box::new(|| {}) };
        let target = Target::new("rtmp://127.0.0.1:1/live", "hidden-key-77").unwrap();
        let session = Session::start(&[landscape()], vec![DestinationSpec { id: "x".into(), output: OutputFormat::Landscape, target }], hooks).unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(5));
        loop {
            let d = &session.status().destinations[0];
            if d.reconnects >= 1 {
                let err = d.error.clone().unwrap();
                assert!(err.contains("BadName") && !err.contains("hidden-key-77"), "{err}");
                break;
            }
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(20));
        }
        let t = Instant::now();
        session.stop();
        // A worker left in its backoff would hold `stop` for the whole stop wait.
        assert!(t.elapsed() < stop_wait(), "stop interrupts the backoff");
    }

    #[test]
    fn a_server_that_drops_right_after_publishing_gets_a_growing_backoff() {
        // Every connection is taken and dropped at once. Before the fix each one counted as live:
        // the backoff went back to 1 s and a key frame was forced every second, for ever.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let accepted = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let a = accepted.clone();
        std::thread::spawn(move || {
            for s in listener.incoming() {
                let Ok(s) = s else { return };
                a.fetch_add(1, Ordering::SeqCst);
                std::thread::spawn(move || crate::live::rtmp::tests::serve(s, Mode::AcceptThenDrop));
            }
        });
        let keys = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let k = keys.clone();
        let network = Hooks::network(Box::new(move || {
            k.fetch_add(1, Ordering::SeqCst);
        }));
        // When the worker connects, noted on its own thread: the backoff lies between two of these.
        let tries = Arc::new(Mutex::new(Vec::new()));
        let noted = tries.clone();
        let hooks = Hooks {
            connect: Box::new(move |target, stop| {
                noted.lock().push(Instant::now());
                (network.connect)(target, stop)
            }),
            request_key: network.request_key,
        };
        let target = Target::new(&format!("rtmp://127.0.0.1:{port}/live"), "drop-key").unwrap();
        let session = Session::start(&[landscape()], vec![DestinationSpec { id: "d".into(), output: OutputFormat::Landscape, target }], hooks).unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(10));
        while tries.lock().len() < 3 {
            assert!(Instant::now() < until, "{} connections", tries.lock().len());
            std::thread::sleep(Duration::from_millis(20));
        }
        session.stop();
        // Backoffs of 1 s and 2 s (1 s each time before); a busy machine only makes them longer.
        let tries = tries.lock();
        let (first, second) = (tries[1] - tries[0], tries[2] - tries[1]);
        assert!(first >= Duration::from_secs(1) && second >= Duration::from_secs(2), "{first:?}, {second:?}");
        assert!(accepted.load(Ordering::SeqCst) >= 1, "the server took a connection");
        assert!(keys.load(Ordering::SeqCst) as usize <= tries.len(), "one key frame per connection at most");
    }

    #[test]
    fn stop_does_not_wait_for_a_hanging_connect() {
        let hang = stop_wait() * 3;
        let hooks = Hooks {
            connect: Box::new(move |_, _| {
                std::thread::sleep(hang);
                Err(LiveError::Timeout("connection".into()))
            }),
            request_key: Box::new(|| {}),
        };
        let target = Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        let session = Session::start(&[landscape()], vec![DestinationSpec { id: "h".into(), output: OutputFormat::Landscape, target }], hooks).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        let t = Instant::now();
        session.stop();
        assert!(t.elapsed() < stop_wait() + scaled(Duration::from_secs(1)), "took {:?}", t.elapsed());
    }

    #[test]
    fn a_dropped_session_stops_its_destinations() {
        let attempts = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let a = attempts.clone();
        let hooks = Hooks {
            connect: Box::new(move |_, _| {
                a.fetch_add(1, Ordering::SeqCst);
                Err(LiveError::Closed)
            }),
            request_key: Box::new(|| {}),
        };
        let target = Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        let session = Session::start(&[landscape()], vec![DestinationSpec { id: "d".into(), output: OutputFormat::Landscape, target }], hooks).unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(2));
        while attempts.load(Ordering::SeqCst) == 0 {
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(5));
        }
        drop(session);
        let after_drop = attempts.load(Ordering::SeqCst);
        // Without the stop flag the 1 s backoff would end in a second attempt.
        std::thread::sleep(Duration::from_millis(1500));
        assert_eq!(attempts.load(Ordering::SeqCst), after_drop);
    }

    /// A fake RTMP ingest that serves its `n`-th connection (from 0) in `mode(n)`; counts them.
    fn ingest(mode: impl Fn(u32) -> Mode + Send + 'static) -> (u16, Arc<std::sync::atomic::AtomicU32>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let accepted = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let a = accepted.clone();
        std::thread::spawn(move || {
            for s in listener.incoming() {
                let Ok(s) = s else { return };
                let m = mode(a.fetch_add(1, Ordering::SeqCst));
                std::thread::spawn(move || crate::live::rtmp::tests::serve(s, m));
            }
        });
        (port, accepted)
    }

    #[test]
    fn a_refused_stream_key_stops_the_destination_and_keeps_the_error() {
        let (port, accepted) = ingest(|_| Mode::Unauthorized);
        let url = format!("rtmp://127.0.0.1:{port}/live");
        let session = Session::start(&[landscape()], vec![spec("r", &url, "secret-key-9")], Hooks::network(Box::new(|| {}))).unwrap();
        // Backoff 1 s + 2 s between the three attempts.
        let d = wait_for(&session, "r", "stopped", |d| d.state == DestState::Stopped);
        assert_eq!(accepted.load(Ordering::SeqCst), MAX_REJECTIONS);
        let err = d.error.clone().expect("the error stays for the UI");
        assert!(err.contains("NetStream.Publish.Rejected") && !err.contains("secret-key-9"), "{err}");
        std::thread::sleep(Duration::from_millis(1200));
        assert_eq!(accepted.load(Ordering::SeqCst), MAX_REJECTIONS, "no attempt after giving up");
        session.stop();
    }

    /// QA1 #10: after a key or settings restart the ingest may still hold the earlier stream and
    /// answer "already publishing"; three such answers used to stop the destination for good.
    #[test]
    fn a_key_still_in_use_is_retried_until_the_ingest_takes_the_stream() {
        let (port, accepted) = ingest(|n| if n < MAX_REJECTIONS { Mode::InUse } else { Mode::Accept });
        let url = format!("rtmp://127.0.0.1:{port}/live");
        let session = Session::start(&[landscape()], vec![spec("busy", &url, "busy-key")], Hooks::network(Box::new(|| {}))).unwrap();
        // Backoffs of 1 s, 2 s and 4 s before the fourth attempt.
        let until = Instant::now() + scaled(Duration::from_secs(14));
        loop {
            let d = session.status().destinations[0].clone();
            if d.state == DestState::Live {
                break;
            }
            assert!(d.state != DestState::Stopped, "gave up: {d:?}");
            assert!(Instant::now() < until, "not live: {d:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(accepted.load(Ordering::SeqCst), MAX_REJECTIONS + 1);
        assert!(counts_as_refusal(&LiveError::Rejected("NetStream.Publish.Rejected: auth".into())));
        assert!(!counts_as_refusal(&LiveError::Rejected("NetStream.Publish.BadName: Already publishing".into())));
        session.stop();
    }

    /// QA1 #18: turned off while connecting, a destination neither publishes nor goes live nor
    /// asks the encoders for a key frame.
    #[test]
    fn a_destination_turned_off_while_connecting_never_goes_live() {
        let (port, server) = mock_server(Mode::SlowCreateStream(Duration::from_millis(400)));
        let keys = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let started = Arc::new(AtomicBool::new(false));
        let (k, st) = (keys.clone(), started.clone());
        let hooks = Hooks {
            connect: Box::new(move |target, stop| {
                st.store(true, Ordering::SeqCst);
                rtmp::connect(target, scaled(CONNECT_TIMEOUT), stop)
            }),
            request_key: Box::new(move || {
                k.fetch_add(1, Ordering::SeqCst);
            }),
        };
        let mut session = Session::start(&[landscape()], vec![spec("o", &format!("rtmp://127.0.0.1:{port}/live"), "off-key")], hooks).unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while !started.load(Ordering::SeqCst) {
            assert!(Instant::now() < until, "never connected");
            std::thread::sleep(Duration::from_millis(5));
        }
        std::thread::sleep(Duration::from_millis(100));
        assert!(session.stop_destination("o"));
        let seen = server.join().unwrap();
        let names: Vec<&str> = seen.commands.iter().map(|c| c[0].as_str().unwrap()).collect();
        assert!(!names.contains(&"publish") && seen.media.is_empty(), "{names:?}");
        let d = wait_for(&session, "o", "off", |d| d.state == DestState::Off);
        assert_eq!((d.bytes_sent, d.error), (0, None), "nothing was streamed and no error kept");
        assert_eq!(keys.load(Ordering::SeqCst), 0);
        session.stop();
    }

    #[test]
    fn retrying_is_capped() {
        assert!(!gives_up(0, Duration::from_secs(60)));
        assert!(!gives_up(MAX_REJECTIONS - 1, Duration::ZERO));
        assert!(gives_up(MAX_REJECTIONS, Duration::ZERO), "repeated refusals are final");
        assert!(!gives_up(0, RETRY_TOTAL - Duration::from_secs(1)));
        assert!(gives_up(0, RETRY_TOTAL), "PLAN W9: reconnecting ends after 10 min");
    }

    /// Hooks whose destinations never connect, so nothing leaves their queues.
    fn offline_hooks(request_key: Box<dyn Fn() + Send + Sync>) -> Hooks {
        Hooks {
            connect: Box::new(|_, _| {
                std::thread::sleep(Duration::from_millis(200));
                Err(LiveError::Closed)
            }),
            request_key,
        }
    }

    fn offline_session(request_key: Box<dyn Fn() + Send + Sync>) -> Session {
        let target = Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        Session::start(&[landscape()], vec![DestinationSpec { id: "q".into(), output: OutputFormat::Landscape, target }], offline_hooks(request_key)).unwrap()
    }

    /// Marks every destination's connection as up, so its queue takes packets (the offline hooks
    /// never connect).
    fn connected(session: &Session) {
        for d in &session.dests {
            d.queue.restart();
        }
    }

    /// QA1 #11: an unusable entry is skipped on its own; the configs and frames around it stay.
    #[test]
    fn a_bad_entry_is_skipped_and_the_rest_of_the_batch_kept() {
        let mut session = offline_session(Box::new(|| {}));
        connected(&session);
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, 0, -5, &[1]); // time out of range
        entry(&mut b, TRACK_AUDIO, FLAG_CONFIG, 500, &[0x03]); // broken AAC description
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 1000, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 1000, &[0, 0, 0, 2, 0x65, 0x88]);
        entry(&mut b, TRACK_VIDEO_PORTRAIT, FLAG_KEY, 1000, &[0, 0, 0, 2, 0x65, 0x88]); // no such output
        entry(&mut b, MAX_TRACKS, 0, 1000, &[1]); // unknown track
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, 0, 34_333, &[0, 0, 0, 2, 0x41, 0x9A]);
        session.push_batch(&b).unwrap();
        let queued = |session: &Session| -> Vec<(u32, bool)> { session.dests[0].queue.state.lock().items.iter().map(|p| (p.ts_ms, p.header)).collect() };
        assert_eq!(queued(&session), [(0, true), (0, false), (33, false)], "the AVC header and both frames");
        assert!(session.headers.lock().video[0].avc.is_some(), "the new avcC is kept for reconnects");
        assert_eq!(session.configs, vec![(TRACK_VIDEO_LANDSCAPE, AVCC.to_vec())]);
        assert_eq!((session.status().video_frames, session.start_us, session.skipped), (2, Some(1000), 4), "skipped entries do not start the clock");
        // Broken framing still refuses the whole batch.
        assert!(session.push_batch(&b[..b.len() - 1]).is_err());
        assert_eq!(queued(&session).len(), 3);
        session.stop();
    }

    /// QA1 #5: a destination that is not connected queues nothing; its queue used to overflow
    /// after 3 s and force a key frame on every encoder, again and again while it reconnected.
    #[test]
    fn a_destination_without_a_connection_queues_nothing_and_asks_for_no_key_frame() {
        let keys = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let k = keys.clone();
        let mut session = offline_session(Box::new(move || {
            k.fetch_add(1, Ordering::SeqCst);
        }));
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 0, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 0, &[0, 0, 0, 2, 0x65, 0x88]);
        for i in 1..=120i64 {
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, 0, i * 33_333, &[0, 0, 0, 2, 0x41, 0x9A]);
        }
        session.push_batch(&b).unwrap();
        assert_eq!(keys.load(Ordering::SeqCst), 0, "no key frame forced");
        let q = &session.dests[0].queue;
        assert!(q.state.lock().items.is_empty() && q.dropped() == 0, "nothing queued, nothing counted as dropped");
        assert!(session.headers.lock().video[0].avc.is_some(), "the header waits in the session for the connection");
        // Connected, it starts at the next key frame; a lost connection empties it again.
        q.restart();
        q.push(Arc::new(Packet { type_id: MSG_VIDEO, ts_ms: 4100, key: true, header: false, body: vec![0; 10] }));
        q.disconnect();
        assert!(q.pop(Duration::ZERO).is_none() && q.dropped() == 1);
        assert!(!q.push(Arc::new(Packet { type_id: MSG_VIDEO, ts_ms: 4133, key: true, header: false, body: vec![0; 10] })));
        assert!(q.pop(Duration::ZERO).is_none());
        session.stop();
    }

    /// Open question of QA1: the lag fallback gives a running encoder a smaller size; its new avcC
    /// comes with `onMetaData` of that size, and a reconnect announces it too.
    #[test]
    fn a_new_picture_size_resends_the_metadata() {
        let hd = OutputSpec { meta: StreamMeta { width: 1920, height: 1080, ..meta() }, ..landscape() };
        let mut session = Session::start(&[hd], vec![spec("m", "rtmp://127.0.0.1:1/live", "k")], offline_hooks(Box::new(|| {}))).unwrap();
        connected(&session);
        let small = flv::set_data_frame(&meta()); // 1280×720, the size in AVCC's SPS
        let push = |session: &mut Session, ts: i64| {
            let mut b = Vec::new();
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, ts, &AVCC);
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, ts, &[0, 0, 0, 2, 0x65, 0x88]);
            session.push_batch(&b).unwrap();
        };
        push(&mut session, 1000);
        let items: Vec<Arc<Packet>> = session.dests[0].queue.state.lock().items.iter().cloned().collect();
        let kinds: Vec<(u8, bool)> = items.iter().map(|p| (p.type_id, p.header)).collect();
        assert_eq!(kinds, [(MSG_DATA_AMF0, true), (MSG_VIDEO, true), (MSG_VIDEO, false)], "metadata before the new sequence header");
        assert_eq!(items[0].body, small);
        assert_eq!(session.headers.lock().video[0].meta.body, small, "a reconnect announces the new size");
        // The same size again: no new metadata.
        push(&mut session, 34_000);
        let data = session.dests[0].queue.state.lock().items.iter().filter(|p| p.type_id == MSG_DATA_AMF0).count();
        assert_eq!(data, 1);
        session.stop();
    }

    /// A mid-stream `onMetaData` goes out at the stream's time: the data slot carries nothing but
    /// headers, so it used to go out at 0, behind a second of frames.
    #[test]
    fn metadata_resent_mid_stream_keeps_the_stream_time() {
        let (port, server) = mock_server(Mode::Accept);
        let hd = OutputSpec { meta: StreamMeta { width: 1920, height: 1080, ..meta() }, ..landscape() };
        let mut session = Session::start(&[hd], vec![spec("t", &format!("rtmp://127.0.0.1:{port}/live"), "meta-key")], Hooks::network(Box::new(|| {}))).unwrap();
        wait_for(&session, "t", "live", |d| d.state == DestState::Live);
        let t0 = 5_000_000i64;
        let mut b = Vec::new();
        for n in 0..30i64 {
            let key = n == 0;
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, if key { FLAG_KEY } else { 0 }, t0 + n * 33_333, &[0, 0, 0, 2, if key { 0x65 } else { 0x41 }, 0x88]);
        }
        session.push_batch(&b).unwrap();
        // A second in, the encoder gets a smaller size (1280×720, the size in AVCC's SPS).
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, t0 + 1_000_000, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, t0 + 1_000_000, &[0, 0, 0, 2, 0x65, 0x88]);
        session.push_batch(&b).unwrap();
        session.stop();
        let seen = server.join().unwrap();
        let data: Vec<usize> = seen.media.iter().enumerate().filter(|(_, m)| m.type_id == MSG_DATA_AMF0).map(|(i, _)| i).collect();
        assert_eq!(data.len(), 2, "the metadata of the connect and the resent one");
        let before = seen.media[..data[1]].iter().map(|m| m.timestamp).max().unwrap();
        assert!(before > 900, "a second of frames went first: {before}");
        let resent = seen.media[data[1]].timestamp;
        assert!(resent >= before, "the resent metadata at {resent} ms, behind frames at {before} ms");
    }

    /// A destination halted while its connection came up (its restart with new settings failed)
    /// neither sends headers nor asks for a key frame nor goes live, and keeps the error it was
    /// halted with: a worker that went on after the stop used to clear it with "live".
    #[test]
    fn a_destination_halted_as_it_connects_keeps_its_error_and_never_goes_live() {
        let (port, server) = mock_server(Mode::Accept);
        let keys = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let (published, halted) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let (k, p, h) = (keys.clone(), published.clone(), halted.clone());
        let hooks = Hooks {
            // Publishes, then hands the connection over only once the destination was halted.
            connect: Box::new(move |target, stop| {
                let publisher = rtmp::connect(target, scaled(CONNECT_TIMEOUT), stop)?;
                p.store(true, Ordering::SeqCst);
                let until = Instant::now() + scaled(Duration::from_secs(5));
                while !h.load(Ordering::SeqCst) && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Ok(publisher)
            }),
            request_key: Box::new(move || {
                k.fetch_add(1, Ordering::SeqCst);
            }),
        };
        let mut session = Session::start(&[landscape()], vec![spec("h", &format!("rtmp://127.0.0.1:{port}/live"), "halt-key")], hooks).unwrap();
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while !published.load(Ordering::SeqCst) {
            assert!(Instant::now() < until, "never published");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(session.halt_destination("h", "no stream key for the new server"));
        halted.store(true, Ordering::SeqCst);
        // The worker unpublishes; anything it would do as live comes before that.
        let seen = server.join().unwrap();
        let names: Vec<&str> = seen.commands.iter().map(|c| c[0].as_str().unwrap()).collect();
        assert_eq!(names.last(), Some(&"deleteStream"), "{names:?}");
        assert!(seen.media.is_empty(), "no metadata or sequence headers were sent");
        assert_eq!(keys.load(Ordering::SeqCst), 0, "no key frame asked for");
        let d = session.status().destinations[0].clone();
        assert_eq!((d.state, d.error.as_deref()), (DestState::Stopped, Some("no stream key for the new server")));
        session.stop();
    }

    /// A stop that lands after the worker's last check (it is sending the headers) still never
    /// shows as live or clears the error of a halt.
    #[test]
    fn a_stopped_destination_never_shows_as_live() {
        let stats = DestStats { state: DestState::Stopped, error: Some("refused".into()), bytes_sent: 0, kbps: 0, reconnects: 0, live_since: None };
        let dest = Dest { spec: spec("s", "rtmp://127.0.0.1:1/live", "k"), queue: Queue::default(), stats: Mutex::new(stats), stop: AtomicBool::new(true), off: AtomicBool::new(false), dropped_before: 0 };
        dest.set_state(DestState::Live);
        let s = dest.status();
        assert_eq!((s.state, s.error.as_deref(), s.uptime_s), (DestState::Stopped, Some("refused"), 0));
    }

    /// QA2 #7: a halt that lands between the worker's stop check and its record of a failed
    /// attempt keeps its own reason and state: the worker's connection error and its
    /// "reconnecting" come after the stop and change nothing.
    #[test]
    fn a_halt_keeps_its_reason_against_the_workers_late_failure() {
        let stats = DestStats { state: DestState::Connecting, error: None, bytes_sent: 0, kbps: 0, reconnects: 0, live_since: None };
        let mut session = offline_session(Box::new(|| {}));
        let dest = Dest { spec: spec("s", "rtmp://127.0.0.1:1/live", "k"), queue: Queue::default(), stats: Mutex::new(stats), stop: AtomicBool::new(false), off: AtomicBool::new(false), dropped_before: 0 };
        // The worker found the destination running (its check of `stop`), then the halt came.
        session.dests.push(Arc::new(dest));
        assert!(session.halt_destination("s", "no stream key for the new server"));
        let dest = session.dests.last().unwrap().clone();
        dest.fail(&LiveError::Connect("connection refused".into()));
        dest.set_state(DestState::Reconnecting);
        let s = dest.status();
        assert_eq!((s.state, s.error.as_deref()), (DestState::Stopped, Some("no stream key for the new server")));
        session.stop();
    }

    #[test]
    fn an_overflowing_queue_asks_for_a_key_frame_at_most_once_a_second() {
        let keys = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let k = keys.clone();
        let mut session = offline_session(Box::new(move || {
            k.fetch_add(1, Ordering::SeqCst);
        }));
        connected(&session);
        let overflow = |session: &mut Session, from_ms: i64| {
            let mut b = Vec::new();
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, from_ms * 1000, &[0, 0, 0, 2, 0x65, 0x88]);
            for i in 1..=110i64 {
                entry(&mut b, TRACK_VIDEO_LANDSCAPE, 0, (from_ms + i * 33) * 1000, &[0, 0, 0, 2, 0x41, 0x9A]);
            }
            session.push_batch(&b).unwrap();
        };
        overflow(&mut session, 0);
        assert_eq!(keys.load(Ordering::SeqCst), 1, "the overflow asked for a key frame");
        overflow(&mut session, 4000);
        assert_eq!(keys.load(Ordering::SeqCst), 1, "rate-limited");
        assert!(session.dests[0].queue.dropped() > 100);
        session.stop();
    }

    #[test]
    fn portrait_destination_needs_a_portrait_output() {
        let target = Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        let hooks = Hooks { connect: Box::new(|_, _| Err(LiveError::Closed)), request_key: Box::new(|| {}) };
        let r = Session::start(&[landscape()], vec![DestinationSpec { id: "v".into(), output: OutputFormat::Portrait, target }], hooks);
        assert!(r.is_err());
    }

    /// Hooks that publish to the mock servers, except with the stream key `refused`.
    fn routed_hooks() -> Hooks {
        Hooks {
            connect: Box::new(|target, stop| {
                if target.stream == "refused" {
                    Err(LiveError::Rejected("NetStream.Publish.Rejected".into()))
                } else {
                    rtmp::connect(target, scaled(CONNECT_TIMEOUT), stop)
                }
            }),
            request_key: Box::new(|| {}),
        }
    }

    fn spec(id: &str, url: &str, key: &str) -> DestinationSpec {
        DestinationSpec { id: id.into(), output: OutputFormat::Landscape, target: Target::new(url, key).unwrap() }
    }

    fn wait_for(session: &Session, id: &str, what: &str, done: impl Fn(&DestStatus) -> bool) -> DestStatus {
        let until = Instant::now() + scaled(Duration::from_secs(8));
        loop {
            let d = session.status().destinations.into_iter().find(|d| d.id == id).expect("destination in the status");
            if done(&d) {
                return d;
            }
            assert!(Instant::now() < until, "{id} not {what}: {d:?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn destinations_turn_off_and_on_while_the_others_stay_live() {
        let (port_a, server_a) = mock_server(Mode::Accept);
        let (port_b, server_b) = mock_server(Mode::Accept);
        let url_a = format!("rtmp://127.0.0.1:{port_a}/live");
        let url_b = format!("rtmp://127.0.0.1:{port_b}/live");
        let mut session = Session::start(&[landscape()], vec![spec("a", &url_a, "key-a"), spec("b", "rtmp://127.0.0.1:1/live", "refused")], routed_hooks()).unwrap();
        wait_for(&session, "a", "live", |d| d.state == DestState::Live);
        wait_for(&session, "b", "failing", |d| d.error.is_some());

        // Off: b unpublishes and says so; a is not touched.
        assert!(session.stop_destination("b"));
        assert!(!session.stop_destination("nope"));
        let b = wait_for(&session, "b", "off", |d| d.state == DestState::Off);
        assert_eq!(b.kbps, 0, "a destination that is off sends nothing");
        let a = session.status().destinations[0].clone();
        assert_eq!((a.state, a.reconnects), (DestState::Live, 0));

        // On again with a new key and server: b connects, a still runs on its first connection.
        let reconnects_before = session.status().destinations[1].reconnects;
        session.start_destination(spec("b", &url_b, "key-b")).unwrap();
        let b = wait_for(&session, "b", "live", |d| d.state == DestState::Live);
        assert!(b.error.is_none());
        assert_eq!(b.reconnects, reconnects_before, "counters go on after a restart");
        assert_eq!(session.status().destinations.len(), 2, "restarted in place, not added");
        assert_eq!(session.status().destinations[0].state, DestState::Live);
        assert_eq!(session.destination_states(), vec![("a".to_string(), DestState::Live), ("b".to_string(), DestState::Live)]);

        // Turning a off ends its connection with an unpublish; b goes on.
        session.stop_destination("a");
        let seen_a = server_a.join().unwrap();
        assert_eq!(seen_a.commands.iter().map(|c| c[0].as_str().unwrap()).next_back(), Some("deleteStream"));
        assert_eq!(session.status().destinations[1].state, DestState::Live);
        session.stop();
        let seen_b = server_b.join().unwrap();
        assert_eq!(seen_b.commands.iter().map(|c| c[0].as_str().unwrap()).next_back(), Some("deleteStream"));
    }

    #[test]
    fn a_destination_joins_a_running_session_with_the_stream_headers() {
        let (port, server) = mock_server(Mode::Accept);
        let mut session = offline_session(Box::new(|| {}));
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 1000, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 1000, &[0, 0, 0, 2, 0x65, 0x88]);
        entry(&mut b, TRACK_AUDIO, FLAG_CONFIG, 1000, &WEBKIT_ESDS);
        session.push_batch(&b).unwrap();
        // The joining destination uses the network; the offline one keeps failing.
        session.hooks = Arc::new(routed_hooks());
        session.start_destination(spec("late", &format!("rtmp://127.0.0.1:{port}/live"), "late-key")).unwrap();
        wait_for(&session, "late", "live", |d| d.state == DestState::Live);
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 34_000, &[0, 0, 0, 2, 0x65, 0x89]);
        session.push_batch(&b).unwrap();
        wait_for(&session, "late", "sending", |d| d.bytes_sent > 0);
        let until = Instant::now() + scaled(Duration::from_secs(5));
        while !session.dests[1].queue.state.lock().items.is_empty() {
            assert!(Instant::now() < until, "the queue was not sent");
            std::thread::sleep(Duration::from_millis(10));
        }
        session.stop();
        let seen = server.join().unwrap();
        let kinds: Vec<(u8, Vec<u8>)> = seen.media.iter().map(|m| (m.type_id, m.payload[..2.min(m.payload.len())].to_vec())).collect();
        // Metadata, then the kept AVC and AAC sequence headers, then the next key frame.
        assert_eq!(kinds, vec![(MSG_DATA_AMF0, kinds[0].1.clone()), (MSG_VIDEO, vec![0x17, 0x00]), (MSG_AUDIO, vec![0xAF, 0x00]), (MSG_VIDEO, vec![0x17, 0x01])]);
    }

    #[test]
    fn starting_a_destination_needs_its_output_and_room() {
        let mut session = offline_session(Box::new(|| {}));
        let portrait = DestinationSpec { id: "v".into(), output: OutputFormat::Portrait, target: Target::new("rtmp://127.0.0.1:1/live", "k").unwrap() };
        assert!(session.start_destination(portrait.clone()).is_err(), "no portrait output in this session");
        assert!(session.status().destinations.iter().all(|d| d.id != "v"), "a new destination without its output stays out");
        // QA1 #16: a running destination switched to a format that is not on air stops (it does
        // not go on in the old format) and its status says why: stopped, not off, so the Live
        // Studio shows the error and a retry.
        session.start_destination(DestinationSpec { output: OutputFormat::Landscape, ..portrait.clone() }).unwrap();
        assert!(session.start_destination(portrait).is_err());
        let v = session.status().destinations.into_iter().find(|d| d.id == "v").expect("still listed");
        assert_eq!(v.state, DestState::Stopped);
        assert!(v.error.as_deref().is_some_and(|e| e.contains("no output of its format")), "{:?}", v.error);
        let v = wait_for(&session, "v", "the old run ended as stopped", |d| d.state == DestState::Stopped);
        assert!(v.error.is_some(), "the error stays");
        for i in 2..MAX_SESSION_DESTINATIONS {
            session.start_destination(spec(&format!("d{i}"), "rtmp://127.0.0.1:1/live", "k")).unwrap();
        }
        assert_eq!(session.status().destinations.len(), MAX_SESSION_DESTINATIONS);
        assert!(session.start_destination(spec("one-more", "rtmp://127.0.0.1:1/live", "k")).is_err());
        session.start_destination(spec("d3", "rtmp://127.0.0.1:1/live", "k2")).expect("a restart needs no room");
        session.stop();
    }

    #[test]
    fn outputs_need_their_own_format_and_video_track() {
        let target = || Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        let dest = || vec![DestinationSpec { id: "d".into(), output: OutputFormat::Landscape, target: target() }];
        let square = |track| OutputSpec { format: OutputFormat::new("square").unwrap(), track, meta: meta() };
        let refused = |outputs: &[OutputSpec]| Session::start(outputs, dest(), offline_hooks(Box::new(|| {}))).is_err();
        assert!(refused(&[landscape(), square(TRACK_VIDEO_LANDSCAPE)]), "two outputs on one track");
        assert!(refused(&[landscape(), square(TRACK_AUDIO)]), "video on the audio track");
        assert!(refused(&[landscape(), square(MAX_TRACKS)]), "track out of range");
        assert!(refused(&[landscape(), OutputSpec { track: 3, ..landscape() }]), "one format twice");
        Session::start(&[landscape(), square(3)], dest(), offline_hooks(Box::new(|| {}))).unwrap().stop();
    }

    #[test]
    fn format_ids_are_checked() {
        assert_eq!(OutputFormat::new("format-2").unwrap().as_str(), "format-2");
        for bad in ["", "Square", "a b", "../x", &"x".repeat(33)] {
            assert!(OutputFormat::new(bad).is_none(), "{bad:?}");
        }
        let f: OutputFormat = serde_json::from_str("\"portrait\"").unwrap();
        assert_eq!(f, OutputFormat::Portrait);
        assert!(serde_json::from_str::<OutputFormat>("\"Portrait\"").is_err());
        assert_eq!(serde_json::to_string(&OutputFormat::Landscape).unwrap(), "\"landscape\"");
    }

    #[test]
    fn each_destination_gets_its_outputs_video_and_the_shared_audio() {
        let target = || Target::new("rtmp://127.0.0.1:1/live", "k").unwrap();
        let square = OutputFormat::new("square").unwrap();
        // The square output at 1280×720 (the size in AVCC), so no new metadata comes with it.
        let outputs = [landscape(), OutputSpec { format: square.clone(), track: 3, meta: StreamMeta { video_kbps: 3000, ..meta() } }];
        let dests = vec![
            DestinationSpec { id: "yt".into(), output: OutputFormat::Landscape, target: target() },
            DestinationSpec { id: "ig".into(), output: square, target: target() },
            DestinationSpec { id: "yt2".into(), output: OutputFormat::Landscape, target: target() },
        ];
        let mut session = Session::start(&outputs, dests, offline_hooks(Box::new(|| {}))).unwrap();
        connected(&session);
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 1000, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 1000, &[0, 0, 0, 2, 0x65, 0x88]);
        entry(&mut b, 3, FLAG_CONFIG, 1000, &AVCC);
        entry(&mut b, 3, FLAG_KEY, 1000, &[0, 0, 0, 2, 0x65, 0x99]);
        entry(&mut b, TRACK_AUDIO, 0, 2000, &[0x21, 0x10]);
        entry(&mut b, 3, 0, 34_333, &[0, 0, 0, 2, 0x41, 0x9B]);
        session.push_batch(&b).unwrap();
        let queued = |i: usize| -> Vec<(u8, Vec<u8>)> { session.dests[i].queue.state.lock().items.iter().map(|p| (p.type_id, p.body[p.body.len() - 1..].to_vec())).collect() };
        let landscape_got = vec![(MSG_VIDEO, vec![AVCC[AVCC.len() - 1]]), (MSG_VIDEO, vec![0x88]), (MSG_AUDIO, vec![0x10])];
        assert_eq!(queued(0), landscape_got);
        assert_eq!(queued(2), landscape_got, "two destinations of one format get the same packets");
        assert_eq!(queued(1), vec![(MSG_VIDEO, vec![AVCC[AVCC.len() - 1]]), (MSG_VIDEO, vec![0x99]), (MSG_AUDIO, vec![0x10]), (MSG_VIDEO, vec![0x9B])]);
        // Reconnects resend each output's own metadata and sequence header.
        let set = session.headers.lock().clone();
        assert_eq!(set.video.iter().map(|h| h.format.as_str()).collect::<Vec<_>>(), ["landscape", "square"]);
        assert!(set.video.iter().all(|h| h.avc.is_some()));
        assert_ne!(set.video[0].meta.body, set.video[1].meta.body, "each output's own metadata");
        assert_eq!(session.status().video_frames, 3);
        // Video on a track no output runs on is skipped.
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_PORTRAIT, FLAG_KEY, 50_000, &[0, 0, 0, 2, 0x65, 0x88]);
        session.push_batch(&b).unwrap();
        assert_eq!((session.status().video_frames, session.skipped), (3, 1));
        session.stop();
    }

    /// The stats dock (package P): each output's video bitrate on its own, by format id.
    #[test]
    fn status_has_each_outputs_video_bitrate() {
        let square = OutputFormat::new("square").unwrap();
        let outputs = [landscape(), OutputSpec { format: square, track: 3, meta: StreamMeta { width: 1080, height: 1080, ..meta() } }];
        let mut session = Session::start_encoding(&outputs, offline_hooks(Box::new(|| {}))).unwrap();
        let rates = |s: &Session| s.status().outputs.iter().map(|o| (o.format.clone(), o.kbps)).collect::<Vec<_>>();
        assert_eq!(rates(&session), [("landscape".to_string(), 0), ("square".to_string(), 0)]);
        // One second of 16:9 video (the meters' window is moved back instead of waiting).
        for r in &mut session.out_rates {
            r.window_start -= Duration::from_millis(1000);
        }
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 1000, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 1000, &[0u8; 1000]);
        entry(&mut b, TRACK_AUDIO, 0, 2000, &[0x21, 0x10]);
        session.push_batch(&b).unwrap();
        let got = rates(&session);
        assert_eq!(got[0].0, "landscape");
        assert!((7..=9).contains(&got[0].1), "about 8 kbit for 1000 bytes in a second: {got:?}");
        assert_eq!(got[1], ("square".to_string(), 0), "nothing on the other output");
        session.stop();
    }

    /// QA2 #4: an output whose video stopped (an encoder stall) while audio keeps the session fed
    /// shows its bitrate falling, not the last value it had.
    #[test]
    fn a_stalled_output_and_input_show_no_stale_bitrate() {
        let mut session = Session::start_encoding(&[landscape()], offline_hooks(Box::new(|| {}))).unwrap();
        for r in session.out_rates.iter_mut().chain(std::iter::once(&mut session.rate)) {
            r.window_start -= Duration::from_millis(1000);
        }
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 1000, &AVCC);
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 1000, &[0u8; 1000]);
        session.push_batch(&b).unwrap();
        assert!(session.status().outputs[0].kbps > 0 && session.status().input_kbps > 0);
        // Three seconds later nothing more came on that output (nor at all).
        for r in session.out_rates.iter_mut().chain(std::iter::once(&mut session.rate)) {
            r.window_start -= Duration::from_secs(3);
        }
        let s = session.status();
        assert_eq!((s.outputs[0].kbps, s.input_kbps), (0, 0), "{s:?}");
        session.stop();
    }

    // ---------------------------------------------------------------------------------------
    // Recording (package K).

    fn record_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("sstudio-session-rec-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn recording(dir: &std::path::Path) -> crate::live::record::Recording {
        use crate::live::record::{AudioSpec, FileSpec, RecordSpec, Recording};
        let file = FileSpec { format: OutputFormat::Landscape, track: TRACK_VIDEO_LANDSCAPE, width: 1280, height: 720, fps: 30.0, video_kbps: 4500 };
        Recording::new(RecordSpec { files: vec![file], audio: AudioSpec { sample_rate: 48_000, channels: 2, kbps: 160 }, folder: dir.to_path_buf(), stem: "session".into() }).unwrap()
    }

    /// 30 fps with a key frame every 2 s and the AAC frames of the same time, frames `from..to`.
    fn frames(session: &mut Session, from: i64, to: i64) {
        for n in from..to {
            let ts = n * 1_000_000 / 30;
            let mut b = Vec::new();
            let key = n % 60 == 0;
            entry(&mut b, TRACK_VIDEO_LANDSCAPE, if key { FLAG_KEY } else { 0 }, ts, if key { &[0, 0, 0, 2, 0x65, 0x88] } else { &[0, 0, 0, 2, 0x41, 0x9A] });
            let (a0, a1) = (ts * 48_000 / 1024 / 1_000_000, (ts + 33_333) * 48_000 / 1024 / 1_000_000);
            for a in a0..a1 {
                entry(&mut b, TRACK_AUDIO, 0, a * 1024 * 1_000_000 / 48_000, &[0x21, 0x10]);
            }
            session.push_batch(&b).unwrap();
        }
    }

    #[test]
    fn a_session_without_destinations_records_what_is_pushed() {
        let dir = record_dir("only");
        let keys = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let k = keys.clone();
        let hooks = Hooks { connect: Box::new(|_, _| Err(LiveError::Closed)), request_key: Box::new(move || {
            k.fetch_add(1, Ordering::SeqCst);
        }) };
        assert!(Session::start_encoding(&[], offline_hooks(Box::new(|| {}))).is_err(), "no output");
        assert!(Session::start(&[landscape()], vec![], offline_hooks(Box::new(|| {}))).is_err(), "streaming still needs a destination");
        let mut session = Session::start_encoding(&[landscape()], hooks).unwrap();
        assert!(!session.streaming() && session.status().destinations.is_empty());
        assert!(session.start_destination(spec("d", "rtmp://127.0.0.1:1/live", "k")).is_err(), "a recording session starts no destination");
        // The encoder's configurations came before the recording: the session keeps them for it.
        let mut b = Vec::new();
        entry(&mut b, TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 0, &AVCC);
        entry(&mut b, TRACK_AUDIO, FLAG_CONFIG, 0, &WEBKIT_ESDS);
        session.push_batch(&b).unwrap();
        frames(&mut session, 0, 30);
        session.attach_recording(recording(&dir)).unwrap();
        assert!(session.recording() && keys.load(Ordering::SeqCst) == 1, "a key frame was asked for");
        assert!(session.attach_recording(recording(&dir)).is_err(), "one recording at a time");
        frames(&mut session, 30, 200);
        assert_eq!(session.recording_status().unwrap().state, crate::live::record::RecordState::Recording);
        assert!(session.pause_recording(true) && session.recording_status().unwrap().state == crate::live::record::RecordState::Paused);
        assert!(session.pause_recording(false) && keys.load(Ordering::SeqCst) == 2, "resuming asks for a key frame");
        let files = session.take_recording().unwrap().finish();
        assert!(!session.recording() && !session.pause_recording(true));
        session.stop();
        assert_eq!(files.len(), 1);
        // From the key frame at 2 s to the last frame at 199/30 s.
        assert!((4_600..=4_700).contains(&files[0].duration_ms), "{files:?}");
        let bytes = std::fs::read(dir.join(&files[0].name)).unwrap();
        assert_eq!(&bytes[4..8], b"ftyp");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_recording_session_goes_on_air_and_off_again() {
        let dir = record_dir("join");
        let mut session = Session::start_encoding(&[landscape()], offline_hooks(Box::new(|| {}))).unwrap();
        session.attach_recording(recording(&dir)).unwrap();
        let portrait = DestinationSpec { id: "v".into(), output: OutputFormat::Portrait, target: Target::new("rtmp://127.0.0.1:1/live", "k").unwrap() };
        assert!(session.join_stream(vec![]).is_err());
        assert!(session.join_stream(vec![spec("a", "rtmp://127.0.0.1:1/live", "k"), portrait]).is_err(), "a format that is not encoded");
        assert!(!session.streaming() && session.status().destinations.is_empty(), "nothing started");
        session.join_stream(vec![spec("a", "rtmp://127.0.0.1:1/live", "k"), spec("b", "rtmp://127.0.0.1:1/live", "k")]).unwrap();
        assert!(session.streaming() && session.status().destinations.len() == 2);
        assert!(session.join_stream(vec![spec("c", "rtmp://127.0.0.1:1/live", "k")]).is_err(), "already live");
        session.start_destination(spec("c", "rtmp://127.0.0.1:1/live", "k")).expect("on air, destinations come and go");
        session.end_stream();
        assert!(!session.streaming() && session.status().destinations.is_empty());
        assert!(session.recording(), "the recording goes on");
        assert!(session.start_destination(spec("a", "rtmp://127.0.0.1:1/live", "k")).is_err());
        let t = Instant::now();
        session.stop();
        assert!(t.elapsed() < stop_wait() + scaled(Duration::from_secs(1)), "ended destinations do not hold the stop");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
