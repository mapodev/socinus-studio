import { describe, expect, it } from 'vitest';
import { arcPath, arcWidth, bookAxis, dotRadius, heatPercent, heatStep, HEAT_STEPS, layoutDots, sortWithinGroups } from './layout';

const all = Array.from({ length: 66 }, (_, i) => ({ book: i + 1, value: i + 1 }));

describe('dot layout (books explorer)', () => {
  it('area is proportional to the value', () => {
    const r1 = dotRadius(100, 400, 20);
    const r2 = dotRadius(400, 400, 20);
    expect(r2).toBe(20);
    expect((r1 * r1) / (r2 * r2)).toBeCloseTo(0.25);
    expect(dotRadius(0, 400, 20)).toBeGreaterThan(0);
  });

  it('places all 66 books in ten group rows without overlap', () => {
    const lay = layoutDots(all, 600, 20);
    expect(lay.dots).toHaveLength(66);
    expect(lay.rows).toHaveLength(10);
    expect(lay.rows[0]?.group).toBe('law');
    expect(lay.rows[9]?.group).toBe('revelation');
    lay.rows.slice(1).forEach((r, i) => expect(r.y).toBeGreaterThanOrEqual(lay.rows[i]!.y + lay.rows[i]!.height));
    const seen = new Set(lay.dots.map((d) => `${d.cx},${d.cy}`));
    expect(seen.size).toBe(66);
    for (const d of lay.dots) {
      expect(d.cx + d.r).toBeLessThanOrEqual(600);
      expect(d.cy + d.r).toBeLessThanOrEqual(lay.height);
    }
  });

  it('wraps long groups on narrow widths', () => {
    const narrow = layoutDots(all, 200, 20);
    const pauline = narrow.rows.find((r) => r.group === 'pauline')!;
    const wide = layoutDots(all, 2000, 20).rows.find((r) => r.group === 'pauline')!;
    expect(pauline.height).toBeGreaterThan(wide.height);
  });

  it('sorting by value keeps groups but orders books inside them', () => {
    const sorted = sortWithinGroups(all, 'value');
    const lay = layoutDots(sorted, 2000, 20);
    const law = lay.dots.filter((d) => d.group === 'law').sort((a, b) => a.cx - b.cx);
    expect(law.map((d) => d.book)).toEqual([5, 4, 3, 2, 1]);
    expect(sortWithinGroups(sorted, 'canon')[0]?.book).toBe(1);
  });
});

describe('heat steps (intertext matrix)', () => {
  it('maps counts to log steps', () => {
    expect(heatStep(0, 100)).toBe(0);
    expect(heatStep(1, 100)).toBe(1);
    expect(heatStep(100, 100)).toBe(HEAT_STEPS);
    expect(heatStep(10, 100)).toBeLessThan(heatStep(50, 100));
    expect(heatStep(1, 1)).toBe(HEAT_STEPS);
  });

  it('percentages grow with the step', () => {
    expect(heatPercent(0)).toBe(0);
    const ps = [1, 2, 3, 4, 5].map(heatPercent);
    expect(ps[0]).toBe(12);
    expect(ps[4]).toBe(88);
    expect([...ps].sort((a, b) => a - b)).toEqual(ps);
  });
});

describe('arc diagram (OT ↔ NT)', () => {
  it('spaces books evenly with a testament gap', () => {
    const ax = bookAxis(700, 16, 18);
    expect(ax.get(1)).toBe(16);
    expect(ax.get(66)).toBeCloseTo(700 - 16);
    const step = ax.get(2)! - ax.get(1)!;
    expect(ax.get(40)! - ax.get(39)!).toBeCloseTo(step + 18);
  });

  it('draws a semicircle independent of direction', () => {
    expect(arcPath(10, 110, 200)).toBe('M 10 200 A 50 50 0 0 1 110 200');
    expect(arcPath(110, 10, 200)).toBe(arcPath(10, 110, 200));
  });

  it('stroke width grows with the square root', () => {
    expect(arcWidth(100, 100, 8)).toBe(8);
    expect(arcWidth(25, 100, 8)).toBe(4);
    expect(arcWidth(0, 100, 8)).toBe(0.6);
  });
});
