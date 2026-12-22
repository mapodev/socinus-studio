//! The player thread (ADR 0011 points 6 and 7). It owns the decoder, the time stretch, the
//! converter to the device format and the output, the position, the sleep timer and the listening
//! recorder, so playback, statistics and media keys go on when panels close or the web view reloads.
//!
//! - **Commands** arrive on a channel (from the Tauri commands and the media keys); every command
//!   answers with a [`Snapshot`].
//! - **Position**: from the frames the device played (`clock.rs`), not from what was decoded.
//! - **Play** resumes at the saved position minus the rewind for the pause (`rewind.rs`; the pause
//!   started at `paused_at`, or at the last save if the app ended while playing). A finished book
//!   starts again from the beginning. A seek the user chose and a place of another device clear
//!   the pause (no rewind).
//! - **Saved** every 5 s while playing and on pause, seek, chapter change, speed change, end and
//!   quit (a book left paused is not saved again: its place would turn newer than another
//!   device's); the listening statistics are written with every save.
//! - **Parts** follow each other without a gap (one stretcher and converter across parts).
//! - **Device loss** (unplugged, output changed) pauses with the error `device-lost`; the next play
//!   opens the default device again.
//! - **Audio owner**: starting playback announces itself (`audio-owner`), so read-aloud stops; it
//!   pauses the player through `audiobook_pause`.

use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::clock::ContentClock;
use super::decode::{Chunk, DecodeError, PartDecoder};
use super::output::{Converter, Output};
use super::rewind;
use super::sleep::{self, SleepOption, SleepTimer};
use super::stretch::Stretcher;
use crate::audiobooks::listening::{BookInfo, Recorder, Slice};
use crate::audiobooks::Container;

/// Slowest and fastest speed, and the step (ADR 0011 point 7).
pub const MIN_RATE: f64 = 0.5;
pub const MAX_RATE: f64 = 3.0;
const RATE_STEP: f64 = 0.05;
/// "Previous chapter" within this much of a chapter's start goes to the chapter before.
pub const PREVIOUS_CHAPTER_GRACE_MS: u64 = 3_000;
/// Longest skip one command makes.
pub const MAX_SKIP_MS: i64 = 3_600_000;
const SAVE_EVERY: Duration = Duration::from_secs(5);
const POSITION_EVERY: Duration = Duration::from_millis(100);
const TICK: Duration = Duration::from_millis(10);
/// Output queued ahead of the device (seconds).
const AHEAD_SECS: f64 = 0.3;

/// A part to play.
#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    pub path: PathBuf,
    pub container: Container,
    /// Start on the book's timeline.
    pub start_ms: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChapterMark {
    pub start_ms: u64,
    pub title: String,
}

/// What was saved for a book.
#[derive(Debug, Clone, PartialEq)]
pub struct Saved {
    pub position_ms: u64,
    pub rate: f64,
    pub paused_at: Option<i64>,
    pub updated_at: i64,
    pub finished: bool,
    /// A place of another device (AB4): resumed exactly there, without the rewind after a pause.
    pub exact: bool,
}

/// A book loaded for playback.
#[derive(Debug, Clone, PartialEq)]
pub struct Book {
    pub id: String,
    pub book_key: String,
    pub title: String,
    pub author: Option<String>,
    pub total_ms: u64,
    pub parts: Vec<Part>,
    /// Global chapter starts, ascending (at least one).
    pub chapters: Vec<ChapterMark>,
    /// Local chapter index → index on the catalogue cut (listening statistics); empty: the same.
    pub index_map: Vec<u32>,
    pub saved: Saved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Idle,
    Paused,
    Playing,
    Finished,
}

/// The player as the UI and the media controls see it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: Option<String>,
    pub title: Option<String>,
    pub author: Option<String>,
    pub status: Status,
    pub position_ms: u64,
    pub total_ms: u64,
    pub rate: f64,
    pub chapter_index: Option<u32>,
    pub chapter_title: Option<String>,
    pub chapter_start_ms: u64,
    pub chapter_end_ms: u64,
    pub chapters: u32,
    pub sleep: SleepOption,
    pub sleep_remaining_ms: Option<u64>,
    /// How far the last resume went back.
    pub rewound_ms: u64,
    /// Why playback stopped by itself: `missing`, `unreadable`, `no-output`, `device-lost`.
    pub error: Option<&'static str>,
    /// Counts the player's saves and the places it took ([`Cmd::Newer`] compares it); not for the UI.
    #[serde(skip)]
    pub changes: u64,
}

