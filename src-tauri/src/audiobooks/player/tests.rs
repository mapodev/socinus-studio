//! The player thread on the synthetic fixtures, through a recording host and the silent output
//! (playing faster than real time where the test allows it).

use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::engine::{self, Book, ChapterMark, Cmd, Engine, Host, Part, Position, Reply, Saved, Snapshot, StateSave, Status};
use super::output::{NullOutput, Output, Shared};
use super::sleep::SleepOption;
use crate::audiobooks::listening::{BookInfo, Calendar, Recorder, Slice};
use crate::audiobooks::Container;
use crate::budget::scaled;

const MIN: i64 = 60_000;
/// A moment in 2027 (UTC).
const T0: i64 = 1_800_000_000_000;

/// Days in UTC.
struct Utc;

impl Calendar for Utc {
    fn day_key(&self, wall_ms: i64) -> String {
        format!("d{}", wall_ms.div_euclid(86_400_000))
    }

    fn next_day_start(&self, wall_ms: i64) -> i64 {
        (wall_ms.div_euclid(86_400_000) + 1) * 86_400_000
    }
}

#[derive(Default)]
struct Log {
    saves: Vec<(String, StateSave)>,
    listened: Vec<Slice>,
    books: Vec<BookInfo>,
    finished: Vec<(String, Option<i64>)>,
    states: Vec<Snapshot>,
    positions: Vec<Position>,
    claims: usize,
    outputs: Vec<Arc<Shared>>,
}

/// Records everything; its clock follows real time from `T0` plus `jump`.
#[derive(Clone)]
struct TestHost {
    log: Arc<Mutex<Log>>,
    start: Instant,
    jump: Arc<AtomicI64>,
    pace: f64,
    no_device: bool,
}

impl TestHost {
    fn new(pace: f64) -> TestHost {
        TestHost { log: Arc::default(), start: Instant::now(), jump: Arc::default(), pace, no_device: false }
    }

    fn log(&self) -> std::sync::MutexGuard<'_, Log> {
        self.log.lock().unwrap()
    }

    /// Moves the wall clock (a pause of hours, a clock set back).
    fn advance(&self, ms: i64) {
        self.jump.fetch_add(ms, Ordering::SeqCst);
    }

    /// What the outputs have played so far (ms at normal speed).
    fn played_ms(&self) -> u64 {
        self.log().outputs.iter().map(|o| o.played()).sum::<u64>() / 48
    }
}

/// `s` stands at `want`, or as far behind it as was played since [`TestHost::played_ms`] said
/// `before`: no assumption about how fast the machine answers.
#[track_caller]
fn assert_near(host: &TestHost, s: &Snapshot, want: u64, before: u64) {
    let heard = ((host.played_ms() - before) as f64 * s.rate) as u64;
    assert!((want.saturating_sub(100)..=want + heard + 100).contains(&s.position_ms), "{} instead of {want} (+ {heard} played)", s.position_ms);
}

impl Host for TestHost {
    fn now(&self) -> i64 {
        T0 + self.start.elapsed().as_millis() as i64 + self.jump.load(Ordering::SeqCst)
    }
    fn save(&self, id: &str, state: &StateSave) {
        self.log().saves.push((id.to_string(), state.clone()));
    }
    fn listened(&self, slices: &[Slice], books: &[BookInfo], _now: i64) {
        let mut log = self.log();
        log.listened.extend_from_slice(slices);
        log.books.extend_from_slice(books);
    }
    fn finished(&self, id: &str, _book: &BookInfo, at: Option<i64>) {
        self.log().finished.push((id.to_string(), at));
    }
    fn state(&self, s: &Snapshot) {
        self.log().states.push(s.clone());
    }
    fn position(&self, p: &Position) {
        self.log().positions.push(p.clone());
    }
    fn claim_audio(&self) {
        self.log().claims += 1;
    }
    fn open_output(&self) -> Result<Box<dyn Output>, String> {
        if self.no_device {
            return Err("no device".into());
        }
        let out = NullOutput::new(48_000, 2, self.pace);
        self.log().outputs.push(Arc::clone(out.shared()));
        Ok(Box::new(out))
    }
}

struct Running {
    tx: SyncSender<Cmd>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Running {
    fn start(host: &TestHost) -> Running {
        let (tx, rx) = sync_channel(64);
        let host = host.clone();
        Running { tx, thread: Some(std::thread::spawn(move || Engine::new(host, Recorder::new(Box::new(Utc))).run(rx))) }
    }

    fn ask(&self, make: impl FnOnce(Reply) -> Cmd) -> Result<Snapshot, &'static str> {
        let (reply, answer) = sync_channel(1);
        self.tx.send(make(Some(reply))).unwrap();
        answer.recv_timeout(scaled(Duration::from_secs(10))).expect("the player answers")
    }

    fn state(&self) -> Snapshot {
        self.ask(Cmd::Snapshot).unwrap()
    }

