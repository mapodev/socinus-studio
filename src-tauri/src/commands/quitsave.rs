//! Quitting writes the last edits first (⌘Q, menu "Exit", the last window on Windows/Linux).
//!
//! Edits still wait in two places when the app is asked to quit: in an editor's autosave debounce
//! (never sent yet) and on the user-db lane (`userlane`, sent but queued behind a sync cycle that
//! holds `user.db`). The first quit request is held: every workspace window is asked to write its
//! pending edits ([`WILL_QUIT_EVENT`]) and answers with `app_quit_ready` once they are written
//! (bounded by [`WINDOW_WAIT`]); then the lane is drained ([`LANE_WAIT`]) and the app quits for real.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use tauri::{AppHandle, Emitter, Runtime, Webview};

/// Asks the windows to write their pending edits; they answer with [`app_quit_ready`].
pub const WILL_QUIT_EVENT: &str = "app-will-quit";
/// How long quitting waits for the windows' answers.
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

/// A window wrote its pending edits after [`WILL_QUIT_EVENT`].
#[tauri::command]
pub fn app_quit_ready(webview: Webview) {
    ROUND.ready(webview.label());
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

    #[test]
    fn no_windows_no_wait() {
        let r = round();
        assert_eq!(r.start(HashSet::new()), Begin::Started);
        let t = Instant::now();
        assert!(r.wait(Duration::from_secs(5)).is_empty());
        assert!(t.elapsed() < Duration::from_millis(500));
    }
}
