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
/// How long quitting waits for the user-db lane to run what is queued.
pub const LANE_WAIT: Duration = Duration::from_secs(3);

/// The windows that still owe an answer, while a quit is held.
struct Round {
    waiting: Mutex<Option<HashSet<String>>>,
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
        *w = Some(labels);
        Begin::Started
    }

    /// The round is over; the next request goes through.
    fn finish(&self) {
        self.done.store(true, Ordering::SeqCst);
    }

    fn ready(&self, label: &str) {
        if let Some(w) = self.waiting.lock().as_mut() {
            w.remove(label);
        }
        self.answered.notify_all();
    }

    /// Waits until every window answered or `timeout` passed; returns the windows that did not.
    fn wait(&self, timeout: Duration) -> Vec<String> {
        let until = Instant::now() + timeout;
        let mut w = self.waiting.lock();
        while w.as_ref().is_some_and(|s| !s.is_empty()) {
            if self.answered.wait_until(&mut w, until).timed_out() {
                break;
            }
        }
        w.take().map(|s| s.into_iter().collect()).unwrap_or_default()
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
    let spawned = std::thread::Builder::new().name("quit-save".into()).spawn(move || {
        let late = ROUND.wait(WINDOW_WAIT);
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

/// Windows asked to save before they close, each with the channel its answer is sent on.
struct Closing {
    waiting: Mutex<Vec<(String, std::sync::mpsc::Sender<()>)>>,
}

static CLOSING: Closing = Closing { waiting: parking_lot::const_mutex(Vec::new()) };

impl Closing {
    /// Starts waiting for `label`; `None` while it is already being waited for (a second click on
    /// the close button during the save is held by that save).
    fn begin(&self, label: &str) -> Option<std::sync::mpsc::Receiver<()>> {
        let mut w = self.waiting.lock();
        if w.iter().any(|(l, _)| l == label) {
            return None;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        w.push((label.to_string(), tx));
        Some(rx)
    }

    fn ready(&self, label: &str) {
        let mut w = self.waiting.lock();
        if let Some(i) = w.iter().position(|(l, _)| l == label) {
            let (_, tx) = w.swap_remove(i);
            let _ = tx.send(());
        }
    }

    fn end(&self, label: &str) {
        self.waiting.lock().retain(|(l, _)| l != label);
    }

    /// Waits for the answer of a window or `timeout`; true if it answered.
    fn wait(rx: &std::sync::mpsc::Receiver<()>, timeout: Duration) -> bool {
        rx.recv_timeout(timeout).is_ok()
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
        if !Closing::wait(&rx, WINDOW_WAIT) {
            log::warn!("close: no answer from {owned} within {} ms", WINDOW_WAIT.as_millis());
        }
        CLOSING.end(&owned);
        then();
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(r.wait(Duration::from_secs(5)).is_empty());
        assert!(t.elapsed() < Duration::from_secs(2), "returned once both answered");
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
        assert_eq!(r.wait(Duration::from_millis(100)), vec!["hung".to_string()]);
        assert!(t.elapsed() < Duration::from_secs(2));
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
        assert!(Closing::wait(&rx, Duration::from_secs(5)), "answered");
        assert!(t.elapsed() < Duration::from_secs(2));
        assert!(closing.begin("w-7").is_some(), "the answer ended the wait");
        let t = Instant::now();
        assert!(!Closing::wait(&other, Duration::from_millis(100)), "a page that does not answer");
        assert!(t.elapsed() < Duration::from_secs(2), "does not keep the window open");
        closing.end("w-8");
        assert!(closing.begin("w-8").is_some());
    }

    #[test]
    fn no_windows_no_wait() {
        let r = round();
        assert_eq!(r.start(HashSet::new()), Begin::Started);
        let t = Instant::now();
        assert!(r.wait(Duration::from_secs(5)).is_empty());
        assert!(t.elapsed() < Duration::from_millis(500));
    }
}