/// The throttled position (about 10 per second while playing).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub id: String,
    pub position_ms: u64,
    pub chapter_index: Option<u32>,
    pub sleep_remaining_ms: Option<u64>,
    /// Sleep-timer fade (1 = full volume).
    pub volume: f32,
}

/// A position save.
#[derive(Debug, Clone, PartialEq)]
pub struct StateSave {
    pub position_ms: u64,
    pub rate: f64,
    pub paused_at: Option<i64>,
    /// Set while the book is being listened to in this run (the library's order).
    pub last_played_at: Option<i64>,
    /// When (the player's clock).
    pub at: i64,
}

/// What the engine needs from the app (the real one writes `user.db` and emits Tauri events; tests
/// record).
pub trait Host: Send + 'static {
    fn now(&self) -> i64;
    fn save(&self, id: &str, state: &StateSave);
    /// Writes listening time.
    fn listened(&self, slices: &[Slice], books: &[BookInfo], now: i64);
    /// The book was heard to its end (`at`), or starts again (`None`).
    fn finished(&self, id: &str, book: &BookInfo, at: Option<i64>);
    fn state(&self, s: &Snapshot);
    fn position(&self, p: &Position);
    /// Playback starts: other audio (read-aloud) stops.
    fn claim_audio(&self);
    fn open_output(&self) -> Result<Box<dyn Output>, String>;
}

pub type Reply = Option<SyncSender<Result<Snapshot, &'static str>>>;

pub enum Cmd {
    /// Loads a book (replacing the one loaded); plays it when `play`, from `at` when given.
    Load { book: Box<Book>, play: bool, at: Option<u64>, reply: Reply },
    Play(Reply),
    Pause(Reply),
    Toggle(Reply),
    Seek(u64, Reply),
    Skip(i64, Reply),
    Chapter(u32, Reply),
    ChapterStep(bool, Reply),
    Rate(f64, Reply),
    Sleep(SleepOption, Reply),
    /// Unloads the book (all, or only when it is this one): before a delete or a replace.
    Unload(Option<String>, Reply),
    /// A newer place of another device for the loaded book `id` (AB4), checked at the state whose
    /// [`Snapshot::changes`] was `changes`: not saved (the next play saves it); refused (`moved`)
    /// when the book plays, another one is loaded or anything was saved or taken meanwhile (a place,
    /// a speed or a seek the user chose stays, also one to the same place).
    Newer { id: String, saved: Saved, changes: u64, reply: Reply },
    Snapshot(Reply),
    Shutdown(Reply),
}

/// The player without a book.
pub fn idle_snapshot() -> Snapshot {
    Snapshot {
        id: None,
        title: None,
        author: None,
        status: Status::Idle,
        position_ms: 0,
        total_ms: 0,
        rate: 1.0,
        chapter_index: None,
        chapter_title: None,
        chapter_start_ms: 0,
        chapter_end_ms: 0,
        chapters: 0,
        sleep: SleepOption::Off,
        sleep_remaining_ms: None,
        rewound_ms: 0,
        error: None,
        changes: 0,
    }
}

/// Rounds a speed to the step and the range.
pub fn clamp_rate(rate: f64) -> f64 {
    if !rate.is_finite() {
        return 1.0;
    }
    ((rate.clamp(MIN_RATE, MAX_RATE) / RATE_STEP).round() * RATE_STEP * 100.0).round() / 100.0
}

/// Where "previous chapter" goes from `position_ms`: the start of this chapter, or within the first
/// seconds of it the start of the one before (the last that starts earlier).
pub fn previous_chapter_target(starts: &[u64], position_ms: u64) -> u64 {
    let i = starts.partition_point(|&s| s <= position_ms).saturating_sub(1);
    let Some(&start) = starts.get(i) else { return 0 };
    if position_ms.saturating_sub(start) < PREVIOUS_CHAPTER_GRACE_MS {
        if let Some(&before) = starts[..i].iter().rev().find(|&&s| s < start) {
            return before;
        }
    }
    start
}

/// Where "next chapter" goes (none in the last chapter).
pub fn next_chapter_target(starts: &[u64], position_ms: u64) -> Option<u64> {
    let i = starts.partition_point(|&s| s <= position_ms);
    starts.get(i).copied()
}

/// The decoding side of the pipeline (rebuilt on a seek or another book).
struct Pipe {
    part: usize,
    dec: PartDecoder,
    stretch: Option<Stretcher>,
    conv: Option<Converter>,
    /// Global position at the end of what was fed to the stretcher.
    in_pos: f64,
    /// Global position up to which output has been queued.
    emitted: f64,
    /// The last part ended: nothing more to decode.
    done: bool,
    scratch: Vec<f32>,
    device: Vec<f32>,
}