    /// Waits until `f` holds for the state (polling), or fails after `secs` ([`scaled`]).
    fn wait(&self, secs: u64, what: &str, f: impl Fn(&Snapshot) -> bool) -> Snapshot {
        let until = Instant::now() + scaled(Duration::from_secs(secs));
        loop {
            let s = self.state();
            if f(&s) {
                return s;
            }
            assert!(Instant::now() < until, "timed out waiting for {what}: {s:?}");
            std::thread::sleep(Duration::from_millis(15));
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let (reply, answer) = sync_channel(1);
        if self.tx.send(Cmd::Shutdown(Some(reply))).is_ok() {
            let _ = answer.recv_timeout(scaled(Duration::from_secs(5)));
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/audio").join(name)
}

fn saved(position_ms: u64) -> Saved {
    Saved { position_ms, rate: 1.0, paused_at: None, updated_at: T0, finished: false, exact: false }
}

/// A book from fixture files with their durations; chapters at the given global starts.
fn book(files: &[(&str, Container, u64)], chapters: &[u64], saved: Saved) -> Book {
    let mut start = 0;
    let parts: Vec<Part> = files
        .iter()
        .map(|&(name, container, ms)| {
            let p = Part { path: fixture(name), container, start_ms: start, duration_ms: ms };
            start += ms;
            p
        })
        .collect();
    Book {
        id: "0123456789abcdef0123456789abcdef".into(),
        book_key: "sha256:test".into(),
        title: "Testbuch".into(),
        author: Some("Testautor".into()),
        total_ms: start,
        parts,
        chapters: chapters.iter().enumerate().map(|(i, &s)| ChapterMark { start_ms: s, title: format!("Kapitel {i}") }).collect(),
        index_map: Vec::new(),
        saved,
    }
}

/// Three AAC parts of 4 s, one chapter each.
fn parts_book(saved: Saved) -> Book {
    book(&[("teil-1.m4a", Container::Mp4, 4_000), ("teil-2.m4a", Container::Mp4, 4_000), ("teil-3.m4a", Container::Mp4, 4_000)], &[0, 4_000, 8_000], saved)
}

/// One 12 s file.
fn long_book(saved: Saved) -> Book {
    book(&[("teile-komplett.m4b", Container::Mp4, 12_000)], &[0], saved)
}

/// One 10 s file with chapters at 0, 3 and 7 s.
fn chapter_book(saved: Saved) -> Book {
    book(&[("chapters.m4b", Container::Mp4, 10_000)], &[0, 3_000, 7_000], saved)
}

fn load(r: &Running, b: Book, play: bool, at: Option<u64>) -> Result<Snapshot, &'static str> {
    r.ask(|reply| Cmd::Load { book: Box::new(b), play, at, reply })
}

#[test]
fn pure_rules() {
    assert_eq!(engine::clamp_rate(5.0), 3.0);
    assert_eq!(engine::clamp_rate(0.1), 0.5);
    assert_eq!(engine::clamp_rate(1.234), 1.25);
    assert_eq!(engine::clamp_rate(f64::NAN), 1.0);
    let starts = [0, 3_000, 7_000];
    assert_eq!(engine::previous_chapter_target(&starts, 4_000), 0, "within 3 s of the start: the chapter before");
    assert_eq!(engine::previous_chapter_target(&starts, 6_500), 3_000, "later: the start of this chapter");
    assert_eq!(engine::previous_chapter_target(&starts, 1_000), 0);
    assert_eq!(engine::next_chapter_target(&starts, 4_000), Some(7_000));
    assert_eq!(engine::next_chapter_target(&starts, 7_000), None, "none in the last chapter");
    // Two marks at one place (a chapter without length): "previous" goes to an earlier start.
    let starts = [0, 3_000, 3_000, 7_000];
    assert_eq!(engine::previous_chapter_target(&starts, 4_000), 0);
    assert_eq!(engine::previous_chapter_target(&starts, 7_500), 3_000);
    // Before the first mark (never so in a loaded book: its first chapter starts at 0).
    assert_eq!(engine::previous_chapter_target(&[500, 3_000], 100), 500);
    let b = parts_book(saved(0));
    assert_eq!(engine::locate(&b.parts, 0), (0, 0));
    assert_eq!(engine::locate(&b.parts, 4_000), (1, 0));
    assert_eq!(engine::locate(&b.parts, 11_999), (2, 3_999));
    assert_eq!(engine::locate(&b.parts, 99_999), (2, 91_999));
}

#[test]
fn a_book_plays_through_its_parts_to_the_end() {
    let host = TestHost::new(8.0);
    let r = Running::start(&host);
    let s = load(&r, parts_book(saved(0)), true, None).unwrap();
    assert_eq!(s.status, Status::Playing);
    assert_eq!(s.chapters, 3);
    let end = r.wait(15, "the end of the book", |s| s.status == Status::Finished);
    assert_eq!(end.position_ms, 12_000);
    let log = host.log();
    assert_eq!(log.claims, 1, "starting announces the audio owner once");
    assert!(matches!(log.finished.as_slice(), [(_, Some(_))]), "{:?}", log.finished);
    assert_eq!(log.saves.last().map(|(_, s)| s.position_ms), Some(12_000));
    // Chapter changes are saved on the way (one save near 4 s and near 8 s).
    for at in [4_000, 8_000] {
        assert!(log.saves.iter().any(|(_, s)| s.position_ms.abs_diff(at) < 800), "a save near {at}: {:?}", log.saves.iter().map(|(_, s)| s.position_ms).collect::<Vec<_>>());
    }
    // Positions about every 100 ms, never backwards, chapter index along.
    assert!(log.positions.len() >= 5, "{} positions", log.positions.len());
    assert!(log.positions.windows(2).all(|w| w[0].position_ms <= w[1].position_ms));
    assert!(log.positions.iter().any(|p| p.chapter_index == Some(2)));
    // Statistics: played 8× faster than real time, so only the wall clock counts (never more
    // listening than time passed), in the book's chapters.
    let listened: i64 = log.listened.iter().map(|s| s.listened_ms).sum();
    assert!(listened > 0 && listened <= 15_000, "listened {listened}");
    assert!(log.listened.iter().all(|s| s.chapter_idx <= 2 && s.book_key == "sha256:test"));
}

#[test]
fn files_of_different_formats_follow_each_other() {
    // 2 s of 8 kHz WAV, then 4 s of 16 kHz AAC: the converter follows the change.
    let host = TestHost::new(8.0);
    let r = Running::start(&host);
    load(&r, book(&[("pcm.wav", Container::Wav, 2_000), ("teil-1.m4a", Container::Mp4, 4_000)], &[0, 2_000], saved(0)), true, None).unwrap();
    r.wait(15, "the end", |s| s.status == Status::Finished);
    let log = host.log();
    assert!(log.positions.iter().any(|p| p.chapter_index == Some(1) && p.position_ms > 2_500));
}

#[test]
fn resume_goes_back_by_the_length_of_the_pause() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let now = host.now();
    // Paused two minutes ago at 11 s: 8 s back.
    let before = host.played_ms();
    let s = load(&r, long_book(Saved { position_ms: 11_000, rate: 1.0, paused_at: Some(now - 2 * MIN), updated_at: now - 2 * MIN, finished: false, exact: false }), true, None).unwrap();
    assert_eq!(s.rewound_ms, 8_000);
    assert_near(&host, &s, 3_000, before);
    let s = r.ask(Cmd::Pause).unwrap();
    assert_eq!(s.status, Status::Paused);
    // A place the user chose: no rewind.
    r.ask(|x| Cmd::Seek(11_500, x)).unwrap();
    let before = host.played_ms();
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!(s.rewound_ms, 0);
    assert_near(&host, &s, 11_500, before);
    // Two hours: 10 s back.
    r.ask(Cmd::Pause).unwrap();
    host.advance(120 * MIN);
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!(s.rewound_ms, 10_000);
    assert_near(&host, &s, 1_500, before);
    // A clock set back: 5 s (here: back to the start of the file).
    r.ask(Cmd::Pause).unwrap();
    host.advance(-30 * MIN);
    let before = host.played_ms();
    let s = r.ask(Cmd::Play).unwrap();
    assert!(s.rewound_ms <= 5_000, "{s:?}");
    if s.rewound_ms < 5_000 {
        assert_near(&host, &s, 0, before);
    }
    // The pause was saved with its time, playing clears it.
    let log = host.log();
    assert!(log.saves.iter().any(|(_, s)| s.paused_at.is_some()));
    assert_eq!(log.saves.last().map(|(_, s)| s.paused_at), Some(None));
}

#[test]
fn an_app_that_ended_while_playing_resumes_from_its_last_save() {
    // No pause saved (the app ended while playing): the last save counts as the pause.
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let now = host.now();
    let s = load(&r, long_book(Saved { position_ms: 9_000, rate: 1.0, paused_at: None, updated_at: now - 30_000, finished: false, exact: false }), true, None).unwrap();
    assert_eq!(s.rewound_ms, 5_000);
}

#[test]
fn chapters_skips_and_speed() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let s = load(&r, chapter_book(saved(4_000)), false, None).unwrap();
    assert_eq!((s.status, s.chapter_index, s.chapter_start_ms, s.chapter_end_ms), (Status::Paused, Some(1), 3_000, 7_000));
    assert_eq!(r.ask(|x| Cmd::ChapterStep(false, x)).unwrap().position_ms, 0, "1 s into the chapter: the one before");
    assert_eq!(r.ask(|x| Cmd::ChapterStep(true, x)).unwrap().position_ms, 3_000);
    assert_eq!(r.ask(|x| Cmd::ChapterStep(true, x)).unwrap().position_ms, 7_000);
    assert_eq!(r.ask(|x| Cmd::ChapterStep(true, x)).unwrap().position_ms, 7_000, "no next chapter in the last");
    assert_eq!(r.ask(|x| Cmd::Seek(6_500, x)).unwrap().position_ms, 6_500);
    assert_eq!(r.ask(|x| Cmd::ChapterStep(false, x)).unwrap().position_ms, 3_000, "3.5 s into the chapter: its start");
    assert_eq!(r.ask(|x| Cmd::Chapter(1, x)).unwrap().chapter_title.as_deref(), Some("Kapitel 1"));
    assert!(r.ask(|x| Cmd::Chapter(9, x)).unwrap_err().starts_with("[audiobook:invalid]"));
    assert_eq!(r.ask(|x| Cmd::Skip(30_000, x)).unwrap().position_ms, 10_000, "not past the end");
    assert_eq!(r.ask(|x| Cmd::Skip(-15_000, x)).unwrap().position_ms, 0, "not before the start");
    assert_eq!(r.ask(|x| Cmd::Rate(5.0, x)).unwrap().rate, 3.0);
    assert_eq!(r.ask(|x| Cmd::Rate(1.234, x)).unwrap().rate, 1.25);
    let log = host.log();
    assert_eq!(log.saves.last().map(|(_, s)| s.rate), Some(1.25), "a speed change is saved");
    assert!(log.saves.iter().all(|(_, s)| s.last_played_at.is_none()), "not played yet");
}

