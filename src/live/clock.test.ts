import { describe, expect, it } from 'vitest';
import { AUDIO_RESYNC_MS, AudioClock, dueFrame, frameDelay, frameTimestampUs } from './clock';

describe('frame clock', () => {
  it('timestamps follow the frame index without drift', () => {
    expect(frameTimestampUs(0, 30)).toBe(0);
    expect(frameTimestampUs(1, 30)).toBe(33_333);
    expect(frameTimestampUs(30, 30)).toBe(1_000_000);
    // After an hour the 30th of a second does not accumulate rounding errors.
    expect(frameTimestampUs(30 * 3600, 30)).toBe(3_600_000_000);
  });

  it('waits until the next frame is due, measured from the origin', () => {
    expect(frameDelay(1000, 1000, 30, 1)).toBeCloseTo(33.33, 1);
    // A late timer shortens the next wait instead of adding up.
    expect(frameDelay(1040, 1000, 30, 2)).toBeCloseTo(26.67, 1);
    expect(frameDelay(1100, 1000, 30, 2)).toBe(0);
  });

  it('skips frames the clock is already past and counts them', () => {
    expect(dueFrame(1000 + 34, 1000, 30, 1)).toEqual({ index: 1, skipped: 0 });
    expect(dueFrame(1000 + 200, 1000, 30, 2)).toEqual({ index: 6, skipped: 4 });
    // An early timer renders the scheduled frame, never one ahead.
    expect(dueFrame(1000 + 20, 1000, 30, 1)).toEqual({ index: 1, skipped: 0 });
  });

  it('simulated jittery timers keep 30 frames per second on the wall clock', () => {
    let next = 0;
    let now = 0;
    let rendered = 0;
    let skipped = 0;
    for (let i = 0; i < 300; i++) {
      now += frameDelay(now, 0, 30, next) + (i % 7 === 0 ? 45 : 2);
      const d = dueFrame(now, 0, 30, next);
      rendered += 1;
      skipped += d.skipped;
      next = d.index + 1;
    }
    expect(rendered + skipped).toBe(next);
    expect(Math.abs(next - (now * 30) / 1000)).toBeLessThan(2);
  });
});

describe('audio clock', () => {
  it('anchors the first block one block duration before it arrived, then counts samples', () => {
    const c = new AudioClock(48_000, 1000);
    // 1024 samples = 21.333 ms.
    const block = (1024 * 1_000_000) / 48_000;
    const first = c.stamp(1000 + 121.333, 1024);
    expect(Math.abs(first - 100_000)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.stamp(1000 + 150, 1024) - (first + block))).toBeLessThanOrEqual(1);
    expect(Math.abs(c.stamp(1000 + 170, 1024) - (first + 2 * block))).toBeLessThanOrEqual(1);
    expect(c.resyncs).toBe(0);
  });

  it('jitter in arrival times does not move the timestamps', () => {
    const c = new AudioClock(48_000, 0);
    const stamps = [0, 1, 2, 3, 4].map((i) => c.stamp(100 + 21.333 * (i + 1) + (i % 2 ? 15 : -5), 1024));
    expect(Math.abs(stamps[4]! - stamps[0]! - (4 * 1024 * 1_000_000) / 48_000)).toBeLessThanOrEqual(1);
  });

  it('re-anchors after a gap larger than the resync limit', () => {
    const c = new AudioClock(48_000, 0);
    c.stamp(21.333, 1024);
    const after = c.stamp(21.333 + AUDIO_RESYNC_MS + 500, 1024);
    expect(c.resyncs).toBe(1);
    expect(Math.abs(after - (AUDIO_RESYNC_MS + 500) * 1000)).toBeLessThan(1000);
  });
});
