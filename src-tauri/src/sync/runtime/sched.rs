//! When the sync worker runs a cycle, and that it never runs two (plan §3.3, SPEC §9.4, §9.6,
//! §9.7). Pure state over an injected clock (`Instant` values the caller passes in), so the retry
//! rules are tested with a fake clock instead of real waits.
//!
//! - **Triggers:** start (3 s), "Sync now" (at once, skips the idle check), local changes and file
//!   changes (5 s debounce), window focus (at most every 30 s), every 2 minutes.
//! - **Coalescing:** triggers that arrive while a cycle runs or before it fires make one cycle, not
//!   one each (several "Sync now" clicks are one run).
//! - **Backoff:** after a failed cycle the next one waits. Errors the next read may clear (the file
//!   is still downloading, the folder does not answer, another device wrote between read and
//!   write, an unconfirmed write) back off 15 s → 5 min (§9.4, §9.6); errors only the user can
//!   clear (passphrase, foreign or newer file, refused encryption, …) are looked at again every
//!   15 minutes. Local changes and focus never shorten a backoff, so typing while the folder is
//!   offline does not start a 20 s read every 5 s. "Sync now" always runs at once.
//! - **Pause:** paused by the user, nothing runs until resumed (changes are still captured and
//!   stamped); writing paused after repeated write failures (`paused` status), only rare read
//!   cycles run until "Sync now".
//! - **Single run and cancel:** [`Gate`] lets one cycle in at a time (a second caller is refused
//!   and asks for one more run instead of queueing a duplicate) and carries the quit deadline that
//!   the running cycle checks at its safe points.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// Delay of the first cycle after start.
pub const START_DELAY: Duration = Duration::from_secs(3);
/// Local changes and file changes are synced this long after they rest.
pub const DEBOUNCE: Duration = Duration::from_secs(5);
/// The regular cycle.
pub const PERIOD: Duration = Duration::from_secs(120);
/// Focus triggers a cycle at most this often.
pub const FOCUS_EVERY: Duration = Duration::from_secs(30);
/// First retry after a failure.
pub const BACKOFF_START: Duration = Duration::from_secs(15);
/// Retries of transient errors back off up to this (§9.4, §9.6: 15 s → 5 min).
pub const TRANSIENT_MAX: Duration = Duration::from_secs(5 * 60);
/// Errors only the user can clear are read again this rarely; also the read period while writing
/// is paused.
pub const USER_RETRY: Duration = Duration::from_secs(15 * 60);

/// How a failed cycle is retried.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Retry {
    /// The next read may succeed by itself (§6.6 class `waiting`, timeouts, I/O, a missing file
    /// that the provider may bring back, a lost compare-and-swap, an unconfirmed write).
    Transient,
    /// Needs the user (passphrase, foreign, newer, other set, refused encryption, too large,
    /// removed, a database error).
    NeedsUser,
}

/// The retry class of an error code of a cycle.
pub fn retry_class(code: &str) -> Retry {
    match code {
        "E_TIMEOUT" | "E_IO" | "E_MISSING" | "E_PLACEHOLDER" | "E_CHANGED" | "E_VERIFY" | "E_WRITE" | "E_REJOIN" | "E_CANCELLED" | "E_MOVED" => {
            Retry::Transient
        }
        c if super::super::error_class(c) == Some("waiting") => Retry::Transient,
        _ => Retry::NeedsUser,
    }
}

/// The wait after the `n`-th failure in a row (`n ≥ 1`) of an error of class `retry`: transient
/// errors 15 s, doubled per failure, at most 5 min; the others 15 min. Bounded for every `n`.
pub fn retry_delay(retry: Retry, n: u32) -> Duration {
    match retry {
        Retry::Transient => BACKOFF_START.saturating_mul(1u32 << n.saturating_sub(1).min(10)).min(TRANSIENT_MAX),
        Retry::NeedsUser => USER_RETRY,
    }
}

/// What a finished cycle tells the scheduler.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Outcome {
    /// The error code that stopped the cycle (`None`: success).
    pub error: Option<&'static str>,
    /// Writing is paused after repeated write failures.
    pub write_paused: bool,
    /// A sibling of the file is due again in this long (§9.2), after a successful cycle.
    pub sibling_in: Option<Duration>,
}