pub struct Engine<H: Host> {
    host: H,
    book: Option<Book>,
    status: Status,
    /// Position (global ms) while not playing; updated from the clock while playing.
    position: f64,
    rate: f64,
    paused_at: Option<i64>,
    out: Option<Box<dyn Output>>,
    clock: ContentClock,
    pipe: Option<Pipe>,
    sleep: SleepTimer,
    volume: f32,
    recorder: Recorder,
    chapter: Option<usize>,
    /// The chapter whose end "end of chapter" waits for: where the listener set the timer or moved
    /// to, not where a resume went back to (a few seconds of the chapter before).
    sleep_chapter: Option<usize>,
    error: Option<&'static str>,
    rewound: u64,
    /// The state changed since the last save (a place chosen at load): unload and quit save it.
    unsaved: bool,
    last_save: Instant,
    last_position: Instant,
    started_at: i64,
    /// Saves and places taken so far ([`Snapshot::changes`]).
    changes: u64,
    /// Saves are dated at least here: just after the time of a place of another device the player
    /// took, whose clock may run up to a minute ahead (`sync::received_time`). Dated by this
    /// device's clock, the saves after it would stay older than that place for up to a minute:
    /// the sync would not publish them, and the next Play would take the old place again.
    save_floor: i64,
}

/// The state's error code of a part that cannot play (logged with the decoder's reason: the
/// decoders' own warnings stay out of the app log, `applog::keeps`).
fn decode_error(e: &DecodeError) -> &'static str {
    match e {
        DecodeError::Missing => {
            log::warn!("audiobook: a file of the book is missing");
            "missing"
        }
        DecodeError::Unreadable(why) => {
            log::warn!("audiobook: a file of the book cannot be decoded: {why}");
            "unreadable"
        }
    }
}

impl<H: Host> Engine<H> {
    pub fn new(host: H, recorder: Recorder) -> Engine<H> {
        Engine {
            host,
            book: None,
            status: Status::Idle,
            position: 0.0,
            rate: 1.0,
            paused_at: None,
            out: None,
            clock: ContentClock::default(),
            pipe: None,
            sleep: SleepTimer::default(),
            volume: 1.0,
            recorder,
            chapter: None,
            sleep_chapter: None,
            error: None,
            rewound: 0,
            unsaved: false,
            last_save: Instant::now(),
            last_position: Instant::now(),
            started_at: 0,
            changes: 0,
            save_floor: 0,
        }
    }

