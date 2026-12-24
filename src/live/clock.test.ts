import { describe, expect, it } from 'vitest';
import { AUDIO_AHEAD_MS, AUDIO_LAG_WINDOW_MS, AUDIO_RESYNC_MS, AudioClock, dueFrame, frameDelay, frameTimestampUs } from './clock';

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
  const RATE = 48_000;
  const BLOCK = 1024;
  const BLOCK_MS = (BLOCK * 1000) / RATE;
  /** Encoded spans of the track (µs), in the order handed out: real blocks after their skip, silence, gaps. */
  function track(c: AudioClock) {
    const spans: { from: number; to: number; real: boolean }[] = [];
    return {
      spans,
      block(arrivalMs: number) {
        const p = c.place(arrivalMs, BLOCK);
        if (!p) return null;
        if (p.gap) spans.push({ from: p.gap.tsUs, to: p.gap.tsUs + (p.gap.frames * 1e6) / RATE, real: false });
        spans.push({ from: p.tsUs, to: p.tsUs + ((BLOCK - p.skip) * 1e6) / RATE, real: true });
        return p;
      },
      silence(nowMs: number) {
        const s = c.silence(nowMs);
        if (s) spans.push({ from: s.tsUs, to: s.tsUs + (s.frames * 1e6) / RATE, real: false });
        return s;
      },
    };
  }
  /** Every span starts where the one before ended (within one sample): no overlap, never backwards. */
  const contiguous = (spans: { from: number; to: number }[]) => spans.every((s, i) => i === 0 || Math.abs(s.from - spans[i - 1]!.to) <= 1e6 / RATE + 1);

  it('anchors the first block one block duration before it arrived, then counts samples', () => {
    const c = new AudioClock(RATE, 1000);
    const block = (BLOCK * 1_000_000) / RATE;
    const first = c.place(1000 + 121.333, BLOCK)!;
    expect(Math.abs(first.tsUs - 100_000)).toBeLessThanOrEqual(1);
    // The track starts with the video: silence from the origin up to the first block.
    expect(first).toMatchObject({ skip: 0, gap: { tsUs: 0, frames: 4800 } });
    expect(Math.abs(c.place(1000 + 150, BLOCK)!.tsUs - (first.tsUs + block))).toBeLessThanOrEqual(1);
    expect(Math.abs(c.place(1000 + 170, BLOCK)!.tsUs - (first.tsUs + 2 * block))).toBeLessThanOrEqual(1);
    expect(c.resyncs).toBe(0);
  });

  it('jitter in arrival times does not move the timestamps', () => {
    const c = new AudioClock(RATE, 0);
    const stamps = [0, 1, 2, 3, 4].map((i) => c.place(100 + BLOCK_MS * (i + 1) + (i % 2 ? 15 : 0), BLOCK)!.tsUs);
    expect(Math.abs(stamps[4]! - stamps[0]! - (4 * BLOCK * 1_000_000) / RATE)).toBeLessThanOrEqual(1);
    expect(c.resyncs).toBe(0);
  });

  it('a stalled window: silence covers the gap, the late blocks of that time are dropped, nothing goes backwards (QA1 #2)', () => {
    const c = new AudioClock(RATE, 0);
    const t = track(c);
    let arrival = 0;
    for (let i = 0; i < 50; i++) t.block((arrival += BLOCK_MS));
    // The window stalls for 500 ms: blocks are captured but not delivered; the worker fills silence.
    const stallEnd = arrival + 500;
    t.silence(arrival + 320);
    t.silence(stallEnd);
    // The held-back blocks (500 ms worth) arrive at once, then delivery is regular again.
    const held = Math.floor(500 / BLOCK_MS);
    const kept = [];
    for (let i = 0; i < held; i++) kept.push(t.block(stallEnd + 1));
    expect(kept.filter((p) => p === null).length).toBeGreaterThanOrEqual(held - 2);
    let after = stallEnd + 1;
    for (let i = 0; i < 100; i++) t.block((after += BLOCK_MS));
    expect(contiguous(t.spans)).toBe(true);
    // The track stays on the wall clock: its end is where the last block was captured.
    const last = t.spans[t.spans.length - 1]!;
    expect(Math.abs(last.to / 1000 - after)).toBeLessThan(BLOCK_MS + 2);
    expect(c.resyncs).toBe(0);
  });

  it('a device clock running fast drops samples to stay on the wall clock instead of stepping back (QA1 #2)', () => {
    // 1000 ppm fast (exaggerated so the test is short): a block of 1024 samples every 21.312 ms.
    const c = new AudioClock(RATE, 0);
    const t = track(c);
    let arrival = 0;
    for (let i = 0; i < 6000; i++) t.block((arrival += BLOCK_MS / 1.001));
    expect(contiguous(t.spans)).toBe(true);
    expect(c.dropped).toBeGreaterThan(0);
    // Never further ahead of the wall clock than the tolerance (plus a block).
    const last = t.spans[t.spans.length - 1]!;
    expect(last.to / 1000 - arrival).toBeLessThan(AUDIO_AHEAD_MS + BLOCK_MS);
  });

  it('moves forward only after a lag lasting AUDIO_LAG_WINDOW_MS, filling the hole with silence', () => {
    const c = new AudioClock(RATE, 0);
    const t = track(c);
    let arrival = 0;
    for (let i = 0; i < 10; i++) t.block((arrival += BLOCK_MS));
    // The source stops producing for 2 s and comes back (no silence was inserted meanwhile).
    arrival += 2000;
    const first = t.block(arrival)!;
    expect(first.gap).toBeNull();
    expect(c.resyncs).toBe(0);
    for (let i = 0; i < Math.ceil(AUDIO_LAG_WINDOW_MS / BLOCK_MS) + 1; i++) t.block((arrival += BLOCK_MS));
    expect(c.resyncs).toBe(1);
    expect(contiguous(t.spans)).toBe(true);
    expect(t.spans.some((s) => !s.real && s.to - s.from >= 100_000)).toBe(true);
    const last = t.spans[t.spans.length - 1]!;
    expect(Math.abs(last.to / 1000 - arrival)).toBeLessThan(AUDIO_RESYNC_MS);
  });

  it('a burst of late blocks never moves the clock forward (AUDIO_RESYNC_MS is about lasting lags)', () => {
    const c = new AudioClock(RATE, 0);
    let arrival = 0;
    for (let i = 0; i < 10; i++) c.place((arrival += BLOCK_MS), BLOCK);
    // Held back by 400 ms, then delivered at once (no silence inserted: shorter than the gap rule).
    const burst = arrival + 400;
    for (let i = 0; i < Math.ceil(400 / BLOCK_MS); i++) c.place(burst + i * 0.1, BLOCK);
    expect(c.resyncs).toBe(0);
    expect(c.dropped).toBe(0);
  });

  it('a restarted source anchors again; silence before the first block starts at the encoding start', () => {
    const c = new AudioClock(RATE, 0, 5000);
    // A continued session clock: nothing before 5 s is handed out.
    expect(c.silence(5100)!.tsUs).toBe(5_000_000);
    const t = track(c);
    t.block(5200);
    c.restart();
    // The microphone comes back 1 s later: its first block anchors again, the hole gets silence.
    const p = t.block(6200)!;
    expect(p.gap).not.toBeNull();
    expect(Math.abs(p.tsUs / 1000 - (6200 - BLOCK_MS))).toBeLessThan(1);
    expect(contiguous(t.spans)).toBe(true);
  });
});