/// The worker's timing state.
#[derive(Debug, Clone)]
pub struct Scheduler {
    due: Option<Instant>,
    /// Set while a failed cycle's backoff runs: changes and focus do not move `due` before it.
    not_before: Option<Instant>,
    last_run: Instant,
    last_focus: Option<Instant>,
    forced: bool,
    write_paused: bool,
    user_paused: bool,
    /// Cycles in a row that ended with an error (another device's write included, §9.4): the
    /// backoff grows with it and a success resets it.
    streak: u32,
}

impl Scheduler {
    /// The first cycle follows [`START_DELAY`] after start and reads the file in any case.
    pub fn new(now: Instant) -> Self {
        Scheduler { due: Some(now + START_DELAY), not_before: None, last_run: now, last_focus: None, forced: true, write_paused: false, user_paused: false, streak: 0 }
    }

    /// When the next cycle is due (`None`: only the period or a trigger starts one).
    pub fn due(&self) -> Option<Instant> {
        self.due
    }

    pub fn user_paused(&self) -> bool {
        self.user_paused
    }

    /// How long the running backoff still lasts (`None`: no backoff).
    pub fn retry_in(&self, now: Instant) -> Option<Duration> {
        self.not_before.filter(|nb| *nb > now).map(|nb| nb - now)
    }

    /// The user paused (`true`) or resumed (`false`) sync. Resuming runs a cycle at once.
    pub fn set_user_paused(&mut self, paused: bool, now: Instant) {
        if self.user_paused && !paused {
            self.on_now(now);
        }
        self.user_paused = paused;
    }

    /// "Sync now": at once, without the idle check, also during a backoff or a write pause.
    pub fn on_now(&mut self, now: Instant) {
        self.forced = true;
        self.not_before = None;
        self.due = Some(now);
    }

    /// A local change was captured, the file changed or more siblings wait: one cycle after the
    /// debounce, not before a running backoff ends. Several triggers make one cycle.
    pub fn on_changed(&mut self, now: Instant) {
        let at = self.not_before.map_or(now + DEBOUNCE, |nb| nb.max(now + DEBOUNCE));
        self.due = Some(self.due.map_or(at, |d| d.min(at)));
    }

    /// Window focus: at once, at most every [`FOCUS_EVERY`], never inside a backoff.
    pub fn on_focus(&mut self, now: Instant) {
        if self.last_focus.is_some_and(|f| now.duration_since(f) < FOCUS_EVERY) {
            return;
        }
        self.last_focus = Some(now);
        let at = self.not_before.map_or(now, |nb| nb.max(now));
        self.due = Some(self.due.map_or(at, |d| d.min(at)));
    }

    /// Whether a cycle starts now. `file_changed`: the file's metadata differs from the last read.
    pub fn should_fire(&self, now: Instant, file_changed: bool) -> bool {
        if self.user_paused {
            return false;
        }
        if self.write_paused && !self.forced {
            return now.duration_since(self.last_run) >= USER_RETRY;
        }
        let in_backoff = self.not_before.is_some_and(|nb| now < nb);
        self.due.is_some_and(|d| now >= d) || (!in_backoff && (file_changed || now.duration_since(self.last_run) >= PERIOD))
    }

    /// A cycle starts now; returns whether it is forced (skips the idle check).
    pub fn fired(&mut self, now: Instant) -> bool {
        self.due = None;
        self.last_run = now;
        std::mem::take(&mut self.forced)
    }

    /// A cycle ended: the next one per backoff, write pause or a sibling's time.
    pub fn finished(&mut self, now: Instant, o: Outcome) {
        self.write_paused = o.write_paused;
        self.not_before = None;
        if o.write_paused {
            self.due = Some(now + USER_RETRY);
            return;
        }
        let Some(code) = o.error else {
            self.streak = 0;
            if let Some(wait) = o.sibling_in {
                let at = now + wait.max(DEBOUNCE);
                self.due = Some(self.due.map_or(at, |d| d.min(at)));
            }
            return;
        };
        self.streak = self.streak.saturating_add(1);
        {
            let at = now + retry_delay(retry_class(code), self.streak);
            self.not_before = Some(at);
            self.due = Some(self.due.map_or(at, |d| d.max(at)));
        }
    }

