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
//! - **Program update.** A restart cannot be held on `ExitRequested`, and on Windows the installer
//!   ends the process. So the update dialog asks while a session runs, and "restart anyway" closes
//!   the Live Studio the way a confirmed close does before the update goes on ([`before_restart`]).

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::{record, session, LiveState, WINDOW_LABEL};
use crate::commands::live::EV_CLOSE_REQUESTED;

/// How long a close request waits for the page's answer before the page counts as hung.
pub const CLOSE_ACK_WAIT: Duration = Duration::from_secs(8);
/// How long quitting waits for the Live Studio to hand over its last encoded seconds. The window's
/// own flush is bounded by 5 s (`WORKER_REPLY_MS` of `engine.ts`).
pub const QUIT_WAIT: Duration = Duration::from_secs(7);
/// Event to the Live Studio: the app quits; flush the encoders, then `live_quit_ready`.
pub const QUIT_REQUESTED_EVENT: &str = "live:quit-requested";

/// How long a program update waits for the Live Studio to close itself: the window's own flush,
/// then the stop of the stream and the recording's files.
pub const RESTART_WAIT: Duration = Duration::from_secs(QUIT_WAIT.as_secs() + session::STOP_WAIT.as_secs() + record::CLOSE_WAIT.as_secs());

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
        if handle.get_webview_window(WINDOW_LABEL).is_none() {
            return;
        }
        log::warn!("live: the Live Studio did not answer a close request within {} s; stopping the session and closing the window", CLOSE_ACK_WAIT.as_secs());
        end_hung(&handle);
    });
    if spawned.is_err() {
        state.close_watch.end();
    }
}

/// Stops the session and closes the window without its page.
fn end_hung<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LiveState>();
    state.close_confirmed.store(true, Ordering::SeqCst);
    if let Some(session) = state.take() {
        session.stop();
    }
    if let Some(Err(e)) = app.get_webview_window(WINDOW_LABEL).map(|w| w.destroy()) {
        log::warn!("live: the hung Live Studio window could not be closed: {e}");
    }
}

/// Whether a step of a program update that leads to the restart has to ask first: a stream or
/// recording runs and the user has not chosen to end it (`end_live`).
pub fn restart_asks(state: &LiveState, end_live: bool) -> bool {
    state.is_active() && !end_live
}

/// Before a program update ends the app: false when it has to ask first ([`restart_asks`]). A
/// session the user chose to end is ended here as with a confirmed close: the page hands over its
/// last encoded seconds, saves the session and closes the window; one that does not within
/// [`RESTART_WAIT`] is closed without it. Blocking: not on the main thread, which closes windows.
pub fn before_restart<R: Runtime>(app: &AppHandle<R>, end_live: bool) -> bool {
    let Some(state) = app.try_state::<LiveState>() else { return true };
    if restart_asks(&state, end_live) {
        return false;
    }
    if !state.is_active() {
        return true;
    }
    log::info!("live: a program update ends the running session");
    let closed = || !state.is_active() && app.get_webview_window(WINDOW_LABEL).is_none();
    match app.emit_to(WINDOW_LABEL, EV_CLOSE_REQUESTED, true) {
        Ok(()) if wait_until(RESTART_WAIT, closed) => {}
        sent => {
            log::warn!("live: the Live Studio did not close for the update ({sent:?}); stopping the session");
            end_hung(app);
        }
    }
    true
}

/// Polls `done` until it holds (true) or `timeout` passed (false).
fn wait_until(timeout: Duration, done: impl Fn() -> bool) -> bool {
    let until = Instant::now() + timeout;
    while !done() {
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    true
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

    /// Audit B: a program update must not end a stream or a recording unasked.
    #[test]
    fn an_update_asks_while_a_session_runs() {
        let state = LiveState::default();
        assert!(!restart_asks(&state, false), "nothing runs");
        let start = state.begin_start().unwrap();
        assert!(restart_asks(&state, false));
        assert!(!restart_asks(&state, true), "the user chose to end it");
        drop(start);
        assert!(!restart_asks(&state, false));
        let t = Instant::now();
        assert!(wait_until(Duration::from_secs(10), || t.elapsed() > Duration::from_millis(60)));
        assert!(!wait_until(Duration::from_millis(60), || false), "bounded");
    }

    /// Every step of the update that leads to the restart asks, and a session is ended before the
    /// installer (Windows: it ends the process) and before the restart (which no hold delays).
    #[test]
    fn every_update_step_asks_before_it_ends_the_app() {
        let source = include_str!("../commands/updates.rs");
        let body = |name: &str| {
            let from = &source[source.find(&format!("pub async fn {name}(")).unwrap()..];
            &from[..from.find("\n}\n").unwrap()]
        };
        let first = |body: &str, guard: &str, step: &str| assert!(body.find(guard).expect(guard) < body.find(step).expect(step), "{guard} before {step}");
        first(body("update_download"), "restart_asks(&live, end_live)", ".send()");
        first(body("update_install"), "end_live_session(&app, end_live)", "FLUSH_EVENT");
        first(body("update_install"), "end_live_session(&app, end_live)", "install_from(");
        first(body("update_restart"), "end_live_session(&app, end_live)", "request_restart()");
    }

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
