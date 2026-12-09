import { describe, expect, it } from 'vitest';
import { donutArcs } from './chartModel';
import { layoutRingLabels, ringText } from './ringLabels';
import { markedParts, MAX_WITH, toggleIncluded } from './variantModel';
import { plural } from './variantTexts';

describe('layoutRingLabels', () => {
  const slices = [40, 20, 12, 8, 6, 5, 4, 3, 1, 1].map((n, i) => ({ key: String(i), n }));
  const arcs = donutArcs(slices, 300, 150, 58, 92);
  const labels = layoutRingLabels(arcs, { cx: 300, cy: 150, r: 92 });

  it('labels wide slices on their own side, skips slivers', () => {
    expect(labels.length).toBeGreaterThan(4);
    // The two 1 % slivers (0.063 rad) stay unlabelled.
    expect(labels.some((l) => l.index === 8 || l.index === 9)).toBe(false);
    for (const l of labels) {
      const mid = (arcs[l.index]!.a0 + arcs[l.index]!.a1) / 2;
      expect(l.side).toBe(Math.sin(mid) >= 0 ? 'right' : 'left');
      expect(l.side === 'right' ? l.x > 300 + 92 : l.x < 300 - 92).toBe(true);
    }
  });

  it('keeps labels on one side apart and inside the band', () => {
    for (const side of ['left', 'right'] as const) {
      const ys = labels.filter((l) => l.side === side).map((l) => l.y).sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(15 - 1e-9);
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(150 - 92 - 15 - 1e-9);
        expect(y).toBeLessThanOrEqual(150 + 92 + 15 + 1e-9);
      }
    }
  });

  it('crowded sides still keep the gap', () => {
    const many = donutArcs(Array.from({ length: 24 }, (_, i) => ({ key: String(i), n: 1 })), 0, 0, 10, 20);
    const ls = layoutRingLabels(many, { cx: 0, cy: 0, r: 20, gap: 4, minSweep: 0, max: 24 });
    expect(ls).toHaveLength(24);
    const right = ls.filter((l) => l.side === 'right').map((l) => l.y).sort((a, b) => a - b);
    for (let i = 1; i < right.length; i++) expect(right[i]! - right[i - 1]!).toBeGreaterThanOrEqual(4 - 1e-9);
  });

  it('takes on a crowded side only as many labels as fit into the band, the widest first', () => {
    const sizes = Array.from({ length: 24 }, (_, i) => 24 - i);
    const crowded = donutArcs(sizes.map((n, i) => ({ key: String(i), n })), 0, 0, 10, 20);
    const ls = layoutRingLabels(crowded, { cx: 0, cy: 0, r: 20, gap: 10, minSweep: 0, max: 24 });
    // Band 20 + 10 above and below = 60 → 7 labels per side at 10 apart.
    for (const side of ['left', 'right'] as const) {
      const mine = ls.filter((l) => l.side === side);
      expect(mine.length).toBeLessThanOrEqual(7);
      const ys = mine.map((l) => l.y).sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(10 - 1e-9);
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(-30 - 1e-9);
        expect(y).toBeLessThanOrEqual(30 + 1e-9);
      }
    }
    // The widest slice of each side is labelled.
    expect(ls.some((l) => l.index === 0)).toBe(true);
  });

  it('shortens long labels to a width', () => {
    // No canvas in the test environment: 0.58 em per character (10 px → 5.8 px).
    const font = '500 10px sans-serif';
    expect(ringText('herabgekommen', 200, font)).toBe('herabgekommen');
    expect(ringText('hinabgestiegen und hinaufgegangen', 70, font)).toBe('hinabgestie…');
    expect(ringText('abc', 1, font)).toBe('…');
  });
});

describe('variant helpers', () => {
  it('picks plural forms by language', () => {
    expect(plural('k', 1, 'de')).toBe('k.one');
    expect(plural('k', 2, 'en')).toBe('k.other');
    expect(plural('k', 3, 'pl')).toBe('k.few');
    expect(plural('k', 5, 'pl')).toBe('k.many');
    expect(plural('k', 22, 'pl')).toBe('k.few');
  });

  it('marks UTF-16 ranges, merging overlaps', () => {
    expect(markedParts('Und er kam herab.', [[7, 10]])).toEqual([
      { text: 'Und er ', mark: false },
      { text: 'kam', mark: true },
      { text: ' herab.', mark: false },
    ]);
    // Touching ranges become one mark.
    expect(markedParts('abcdef', [[3, 5], [0, 2], [1, 3]]).map((p) => [p.text, p.mark])).toEqual([
      ['abcde', true],
      ['f', false],
    ]);
    expect(markedParts('abc', [[5, 9]])).toEqual([{ text: 'abc', mark: false }]);
    expect(markedParts('', [])).toEqual([{ text: '', mark: false }]);
  });

  it('toggles included related words up to the limit', () => {
    expect(toggleIncluded([], 305)).toEqual([305]);
    expect(toggleIncluded([305, 939], 305)).toEqual([939]);
    const full = Array.from({ length: MAX_WITH }, (_, i) => i + 1);
    expect(toggleIncluded(full, 99)).toEqual(full);
  });
});