    /// Runs until `Shutdown` or until every sender is gone.
    pub fn run(mut self, rx: Receiver<Cmd>) {
        loop {
            let cmd = if self.status == Status::Playing {
                match rx.recv_timeout(TICK) {
                    Ok(c) => Some(c),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            } else {
                match rx.recv() {
                    Ok(c) => Some(c),
                    Err(_) => break,
                }
            };
            if let Some(cmd) = cmd {
                if !self.handle(cmd) {
                    return;
                }
            }
            if self.status == Status::Playing {
                self.tick();
            }
        }
        self.stop_for_exit();
    }

    fn answer(&self, reply: Reply, result: Result<(), &'static str>) {
        if let Some(r) = reply {
            let _ = r.try_send(result.map(|_| self.snapshot()));
        }
    }

    /// Handles one command; false ends the thread.
    pub fn handle(&mut self, cmd: Cmd) -> bool {
        match cmd {
            Cmd::Load { book, play, at, reply } => {
                let r = self.load(*book, play, at);
                self.answer(reply, r);
            }
            Cmd::Play(reply) => {
                let r = self.play();
                self.answer(reply, r);
            }
            Cmd::Pause(reply) => {
                self.pause();
                self.answer(reply, Ok(()));
            }
            Cmd::Toggle(reply) => {
                let r = if self.status == Status::Playing {
                    self.pause();
                    Ok(())
                } else {
                    self.play()
                };
                self.answer(reply, r);
            }
            Cmd::Seek(ms, reply) => {
                let r = self.seek(ms);
                self.answer(reply, r);
            }
            Cmd::Skip(delta, reply) => {
                let delta = delta.clamp(-MAX_SKIP_MS, MAX_SKIP_MS);
                let target = (self.current_position() as i64 + delta).max(0) as u64;
                let r = self.seek(target);
                self.answer(reply, r);
            }
            Cmd::Chapter(index, reply) => {
                let target = self.book.as_ref().and_then(|b| b.chapters.get(index as usize)).map(|c| c.start_ms);
                let r = match target {
                    Some(t) => self.seek(t),
                    None => Err("[audiobook:invalid] no such chapter"),
                };
                self.answer(reply, r);
            }
            Cmd::ChapterStep(forward, reply) => {
                let pos = self.current_position();
                let starts = self.starts();
                let target = if forward { next_chapter_target(&starts, pos) } else { Some(previous_chapter_target(&starts, pos)) };
                let r = match target {
                    Some(t) => self.seek(t),
                    None => Ok(()),
                };
                self.answer(reply, r);
            }
            Cmd::Rate(rate, reply) => {
                self.set_rate(rate);
                self.answer(reply, Ok(()));
            }
            Cmd::Sleep(option, reply) => {
                let r = match option.checked() {
                    Some(o) => {
                        self.sleep.set(o, self.status == Status::Playing, self.host.now());
                        let position = self.current_position();
                        self.sleep_chapter = self.chapter_of(position);
                        self.apply_volume(1.0);
                        self.publish();
                        Ok(())
                    }
                    None => Err("[audiobook:invalid] sleep timer"),
                };
                self.answer(reply, r);
            }
            Cmd::Unload(only, reply) => {
                if only.is_none() || only.as_deref() == self.book.as_ref().map(|b| b.id.as_str()) {
                    self.unload();
                }
                self.answer(reply, Ok(()));
            }
            Cmd::Newer { id, saved, changes, reply } => {
                let total = self.book.as_ref().filter(|b| b.id == id).map(|b| b.total_ms);
                let r = match total {
                    Some(total) if self.status != Status::Playing && self.changes == changes => {
                        self.take_saved(&saved, total);
                        // The other device's record holds it: nothing to save until it plays.
                        self.unsaved = false;
                        self.rewound = 0;
                        self.chapter = self.chapter_of(self.position as u64);
                        self.sleep_chapter = self.chapter;
                        self.publish();
                        Ok(())
                    }
                    _ => Err("[audiobook:moved] the player moved meanwhile"),
                };
                self.answer(reply, r);
            }
            Cmd::Snapshot(reply) => self.answer(reply, Ok(())),
            Cmd::Shutdown(reply) => {
                self.stop_for_exit();
                self.answer(reply, Ok(()));
                return false;
            }
        }
        true
    }

    fn starts(&self) -> Vec<u64> {
        self.book.as_ref().map(|b| b.chapters.iter().map(|c| c.start_ms).collect()).unwrap_or_default()
    }

    /// The position now (from the clock while playing; never past the end of the book, also when
    /// a file decodes a little longer than its stored duration).
    fn current_position(&mut self) -> u64 {
        if self.status == Status::Playing {
            if let Some(out) = self.out.as_ref() {
                let total = self.book.as_ref().map_or(0.0, |b| b.total_ms as f64);
                self.position = self.clock.position(out.shared().played()).min(total);
            }
        }
        self.position.max(0.0).round() as u64
    }

    fn chapter_of(&self, position_ms: u64) -> Option<usize> {
        let b = self.book.as_ref()?;
        let i = b.chapters.partition_point(|c| c.start_ms <= position_ms).saturating_sub(1);
        (i < b.chapters.len()).then_some(i)
    }

    fn chapter_end(&self, i: usize) -> u64 {
        let Some(b) = self.book.as_ref() else { return 0 };
        b.chapters.get(i + 1).map(|c| c.start_ms).unwrap_or(b.total_ms)
    }

    pub fn snapshot(&self) -> Snapshot {
        let position_ms = self.position.max(0.0).round() as u64;
        let chapter = self.chapter_of(position_ms);
        let b = self.book.as_ref();
        let remaining = self.sleep_remaining(position_ms);
        Snapshot {
            id: b.map(|b| b.id.clone()),
            title: b.map(|b| b.title.clone()),
            author: b.and_then(|b| b.author.clone()),
            status: self.status,
            position_ms,
            total_ms: b.map_or(0, |b| b.total_ms),
            rate: self.rate,
            chapter_index: chapter.map(|c| c as u32),
            chapter_title: chapter.and_then(|c| b.map(|b| b.chapters[c].title.clone())),
            chapter_start_ms: chapter.and_then(|c| b.map(|b| b.chapters[c].start_ms)).unwrap_or(0),
            chapter_end_ms: chapter.map(|c| self.chapter_end(c)).unwrap_or(0),
            chapters: b.map_or(0, |b| b.chapters.len() as u32),
            sleep: self.sleep.option(),
            sleep_remaining_ms: remaining,
            rewound_ms: self.rewound,
            error: self.error,
            changes: self.changes,
        }
    }

    fn sleep_remaining(&self, position_ms: u64) -> Option<u64> {
        let mut t = self.sleep.clone();
        let chapter_end = self.sleep_chapter.or(self.chapter_of(position_ms)).map(|c| self.chapter_end(c)).unwrap_or(0);
        t.evaluate(sleep::Context { position_ms, chapter_end_ms: chapter_end, rate: self.rate, playing: false }, self.host.now()).remaining_ms
    }

    fn publish(&self) {
        self.host.state(&self.snapshot());
    }

    fn info(&self) -> Option<BookInfo> {
        self.book.as_ref().map(|b| BookInfo { book_key: b.book_key.clone(), title: b.title.clone(), author: b.author.clone(), total_ms: b.total_ms })
    }

    fn save(&mut self) {
        let Some(id) = self.book.as_ref().map(|b| b.id.clone()) else { return };
        let now = self.host.now();
        let position_ms = self.current_position();
        let last_played_at = (self.started_at > 0).then_some(now);
        let at = now.max(self.save_floor);
        if self.save_floor > now {
            // Still behind the place taken: each save after the one before.
            self.save_floor = at.saturating_add(1);
        }
        self.changes += 1;
        self.host.save(&id, &StateSave { position_ms, rate: self.rate, paused_at: self.paused_at, last_played_at, at });
        let (slices, books) = self.recorder.take();
        if !slices.is_empty() {
            self.host.listened(&slices, &books, now);
        }
        self.last_save = Instant::now();
        self.unsaved = false;
    }

    // -------------------------------------------------------------------------------- transitions

    fn load(&mut self, book: Book, play: bool, at: Option<u64>) -> Result<(), &'static str> {
        if self.book.is_some() {
            self.unload();
        }
        if book.parts.is_empty() || book.total_ms == 0 {
            return Err("[audiobook:invalid] book without parts");
        }
        let starts: Vec<u64> = book.chapters.iter().map(|c| c.start_ms).collect();
        self.recorder.set_book(Some(BookInfo { book_key: book.book_key.clone(), title: book.title.clone(), author: book.author.clone(), total_ms: book.total_ms }), starts, book.index_map.clone());
        self.take_saved(&book.saved, book.total_ms);
        self.error = None;
        self.rewound = 0;
        self.started_at = 0;
        self.unsaved = at.is_some();
        self.book = Some(book);
        if let Some(at) = at {
            // A chosen place: no rewind, not finished.
            self.position = at.min(self.book.as_ref().map_or(0, |b| b.total_ms)) as f64;
            self.paused_at = None;
            if self.status == Status::Finished {
                self.status = Status::Paused;
                self.clear_finished();
            }
        }
        self.chapter = self.chapter_of(self.position as u64);
        self.sleep_chapter = self.chapter;
        if play {
            return self.play();
        }
        self.publish();
        Ok(())
    }

