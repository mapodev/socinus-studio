//! Session end without the Live window (QA1 2026-12-22, `docs/livestream/STUDIO.md` "Session end
//! without the Live window"). Only the Live Studio's page feeds a session (`live_push`) and only it
//! stops one; when the page reloads or its web content process dies, the old page never runs its
//! stop again: the destinations would stay connected with nothing to send, the recording would
//! stay open without its closing boxes, and the new page would find the slot taken ("already live").
//!
//! - **Reload.** When the Live Studio's page starts loading ([`on_page_load`]), a running session is
//!   stopped in the background, stream and recording, through `Session::stop` (clean unpublish,
//!   files closed); a start under way is cancelled.
//! - **Push watchdog.** Each installed session gets one thread ([`spawn`]) that ends with it: when
//!   no batch arrived for [`NO_PUSH_WAIT`] (or none at all within [`START_GRACE`] of the start),
//!   the session is stopped the same way. Sessions are numbered, so the watchdog of an ended session
//!   never stops a newer one.
//!
//! Either way every window gets [`SESSION_ENDED_EVENT`] with the reason, and the reason waits for
//! the Live Studio (`live_take_ended`), which misses the event while its page loads.

use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, Runtime, Webview};

use super::{LiveState, WINDOW_LABEL};

/// Event to every window: the session ended without the Live Studio ([`SessionEnded`]).
pub const SESSION_ENDED_EVENT: &str = "live://session-ended";
/// Silence after the last batch that ends the session (the window sends several per second).
pub const NO_PUSH_WAIT: Duration = Duration::from_secs(10);
/// Time from the start to the first batch (the encoders start after `live_start`, bounded by the
/// window's own 5 s worker timeout).
pub const START_GRACE: Duration = Duration::from_secs(30);
/// How often the watchdog looks.
const TICK: Duration = Duration::from_millis(500);
/// A look this much later than planned means the process (or the machine) was suspended or
/// stalled: the window could not push meanwhile either, so the silence counts from the wake-up.
const SUSPEND_GAP: Duration = Duration::from_secs(5);

/// Why a session ended without the Live Studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum EndReason {
    /// The Live Studio's page (re)loaded: reload, or its web content process was restarted.
    Reload,
    /// No batch from the window for [`NO_PUSH_WAIT`] (or none within [`START_GRACE`]).
    NoFrames,
}

/// Payload of [`SESSION_ENDED_EVENT`] and of `live_take_ended`.
#[derive(Debug, Clone, Serialize)]
pub struct SessionEnded {
    pub reason: EndReason,
}

/// Pushes of one installed session, kept with it in the session slot.
#[derive(Debug, Clone, Copy)]
pub struct PushClock {
    /// Number of the session (1, 2, …): a watchdog only ever ends its own.
    pub generation: u64,
    /// When the session was installed (the start grace counts from here).
    pub installed: Instant,
    /// The last `live_push`; none yet while the encoders start.
    pub last_push: Option<Instant>,
}

impl PushClock {
    pub fn new(generation: u64, installed: Instant) -> PushClock {
        PushClock { generation, installed, last_push: None }
    }
}

/// Whether the session went silent at `now`: [`NO_PUSH_WAIT`] since its last batch, or
/// [`START_GRACE`] without any. `awake_since` is the watchdog's last wake-up after a suspension;
/// silence before it does not count.
pub fn silent(clock: &PushClock, awake_since: Instant, now: Instant) -> bool {
    let (since, wait) = match clock.last_push {
        Some(t) => (t, NO_PUSH_WAIT),
        None => (clock.installed, START_GRACE),
    };
    now.saturating_duration_since(since.max(awake_since)) >= wait
}

/// Whether a look at `now` after the previous one at `previous` came so late that the process was
/// suspended (or stalled) in between.
pub fn resumed(previous: Instant, now: Instant) -> bool {
    now.saturating_duration_since(previous) > TICK + SUSPEND_GAP
}

/// What one look of the watchdog found ([`LiveState::watchdog_tick`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tick {
    /// The session is fed, or still within its start grace: look again.
    Keep,
    /// The watched session is over (or a newer one runs): the watchdog ends.
    Gone,
    /// The session went silent and is being stopped: the watchdog reports it and ends.
    Silent,
}