#[test]
fn speed_changes_the_pace_of_the_content_clock() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, long_book(saved(0)), false, None).unwrap();
    r.ask(|x| Cmd::Rate(2.0, x)).unwrap();
    r.ask(Cmd::Play).unwrap();
    r.wait(10, "3 s of the book", |s| s.position_ms >= 3_000);
    let s = r.ask(Cmd::Pause).unwrap();
    // The book moves on twice as far as the output plays, whatever the machine is doing.
    let played = host.played_ms();
    assert!((played * 17 / 10..=played * 23 / 10).contains(&s.position_ms), "{} of the book in {played} ms", s.position_ms);
    let log = host.log();
    let listened: i64 = log.listened.iter().map(|s| s.listened_ms).sum();
    let content: i64 = log.listened.iter().map(|s| s.content_ms).sum();
    assert!((played as i64 / 2..=played as i64 + 200).contains(&listened), "listened {listened} of {played}");
    assert!(content >= listened * 3 / 2, "content {content} at 2×");
}

#[test]
fn the_sleep_timer_pauses_at_the_end_of_the_chapter() {
    let host = TestHost::new(6.0);
    let r = Running::start(&host);
    // A chosen place: no rewind on play.
    load(&r, chapter_book(saved(0)), false, Some(3_500)).unwrap();
    let s = r.ask(|x| Cmd::Sleep(SleepOption::ChapterEnd, x)).unwrap();
    assert_eq!(s.sleep, SleepOption::ChapterEnd);
    assert_eq!(s.sleep_remaining_ms, Some(3_500));
    r.ask(Cmd::Play).unwrap();
    let s = r.wait(10, "the sleep timer", |s| s.status == Status::Paused);
    assert!((6_400..=7_400).contains(&s.position_ms), "{}", s.position_ms);
    assert_eq!(s.sleep, SleepOption::Off, "the timer is off after it fired");
    assert_eq!(host.log().outputs[0].played() > 0, true);
}

