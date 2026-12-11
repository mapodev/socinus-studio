import { describe, expect, it } from 'vitest';
import { Recent, requestKey, sameGloss, sortByRarity } from './model';

describe('instant details model', () => {
  it('asks per verse only for Old Testament words', () => {
    const nt = { testament: 'NT' as const, strong: 3056, srcWordId: 5 };
    const ot = { testament: 'OT' as const, strong: 430, srcWordId: null };
    expect(requestKey(nt, 43_001_001, 'de')).toBe(requestKey(nt, 43_001_002, 'de'));
    expect(requestKey(ot, 1_001_001, 'de')).not.toBe(requestKey(ot, 1_001_002, 'de'));
    expect(requestKey(nt, null, 'de')).not.toBe(requestKey(nt, null, 'en'));
  });

  it('keeps the most recently used entries', () => {
    const r = new Recent<number>(2);
    r.set('a', 1);
    r.set('b', 2);
    expect(r.get('a')).toBe(1);
    r.set('c', 3);
    expect(r.get('b')).toBeUndefined();
    expect(r.get('a')).toBe(1);
    expect(r.size).toBe(2);
  });

  it('compares glosses loosely', () => {
    expect(sameGloss('Wort,', 'Wort')).toBe(true);
    expect(sameGloss('der', 'der, die, das')).toBe(true);
    expect(sameGloss('word', 'speech')).toBe(false);
  });

  it('puts the rarest lemma first', () => {
    const rows = [{ word: { occurrences: 20000 } }, undefined, { word: { occurrences: 330 } }, { word: null }];
    expect(sortByRarity(rows).map((r) => r?.word?.occurrences ?? null)).toEqual([330, 20000, null, null]);
  });
});