/// The watchdog of session `generation`: looks every [`TICK`] until the session left the slot, or
/// ends it when silent and reports that through `ended`. `now` and `sleep` are the clock (a fake
/// one in the tests).
fn watch(state: &LiveState, generation: u64, mut now: impl FnMut() -> Instant, mut sleep: impl FnMut(Duration), ended: impl FnOnce(EndReason)) {
    let mut awake = now();
    let mut previous = awake;
    loop {
        sleep(TICK);
        let t = now();
        if resumed(previous, t) {
            awake = t;
        }
        previous = t;
        match state.watchdog_tick(generation, awake, t) {
            Tick::Keep => {}
            Tick::Gone => return,
            Tick::Silent => {
                log::warn!("live: no batch from the Live Studio for {} s; the session was stopped", NO_PUSH_WAIT.as_secs());
                ended(EndReason::NoFrames);
                return;
            }
        }
    }
}

/// Starts the watchdog of session `generation` on its own thread, which ends with the session.
fn spawn<R: Runtime>(app: AppHandle<R>, generation: u64) {
    let spawned = std::thread::Builder::new().name("live-watchdog".into()).spawn(move || {
        watch(&app.state::<LiveState>(), generation, Instant::now, std::thread::sleep, |reason| notify(&app, reason));
    });
    if let Err(e) = spawned {
        log::warn!("live: no watchdog thread for the session: {e}");
    }
}

/// Tells every window that the session ended without the Live Studio.
fn notify<R: Runtime>(app: &AppHandle<R>, reason: EndReason) {
    if let Err(e) = app.emit(SESSION_ENDED_EVENT, SessionEnded { reason }) {
        log::warn!("live: session end not reported to the windows: {e}");
    }
}