#[test]
fn a_resume_into_the_chapter_before_does_not_end_the_sleep_timer_early() {
    let host = TestHost::new(6.0);
    let r = Running::start(&host);
    let now = host.now();
    // Paused 2 minutes ago just after chapter 1 began (3 s): the resume goes 8 s back into chapter
    // 0, but the timer still waits for the end of chapter 1 (7 s).
    load(&r, chapter_book(Saved { position_ms: 3_200, rate: 1.0, paused_at: Some(now - 2 * MIN), updated_at: now - 2 * MIN, finished: false, exact: false }), false, None).unwrap();
    let s = r.ask(|x| Cmd::Sleep(SleepOption::ChapterEnd, x)).unwrap();
    assert_eq!(s.sleep_remaining_ms, Some(3_800));
    let before = host.played_ms();
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!(s.rewound_ms, 3_200, "back to the start of the file");
    assert_near(&host, &s, 0, before);
    assert!(s.sleep_remaining_ms.is_some_and(|ms| (ms + s.position_ms).abs_diff(7_000) <= 100), "{s:?}");
    let s = r.wait(10, "the sleep timer", |s| s.status == Status::Paused);
    assert!((6_400..=7_400).contains(&s.position_ms), "{}", s.position_ms);
    // A jump moves the timer along: from chapter 2 it waits for the end of the book.
    r.ask(|x| Cmd::Sleep(SleepOption::ChapterEnd, x)).unwrap();
    let s = r.ask(|x| Cmd::Chapter(2, x)).unwrap();
    assert_eq!(s.sleep_remaining_ms, Some(3_000));
}

#[test]
fn the_minutes_timer_runs_on_the_wall_clock_and_fades() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, long_book(saved(0)), true, None).unwrap();
    assert!(r.ask(|x| Cmd::Sleep(SleepOption::Minutes { minutes: 7 }, x)).is_err(), "only the offered minutes");
    r.ask(|x| Cmd::Sleep(SleepOption::Minutes { minutes: 5 }, x)).unwrap();
    // 5 s before the end: half volume.
    host.advance(5 * MIN - 5_000);
    let until = Instant::now() + scaled(Duration::from_secs(5));
    while host.log().positions.last().is_none_or(|p| p.volume > 0.6) {
        assert!(Instant::now() < until, "no fade");
        std::thread::sleep(Duration::from_millis(20));
    }
    host.advance(5_000);
    let s = r.wait(5, "the sleep timer", |s| s.status == Status::Paused);
    assert_eq!(s.sleep, SleepOption::Off);
    assert_eq!(host.log().outputs[0].volume(), 1.0, "the volume is back for the next play");
}

#[test]
fn a_missing_file_stops_with_an_error() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let mut b = long_book(saved(0));
    b.parts[0].path = fixture("weg.m4b");
    let e = load(&r, b, true, None).unwrap_err();
    assert!(e.starts_with("[audiobook:missing]"), "{e}");
    let s = r.state();
    assert_eq!((s.status, s.error), (Status::Paused, Some("missing")));
    // A fake file is unreadable.
    let mut b = long_book(saved(0));
    b.parts[0].path = fixture("fake.mp3");
    b.parts[0].container = Container::Mp3;
    assert!(load(&r, b, true, None).unwrap_err().starts_with("[audiobook:unreadable]"));
}

#[test]
fn without_an_output_device_play_says_so() {
    let mut host = TestHost::new(1.0);
    host.no_device = true;
    let r = Running::start(&host);
    let e = load(&r, long_book(saved(0)), true, None).unwrap_err();
    assert!(e.starts_with("[audiobook:no-output]"), "{e}");
    assert_eq!(r.state().error, Some("no-output"));
}

#[test]
fn losing_the_device_pauses_and_the_next_play_opens_a_new_one() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, long_book(saved(0)), true, None).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    host.log().outputs[0].report_failure();
    let s = r.wait(5, "the pause", |s| s.status == Status::Paused);
    assert_eq!(s.error, Some("device-lost"));
    let (at, before) = (s.position_ms, host.played_ms());
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!((s.status, s.error), (Status::Playing, None));
    assert_eq!(host.log().outputs.len(), 2, "a new output");
    assert!(s.position_ms <= at + host.played_ms() - before, "resumes where it stopped (or a little before)");
}

#[test]
fn a_finished_book_starts_again_from_the_beginning() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let mut b = long_book(Saved { position_ms: 12_000, rate: 1.0, paused_at: Some(T0), updated_at: T0, finished: true, exact: false });
    b.saved.finished = true;
    let s = load(&r, b, false, None).unwrap();
    assert_eq!(s.status, Status::Finished);
    let before = host.played_ms();
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!(s.status, Status::Playing);
    assert_near(&host, &s, 0, before);
    assert_eq!(host.log().finished.first().map(|f| f.1), Some(None), "no longer finished");
}

#[test]
fn a_book_played_to_its_end_plays_again_from_the_start() {
    for b in [chapter_book(saved(0)), parts_book(saved(0))] {
        let host = TestHost::new(6.0);
        let r = Running::start(&host);
        let total = b.total_ms;
        load(&r, b, true, Some(total - 400)).unwrap();
        r.wait(5, "the end", |s| s.status == Status::Finished);
        r.ask(Cmd::Play).unwrap();
        let s = r.wait(5, "playing on", |s| s.position_ms >= 600 || s.status != Status::Playing);
        assert_eq!((s.status, s.error), (Status::Playing, None), "{s:?}");
    }
}

