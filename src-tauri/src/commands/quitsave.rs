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
    /// The held quit has run its round: the next request goes through.
    done: AtomicBool,
}

static ROUND: Round = Round { waiting: parking_lot::const_mutex(None), answered: Condvar::new(), done: AtomicBool::new(false) };

impl Round {
    /// Starts a round for `labels`; false when one runs or ran already.
    fn start(&self, labels: HashSet<String>) -> bool {
        let mut w = self.waiting.lock();
        if w.is_some() || self.done.load(Ordering::SeqCst) {
            return false;
        }
        *w = Some(labels);
        true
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
        let late = w.take().map(|s| s.into_iter().collect()).unwrap_or_default();
        self.done.store(true, Ordering::SeqCst);
        late
    }
}

/// Called on `ExitRequested` once the app really quits: true holds the exit (the caller prevents
/// it) while the windows write and the lane drains; the app then exits with `code` itself.
pub fn hold_exit<R: Runtime>(app: &AppHandle<R>, code: Option<i32>) -> bool {
    let labels: HashSet<String> = crate::windows::workspace_windows(app).iter().map(|w| w.label().to_string()).collect();
    if !ROUND.start(labels) {
        return false;
    }
    let _ = app.emit(WILL_QUIT_EVENT, ());
    let handle = app.clone();
    let spawned = std::thread::Builder::new().name("quit-save".into()).spawn(move || {
        let late = ROUND.wait(WINDOW_WAIT);
        if !late.is_empty() {
            log::warn!("quit: no answer from {late:?} within {} ms", WINDOW_WAIT.as_millis());
        }
        if !super::userlane::drain(LANE_WAIT) {
            log::warn!("quit: the user-db lane did not finish within {} ms", LANE_WAIT.as_millis());
        }
        handle.exit(code.unwrap_or(0));
    });
    if spawned.is_err() {
        // no thread: quit now, as before (the lane is drained once more on `Exit`)
        ROUND.done.store(true, Ordering::SeqCst);
        return false;
    }
    true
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
        Round { waiting: parking_lot::const_mutex(None), answered: Condvar::new(), done: AtomicBool::new(false) }
    }

    #[test]
    fn a_held_quit_waits_for_every_window_once() {
        let r = std::sync::Arc::new(round());
        assert!(r.start(["main".to_string(), "w-2".to_string()].into()));
        assert!(!r.start(HashSet::new()), "one round at a time");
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
        assert!(!r.start(HashSet::new()), "after the round the next quit request goes through");
    }

    #[test]
    fn a_window_that_does_not_answer_does_not_keep_the_app_alive() {
        let r = round();
        assert!(r.start(["main".to_string(), "hung".to_string()].into()));
        r.ready("main");
        let t = Instant::now();
        assert_eq!(r.wait(Duration::from_millis(100)), vec!["hung".to_string()]);
        assert!(t.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn no_windows_no_wait() {
        let r = round();
        assert!(r.start(HashSet::new()));
        let t = Instant::now();
        assert!(r.wait(Duration::from_secs(5)).is_empty());
        assert!(t.elapsed() < Duration::from_millis(500));
    }
}
