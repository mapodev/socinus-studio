//! Quitting writes the last edits first (⌘Q, menu "Exit", the last window on Windows/Linux).
//!
//! Edits still wait in two places when the app is asked to quit: in an editor's autosave debounce
//! (never sent yet) and on the user-db lane (`userlane`, sent but queued behind a sync cycle that
//! holds `user.db`). The first quit request is held: every workspace window is asked to write its
//! pending edits ([`WILL_QUIT_EVENT`]) and answers with `app_quit_ready` once they are written
//! (bounded by [`WINDOW_WAIT`]); then the lane is drained ([`LANE_WAIT`]) and the app quits for real.
//!
//! Closing a single workspace window runs the same save for that window alone
//! ([`save_window_then`], [`WILL_CLOSE_EVENT`]): the page is torn down with the window, and the
//! `pagehide`/`beforeunload` handlers are not reliably run (or their IPC delivered) before that.
//!
//! Editors without autosave (the quiz builder, FEATURES N25/A9: owner decision 2026-12-17) ask
//! first when they hold unsaved changes: the window answers [`app_quit_hold`] while its question
//! is open, so the round waits for it up to [`HOLD_WAIT`] instead of [`WINDOW_WAIT`]. "Cancel"
//! answers [`app_quit_cancel`]: the round ends without quitting (or the window stays open) and the
//! next request starts a new round. A held question left unanswered past [`HOLD_WAIT`] cancels as
//! well, so unsaved changes are never dropped by a timeout.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use tauri::{AppHandle, Emitter, Runtime, Webview};

/// Asks the windows to write their pending edits; they answer with [`app_quit_ready`].
pub const WILL_QUIT_EVENT: &str = "app-will-quit";
/// Asks one workspace window to write its pending edits before it closes; it answers with
/// [`app_quit_ready`] as well.
pub const WILL_CLOSE_EVENT: &str = "window-will-close";
/// How long quitting waits for the windows' answers (and closing a window for its answer).
pub const WINDOW_WAIT: Duration = Duration::from_millis(1500);
/// How long quitting or closing waits for a window that asks about unsaved changes
/// ([`app_quit_hold`]); past it the quit or close is cancelled.
pub const HOLD_WAIT: Duration = Duration::from_secs(10 * 60);
/// How long quitting waits for the user-db lane to run what is queued.
pub const LANE_WAIT: Duration = Duration::from_secs(3);

/// The windows that still owe an answer, while a quit is held.
#[derive(Default)]
struct Waiting {
    labels: HashSet<String>,
    /// Windows asking about unsaved changes, each waited for until its deadline.
    held: std::collections::HashMap<String, Instant>,
    /// A window's answer was "Cancel".
    cancelled: bool,
}

/// How a round's wait ended.
#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    /// Every window answered, or the wait ran out: the windows that did not answer.
    Go(Vec<String>),
    /// A window cancelled, or a held question was not answered in time.
    Cancelled,
}

struct Round {
    waiting: Mutex<Option<Waiting>>,
    answered: Condvar,
    /// A round was started (it runs until [`Round::finish`]).
    running: AtomicBool,
    /// The held quit has run its round (windows answered, lane drained): the next request goes through.
    done: AtomicBool,
}

static ROUND: Round = Round { waiting: parking_lot::const_mutex(None), answered: Condvar::new(), running: AtomicBool::new(false), done: AtomicBool::new(false) };

/// What a quit request meets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Begin {
    /// A new round started: the request is held.
    Started,
    /// A round is still running (windows writing, lane draining): this request is held as well, the
    /// round ends the app itself. A second ⌘Q must not cut the round short.
    Held,
    /// The round is over: the request goes through.
    Through,
}

impl Round {
    /// Starts a round for `labels`, unless one runs ([`Begin::Held`]) or ran ([`Begin::Through`]).
    fn start(&self, labels: HashSet<String>) -> Begin {
        let mut w = self.waiting.lock();
        if self.done.load(Ordering::SeqCst) {
            return Begin::Through;
        }
        if self.running.swap(true, Ordering::SeqCst) {
            return Begin::Held;
        }
        *w = Some(Waiting { labels, ..Waiting::default() });
        Begin::Started
    }