#[test]
fn unloading_saves_and_goes_idle_and_only_the_named_book_is_released() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, long_book(saved(0)), true, None).unwrap();
    r.wait(5, "0.3 s of the book", |s| s.position_ms >= 300);
    let s = r.ask(|x| Cmd::Unload(Some("ffffffffffffffffffffffffffffffff".into()), x)).unwrap();
    assert_eq!(s.status, Status::Playing, "another book: nothing happens");
    let s = r.ask(|x| Cmd::Unload(Some("0123456789abcdef0123456789abcdef".into()), x)).unwrap();
    assert_eq!((s.status, s.id), (Status::Idle, None));
    let log = host.log();
    let (_, last) = log.saves.last().unwrap();
    assert!(last.position_ms >= 200 && last.paused_at.is_some(), "{last:?}");
    assert!(log.listened.iter().map(|s| s.listened_ms).sum::<i64>() >= 200);
    assert_eq!(log.books.first().map(|b| b.book_key.as_str()), Some("sha256:test"));
}

#[test]
fn shutdown_saves_the_position() {
    let host = TestHost::new(1.0);
    {
        let r = Running::start(&host);
        load(&r, long_book(saved(2_000)), true, Some(2_000)).unwrap();
        r.wait(5, "0.3 s of the book", |s| s.position_ms >= 2_300);
    }
    let log = host.log();
    let (_, last) = log.saves.last().unwrap();
    assert!(last.position_ms >= 2_200, "{last:?}");
    assert!(last.paused_at.is_some());
}

#[test]
fn the_sleep_timer_in_the_last_chapter_ends_the_book() {
    let host = TestHost::new(6.0);
    let r = Running::start(&host);
    load(&r, chapter_book(saved(0)), false, Some(8_000)).unwrap();
    r.ask(|x| Cmd::Sleep(SleepOption::ChapterEnd, x)).unwrap();
    r.ask(Cmd::Play).unwrap();
    let s = r.wait(10, "the end", |s| s.status != Status::Playing);
    assert_eq!((s.status, s.position_ms, s.sleep), (Status::Finished, 10_000, SleepOption::Off), "the book is heard to its end");
    assert!(host.log().finished.iter().any(|f| f.1.is_some()));
}

#[test]
fn an_output_that_failed_during_a_pause_is_opened_again_on_play() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, long_book(saved(0)), true, None).unwrap();
    std::thread::sleep(Duration::from_millis(150));
    r.ask(Cmd::Pause).unwrap();
    host.log().outputs[0].report_failure();
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!((s.status, s.error), (Status::Playing, None));
    assert_eq!(host.log().outputs.len(), 2, "a new output");
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(r.state().status, Status::Playing, "the old failure does not stop the new output");
}

#[test]
fn a_book_whose_files_are_replaced_is_unloaded_and_not_loaded_meanwhile() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let holds = super::Holds::default();
    let running = || Some(r.tx.clone());
    let id = chapter_book(saved(0)).id;
    let load = |b: Book, play: bool| holds.load(&r.tx, &b.id.clone(), || Ok(b), play, None);
    load(chapter_book(saved(0)), true).unwrap();
    let first = holds.hold(&id, running).unwrap();
    assert_eq!(r.state().status, Status::Idle, "unloaded, its place saved");
    assert!(host.log().saves.last().is_some_and(|(saved, _)| *saved == id));
    let busy = holds.load(&r.tx, &id, || panic!("a held book is not read"), true, None).unwrap_err();
    assert!(busy.to_string().contains("[audiobook:busy]"), "{busy}");
    // Another book loads; a second hold of the same book (a delete while it is replaced) keeps it
    // held after the first one ends.
    let other = Book { id: "f".repeat(32), ..long_book(saved(0)) };
    load(other, false).unwrap();
    let second = holds.hold(&id, running).unwrap();
    assert_eq!(r.state().id.as_deref(), Some("f".repeat(32).as_str()), "only the held book is unloaded");
    drop(first);
    assert!(load(chapter_book(saved(0)), false).is_err());
    drop(second);
    assert_eq!(load(chapter_book(saved(0)), false).unwrap().id.as_deref(), Some(id.as_str()));
    // Without a running player there is nothing to unload.
    drop(holds.hold(&id, || None).unwrap());
}

