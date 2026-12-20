//! The player's clocks. The **wall clock** (ms since 1970) dates pauses, the resume rewind, the sleep
//! timer and the listening statistics; debug builds can shift it (`audiobook_debug`) so the
//! resume tests need not wait an hour. The **content clock** maps the frames the output device has
//! played to the position in the book: every block written to the output carries the span of the
//! book it holds, so the position follows what is heard, not what was decoded.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicI64, Ordering};

static OFFSET_MS: AtomicI64 = AtomicI64::new(0);

/// Now on the wall clock (with the debug offset).
pub fn now_ms() -> i64 {
    crate::user::now_ms() + OFFSET_MS.load(Ordering::Relaxed)
}

/// Shifts the wall clock by `offset_ms` (debug builds only; the command refuses in release builds).
pub fn set_offset(offset_ms: i64) {
    OFFSET_MS.store(offset_ms, Ordering::Relaxed);
}

pub fn offset() -> i64 {
    OFFSET_MS.load(Ordering::Relaxed)
}

/// A run of output frames and the span of the book (global ms) it plays.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Block {
    frame_start: u64,
    frames: u64,
    content_start: f64,
    content_end: f64,
}

/// Output frames → position in the book.
#[derive(Debug, Default)]
pub struct ContentClock {
    blocks: VecDeque<Block>,
    /// Frames written so far (the next block starts here).
    written: u64,
    /// Position when nothing is queued (after a seek, at the end).
    idle_at: f64,
}

/// Blocks kept at most (a few seconds of output; older ones are dropped as they play).
const MAX_BLOCKS: usize = 4096;

impl ContentClock {
    /// Starts over at `position_ms` with `played` frames already counted by the output.
    pub fn reset(&mut self, played: u64, position_ms: f64) {
        self.blocks.clear();
        self.written = played;
        self.idle_at = position_ms;
    }

    /// Frames handed to the output so far.
    pub fn written(&self) -> u64 {
        self.written
    }

    /// Records `frames` output frames that play the book from `content_start` to `content_end` ms.
    pub fn push(&mut self, frames: u64, content_start: f64, content_end: f64) {
        if frames == 0 {
            self.idle_at = content_end;
            return;
        }
        if self.blocks.len() >= MAX_BLOCKS {
            self.blocks.pop_front();
        }
        self.blocks.push_back(Block { frame_start: self.written, frames, content_start, content_end });
        self.written += frames;
        self.idle_at = content_end;
    }

    /// Position (global ms) once the output has played `played` frames; drops the blocks played.
    pub fn position(&mut self, played: u64) -> f64 {
        while let Some(b) = self.blocks.front() {
            if played >= b.frame_start + b.frames {
                self.blocks.pop_front();
            } else {
                break;
            }
        }
        match self.blocks.front() {
            Some(b) if played > b.frame_start => b.content_start + (b.content_end - b.content_start) * (played - b.frame_start) as f64 / b.frames as f64,
            Some(b) => b.content_start,
            None => self.idle_at,
        }
    }

    /// Frames queued but not yet played.
    pub fn queued(&self, played: u64) -> u64 {
        self.written.saturating_sub(played)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_position_follows_the_played_frames() {
        let mut c = ContentClock::default();
        c.reset(1_000, 5_000.0);
        assert_eq!(c.position(1_000), 5_000.0);
        // 48 kHz output: 4800 frames = 100 ms of output; at 2× they hold 200 ms of the book.
        c.push(4_800, 5_000.0, 5_200.0);
        c.push(4_800, 5_200.0, 5_400.0);
        assert_eq!(c.written(), 10_600);
        assert_eq!(c.position(1_000), 5_000.0);
        assert_eq!(c.position(3_400), 5_100.0);
        assert_eq!(c.position(5_800), 5_200.0);
        assert_eq!(c.queued(5_800), 4_800);
        assert_eq!(c.position(10_600), 5_400.0);
        // Everything played: the end of the last block.
        assert_eq!(c.position(20_000), 5_400.0);
        c.reset(20_000, 90_000.0);
        assert_eq!(c.position(20_000), 90_000.0);
    }

    #[test]
    fn the_debug_offset_shifts_the_wall_clock() {
        let before = now_ms();
        set_offset(3_600_000);
        assert!(now_ms() - before >= 3_600_000);
        set_offset(0);
        assert_eq!(offset(), 0);
    }
}