    /// The saved state the next play resumes from (paused, or finished as saved).
    fn take_saved(&mut self, saved: &Saved, total_ms: u64) {
        self.changes += 1;
        self.save_floor = if saved.exact { saved.updated_at.saturating_add(1) } else { 0 };
        self.rate = clamp_rate(saved.rate);
        self.position = saved.position_ms.min(total_ms) as f64;
        // Without a saved pause (the app ended while playing) the last save counts; a place of
        // another device resumes exactly.
        self.paused_at = if saved.exact { None } else { Some(saved.paused_at.unwrap_or(saved.updated_at)) };
        self.status = if saved.finished { Status::Finished } else { Status::Paused };
    }

    fn clear_finished(&self) {
        if let (Some(b), Some(info)) = (self.book.as_ref(), self.info()) {
            self.host.finished(&b.id, &info, None);
        }
    }

    fn play(&mut self) -> Result<(), &'static str> {
        let Some(book) = self.book.as_ref() else { return Err("[audiobook:not-loaded] no book loaded") };
        if self.status == Status::Playing {
            return Ok(());
        }
        let now = self.host.now();
        // A finished book starts over; its mark is cleared once it plays.
        let restart = self.status == Status::Finished;
        let before = self.position;
        let from = if restart { 0 } else { self.position.max(0.0).round() as u64 };
        let paused_at = if restart { None } else { self.paused_at };
        let part_start = book.parts[locate(&book.parts, from).0].start_ms;
        let (target, _) = rewind::resume_position(from, part_start, paused_at, now);
        // The output failed while paused (the system's output changed or went away): open the
        // default output again.
        if self.out.as_ref().is_some_and(|o| o.shared().take_failure()) {
            self.out = None;
        }
        if self.out.is_none() {
            match self.host.open_output() {
                Ok(o) => {
                    self.out = Some(o);
                    // A new output may have another format: the pipeline is built for it.
                    self.pipe = None;
                }
                Err(e) => {
                    log::warn!("audiobook output: {e}");
                    self.error = Some("no-output");
                    self.publish();
                    return Err("[audiobook:no-output] no audio output device");
                }
            }
        }
        let start = match self.reposition(target) {
            Ok(start) => start,
            Err(e) => {
                self.error = Some(decode_error(&e));
                self.publish();
                return Err(match e {
                    DecodeError::Missing => "[audiobook:missing] a file of this book is missing",
                    DecodeError::Unreadable(_) => "[audiobook:unreadable] a file of this book cannot be read",
                });
            }
        };
        self.apply_volume(1.0);
        if let Some(out) = self.out.as_mut() {
            if let Err(e) = out.play() {
                log::warn!("audiobook output: {e}");
                self.out = None;
                self.position = before;
                self.error = Some("no-output");
                self.publish();
                return Err("[audiobook:no-output] no audio output device");
            }
        }
        if restart {
            self.clear_finished();
        }
        self.rewound = from.saturating_sub(start);
        self.error = None;
        self.paused_at = None;
        self.status = Status::Playing;
        self.started_at = now;
        self.recorder.start(now, self.position, self.rate);
        self.sleep.play(now);
        self.host.claim_audio();
        self.save();
        self.publish();
        Ok(())
    }

    fn pause(&mut self) {
        if self.status != Status::Playing {
            return;
        }
        let now = self.host.now();
        let position = self.current_position();
        if let Some(out) = self.out.as_mut() {
            let _ = out.pause();
        }
        self.status = Status::Paused;
        self.paused_at = Some(now);
        self.recorder.stop(now, position as f64);
        self.sleep.pause(now);
        self.apply_volume(1.0);
        self.save();
        self.publish();
    }

    fn seek(&mut self, target: u64) -> Result<(), &'static str> {
        let Some(total) = self.book.as_ref().map(|b| b.total_ms) else { return Err("[audiobook:not-loaded] no book loaded") };
        let mut target = target.min(total);
        let now = self.host.now();
        if self.status == Status::Playing {
            let from = self.current_position();
            self.recorder.stop(now, from as f64);
            match self.reposition(target) {
                Ok(start) => target = start,
                Err(e) => {
                    self.fail(decode_error(&e));
                    return Ok(());
                }
            }
            self.recorder.start(now, target as f64, self.rate);
        } else {
            self.position = target as f64;
            // A chosen place: no rewind on the next play.
            self.paused_at = None;
            if self.status == Status::Finished && target < total {
                self.status = Status::Paused;
                self.clear_finished();
            }
        }
        self.rewound = 0;
        self.chapter = self.chapter_of(target);
        self.sleep_chapter = self.chapter;
        self.save();
        self.publish();
        Ok(())
    }

    fn set_rate(&mut self, rate: f64) {
        let rate = clamp_rate(rate);
        if (rate - self.rate).abs() < 1e-9 {
            return;
        }
        let now = self.host.now();
        let position = self.current_position();
        self.recorder.change_rate(now, position as f64, rate);
        self.rate = rate;
        self.save();
        self.publish();
    }

    fn unload(&mut self) {
        if self.status == Status::Playing {
            self.pause();
        } else if self.book.is_some() && self.unsaved {
            // A paused book was saved as it paused: saving it again would date its old place after
            // a later place of another device.
            self.save();
        }
        self.pipe = None;
        if let Some(out) = self.out.as_mut() {
            let _ = out.pause();
            out.shared().clear();
        }
        self.book = None;
        self.recorder.set_book(None, Vec::new(), Vec::new());
        self.status = Status::Idle;
        self.position = 0.0;
        self.error = None;
        self.chapter = None;
        self.sleep_chapter = None;
        self.publish();
    }

    fn stop_for_exit(&mut self) {
        if self.status == Status::Playing {
            self.pause();
        } else if self.book.is_some() && self.unsaved {
            self.save();
        }
        self.out = None;
    }

    /// Playback stopped by itself (a file vanished, the device went away).
    fn fail(&mut self, code: &'static str) {
        self.pause();
        if code == "device-lost" {
            // The next play opens the default device again.
            self.out = None;
            self.pipe = None;
        }
        self.error = Some(code);
        self.publish();
    }

    fn apply_volume(&mut self, v: f32) {
        self.volume = v;
        if let Some(out) = self.out.as_ref() {
            out.shared().set_volume(v);
        }
    }

    // ----------------------------------------------------------------------------------- pipeline

    /// Moves the pipeline to `target` (global ms): the right part, seeked; the output emptied.
    /// Returns where playback starts: `target`, or later when the part's reader cannot get there.
    fn reposition(&mut self, target: u64) -> Result<u64, DecodeError> {
        let Some(book) = self.book.as_ref() else { return Ok(target) };
        let total = book.total_ms;
        let target = target.min(total);
        let (part, local) = locate(&book.parts, target);
        let part_start = book.parts[part].start_ms;
        let reuse = self.pipe.as_ref().is_some_and(|p| p.part == part);
        let mut pipe = match self.pipe.take() {
            Some(p) if reuse => p,
            old => {
                let p = &book.parts[part];
                let dec = PartDecoder::open(&p.path, p.container)?;
                let (stretch, conv) = old.map(|o| (o.stretch, o.conv)).unwrap_or((None, None));
                Pipe { part, dec, stretch, conv, in_pos: 0.0, emitted: 0.0, done: false, scratch: Vec::new(), device: Vec::new() }
            }
        };
        let start = (part_start + pipe.dec.seek(local)?).min(total);
        if let Some(s) = pipe.stretch.as_mut() {
            s.clear();
        }
        if let Some(c) = pipe.conv.as_mut() {
            c.reset();
        }
        pipe.in_pos = start as f64;
        pipe.emitted = start as f64;
        pipe.done = false;
        let played = match self.out.as_ref() {
            Some(o) => {
                o.shared().clear();
                o.shared().played()
            }
            None => 0,
        };
        self.clock.reset(played, start as f64);
        self.position = start as f64;
        self.pipe = Some(pipe);
        Ok(start)
    }

    /// Keeps about `AHEAD_SECS` of output queued.
    fn fill(&mut self) -> Result<(), DecodeError> {
        let Some(out) = self.out.as_ref() else { return Ok(()) };
        let target = (f64::from(out.rate()) * AHEAD_SECS) as usize;
        let shared = std::sync::Arc::clone(out.shared());
        let (device_rate, device_channels) = (out.rate(), shared.channels());
        for _ in 0..64 {
            let Some(pipe) = self.pipe.as_mut() else { return Ok(()) };
            if pipe.done || shared.queued() >= target {
                break;
            }
            match pipe.dec.next()? {
                Some(chunk) => self.feed(chunk, device_rate, device_channels),
                None => self.next_part()?,
            }
        }
        Ok(())
    }

    fn feed(&mut self, chunk: Chunk, device_rate: u32, device_channels: usize) {
        let Some(book) = self.book.as_ref() else { return };
        let rate = self.rate as f32;
        let Some(pipe) = self.pipe.as_mut() else { return };
        let part_start = book.parts[pipe.part].start_ms as f64;
        let fresh = pipe.stretch.as_ref().is_none_or(|s| s.rate() != chunk.rate.max(8_000) || s.channels() != chunk.channels);
        if fresh {
            drain(pipe, true);
            pipe.stretch = Some(Stretcher::new(chunk.rate, chunk.channels));
            pipe.conv = Some(Converter::new(chunk.rate, chunk.channels, device_rate, device_channels));
        }
        if let Some(s) = pipe.stretch.as_mut() {
            s.set_speed(rate);
            s.write(&chunk.samples);
        }
        pipe.in_pos = part_start + chunk.end_ms();
        drain(pipe, false);
        self.queue_blocks();
    }

    fn queue_blocks(&mut self) {
        let Some(pipe) = self.pipe.as_mut() else { return };
        let frames = std::mem::take(&mut pipe.device);
        let Some(out) = self.out.as_ref() else { return };
        let ch = out.shared().channels();
        let n = frames.len() / ch;
        if n == 0 {
            return;
        }
        let content_end = pending_end(pipe, self.rate);
        out.shared().push(&frames);
        self.clock.push(n as u64, pipe.emitted, content_end);
        pipe.emitted = content_end;
    }

    fn next_part(&mut self) -> Result<(), DecodeError> {
        let Some(book) = self.book.as_ref() else { return Ok(()) };
        let total = book.total_ms as f64;
        let next = self.pipe.as_ref().and_then(|p| book.parts.get(p.part + 1)).cloned();
        let Some(pipe) = self.pipe.as_mut() else { return Ok(()) };
        match next {
            Some(next) => {
                pipe.dec = PartDecoder::open(&next.path, next.container)?;
                pipe.part += 1;
                pipe.in_pos = next.start_ms as f64;
            }
            None => {
                drain(pipe, true);
                pipe.in_pos = total;
                pipe.done = true;
                self.queue_blocks();
            }
        }
        Ok(())
    }

    fn tick(&mut self) {
        if let Some(out) = self.out.as_ref() {
            if out.shared().take_failure() {
                self.fail("device-lost");
                return;
            }
        }
        if let Err(e) = self.fill() {
            self.fail(decode_error(&e));
            return;
        }
        let position = self.current_position();
        let now = self.host.now();
        // The end of the book: everything decoded and played.
        let ended = self.pipe.as_ref().is_some_and(|p| p.done) && self.out.as_ref().is_some_and(|o| o.shared().queued() == 0);
        if ended {
            self.finish(now);
            return;
        }
        let chapter = self.chapter_of(position);
        // "End of chapter" fires once the position passes the end of its chapter (it is not moved
        // on by playing into the next one).
        let sleep_end = self.sleep_chapter.or(chapter).map(|c| self.chapter_end(c)).unwrap_or(0);
        let at_book_end = self.sleep.option() == SleepOption::ChapterEnd && sleep_end >= self.book.as_ref().map_or(0, |b| b.total_ms);
        let out = self.sleep.evaluate(sleep::Context { position_ms: position, chapter_end_ms: sleep_end, rate: self.rate, playing: true }, now);
        if out.fire {
            self.sleep_chapter = None;
            if at_book_end {
                // The end of the last chapter is the end of the book: it ends there and counts as
                // heard.
                self.finish(now);
                return;
            }
            self.chapter = chapter;
            self.pause();
            self.apply_volume(1.0);
            return;
        }
        if chapter != self.chapter {
            self.chapter = chapter;
            self.save();
            self.publish();
        }
        if (out.volume - self.volume).abs() > 0.001 {
            self.apply_volume(out.volume);
        }
        if self.last_save.elapsed() >= SAVE_EVERY {
            self.recorder.sample(now, position as f64);
            self.save();
        }
        if self.last_position.elapsed() >= POSITION_EVERY {
            self.last_position = Instant::now();
            if let Some(b) = self.book.as_ref() {
                self.host.position(&Position { id: b.id.clone(), position_ms: position, chapter_index: chapter.map(|c| c as u32), sleep_remaining_ms: out.remaining_ms, volume: self.volume });
            }
        }
    }

    fn finish(&mut self, now: i64) {
        let Some(total) = self.book.as_ref().map(|b| b.total_ms) else { return };
        self.recorder.stop(now, total as f64);
        if let Some(out) = self.out.as_mut() {
            let _ = out.pause();
        }
        self.position = total as f64;
        self.status = Status::Finished;
        self.paused_at = Some(now);
        self.sleep.pause(now);
        if self.sleep.option() == SleepOption::ChapterEnd {
            // Its chapter has ended with the book.
            self.sleep.set(SleepOption::Off, false, now);
            self.sleep_chapter = None;
        }
        self.apply_volume(1.0);
        self.save();
        if let (Some(b), Some(info)) = (self.book.as_ref(), self.info()) {
            self.host.finished(&b.id, &info, Some(now));
        }
        self.publish();
    }
}