#[test]
fn a_stopped_player_thread_is_noticed() {
    let host = TestHost::new(1.0);
    let (tx, rx) = sync_channel(64);
    let service = super::Service::spawn(host.clone(), tx.clone(), rx);
    assert!(!service.gone());
    tx.send(Cmd::Shutdown(None)).unwrap();
    let until = Instant::now() + scaled(Duration::from_secs(5));
    while !service.gone() {
        assert!(Instant::now() < until, "the thread ends");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn a_loaded_book_keeps_the_stored_chapters_and_starts_its_first_at_zero() {
    use crate::audiobooks::Chapter;
    use crate::user::audiobooks::{insert_book, NewBook, NewPart};
    let mut c = crate::user::open_memory().unwrap();
    let id = "0123456789abcdef0123456789abcdef";
    let part = |i: usize, ms: u64, chapters: &[(u64, u64)]| NewPart {
        file_fp: format!("v1:{i}"),
        duration_ms: ms,
        size_bytes: 10,
        file_name: format!("teil{i}.m4b"),
        location: format!("{:03}.m4b", i + 1),
        stored: true,
        container: "mp4".into(),
        codec: "aac".into(),
        chapters: chapters.iter().map(|&(s, e)| Chapter { start_ms: s, end_ms: e, title: format!("K{s}") }).collect(),
    };
    let book = NewBook {
        id: id.into(),
        book_key: "k".into(),
        delivery_key: "k".into(),
        match_key: None,
        catalog_id: None,
        work_slug: None,
        lang: None,
        title: "Buch".into(),
        author: None,
        delivery: "parts".into(),
        chapter_source: "file".into(),
        cover: None,
        parts: vec![part(0, 10_000, &[(500, 3_000), (3_000, 3_000), (3_000, 10_000)]), part(1, 5_000, &[(0, 5_000)])],
    };
    let tx = c.transaction().unwrap();
    insert_book(&tx, &book).unwrap();
    tx.commit().unwrap();
    let b = super::load_book(&c, std::path::Path::new("library"), id).unwrap();
    let starts: Vec<u64> = b.chapters.iter().map(|c| c.start_ms).collect();
    assert_eq!(starts, [0, 3_000, 3_000, 10_000], "as listed (indexes match), the first from 0");
    assert_eq!((b.total_ms, b.parts[1].start_ms), (15_000, 10_000));
}

#[test]
fn a_full_queue_answers_busy_at_once() {
    let (tx, _rx) = sync_channel(1);
    tx.try_send(Cmd::Shutdown(None)).unwrap();
    let t = Instant::now();
    let e = super::ask(&tx, Cmd::Snapshot).unwrap_err();
    assert!(e.to_string().contains("[audiobook:busy]") && t.elapsed() < scaled(Duration::from_secs(1)), "{e}");
}

#[test]
fn a_place_of_another_device_resumes_without_the_rewind() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let now = host.now();
    // Left there two minutes ago on the phone: no pause of this device to go back for.
    let s = load(&r, long_book(Saved { position_ms: 9_000, rate: 1.0, paused_at: None, updated_at: now - 2 * MIN, finished: false, exact: true }), true, None).unwrap();
    assert_eq!(s.rewound_ms, 0);
    assert_near(&host, &s, 9_000, 0);
}

#[test]
fn a_newer_place_is_taken_only_by_the_loaded_book_while_it_stays_where_it_was_checked() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let id = long_book(saved(0)).id;
    load(&r, long_book(saved(2_000)), false, None).unwrap();
    let phone = |position_ms, finished| Saved { position_ms, rate: 1.5, paused_at: None, updated_at: T0 + MIN, finished, exact: true };
    let newer = |id: &str, saved: Saved, changes: u64| r.ask(|reply| Cmd::Newer { id: id.into(), saved, changes, reply });
    let checked = r.state();
    assert!(newer(&"f".repeat(32), phone(9_000, false), checked.changes).unwrap_err().contains("[audiobook:moved]"), "another book's place");
    assert!(newer(&id, phone(9_000, false), checked.changes - 1).is_err(), "the player changed since the check");
    assert_eq!(r.state().position_ms, 2_000);
    let s = newer(&id, phone(9_000, false), checked.changes).unwrap();
    assert_eq!((s.status, s.position_ms, s.rate, s.chapter_index), (Status::Paused, 9_000, 1.5, Some(0)));
    assert!(host.log().saves.is_empty(), "not saved before it plays");
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!(s.rewound_ms, 0);
    assert_near(&host, &s, 9_000, 0);
    assert!(newer(&id, phone(1_000, false), s.changes).is_err(), "nothing is taken while it plays");
    // Heard to its end there: finished here too, the next play starts over.
    let s = r.ask(Cmd::Pause).unwrap();
    let s = newer(&id, phone(12_000, true), s.changes).unwrap();
    assert_eq!((s.status, s.position_ms), (Status::Finished, 12_000));
    let before = host.played_ms();
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!(s.status, Status::Playing);
    assert_near(&host, &s, 0, before);
}

#[test]
fn a_paused_book_is_not_saved_again_when_it_is_unloaded_or_the_app_ends() {
    let host = TestHost::new(1.0);
    let saves = || host.log().saves.len();
    let sought;
    {
        let r = Running::start(&host);
        load(&r, long_book(saved(2_000)), false, None).unwrap();
        r.ask(|x| Cmd::Unload(None, x)).unwrap();
        assert_eq!(saves(), 0, "loaded as saved: nothing new");
        load(&r, long_book(saved(0)), true, None).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        r.ask(Cmd::Pause).unwrap();
        let paused = saves();
        host.advance(60 * MIN);
        r.ask(|x| Cmd::Unload(None, x)).unwrap();
        assert_eq!(saves(), paused, "saved as it paused, not again with a later time");
        load(&r, long_book(saved(0)), false, None).unwrap();
        r.ask(|x| Cmd::Seek(5_000, x)).unwrap();
        sought = saves();
        assert_eq!(sought, paused + 1, "a seek while paused saves");
    }
    assert_eq!(saves(), sought, "the quit saves nothing new");
    // A place chosen at the load is not saved yet: the unload saves it.
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, long_book(saved(0)), false, Some(7_000)).unwrap();
    r.ask(|x| Cmd::Unload(None, x)).unwrap();
    assert_eq!(host.log().saves.iter().map(|(_, s)| s.position_ms).collect::<Vec<_>>(), [7_000]);
}

#[test]
fn a_newer_place_of_another_device_brings_its_end_mark() {
    use crate::audiobooks::sync::{self, tests::{add, id, mp3_set, phone_record, play, KIRCHE, T}};
    use crate::user::audiobooks as db;
    let mut c = crate::user::open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let key = format!("catalog:{KIRCHE}");
    let total = db::get(&c, &id(1)).unwrap().total_ms;
    // Heard to its end here, then started again on the phone.
    play(&c, &id(1), total, 1.0, T);
    db::set_finished(&c, &id(1), &BookInfo { book_key: key.clone(), title: "Buch".into(), author: None, total_ms: total }, Some(T)).unwrap();
    sync::put(&c, &phone_record(&key, KIRCHE, 50_000, 100, T + MIN)).unwrap();
    let b = super::load_book(&c, std::path::Path::new("library"), &id(1)).unwrap();
    assert!(!b.saved.finished && b.saved.exact && b.saved.paused_at.is_none(), "{:?}", b.saved);
    assert!(b.saved.position_ms.abs_diff(50_000) < 1_000, "{}", b.saved.position_ms);
    assert_eq!(db::get(&c, &id(1)).unwrap().finished_at, None, "the end mark follows the record");
    // The play's save does not bring the old end mark back to the phone.
    play(&c, &id(1), b.saved.position_ms, 1.0, T + 2 * MIN);
    assert_eq!(sync::get(&c, &key).unwrap().map(|r| r.finished_at), Some(None));
    // Heard to its end on the phone, not here: finished here too, and it stays so in the record.
    sync::put(&c, &sync::Record { finished_at: Some(T + 3 * MIN), ..phone_record(&key, KIRCHE, 60_000, 100, T + 3 * MIN) }).unwrap();
    let b = super::load_book(&c, std::path::Path::new("library"), &id(1)).unwrap();
    assert!(b.saved.finished, "{:?}", b.saved);
    assert_eq!(db::get(&c, &id(1)).unwrap().finished_at, Some(T + 3 * MIN));
    play(&c, &id(1), b.saved.position_ms, 1.0, T + 4 * MIN);
    assert_eq!(sync::get(&c, &key).unwrap().map(|r| r.finished_at), Some(Some(T + 3 * MIN)));
}

