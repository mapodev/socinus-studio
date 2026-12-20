//! Sleep timer (ADR 0011 point 7; the app's `sleepTimer.ts`): 5, 10, 15, 30, 45 or 60 minutes, or
//! the end of the chapter that plays. Minutes run only while playing (a pause holds the rest); the
//! end of the chapter depends on the speed. The last 10 s (wall clock) fade out linearly, then the
//! timer fires: the engine pauses, puts the volume back to 1 and the timer is off.

use serde::{Deserialize, Serialize};

pub const MINUTES: [u32; 6] = [5, 10, 15, 30, 45, 60];
/// Length of the fade before the pause (wall clock).
pub const FADE_MS: u64 = 10_000;
const MINUTE_MS: u64 = 60_000;

/// What the user chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", tag = "kind")]
pub enum SleepOption {
    Off,
    Minutes { minutes: u32 },
    ChapterEnd,
}

impl SleepOption {
    /// The option if it is one the timer offers.
    pub fn checked(self) -> Option<SleepOption> {
        match self {
            SleepOption::Minutes { minutes } if !MINUTES.contains(&minutes) => None,
            other => Some(other),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Off,
    /// Rest at `since` (wall clock), or frozen while paused (`since` none).
    Minutes { minutes: u32, remaining_ms: u64, since: Option<i64> },
    ChapterEnd,
}

/// Where playback stands, for "end of chapter" (global ms).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Context {
    pub position_ms: u64,
    pub chapter_end_ms: u64,
    pub rate: f64,
    pub playing: bool,
}

/// What the timer asks of the player now.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Output {
    /// Volume 0…1.
    pub volume: f32,
    /// Pause now (the timer is off afterwards).
    pub fire: bool,
    /// Wall-clock time until the pause; none when off.
    pub remaining_ms: Option<u64>,
}

const IDLE: Output = Output { volume: 1.0, fire: false, remaining_ms: None };

#[derive(Debug, Clone)]
pub struct SleepTimer {
    state: State,
}

impl Default for SleepTimer {
    fn default() -> Self {
        SleepTimer { state: State::Off }
    }
}

/// Wall-clock time to the end of the chapter at `rate` (an invalid rate counts as 1).
pub fn chapter_end_remaining_ms(position_ms: u64, chapter_end_ms: u64, rate: f64) -> u64 {
    let rate = if rate.is_finite() && rate > 0.0 { rate } else { 1.0 };
    (chapter_end_ms.saturating_sub(position_ms) as f64 / rate).round() as u64
}

fn fade(remaining_ms: u64) -> f32 {
    if remaining_ms >= FADE_MS {
        1.0
    } else {
        remaining_ms as f32 / FADE_MS as f32
    }
}

impl SleepTimer {
    pub fn option(&self) -> SleepOption {
        match self.state {
            State::Off => SleepOption::Off,
            State::Minutes { minutes, .. } => SleepOption::Minutes { minutes },
            State::ChapterEnd => SleepOption::ChapterEnd,
        }
    }

    pub fn is_off(&self) -> bool {
        self.state == State::Off
    }

    /// Sets an option; `playing` says whether minutes start running now.
    pub fn set(&mut self, option: SleepOption, playing: bool, now: i64) {
        self.state = match option {
            SleepOption::Off => State::Off,
            SleepOption::ChapterEnd => State::ChapterEnd,
            SleepOption::Minutes { minutes } => State::Minutes { minutes, remaining_ms: u64::from(minutes) * MINUTE_MS, since: playing.then_some(now) },
        };
    }

    /// Playback starts or goes on.
    pub fn play(&mut self, now: i64) {
        if let State::Minutes { minutes, remaining_ms, since: None } = self.state {
            self.state = State::Minutes { minutes, remaining_ms, since: Some(now) };
        }
    }

    /// Playback stops (also an interruption).
    pub fn pause(&mut self, now: i64) {
        if let State::Minutes { minutes, since: Some(_), .. } = self.state {
            let remaining_ms = self.minutes_left(now);
            // Paused exactly when it ran out: nothing left to pause, the timer is off.
            self.state = if remaining_ms == 0 { State::Off } else { State::Minutes { minutes, remaining_ms, since: None } };
        }
    }

    fn minutes_left(&self, now: i64) -> u64 {
        match self.state {
            State::Minutes { remaining_ms, since: Some(since), .. } => remaining_ms.saturating_sub(now.saturating_sub(since).max(0) as u64),
            State::Minutes { remaining_ms, since: None, .. } => remaining_ms,
            _ => 0,
        }
    }

