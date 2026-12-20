//! Closing the Live Studio and quitting the app while a session runs (on air or recording).
//!
//! - **Close.** A close while a session runs is held, and the window asks first
//!   (`live:close-requested`). The page answers the request at once with `live_close_ack`, before
//!   it asks; a page that does not answer within [`CLOSE_ACK_WAIT`] is hung: the session is
//!   stopped (clean unpublish, recordings closed, bounded) and the window is destroyed, so a hung
//!   page can always be closed. After the user confirmed, the page flushes its encoders and hands
//!   over what is still waiting for Rust before it calls `live_close`.
//! - **Quit.** Once the app really quits (after the windows' quit round and the backup on quit), a
//!   running session holds the exit: the window flushes its encoders and hands over what is still
//!   waiting ([`QUIT_REQUESTED_EVENT`]), answers `live_quit_ready`, and the app exits; at most
//!   [`QUIT_WAIT`], so a hung page never keeps the app alive. The session is stopped on exit as
//!   before (`LiveState::shutdown`). Without this, the last seconds the window had encoded never
//!   reached the stream or the file (QA 2026-12-19).

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::{LiveState, WINDOW_LABEL};

/// How long a close request waits for the page's answer before the page counts as hung.
pub const CLOSE_ACK_WAIT: Duration = Duration::from_secs(8);
/// How long quitting waits for the Live Studio to hand over its last encoded seconds. The window's
/// own flush is bounded by 5 s (`WORKER_REPLY_MS` of `engine.ts`).
pub const QUIT_WAIT: Duration = Duration::from_secs(7);
/// Event to the Live Studio: the app quits; flush the encoders, then `live_quit_ready`.
pub const QUIT_REQUESTED_EVENT: &str = "live:quit-requested";

/// The page's answers to close requests. Each request is numbered; an answer covers every request
/// so far. One watcher at a time waits for them ([`CloseWatch::wait`]).
#[derive(Default)]
pub struct CloseWatch {
    state: Mutex<CloseState>,
    answered: Condvar,
}

#[derive(Default)]
struct CloseState {
    asked: u64,
    acked: u64,
    /// When the newest request was made (its own wait starts then).
    asked_at: Option<Instant>,
    watching: bool,
}

impl CloseWatch {
    /// A close request was sent to the page. True when a watcher has to be started (none runs).
    pub fn ask(&self) -> bool {
        let mut s = self.state.lock();
        s.asked += 1;
        s.asked_at = Some(Instant::now());
        let start = !s.watching;
        s.watching = true;
        start
    }

    /// The page answered: it got every request so far.
    pub fn ack(&self) {
        let mut s = self.state.lock();
        s.acked = s.asked;
        self.answered.notify_all();
    }

    /// Waits until every request is answered (true) or the newest one waited `timeout` without an
    /// answer (false: the page is hung). Ends the watch either way.
    pub fn wait(&self, timeout: Duration) -> bool {
        let mut s = self.state.lock();
        loop {
            if s.acked >= s.asked {
                s.watching = false;
                return true;
            }
            let deadline = s.asked_at.map_or_else(Instant::now, |t| t + timeout);
            if Instant::now() >= deadline {
                s.watching = false;
                return false;
            }
            self.answered.wait_until(&mut s, deadline);
        }
    }

    /// No watcher could be started: the next request tries again.
    fn end(&self) {
        self.state.lock().watching = false;
    }
}

/// What an exit request meets ([`QuitHold::begin`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Begin {
    /// The Live Studio was asked to flush: hold the exit.
    Started,
    /// A wait runs already: hold this request as well (the wait ends the app itself).
    Held,
    /// Nothing to wait for, or the wait is over: let the exit go through.
    Through,
}

/// The exit held for the Live Studio's last seconds: idle, waiting for its answer, then done.
#[derive(Default)]
pub struct QuitHold {
    state: Mutex<QuitState>,
    answered: Condvar,
}

#[derive(Default)]
struct QuitState {
    phase: QuitPhase,
    ready: bool,
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum QuitPhase {
    #[default]
    Idle,
    Waiting,
    Done,
}

impl QuitHold {
    /// An exit request: with a session to flush (`needed`) the first one starts a wait.
    pub fn begin(&self, needed: bool) -> Begin {
        let mut s = self.state.lock();
        match s.phase {
            QuitPhase::Waiting => Begin::Held,
            QuitPhase::Done => Begin::Through,
            QuitPhase::Idle if needed => {
                s.phase = QuitPhase::Waiting;
                s.ready = false;
                Begin::Started
            }
            QuitPhase::Idle => Begin::Through,
        }
    }

    /// The window handed over its last batches.
    pub fn ready(&self) {
        let mut s = self.state.lock();
        if s.phase == QuitPhase::Waiting {
            s.ready = true;
            self.answered.notify_all();
        }
    }

    /// Waits for [`QuitHold::ready`] at most `timeout`; true when the window answered. Afterwards
    /// every exit request goes through.
    pub fn wait(&self, timeout: Duration) -> bool {
        let until = Instant::now() + timeout;
        let mut s = self.state.lock();
        while !s.ready && Instant::now() < until {
            self.answered.wait_until(&mut s, until);
        }
        s.phase = QuitPhase::Done;
        s.ready
    }