    /// How long the worker may sleep before it looks again (at most `tick`).
    /// While paused the due time does not count, so the worker never spins on a past one.
    pub fn wait(&self, now: Instant, tick: Duration) -> Duration {
        if self.user_paused || (self.write_paused && !self.forced) {
            return tick;
        }
        self.due.map_or(tick, |d| d.saturating_duration_since(now).min(tick))
    }

    /// Not linked: nothing is due until a link asks for a cycle ("Sync now").
    pub fn clear(&mut self) {
        self.due = None;
        self.not_before = None;
    }
}

/// One cycle at a time, and the quit deadline (see the module text).
#[derive(Debug, Default)]
pub struct Gate {
    running: AtomicBool,
    /// A caller found a cycle running: one more cycle follows.
    rerun: AtomicBool,
    /// Set on quit: the running cycle stops at its next safe point once this has passed.
    quit_at: Mutex<Option<Instant>>,
}

/// Holds the gate while a cycle runs; dropping it (also by a panic) opens the gate.
pub struct Ticket<'a>(&'a Gate);

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        self.0.running.store(false, Ordering::Release);
    }
}

impl Gate {
    /// Enters, or refuses (`None`) while another cycle runs and remembers to run once more.
    pub fn try_enter(&self) -> Option<Ticket<'_>> {
        if self.running.swap(true, Ordering::AcqRel) {
            self.rerun.store(true, Ordering::Release);
            return None;
        }
        Some(Ticket(self))
    }

    pub fn running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    /// Whether a refused caller asked for one more cycle (cleared by the call).
    pub fn take_rerun(&self) -> bool {
        self.rerun.swap(false, Ordering::AcqRel)
    }

    /// The app quits: a running cycle stops at its next safe point after `deadline`.
    pub fn quit(&self, deadline: Instant) {
        *self.quit_at.lock() = Some(deadline);
    }

    /// Whether the app quits (whatever the deadline).
    pub fn quitting(&self) -> bool {
        self.quit_at.lock().is_some()
    }

    /// Whether a cycle must stop at its next safe point: the quit deadline has passed.
    pub fn cancelled(&self, now: Instant) -> bool {
        self.quit_at.lock().is_some_and(|d| now >= d)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(n: u64) -> Duration {
        Duration::from_secs(n)
    }

    /// Runs the scheduler like the worker over a fake clock, one step per second, with
    /// `fail(n)` deciding the outcome of the `n`-th cycle; returns the seconds at which cycles ran.
    fn drive(secs: u64, mut fail: impl FnMut(usize) -> Option<&'static str>) -> Vec<u64> {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        let mut runs = Vec::new();
        for i in 0..=secs {
            let now = t0 + s(i);
            if sch.should_fire(now, false) {
                sch.fired(now);
                let err = fail(runs.len());
                runs.push(i);
                sch.finished(now, Outcome { error: err, ..Default::default() });
            }
        }
        runs
    }

    #[test]
    fn transient_errors_back_off_from_15_s_to_5_min_and_stay_bounded() {
        assert_eq!(retry_delay(Retry::Transient, 1), s(15));
        assert_eq!(retry_delay(Retry::Transient, 2), s(30));
        assert_eq!(retry_delay(Retry::Transient, 3), s(60));
        assert_eq!(retry_delay(Retry::Transient, 5), s(240));
        assert_eq!(retry_delay(Retry::Transient, 6), s(300));
        for n in [7, 20, 1000, u32::MAX] {
            assert_eq!(retry_delay(Retry::Transient, n), TRANSIENT_MAX, "n = {n}");
        }
        assert_eq!(retry_delay(Retry::NeedsUser, 1), USER_RETRY);
        assert_eq!(retry_delay(Retry::NeedsUser, u32::MAX), USER_RETRY);
    }

    #[test]
    fn error_codes_have_their_retry_class() {
        for c in ["E_TIMEOUT", "E_IO", "E_MISSING", "E_CHANGED", "E_VERIFY", "E_WRITE", "E_TRUNCATED", "E_EMPTY", "E_MAC", "E_PLACEHOLDER", "E_CANCELLED"] {
            assert_eq!(retry_class(c), Retry::Transient, "{c}");
        }
        for c in ["E_WRONG_KEY", "E_NEED_KEY", "E_MAGIC", "E_MAJOR", "E_DOWNGRADE", "E_OTHER_SET", "E_TOO_LARGE", "E_REMOVED", "E_DB", "E_PANIC", "E_SOMETHING_NEW"] {
            assert_eq!(retry_class(c), Retry::NeedsUser, "{c}");
        }
    }

    #[test]
    fn an_offline_folder_is_retried_with_growing_waits_on_a_fake_clock() {
        // every cycle fails with a timeout for an hour
        let runs = drive(3600, |_| Some("E_TIMEOUT"));
        let gaps: Vec<u64> = runs.windows(2).map(|w| w[1] - w[0]).collect();
        assert_eq!(runs[0], 3, "first cycle after the start delay");
        assert_eq!(&gaps[..6], &[15, 30, 60, 120, 240, 300]);
        assert!(gaps[6..].iter().all(|g| *g == 300), "{gaps:?}");
        // bounded: an hour offline costs at most 18 reads, not one per trigger
        assert!(runs.len() <= 18, "{} cycles", runs.len());
    }

    #[test]
    fn another_writer_first_backs_off_too() {
        // §9.4: a read-back that shows another writer, again and again
        let runs = drive(1200, |_| Some("E_CHANGED"));
        let gaps: Vec<u64> = runs.windows(2).map(|w| w[1] - w[0]).collect();
        assert_eq!(&gaps[..5], &[15, 30, 60, 120, 240]);
        assert!(gaps.iter().all(|g| *g <= 300));
    }

    #[test]
    fn success_resets_the_backoff() {
        // three failures, then success: back to the 2-minute period
        let runs = drive(600, |n| if n < 3 { Some("E_IO") } else { None });
        assert_eq!(&runs[..5], &[3, 18, 48, 108, 228]);
        assert_eq!(runs[5] - runs[4], 120);
    }

    #[test]
    fn errors_that_need_the_user_are_read_again_every_15_minutes() {
        let runs = drive(3600, |_| Some("E_WRONG_KEY"));
        assert_eq!(runs, vec![3, 903, 1803, 2703, 3603].into_iter().filter(|x| *x <= 3600).collect::<Vec<_>>());
    }

    #[test]
    fn changes_and_focus_do_not_shorten_a_backoff_but_sync_now_does() {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        for _ in 0..4 {
            sch.fired(t0 + s(3));
            sch.finished(t0 + s(3), Outcome { error: Some("E_TIMEOUT"), ..Default::default() });
        }
        assert_eq!(sch.retry_in(t0 + s(3)), Some(s(120)), "fourth failure in a row: 120 s");
        for i in 4..120 {
            let now = t0 + s(i);
            sch.on_changed(now);
            sch.on_focus(now);
            assert!(!sch.should_fire(now, true), "fired inside the backoff at {i} s");
        }
        assert!(sch.should_fire(t0 + s(123), false), "fires when the backoff ends");
        sch.on_now(t0 + s(50));
        assert!(sch.should_fire(t0 + s(50), false));
        assert!(sch.fired(t0 + s(50)), "Sync now is forced");
    }

    #[test]
    fn several_triggers_before_a_cycle_make_one_cycle() {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        sch.fired(t0 + s(3));
        sch.finished(t0 + s(3), Outcome::default());
        for _ in 0..5 {
            sch.on_now(t0 + s(10));
            sch.on_changed(t0 + s(10));
            sch.on_focus(t0 + s(10));
        }
        let mut runs = 0;
        for i in 10..60 {
            let now = t0 + s(i);
            if sch.should_fire(now, false) {
                sch.fired(now);
                sch.finished(now, Outcome::default());
                runs += 1;
            }
        }
        assert_eq!(runs, 1, "five clicks and changes, one cycle");
    }

    #[test]
    fn local_changes_are_debounced() {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        sch.fired(t0 + s(3));
        sch.finished(t0 + s(3), Outcome::default());
        sch.on_changed(t0 + s(20));
        assert!(!sch.should_fire(t0 + s(24), false));
        assert!(sch.should_fire(t0 + s(25), false));
    }

    #[test]
    fn a_user_pause_stops_every_cycle_until_resumed() {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        sch.set_user_paused(true, t0);
        for i in 0..3600 {
            let now = t0 + s(i);
            sch.on_changed(now);
            assert!(!sch.should_fire(now, true), "ran while paused at {i} s");
        }
        sch.on_now(t0 + s(3600));
        assert!(!sch.should_fire(t0 + s(3600), true), "Sync now does not override the user's pause");
        sch.set_user_paused(false, t0 + s(3601));
        assert!(sch.should_fire(t0 + s(3601), false), "resume runs at once");
        assert!(sch.fired(t0 + s(3601)));
    }

    #[test]
    fn a_write_pause_reads_rarely_until_sync_now() {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        sch.fired(t0 + s(3));
        sch.finished(t0 + s(3), Outcome { error: Some("E_WRITE"), write_paused: true, ..Default::default() });
        assert!(!sch.should_fire(t0 + s(600), true));
        assert!(sch.should_fire(t0 + s(3) + USER_RETRY, false));
        sch.on_now(t0 + s(700));
        assert!(sch.should_fire(t0 + s(700), false));
    }

    #[test]
    fn a_due_sibling_brings_the_next_cycle_forward_but_not_below_the_debounce() {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        sch.fired(t0 + s(3));
        sch.finished(t0 + s(3), Outcome { sibling_in: Some(Duration::ZERO), ..Default::default() });
        assert_eq!(sch.due(), Some(t0 + s(8)));
        assert_eq!(sch.wait(t0 + s(3), s(2)), s(2));
        assert_eq!(sch.wait(t0 + s(7), s(2)), s(1));
    }

    #[test]
    fn a_paused_or_unlinked_worker_never_spins_on_a_past_due_time() {
        let t0 = Instant::now();
        let mut sch = Scheduler::new(t0);
        sch.set_user_paused(true, t0);
        assert_eq!(sch.wait(t0 + s(100), s(2)), s(2), "user pause");
        sch.set_user_paused(false, t0 + s(100));
        sch.fired(t0 + s(100));
        sch.finished(t0 + s(100), Outcome { error: Some("E_WRITE"), write_paused: true, ..Default::default() });
        assert_eq!(sch.wait(t0 + s(100) + USER_RETRY + s(5), s(2)), s(2), "write pause");
        let mut sch = Scheduler::new(t0);
        sch.clear();
        assert_eq!(sch.due(), None);
        assert_eq!(sch.wait(t0 + s(10), s(2)), s(2), "unlinked");
    }

    #[test]
    fn the_gate_lets_one_cycle_in_and_remembers_a_refused_caller() {
        let g = Gate::default();
        let t = g.try_enter().expect("free");
        assert!(g.running());
        assert!(g.try_enter().is_none(), "no second concurrent cycle");
        assert!(g.take_rerun(), "the refused caller gets one more cycle");
        assert!(!g.take_rerun(), "only one");
        drop(t);
        assert!(!g.running());
        assert!(g.try_enter().is_some());
    }

    #[test]
    fn the_gate_is_freed_by_a_panicking_cycle() {
        let g = std::sync::Arc::new(Gate::default());
        let g2 = g.clone();
        let r = std::thread::spawn(move || {
            let _t = g2.try_enter().unwrap();
            panic!("cycle panics");
        })
        .join();
        assert!(r.is_err());
        assert!(!g.running());
        assert!(g.try_enter().is_some());
    }

    #[test]
    fn concurrent_callers_never_run_two_cycles() {
        let g = std::sync::Arc::new(Gate::default());
        let inside = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let max = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let (g, inside, max) = (g.clone(), inside.clone(), max.clone());
                std::thread::spawn(move || {
                    for _ in 0..200 {
                        if let Some(_t) = g.try_enter() {
                            let n = inside.fetch_add(1, Ordering::SeqCst) + 1;
                            max.fetch_max(n, Ordering::SeqCst);
                            std::thread::yield_now();
                            inside.fetch_sub(1, Ordering::SeqCst);
                        }
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(max.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn quit_cancels_at_the_deadline() {
        let g = Gate::default();
        let t0 = Instant::now();
        assert!(!g.quitting() && !g.cancelled(t0));
        g.quit(t0 + s(3));
        assert!(g.quitting());
        assert!(!g.cancelled(t0 + s(2)), "the last cycle may still finish within the budget");
        assert!(g.cancelled(t0 + s(3)));
    }
}