    /// Volume and pause for now; after `fire` the timer is off.
    pub fn evaluate(&mut self, ctx: Context, now: i64) -> Output {
        let remaining_ms = match self.state {
            State::Off => return IDLE,
            State::Minutes { .. } => self.minutes_left(now),
            State::ChapterEnd => chapter_end_remaining_ms(ctx.position_ms, ctx.chapter_end_ms, ctx.rate),
        };
        if remaining_ms == 0 && ctx.playing {
            self.state = State::Off;
            return Output { volume: 0.0, fire: true, remaining_ms: Some(0) };
        }
        if remaining_ms == 0 && matches!(self.state, State::Minutes { .. }) {
            // Ran out while nothing played: no pause to make, the timer is off.
            self.state = State::Off;
            return IDLE;
        }
        // Fades only while playing; during a pause the volume stays.
        Output { volume: if ctx.playing { fade(remaining_ms) } else { 1.0 }, fire: false, remaining_ms: Some(remaining_ms) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;
    const PLAYING: Context = Context { position_ms: 0, chapter_end_ms: 0, rate: 1.0, playing: true };
    const PAUSED: Context = Context { playing: false, ..PLAYING };

    fn minutes(m: u32) -> SleepOption {
        SleepOption::Minutes { minutes: m }
    }

    #[test]
    fn off_is_full_volume() {
        assert_eq!(SleepTimer::default().evaluate(PLAYING, 0), IDLE);
        assert_eq!(minutes(7).checked(), None);
        assert_eq!(minutes(45).checked(), Some(minutes(45)));
    }

    #[test]
    fn minutes_run_out_while_playing_and_fade_the_last_ten_seconds() {
        for m in MINUTES {
            let mut t = SleepTimer::default();
            let mut now = 1_000_000;
            t.set(minutes(m), true, now);
            now += i64::from(m) * MIN - FADE_MS as i64 - 1;
            assert_eq!(t.evaluate(PLAYING, now), Output { volume: 1.0, fire: false, remaining_ms: Some(FADE_MS + 1) });
            now += 1 + FADE_MS as i64 / 2;
            assert_eq!(t.evaluate(PLAYING, now), Output { volume: 0.5, fire: false, remaining_ms: Some(FADE_MS / 2) });
            now += FADE_MS as i64 / 2 - 1;
            assert!((t.evaluate(PLAYING, now).volume - 0.0001).abs() < 1e-6);
            now += 1;
            assert_eq!(t.evaluate(PLAYING, now), Output { volume: 0.0, fire: true, remaining_ms: Some(0) });
            assert!(t.is_off());
            assert_eq!(t.evaluate(PLAYING, now), IDLE);
        }
    }

    #[test]
    fn a_pause_holds_the_rest() {
        let mut t = SleepTimer::default();
        let mut now = 0;
        t.set(minutes(5), true, now);
        now += 2 * MIN;
        t.pause(now);
        now += 60 * MIN;
        assert_eq!(t.evaluate(PAUSED, now), Output { volume: 1.0, fire: false, remaining_ms: Some(3 * MIN as u64) });
        t.play(now);
        now += 3 * MIN - 1;
        assert!(!t.evaluate(PLAYING, now).fire);
        now += 1;
        assert!(t.evaluate(PLAYING, now).fire);
    }

    #[test]
    fn running_out_while_paused_turns_the_timer_off() {
        let mut t = SleepTimer::default();
        t.set(minutes(5), true, 0);
        assert_eq!(t.evaluate(PAUSED, 5 * MIN), IDLE);
        assert!(t.is_off());
        t.set(minutes(5), true, 0);
        t.pause(5 * MIN);
        assert!(t.is_off());
        t.play(5 * MIN);
        assert_eq!(t.evaluate(PLAYING, 5 * MIN), IDLE);
    }

    #[test]
    fn chosen_while_paused_minutes_start_with_playback() {
        let mut t = SleepTimer::default();
        t.set(minutes(10), false, 0);
        assert_eq!(t.evaluate(PAUSED, 30 * MIN).remaining_ms, Some(10 * MIN as u64));
        t.play(30 * MIN);
        t.play(31 * MIN);
        assert!(t.evaluate(PLAYING, 40 * MIN).fire);
    }

    #[test]
    fn a_new_choice_replaces_the_old_and_off_cancels() {
        let mut t = SleepTimer::default();
        t.set(minutes(60), true, 0);
        t.set(minutes(5), true, 50 * MIN);
        assert_eq!(t.evaluate(PLAYING, 50 * MIN).remaining_ms, Some(5 * MIN as u64));
        t.set(SleepOption::Off, true, 50 * MIN);
        assert_eq!(t.evaluate(PLAYING, 60 * MIN), IDLE);
    }

    #[test]
    fn end_of_chapter_follows_the_speed_and_jumps() {
        let mut t = SleepTimer::default();
        t.set(SleepOption::ChapterEnd, true, 0);
        let at = |t: &mut SleepTimer, position_ms: u64, rate: f64, playing: bool| t.evaluate(Context { position_ms, chapter_end_ms: 120_000, rate, playing }, 0);
        assert_eq!(at(&mut t, 100_000, 1.0, true), Output { volume: 1.0, fire: false, remaining_ms: Some(20_000) });
        assert_eq!(at(&mut t, 115_000, 1.0, true), Output { volume: 0.5, fire: false, remaining_ms: Some(5_000) });
        assert_eq!(at(&mut t, 110_000, 2.0, true), Output { volume: 0.5, fire: false, remaining_ms: Some(5_000) });
        assert_eq!(at(&mut t, 120_000, 1.0, false), Output { volume: 1.0, fire: false, remaining_ms: Some(0) });
        assert_eq!(t.option(), SleepOption::ChapterEnd);
        assert_eq!(at(&mut t, 120_000, 1.0, true), Output { volume: 0.0, fire: true, remaining_ms: Some(0) });
        assert!(t.is_off());
        t.set(SleepOption::ChapterEnd, true, 0);
        assert_eq!(t.evaluate(Context { position_ms: 10_000, chapter_end_ms: 60_000, rate: 1.0, playing: true }, 0).remaining_ms, Some(50_000));
        assert_eq!(t.evaluate(Context { position_ms: 60_000, chapter_end_ms: 200_000, rate: 1.0, playing: true }, 0).remaining_ms, Some(140_000));
        assert_eq!(chapter_end_remaining_ms(0, 3_000, 0.0), 3_000);
        assert_eq!(chapter_end_remaining_ms(5_000, 3_000, 1.0), 0);
    }
}