    /// The wait could not be started: let the exit through.
    fn give_up(&self) {
        self.state.lock().phase = QuitPhase::Done;
    }
}

/// A close request was sent to the Live Studio while a session runs: unless a watcher runs, one
/// waits for the page's answer and closes a hung page itself (see the file comment).
pub fn watch_close<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LiveState>();
    if !state.close_watch.ask() {
        return;
    }
    let handle = app.clone();
    let spawned = std::thread::Builder::new().name("live-close-watch".into()).spawn(move || {
        let state = handle.state::<LiveState>();
        if state.close_watch.wait(CLOSE_ACK_WAIT) || state.close_confirmed.load(Ordering::SeqCst) {
            return;
        }
        let Some(window) = handle.get_webview_window(WINDOW_LABEL) else { return };
        log::warn!("live: the Live Studio did not answer a close request within {} s; stopping the session and closing the window", CLOSE_ACK_WAIT.as_secs());
        state.close_confirmed.store(true, Ordering::SeqCst);
        if let Some(session) = state.take() {
            session.stop();
        }
        if let Err(e) = window.destroy() {
            log::warn!("live: the hung Live Studio window could not be closed: {e}");
        }
    });
    if spawned.is_err() {
        state.close_watch.end();
    }
}

/// Called on `ExitRequested` once the app really quits: true holds the exit (the caller prevents
/// it) while the Live Studio flushes; the app then exits with `code` itself. A restart is never
/// held (Tauri ignores the hold then).
pub fn hold_exit<R: Runtime>(app: &AppHandle<R>, code: Option<i32>) -> bool {
    if code == Some(tauri::RESTART_EXIT_CODE) {
        return false;
    }
    let Some(state) = app.try_state::<LiveState>() else { return false };
    let needed = state.is_active() && app.get_webview_window(WINDOW_LABEL).is_some();
    match state.quit.begin(needed) {
        Begin::Through => false,
        Begin::Held => true,
        Begin::Started => {
            if let Err(e) = app.emit_to(WINDOW_LABEL, QUIT_REQUESTED_EVENT, ()) {
                log::warn!("live: quit request not sent to the Live Studio: {e}");
                state.quit.give_up();
                return false;
            }
            let handle = app.clone();
            let spawned = std::thread::Builder::new().name("live-quit".into()).spawn(move || {
                let started = Instant::now();
                if handle.state::<LiveState>().quit.wait(QUIT_WAIT) {
                    log::info!("live: the Live Studio handed over its last batches in {} ms", started.elapsed().as_millis());
                } else {
                    log::warn!("live: no answer from the Live Studio within {} s; quitting", QUIT_WAIT.as_secs());
                }
                handle.exit(code.unwrap_or(0));
            });
            if spawned.is_err() {
                state.quit.give_up();
                return false;
            }
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_close_request_is_answered_or_times_out() {
        let w = CloseWatch::default();
        assert!(w.ask(), "the first request starts a watcher");
        assert!(!w.ask(), "a second one while it runs does not");
        w.ack();
        assert!(w.wait(Duration::from_secs(5)), "answered");
        // A hung page: no answer within the bound, and the next request starts a new watcher.
        assert!(w.ask());
        let t = Instant::now();
        assert!(!w.wait(Duration::from_millis(80)));
        assert!(t.elapsed() >= Duration::from_millis(80));
        assert!(w.ask());
        w.end();
    }

    #[test]
    fn an_answer_from_another_thread_ends_the_wait_early() {
        let w = Arc::new(CloseWatch::default());
        assert!(w.ask());
        let w2 = w.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            w2.ack();
        });
        let start = Instant::now();
        assert!(w.wait(Duration::from_secs(10)));
        assert!(start.elapsed() < Duration::from_secs(5));
        t.join().unwrap();
    }

    #[test]
    fn the_newest_request_needs_its_own_answer() {
        let w = CloseWatch::default();
        assert!(w.ask());
        w.ack();
        // Asked again before the watcher looked: the first answer does not cover it.
        assert!(!w.ask());
        assert!(!w.wait(Duration::from_millis(40)));
    }

    #[test]
    fn quitting_waits_for_the_live_studio_once() {
        let q = Arc::new(QuitHold::default());
        assert_eq!(q.begin(false), Begin::Through, "no session: nothing to wait for");
        assert_eq!(q.begin(true), Begin::Started);
        assert_eq!(q.begin(true), Begin::Held, "a second quit request while waiting is held too");
        let q2 = q.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            q2.ready();
        });
        let start = Instant::now();
        assert!(q.wait(Duration::from_secs(10)));
        assert!(start.elapsed() < Duration::from_secs(5));
        t.join().unwrap();
        assert_eq!(q.begin(true), Begin::Through, "the exit that follows goes through");
    }

    #[test]
    fn a_hung_live_studio_never_keeps_the_app_alive() {
        let q = QuitHold::default();
        assert_eq!(q.begin(true), Begin::Started);
        let start = Instant::now();
        assert!(!q.wait(Duration::from_millis(60)));
        assert!(start.elapsed() >= Duration::from_millis(60));
        assert_eq!(q.begin(true), Begin::Through);
        // A late answer changes nothing.
        q.ready();
        assert_eq!(q.begin(true), Begin::Through);
    }
}
