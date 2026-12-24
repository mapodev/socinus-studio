//! Rewind after a pause (ADR 0011 point 7; the app's `resumeRewind.ts`): by the length of the pause
//! on the wall clock (`paused_at` is stored, so it survives a restart), never before 0 and never
//! past the start of the part the position lies in.

const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;

pub const SHORT_MS: u64 = 5_000;
pub const MEDIUM_MS: u64 = 8_000;
pub const LONG_MS: u64 = 10_000;

/// How far to rewind after a pause of `pause_ms` (a clock that went back counts as short).
pub fn for_pause(pause_ms: i64) -> u64 {
    if pause_ms < MINUTE_MS {
        SHORT_MS
    } else if pause_ms < HOUR_MS {
        MEDIUM_MS
    } else {
        LONG_MS
    }
}

/// Where playback resumes: `position_ms` minus the rewind for the pause since `paused_at` (none:
/// no change), not before `part_start_ms`. Returns the position and how far it went back.
pub fn resume_position(position_ms: u64, part_start_ms: u64, paused_at: Option<i64>, now: i64) -> (u64, u64) {
    let Some(paused_at) = paused_at else { return (position_ms, 0) };
    let target = position_ms.saturating_sub(for_pause(now.saturating_sub(paused_at))).max(part_start_ms.min(position_ms));
    (target, position_ms - target)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;

    #[test]
    fn steps_follow_the_app_vectors() {
        for (pause, rewind) in [(0, 5_000), (59_999, 5_000), (60_000, 8_000), (3_599_999, 8_000), (3_600_000, 10_000), (7 * 24 * 3_600_000, 10_000), (-60_000, 5_000)] {
            assert_eq!(for_pause(pause), rewind, "{pause}");
        }
    }

    #[test]
    fn resume_positions_follow_the_app_vectors() {
        // Two parts of 600 s.
        let part = |pos: u64| if pos >= 600_000 { 600_000 } else { 0 };
        let r = |pos: u64, paused: Option<i64>| resume_position(pos, part(pos), paused, NOW);
        assert_eq!(r(300_000, Some(NOW - 59_999)), (295_000, 5_000));
        assert_eq!(r(300_000, Some(NOW - 60_000)), (292_000, 8_000));
        assert_eq!(r(300_000, Some(NOW - 3_599_999)), (292_000, 8_000));
        assert_eq!(r(300_000, Some(NOW - 3_600_000)), (290_000, 10_000));
        assert_eq!(r(300_000, Some(NOW - 3 * 86_400_000)), (290_000, 10_000));
        assert_eq!(r(300_000, None), (300_000, 0));
        assert_eq!(r(3_000, Some(NOW - 4 * 3_600_000)), (0, 3_000));
        assert_eq!(r(0, Some(NOW - 4 * 3_600_000)), (0, 0));
        assert_eq!(r(604_000, Some(NOW - 3_600_000)), (600_000, 4_000));
        assert_eq!(r(600_000, Some(NOW - 3_600_000)), (600_000, 0));
        assert_eq!(r(599_000, Some(NOW - 1_000)), (594_000, 5_000));
        // The clock went back: the short step.
        assert_eq!(r(300_000, Some(NOW + 3_600_000)), (295_000, 5_000));
    }
}