/// Runs the stretcher and the converter, leaving device frames in `pipe.device`.
fn drain(pipe: &mut Pipe, flush: bool) {
    let (Some(s), Some(c)) = (pipe.stretch.as_mut(), pipe.conv.as_mut()) else { return };
    if flush {
        s.flush();
    }
    pipe.scratch.clear();
    s.drain_into(&mut pipe.scratch);
    c.process(&pipe.scratch, &mut pipe.device, flush);
}

/// Global position up to which the queued output reaches: what was fed minus what the stretcher
/// and the converter still hold.
fn pending_end(pipe: &Pipe, rate: f64) -> f64 {
    let (Some(s), Some(c)) = (pipe.stretch.as_ref(), pipe.conv.as_ref()) else { return pipe.in_pos };
    let src = f64::from(s.rate());
    let held = s.pending_frames() as f64 * 1000.0 / src + c.pending_frames() as f64 * 1000.0 / src * rate;
    (pipe.in_pos - held).max(pipe.emitted)
}

/// The part holding `position_ms` and the position in it.
pub fn locate(parts: &[Part], position_ms: u64) -> (usize, u64) {
    let i = parts.partition_point(|p| p.start_ms <= position_ms).saturating_sub(1).min(parts.len().saturating_sub(1));
    let start = parts.get(i).map_or(0, |p| p.start_ms);
    (i, position_ms.saturating_sub(start))
}