#[test]
fn play_on_a_paused_book_takes_the_newer_place_of_another_device_first() {
    use crate::audiobooks::sync::{self, tests::{add, id, mp3_set, phone_record, play, KIRCHE, T}};
    use crate::user::audiobooks as db;
    let mut c = crate::user::open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    play(&c, &id(1), 2_000, 1.0, T);
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, Book { id: id(1), ..long_book(saved(2_000)) }, false, None).unwrap();
    let check = |c: &rusqlite::Connection| super::take_newer(&r.tx, r.state(), |id| super::newer_place(c, &db::get(c, id)?), |id, end| super::take_end_mark(c, id, end)).unwrap();
    check(&c);
    assert_eq!(r.state().position_ms, 2_000, "no newer place");
    // Listened on to 9 s on the phone at 1.5×, while the book stayed paused here.
    sync::put(&c, &phone_record(&format!("catalog:{KIRCHE}"), KIRCHE, 9_000, 150, T + MIN)).unwrap();
    let row = db::get(&c, &id(1)).unwrap();
    let want = sync::newer(&c, &row, sync::local_time(&c, &row).unwrap()).unwrap().unwrap().position_ms;
    check(&c);
    let s = r.ask(Cmd::Play).unwrap();
    assert_eq!((s.rewound_ms, s.rate), (0, 1.5));
    assert!(want.abs_diff(9_000) < 1_000, "{want}");
    assert_near(&host, &s, want, 0);
    // While it plays the store is not asked.
    super::take_newer(&r.tx, r.state(), |_| panic!("not checked while playing"), |_, _| panic!("no end mark")).unwrap();
    // A place the user chose during the check stays, and the other device's end mark stays out.
    r.ask(Cmd::Pause).unwrap();
    let before = r.state();
    let moved = |_: &str| {
        r.ask(|x| Cmd::Seek(1_000, x)).unwrap();
        Ok(Some((Saved { position_ms: 11_000, rate: 1.0, paused_at: None, updated_at: T + 2 * MIN, finished: true, exact: true }, Some(T + 2 * MIN))))
    };
    super::take_newer(&r.tx, before, moved, |_, _| panic!("not taken: no end mark")).unwrap();
    let s = r.state();
    assert_eq!((s.status, s.position_ms), (Status::Paused, 1_000));
}

/// QA2 #3: the place of a device whose clock runs ahead (the sync keeps such a time up to a
/// minute ahead) is taken once. Studio's saves after it are dated after it: the phone gets
/// Studio's place, and the next Play does not take the phone's old place again.
#[test]
fn a_place_dated_ahead_is_taken_once_and_the_saves_after_it_win() {
    use crate::audiobooks::sync::{self, tests::{add, id, mp3_set, phone_record, play, KIRCHE}};
    use crate::user::audiobooks as db;
    let mut c = crate::user::open_memory().unwrap();
    add(&mut c, &mp3_set(&id(1), KIRCHE));
    let host = TestHost::new(1.0);
    let now = host.now();
    play(&c, &id(1), 2_000, 1.0, now - MIN);
    let r = Running::start(&host);
    load(&r, Book { id: id(1), ..long_book(saved(2_000)) }, false, None).unwrap();
    // Left at 9 s on the phone, whose clock is 50 s ahead.
    let key = format!("catalog:{KIRCHE}");
    let ahead = now + 50_000;
    sync::put(&c, &phone_record(&key, KIRCHE, 9_000, 100, ahead)).unwrap();
    let check = |c: &rusqlite::Connection| super::take_newer(&r.tx, r.state(), |id| super::newer_place(c, &db::get(c, id)?), |id, end| super::take_end_mark(c, id, end)).unwrap();
    // The app's host: each save of the player into the store, then its publish.
    let store = |c: &rusqlite::Connection| {
        let saves = std::mem::take(&mut host.log().saves);
        for (book, s) in saves {
            db::save_state(c, &book, s.position_ms, s.rate, s.paused_at, s.last_played_at, s.at).unwrap();
            sync::publish(c, &book).unwrap();
        }
    };
    check(&c);
    let taken = r.state().position_ms;
    assert_ne!(taken, 2_000, "the phone's place is taken");
    r.ask(Cmd::Play).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let paused = r.ask(Cmd::Pause).unwrap();
    let saves: Vec<i64> = host.log().saves.iter().map(|(_, s)| s.at).collect();
    assert!(saves.len() == 2 && saves[0] > ahead && saves[1] > saves[0], "dated after the place taken: {saves:?} vs {ahead}");
    store(&c);
    assert!(sync::get(&c, &key).unwrap().is_some_and(|r| r.updated_at > ahead), "the phone gets Studio's place");
    // Pressed again: the old place of the phone is not taken a second time.
    check(&c);
    assert_eq!(r.state().position_ms, paused.position_ms);
    // The same for a place taken at the load.
    let r2 = Running::start(&host);
    load(&r2, long_book(Saved { position_ms: 9_000, rate: 1.0, paused_at: None, updated_at: ahead, finished: false, exact: true }), false, None).unwrap();
    r2.ask(|x| Cmd::Seek(3_000, x)).unwrap();
    assert!(host.log().saves.last().is_some_and(|(_, s)| s.at > ahead), "{:?}", host.log().saves.last());
}