    /// The round is over; the next request goes through.
    fn finish(&self) {
        self.done.store(true, Ordering::SeqCst);
    }

    /// The round was cancelled: nothing quits, the next request starts a new round.
    fn abort(&self) {
        *self.waiting.lock() = None;
        self.running.store(false, Ordering::SeqCst);
    }

    fn ready(&self, label: &str) {
        if let Some(w) = self.waiting.lock().as_mut() {
            w.labels.remove(label);
            w.held.remove(label);
        }
        self.answered.notify_all();
    }

    /// A window asks about unsaved changes: the round waits for it up to `hold` from now.
    fn hold(&self, label: &str, hold: Duration) {
        if let Some(w) = self.waiting.lock().as_mut() {
            if w.labels.contains(label) {
                w.held.insert(label.to_string(), Instant::now() + hold);
            }
        }
        self.answered.notify_all();
    }

    /// A window's answer was "Cancel".
    fn cancel(&self, label: &str) {
        if let Some(w) = self.waiting.lock().as_mut() {
            if w.labels.contains(label) {
                w.cancelled = true;
            }
        }
        self.answered.notify_all();
    }

    /// Waits until every window answered or `timeout` passed (a held question: until its own
    /// deadline, then the round is cancelled).
    fn wait(&self, timeout: Duration) -> Outcome {
        let until = Instant::now() + timeout;
        let mut w = self.waiting.lock();
        loop {
            let Some(state) = w.as_ref() else { return Outcome::Go(Vec::new()) };
            if state.cancelled {
                *w = None;
                return Outcome::Cancelled;
            }
            if state.labels.is_empty() {
                break;
            }
            let deadline = state.held.values().copied().max().map_or(until, |h| h.max(until));
            if Instant::now() >= deadline {
                if !state.held.is_empty() {
                    *w = None;
                    return Outcome::Cancelled;
                }
                break;
            }
            self.answered.wait_until(&mut w, deadline);
        }
        Outcome::Go(w.take().map(|s| s.labels.into_iter().collect()).unwrap_or_default())
    }
}

/// Called on `ExitRequested` once the app really quits: true holds the exit (the caller prevents
/// it) while the windows write and the lane drains; the app then exits with `code` itself. A
/// restart ignores the hold (Tauri), so it is never held here: [`save_then`] runs the round before
/// the restart is requested (`updates::update_restart`).
pub fn hold_exit<R: Runtime>(app: &AppHandle<R>, code: Option<i32>) -> bool {
    if code == Some(tauri::RESTART_EXIT_CODE) {
        return false;
    }
    let handle = app.clone();
    match save_then(app, move || handle.exit(code.unwrap_or(0))) {
        Begin::Started | Begin::Held => true,
        Begin::Through => false,
    }
}

/// Starts the quit round: every workspace window writes its pending edits (at most
/// [`WINDOW_WAIT`]), the user-db lane runs what is queued (at most [`LANE_WAIT`]), then `then`
/// runs on the round's thread. Only on [`Begin::Started`] is `then` run.
pub fn save_then<R: Runtime>(app: &AppHandle<R>, then: impl FnOnce() + Send + 'static) -> Begin {
    let labels: HashSet<String> = crate::windows::workspace_windows(app).iter().map(|w| w.label().to_string()).collect();
    let begin = ROUND.start(labels);
    if begin != Begin::Started {
        return begin;
    }
    let _ = app.emit(WILL_QUIT_EVENT, ());
    let handle = app.clone();
    let spawned = std::thread::Builder::new().name("quit-save".into()).spawn(move || {
        let late = match ROUND.wait(WINDOW_WAIT) {
            Outcome::Go(late) => late,
            Outcome::Cancelled => {
                log::info!("quit: cancelled (unsaved changes kept)");
                crate::windows::quit_cancelled(&handle);
                ROUND.abort();
                return;
            }
        };
        if !late.is_empty() {
            log::warn!("quit: no answer from {late:?} within {} ms", WINDOW_WAIT.as_millis());
        }
        if !super::userlane::drain(LANE_WAIT) {
            log::warn!("quit: the user-db lane did not finish within {} ms", LANE_WAIT.as_millis());
        }
        ROUND.finish();
        then();
    });
    if spawned.is_err() {
        // no thread: go through now, as before (the lane is drained once more on `Exit`)
        ROUND.finish();
        return Begin::Through;
    }
    Begin::Started
}

