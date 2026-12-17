import { describe, expect, it } from 'vitest';
import { HeightCache, fixedWindow, rowAt, rowOffsets, sameKeys, scrollToReveal, variableWindow } from './windowing';

describe('fixedWindow', () => {
  it('renders the visible rows plus overscan', () => {
    // Rows 10..19 visible (300 px at 30 px from 300 px), 6 extra on each side.
    expect(fixedWindow(1000, 30, 300, 300, 6)).toEqual({ first: 4, last: 26 });
  });

  it('clamps at both ends', () => {
    expect(fixedWindow(5, 30, 0, 300, 6)).toEqual({ first: 0, last: 5 });
    expect(fixedWindow(100, 30, 2970, 300, 6)).toEqual({ first: 93, last: 100 });
  });

  it('handles empty lists, a hidden viewport and overscrolled positions', () => {
    expect(fixedWindow(0, 30, 0, 300, 6)).toEqual({ first: 0, last: 0 });
    expect(fixedWindow(100, 30, 0, 0, 2)).toEqual({ first: 0, last: 2 });
    const far = fixedWindow(10, 30, 100_000, 300, 2);
    expect(far.first).toBeLessThanOrEqual(far.last);
    expect(far.last).toBeLessThanOrEqual(10);
    expect(fixedWindow(10, 30, -50, 60, 0)).toEqual({ first: 0, last: 2 });
  });

  it('never renders more than the viewport allows, however long the list', () => {
    const w = fixedWindow(1_000_000, 66, 33_000_000, 900, 6);
    expect(w.last - w.first).toBeLessThanOrEqual(Math.ceil(900 / 66) + 1 + 12);
  });
});

describe('rowOffsets / rowAt', () => {
  it('sums measured heights and uses the estimate for unknown ones', () => {
    const o = rowOffsets([10, undefined, 30, 0], 20);
    expect(Array.from(o)).toEqual([0, 10, 30, 60, 80]);
  });

  it('finds the row containing a pixel', () => {
    const o = rowOffsets([10, 20, 30], 99);
    expect(rowAt(o, -5)).toBe(0);
    expect(rowAt(o, 0)).toBe(0);
    expect(rowAt(o, 9.9)).toBe(0);
    expect(rowAt(o, 10)).toBe(1);
    expect(rowAt(o, 29)).toBe(1);
    expect(rowAt(o, 30)).toBe(2);
    expect(rowAt(o, 1000)).toBe(2);
    expect(rowAt(rowOffsets([], 10), 50)).toBe(0);
  });
});

describe('variableWindow', () => {
  const heights = [100, 20, 20, 20, 300, 20, 20, 20, 20, 20];
  const o = rowOffsets(heights, 20);

  it('covers exactly the intersecting rows without overscan', () => {
    // Pixels 110..150: rows 1 (100..120), 2 (120..140), 3 (140..160).
    expect(variableWindow(o, 110, 40, 0)).toEqual({ first: 1, last: 4 });
    // Viewport ending exactly on a row boundary does not include the next row.
    expect(variableWindow(o, 100, 40, 0)).toEqual({ first: 1, last: 3 });
    // Inside the tall row only.
    expect(variableWindow(o, 200, 100, 0)).toEqual({ first: 4, last: 5 });
  });

  it('adds overscan and clamps', () => {
    expect(variableWindow(o, 110, 40, 2)).toEqual({ first: 0, last: 6 });
    expect(variableWindow(o, 10_000, 500, 3)).toEqual({ first: 6, last: 10 });
    expect(variableWindow(rowOffsets([], 10), 0, 100, 3)).toEqual({ first: 0, last: 0 });
  });

  it('stays small for long lists of estimated rows', () => {
    const big = rowOffsets(new Array<number | undefined>(50_000).fill(undefined), 48);
    const w = variableWindow(big, 24 * 48 * 1000, 960, 4);
    expect(w.first).toBe(24_000 - 4);
    expect(w.last - w.first).toBe(20 + 8);
  });
});

describe('scrollToReveal', () => {
  it('keeps the position when the row is visible', () => {
    expect(scrollToReveal(120, 20, 100, 200)).toBe(100);
  });
  it('scrolls up or down to the nearest edge', () => {
    expect(scrollToReveal(50, 20, 100, 200)).toBe(50);
    expect(scrollToReveal(400, 20, 100, 200)).toBe(220);
  });
  it('aligns to the top on request', () => {
    expect(scrollToReveal(400, 20, 100, 200, 'start')).toBe(400);
    expect(scrollToReveal(-3, 20, 100, 200, 'start')).toBe(0);
  });
});

describe('HeightCache', () => {
  it('assumes the measured average for rows not measured yet', () => {
    const c = new HeightCache();
    expect(c.estimate(160)).toBe(160);
    expect(c.set('a', 60)).toBe(true);
    expect(c.set('b', 40)).toBe(true);
    expect(c.estimate(160)).toBe(50);
    // A re-measured row replaces its old height in the average.
    expect(c.set('a', 60)).toBe(false);
    expect(c.set('a', 80)).toBe(true);
    expect(c.estimate(160)).toBe(60);
    // Hidden rows (height 0) are not measurements.
    expect(c.set('c', 0)).toBe(false);
    expect(c.size).toBe(2);
    c.clear();
    expect(c.estimate(160)).toBe(160);
    expect(c.get('a')).toBeUndefined();
  });

  it('keeps the scroll height near the real one after the first screen (2,000 rows of 60 px, estimate 160)', () => {
    const c = new HeightCache();
    for (let i = 0; i < 20; i += 1) c.set(i, 60);
    const heights = Array.from({ length: 2000 }, (_, i) => c.get(i));
    expect(rowOffsets(heights, c.estimate(160))[2000]).toBe(120_000);
    expect(rowOffsets(heights, 160)[2000]).toBe(20 * 60 + 1980 * 160);
  });
});

describe('sameKeys', () => {
  it('keeps the previous array for the same keys', () => {
    const prev = ['a', 'b'];
    expect(sameKeys(prev, ['a', 'b'])).toBe(prev);
    const next = ['a', 'c'];
    expect(sameKeys(prev, next)).toBe(next);
    expect(sameKeys(null, next)).toBe(next);
    expect(sameKeys(prev, ['a'])).not.toBe(prev);
  });
});