/// QA2 #10: a speed change or a seek to the same place while the place of another device is
/// checked is a choice of the user; the other device's place and speed are not taken over it.
#[test]
fn a_speed_change_or_a_seek_in_place_during_the_check_keeps_the_users_choice() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    let id = long_book(saved(0)).id;
    load(&r, long_book(saved(2_000)), false, None).unwrap();
    let phone = Saved { position_ms: 9_000, rate: 1.5, paused_at: None, updated_at: T0 + MIN, finished: false, exact: true };
    let newer = |checked: &Snapshot| r.ask(|reply| Cmd::Newer { id: id.clone(), saved: phone.clone(), changes: checked.changes, reply });
    let checked = r.state();
    r.ask(|x| Cmd::Rate(2.0, x)).unwrap();
    assert!(newer(&checked).is_err(), "the speed changed during the check");
    assert_eq!((r.state().position_ms, r.state().rate), (2_000, 2.0));
    let checked = r.state();
    r.ask(|x| Cmd::Seek(2_000, x)).unwrap();
    assert!(newer(&checked).is_err(), "sought to the same place during the check");
    assert_eq!((r.state().position_ms, r.state().rate), (2_000, 2.0));
    let s = newer(&r.state()).unwrap();
    assert_eq!((s.position_ms, s.rate), (9_000, 1.5), "nothing changed meanwhile: taken");
}

#[test]
fn toggle_pauses_a_playing_book_unchecked_and_a_later_pause_is_not_overtaken() {
    let host = TestHost::new(1.0);
    let r = Running::start(&host);
    load(&r, long_book(saved(0)), true, None).unwrap();
    let s = super::play_on(&r.tx, true, |_| panic!("no check for a playing book"), |_, _| panic!("no end mark")).unwrap();
    assert_eq!(s.status, Status::Paused);
    // A Toggle whose check takes a while, then a Pause: on one lane the Pause comes after it.
    let lane = crate::commands::userlane::Lane::new("test-audiobook-keys");
    let (done, answers) = sync_channel(2);
    let (tx, first) = (r.tx.clone(), done.clone());
    lane.run(move || {
        let slow = |_: &str| {
            std::thread::sleep(Duration::from_millis(300));
            Ok(None)
        };
        let _ = first.send(super::play_on(&tx, true, slow, |_, _| Ok(())).map(|s| s.status));
    });
    let tx = r.tx.clone();
    lane.run(move || {
        let _ = done.send(super::ask(&tx, Cmd::Pause).map(|s| s.status));
    });
    let mut got = Vec::new();
    for _ in 0..2 {
        got.push(answers.recv_timeout(scaled(Duration::from_secs(10))).unwrap().unwrap());
    }
    assert_eq!(got, [Status::Playing, Status::Paused]);
    assert_eq!(r.state().status, Status::Paused);
}

/// QA2 #5: a UI press behind a press that hangs (a player that does not answer) says "busy"
/// after its wait instead of blocking for good, and media keys pile up no work on the lane.
#[test]
fn presses_behind_a_hung_one_answer_busy_and_media_keys_do_not_pile_up() {
    use std::sync::atomic::AtomicUsize;
    static LANE: crate::commands::userlane::Lane = crate::commands::userlane::Lane::new("test-audiobook-keys-hung");
    static WAITING: AtomicUsize = AtomicUsize::new(0);
    let (release, hung) = sync_channel::<()>(0);
    LANE.run(move || {
        let _ = hung.recv();
    });
    let t = Instant::now();
    let e = super::on_lane(&LANE, Duration::from_millis(200), || Ok(engine::idle_snapshot())).unwrap_err();
    assert!(e.to_string().contains("[audiobook:busy]") && t.elapsed() < scaled(Duration::from_secs(5)), "{e} after {:?}", t.elapsed());
    let ran = Arc::new(AtomicUsize::new(0));
    let queued: Vec<bool> = (0..super::KEYS_WAITING + 3)
        .map(|_| {
            let ran = ran.clone();
            super::queue_key(&LANE, &WAITING, move || {
                ran.fetch_add(1, Ordering::SeqCst);
            })
        })
        .collect();
    assert_eq!(queued.iter().filter(|q| **q).count(), super::KEYS_WAITING, "the presses beyond the limit are dropped");
    drop(release);
    assert!(LANE.drain(scaled(Duration::from_secs(10))));
    assert_eq!((ran.load(Ordering::SeqCst), WAITING.load(Ordering::SeqCst)), (super::KEYS_WAITING, 0));
    assert!(super::queue_key(&LANE, &WAITING, || {}), "taken again once the lane moves");
    assert!(LANE.drain(scaled(Duration::from_secs(10))));
}

#[test]
fn a_busy_user_store_is_waited_for_only_briefly() {
    let dir = std::env::temp_dir().join(format!("sozzini-ab-busy-{}-{}", std::process::id(), T0));
    let _ = std::fs::remove_dir_all(&dir);
    let store = crate::user::UserStore::open(&dir.join("user.db"));
    let (held, holding) = sync_channel(0);
    let (release, released) = sync_channel::<()>(0);
    std::thread::scope(|scope| {
        let s = &store;
        scope.spawn(move || {
            s.with(|_| {
                held.send(()).unwrap();
                let _ = released.recv();
                Ok(())
            })
        });
        holding.recv().unwrap();
        let t = Instant::now();
        assert!(store.try_with(super::CHECK_WAIT, |_| Ok(())).is_none(), "held: skipped");
        assert!(t.elapsed() < scaled(Duration::from_secs(2)), "{:?}", t.elapsed());
        drop(release);
    });
    assert!(matches!(store.try_with(super::CHECK_WAIT, |_| Ok(1)), Some(Ok(1))));
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}