/// A closing window's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CloseAnswer {
    /// Edits written: close.
    Ready,
    /// The window asks about unsaved changes: wait up to [`HOLD_WAIT`].
    Hold,
    /// "Cancel": the window stays open.
    Cancel,
}

/// Windows asked to save before they close, each with the channel its answer is sent on.
struct Closing {
    waiting: Mutex<Vec<(String, std::sync::mpsc::Sender<CloseAnswer>)>>,
}

static CLOSING: Closing = Closing { waiting: parking_lot::const_mutex(Vec::new()) };

impl Closing {
    /// Starts waiting for `label`; `None` while it is already being waited for (a second click on
    /// the close button during the save is held by that save).
    fn begin(&self, label: &str) -> Option<std::sync::mpsc::Receiver<CloseAnswer>> {
        let mut w = self.waiting.lock();
        if w.iter().any(|(l, _)| l == label) {
            return None;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        w.push((label.to_string(), tx));
        Some(rx)
    }

    fn ready(&self, label: &str) {
        self.answer(label, CloseAnswer::Ready);
    }

    /// Sends `answer` to the wait for `label` (the entry stays until [`Closing::end`]).
    fn answer(&self, label: &str, answer: CloseAnswer) {
        let w = self.waiting.lock();
        if let Some((_, tx)) = w.iter().find(|(l, _)| l == label) {
            let _ = tx.send(answer);
        }
    }

    fn end(&self, label: &str) {
        self.waiting.lock().retain(|(l, _)| l != label);
    }

    /// Waits for the answer of a window: `Some(true)` it answered, `Some(false)` no answer within
    /// `timeout` (the close goes ahead as before), `None` cancelled ("Cancel", or a held question
    /// not answered within `hold`): the window stays open.
    fn wait(rx: &std::sync::mpsc::Receiver<CloseAnswer>, timeout: Duration, hold: Duration) -> Option<bool> {
        let mut limit = timeout;
        let mut held = false;
        loop {
            match rx.recv_timeout(limit) {
                Ok(CloseAnswer::Ready) => return Some(true),
                Ok(CloseAnswer::Cancel) => return None,
                Ok(CloseAnswer::Hold) => {
                    held = true;
                    limit = hold;
                }
                Err(_) if held => return None,
                Err(_) => return Some(false),
            }
        }
    }
}

/// A workspace window is asked to close: unless the app is quitting (that round saves every
/// window), the window is told to write its pending edits ([`WILL_CLOSE_EVENT`]) and `then` runs
/// once it answered or [`WINDOW_WAIT`] passed. True: the close is held (the caller prevents it
/// and `then` closes the window again); false: the close goes through now.
pub fn save_window_then<R: Runtime>(app: &AppHandle<R>, label: &str, then: impl FnOnce() + Send + 'static) -> bool {
    if ROUND.running.load(Ordering::SeqCst) || ROUND.done.load(Ordering::SeqCst) {
        return false;
    }
    let Some(rx) = CLOSING.begin(label) else { return true };
    let _ = app.emit_to(tauri::EventTarget::webview_window(label), WILL_CLOSE_EVENT, ());
    let owned = label.to_string();
    let spawned = std::thread::Builder::new().name("close-save".into()).spawn(move || {
        let answered = Closing::wait(&rx, WINDOW_WAIT, HOLD_WAIT);
        CLOSING.end(&owned);
        match answered {
            None => log::info!("close: {owned} stays open (unsaved changes kept)"),
            Some(answered) => {
                if !answered {
                    log::warn!("close: no answer from {owned} within {} ms", WINDOW_WAIT.as_millis());
                }
                then();
            }
        }
    });
    if spawned.is_err() {
        CLOSING.end(label);
        return false;
    }
    true
}

/// A window wrote its pending edits after [`WILL_QUIT_EVENT`] or [`WILL_CLOSE_EVENT`].
#[tauri::command]
pub fn app_quit_ready(webview: Webview) {
    ROUND.ready(webview.label());
    CLOSING.ready(webview.label());
}

/// The window asks the user about unsaved changes before it answers: the quit round (or the close
/// of this window) waits for it up to [`HOLD_WAIT`].
#[tauri::command]
pub fn app_quit_hold(webview: Webview) {
    ROUND.hold(webview.label(), HOLD_WAIT);
    CLOSING.answer(webview.label(), CloseAnswer::Hold);
}

/// The user kept the unsaved changes ("Cancel"): the quit round ends without quitting, or this
/// window stays open. The next quit or close request asks again.
#[tauri::command]
pub fn app_quit_cancel(webview: Webview) {
    ROUND.cancel(webview.label());
    CLOSING.answer(webview.label(), CloseAnswer::Cancel);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::budget::scaled;

    fn round() -> Round {
        Round { waiting: parking_lot::const_mutex(None), answered: Condvar::new(), running: AtomicBool::new(false), done: AtomicBool::new(false) }
    }

    #[test]
    fn a_held_quit_waits_for_every_window_once() {
        let r = std::sync::Arc::new(round());
        assert_eq!(r.start(["main".to_string(), "w-2".to_string()].into()), Begin::Started);
        assert_eq!(r.start(HashSet::new()), Begin::Held, "one round at a time; a second request is held too");
        let r2 = r.clone();
        let answers = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            r2.ready("main");
            r2.ready("w-2");
        });
        let t = Instant::now();
        assert_eq!(r.wait(scaled(Duration::from_secs(5))), Outcome::Go(vec![]));
        assert!(t.elapsed() < scaled(Duration::from_secs(2)), "returned once both answered");
        answers.join().unwrap();
        // the lane still drains after the windows answered: a request meanwhile is still held
        assert_eq!(r.start(HashSet::new()), Begin::Held, "a second ⌘Q during the round does not cut it short");
        r.finish();
        assert_eq!(r.start(HashSet::new()), Begin::Through, "after the round the next quit request goes through");
    }

    #[test]
    fn a_window_that_does_not_answer_does_not_keep_the_app_alive() {
        let r = round();
        assert_eq!(r.start(["main".to_string(), "hung".to_string()].into()), Begin::Started);
        r.ready("main");
        let t = Instant::now();
        assert_eq!(r.wait(Duration::from_millis(100)), Outcome::Go(vec!["hung".to_string()]));
        assert!(t.elapsed() < scaled(Duration::from_secs(2)));
    }

    /// Audit 0.4.2: closing one window waits for that window's answer (its last edits), at most
    /// `WINDOW_WAIT`; a second close request during the save is held by it.
    #[test]
    fn a_closing_window_is_waited_for_once() {
        let closing = Closing { waiting: parking_lot::const_mutex(Vec::new()) };
        let rx = closing.begin("w-7").expect("first close request");
        assert!(closing.begin("w-7").is_none(), "a second click is held by the running save");
        let other = closing.begin("w-8").expect("another window closes on its own");
        closing.ready("w-7");
        let t = Instant::now();
        assert_eq!(Closing::wait(&rx, scaled(Duration::from_secs(5)), scaled(Duration::from_secs(5))), Some(true), "answered");
        assert!(t.elapsed() < scaled(Duration::from_secs(2)));
        closing.end("w-7");
        assert!(closing.begin("w-7").is_some(), "the answer ended the wait");
        let t = Instant::now();
        assert_eq!(Closing::wait(&other, Duration::from_millis(100), scaled(Duration::from_secs(5))), Some(false), "a page that does not answer");
        assert!(t.elapsed() < scaled(Duration::from_secs(2)), "does not keep the window open");
        closing.end("w-8");
        assert!(closing.begin("w-8").is_some());
    }

    #[test]
    fn no_windows_no_wait() {
        let r = round();
        assert_eq!(r.start(HashSet::new()), Begin::Started);
        let t = Instant::now();
        assert_eq!(r.wait(scaled(Duration::from_secs(5))), Outcome::Go(vec![]));
        assert!(t.elapsed() < scaled(Duration::from_millis(500)));
    }

    /// Owner decision 2026-12-17 (quiz builder, no autosave): a window that asks about unsaved
    /// changes holds the round past `WINDOW_WAIT`; "Cancel" ends it without quitting and the next
    /// request starts a new round.
    #[test]
    fn a_window_asking_about_unsaved_changes_holds_or_cancels_the_quit() {
        let r = std::sync::Arc::new(round());
        assert_eq!(r.start(["main".to_string(), "w-2".to_string()].into()), Begin::Started);
        r.ready("w-2");
        r.hold("main", scaled(Duration::from_secs(5)));
        let r2 = r.clone();
        // Before the answering thread starts: the answer comes 150 ms after `t` at the earliest.
        let t = Instant::now();
        let answer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            r2.ready("main");
        });
        assert_eq!(r.wait(Duration::from_millis(20)), Outcome::Go(vec![]), "held past the window wait, then answered");
        assert!(t.elapsed() >= Duration::from_millis(100));
        answer.join().unwrap();

        // "Cancel": the round ends without quitting; a new request starts a new round.
        let r = std::sync::Arc::new(round());
        assert_eq!(r.start(["main".to_string()].into()), Begin::Started);
        r.hold("main", scaled(Duration::from_secs(5)));
        let r2 = r.clone();
        let answer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            r2.cancel("main");
        });
        assert_eq!(r.wait(Duration::from_millis(20)), Outcome::Cancelled);
        answer.join().unwrap();
        r.abort();
        assert_eq!(r.start(["main".to_string()].into()), Begin::Started, "the next ⌘Q asks again");

        // A held question nobody answers cancels instead of dropping the changes.
        let r = round();
        assert_eq!(r.start(["main".to_string()].into()), Begin::Started);
        r.hold("main", Duration::from_millis(60));
        assert_eq!(r.wait(Duration::from_millis(10)), Outcome::Cancelled);

        // A hold or cancel from a window outside the round changes nothing.
        let r = round();
        assert_eq!(r.start(["main".to_string()].into()), Begin::Started);
        r.cancel("other");
        r.hold("other", scaled(Duration::from_secs(5)));
        let t = Instant::now();
        assert_eq!(r.wait(Duration::from_millis(50)), Outcome::Go(vec!["main".to_string()]));
        assert!(t.elapsed() < scaled(Duration::from_secs(2)));
    }

    #[test]
    fn a_closing_window_with_unsaved_changes_holds_or_stays_open() {
        let closing = Closing { waiting: parking_lot::const_mutex(Vec::new()) };
        // hold, then ready: closes after the question
        let rx = closing.begin("w-3").unwrap();
        closing.answer("w-3", CloseAnswer::Hold);
        closing.ready("w-3");
        assert_eq!(Closing::wait(&rx, Duration::from_millis(20), Duration::from_secs(5)), Some(true));
        closing.end("w-3");
        // hold, then cancel: stays open
        let rx = closing.begin("w-3").unwrap();
        closing.answer("w-3", CloseAnswer::Hold);
        closing.answer("w-3", CloseAnswer::Cancel);
        assert_eq!(Closing::wait(&rx, Duration::from_millis(20), Duration::from_secs(5)), None);
        closing.end("w-3");
        // a held question nobody answers keeps the window open
        let rx = closing.begin("w-3").unwrap();
        closing.answer("w-3", CloseAnswer::Hold);
        let t = Instant::now();
        assert_eq!(Closing::wait(&rx, Duration::from_millis(20), Duration::from_millis(60)), None);
        assert!(t.elapsed() < scaled(Duration::from_secs(2)));
        closing.end("w-3");
    }
}
