import { describe, expect, it } from 'vitest';
import { canonOfPassage, heatByVerse, heatLevel, hitMeta, railMode, RAIL_MIN_PANEL_WIDTH } from './rail';

describe('context rail helpers', () => {
  it('maps the number of citing works to five heat levels', () => {
    expect([0, 1, 2, 3, 7, 8, 14, 15, 40].map(heatLevel)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it('indexes heat by local verse', () => {
    const m = heatByVerse([
      { verse: 1, works: 20, refs: 44 },
      { verse: 14, works: 9, refs: 12 },
    ]);
    expect(m.get(14)?.works).toBe(9);
    expect(m.has(2)).toBe(false);
  });

  it('docks only in wide panels and overlays in narrow ones on request', () => {
    expect(railMode(true, RAIL_MIN_PANEL_WIDTH, false)).toBe('docked');
    expect(railMode(false, 1200, true)).toBe('hidden');
    expect(railMode(true, RAIL_MIN_PANEL_WIDTH - 1, false)).toBe('hidden');
    expect(railMode(true, 600, true)).toBe('overlay');
    expect(railMode(false, 600, true)).toBe('overlay');
  });

  it('takes the first verse of a passage', () => {
    expect(canonOfPassage({ book: 43, chapter: 8, verse: 58, verseTo: 59 })).toBe(43008058);
    expect(canonOfPassage({ book: 43, chapter: 1 })).toBeNull();
    expect(canonOfPassage(null)).toBeNull();
  });

  it('joins author, work and section without empty parts', () => {
    expect(hitMeta({ workAuthor: 'Fausto Sozzini', workTitle: 'Gegen Wujek', sectionTitle: ' ' })).toBe('Fausto Sozzini · Gegen Wujek');
    expect(hitMeta({ workAuthor: null, workTitle: 'Rakower Katechismus', sectionTitle: 'Vom Weg des Heils' })).toBe(
      'Rakower Katechismus · Vom Weg des Heils',
    );
  });
});