/// Page loads of every window (`lib.rs`). The Live Studio's page connects the watchdog (no session
/// can start before it loaded), and a load that starts while a session runs ends it.
pub fn on_page_load<R: Runtime>(webview: &Webview<R>, event: PageLoadEvent) {
    if webview.label() != WINDOW_LABEL {
        return;
    }
    let app = webview.app_handle();
    let Some(state) = app.try_state::<LiveState>() else { return };
    let handle = app.clone();
    state.connect_watchdog(Box::new(move |generation| spawn(handle.clone(), generation)));
    if event == PageLoadEvent::Started && state.end_for_reload() {
        log::warn!("live: the Live Studio's page loaded anew while a session ran; the session was stopped");
        notify(app, EndReason::Reload);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::{session, Slot};

    fn at(base: Instant, ms: u64) -> Instant {
        base + Duration::from_millis(ms)
    }

    #[test]
    fn a_fed_session_is_kept_and_ten_silent_seconds_end_it() {
        let t0 = Instant::now();
        let mut clock = PushClock::new(1, t0);
        clock.last_push = Some(at(t0, 1_000));
        assert!(!silent(&clock, t0, at(t0, 1_000)));
        assert!(!silent(&clock, t0, at(t0, 10_999)), "9.999 s after the last batch");
        assert!(silent(&clock, t0, at(t0, 11_000)), "10 s after the last batch");
        clock.last_push = Some(at(t0, 10_500));
        assert!(!silent(&clock, t0, at(t0, 11_000)), "a new batch re-arms it");
    }

    #[test]
    fn before_the_first_batch_only_the_start_grace_counts() {
        let t0 = Instant::now();
        let clock = PushClock::new(1, t0);
        assert!(!silent(&clock, t0, at(t0, 10_000)), "not armed by NO_PUSH_WAIT before the first batch");
        assert!(!silent(&clock, t0, at(t0, 29_999)));
        assert!(silent(&clock, t0, at(t0, 30_000)), "no batch within the start grace");
    }

    #[test]
    fn silence_before_a_suspension_does_not_count() {
        let t0 = Instant::now();
        let mut clock = PushClock::new(1, t0);
        clock.last_push = Some(t0);
        // The machine slept from 1 s to 60 s: the watchdog's look came late.
        assert!(resumed(at(t0, 1_000), at(t0, 60_000)));
        assert!(!resumed(at(t0, 1_000), at(t0, 1_600)), "an ordinary tick");
        let awake = at(t0, 60_000);
        assert!(!silent(&clock, awake, at(t0, 60_500)));
        assert!(silent(&clock, awake, at(t0, 70_000)), "silent for 10 s after the wake-up");
    }

    /// The generation of the running session.
    fn generation(state: &LiveState) -> Option<u64> {
        match &*state.session.lock() {
            Slot::Live(_, clock) => Some(clock.generation),
            _ => None,
        }
    }

    /// A batch arrived at `at` (fake time; `LiveState::push` stamps the real time).
    fn stamp(state: &LiveState, at: Instant) {
        if let Slot::Live(_, clock) = &mut *state.session.lock() {
            clock.last_push = Some(at);
        }
    }

    /// Runs the watchdog of `generation` on a fake clock; `feed` sees each look's time (ms after
    /// the start, and as an instant). Returns the reported reasons and when it ended (ms).
    fn run(state: &LiveState, generation: u64, mut feed: impl FnMut(u64, Instant, &LiveState)) -> (Vec<EndReason>, u64) {
        let t0 = Instant::now();
        let clock = std::cell::Cell::new(t0);
        let mut reasons = Vec::new();
        watch(
            state,
            generation,
            || clock.get(),
            |d| {
                clock.set(clock.get() + d);
                let ms = clock.get().duration_since(t0).as_millis() as u64;
                assert!(ms < 120_000, "the watchdog never ended");
                feed(ms, clock.get(), state);
            },
            |r| reasons.push(r),
        );
        (reasons, clock.get().duration_since(t0).as_millis() as u64)
    }

    #[test]
    fn the_watchdog_ends_a_silent_session_and_reports_the_reason() {
        let state = LiveState::default();
        state.begin_start().unwrap().finish(super::super::tests::idle_session()).unwrap();
        let generation = generation(&state).unwrap();
        // The page pushes for 5 s, then stops.
        let (reasons, ended_at) = run(&state, generation, |ms, now, s| {
            if ms <= 5_000 {
                stamp(s, now);
            }
        });
        assert_eq!(reasons, vec![EndReason::NoFrames]);
        assert!(!state.is_active(), "the session left the slot");
        assert_eq!(state.take_ended(), Some(EndReason::NoFrames), "the reason waits for the Live Studio");
        assert!((15_000..=15_500).contains(&ended_at), "ended {ended_at} ms in, not 10 s after the last batch");
        state.shutdown(crate::budget::scaled(session::STOP_WAIT + Duration::from_millis(500)));
    }

    #[test]
    fn the_watchdog_of_an_ended_session_leaves_a_newer_one_alone() {
        let state = LiveState::default();
        state.begin_start().unwrap().finish(super::super::tests::idle_session()).unwrap();
        let first = generation(&state).unwrap();
        state.take().unwrap().stop();
        state.begin_start().unwrap().finish(super::super::tests::idle_session()).unwrap();
        assert_ne!(generation(&state), Some(first));
        let (reasons, ended_at) = run(&state, first, |_, _, _| {});
        assert!(reasons.is_empty(), "no report for another session");
        assert!(ended_at <= 1_000, "gone at its first look, {ended_at} ms");
        assert!(state.is_active(), "the newer session runs on");
        assert_eq!(state.take_ended(), None);
        state.take().unwrap().stop();
        // A session that is stopped normally ends its watchdog without a report too.
        let (reasons, _) = run(&state, first + 1, |_, _, _| {});
        assert!(reasons.is_empty());
    }

    #[test]
    fn reasons_reach_the_page_in_kebab_case() {
        assert_eq!(serde_json::to_string(&SessionEnded { reason: EndReason::Reload }).unwrap(), r#"{"reason":"reload"}"#);
        assert_eq!(serde_json::to_string(&SessionEnded { reason: EndReason::NoFrames }).unwrap(), r#"{"reason":"no-frames"}"#);
    }
}
