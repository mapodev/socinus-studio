import { describe, expect, it } from 'vitest';
import { buildSyncPoints, longestIncreasingChain, syncKeyOf, syncPointAt } from './syncPoints';

describe('syncKeyOf', () => {
  it('is the first canon id of the verse, null without one', () => {
    expect(syncKeyOf({ canonIds: [43003016, 43003017] })).toBe(43003016);
    expect(syncKeyOf({ canonIds: [] })).toBeNull();
    expect(syncKeyOf({ canonIds: [Number.NaN] })).toBeNull();
  });
});

describe('longestIncreasingChain', () => {
  it('returns the positions of a longest strictly increasing subsequence', () => {
    expect(longestIncreasingChain([])).toEqual([]);
    expect(longestIncreasingChain([1, 2, 3])).toEqual([0, 1, 2]);
    expect(longestIncreasingChain([3, 2, 1])).toHaveLength(1);
    const values = [0, 1, 7, 8, 9, 2, 3, 4, 5, 6];
    const chain = longestIncreasingChain(values);
    expect(chain.map((i) => values[i])).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('treats equal values as not increasing', () => {
    expect(longestIncreasingChain([1, 1, 1])).toHaveLength(1);
  });
});

describe('buildSyncPoints', () => {
  it('pairs the first verse of each key on both sides', () => {
    const p = buildSyncPoints([10, 11, 11, 12], [10, 11, 12]);
    expect([...p.a]).toEqual([0, 1, 3]);
    expect([...p.b]).toEqual([0, 1, 2]);
    expect(p.candidates).toBe(3);
    expect(p.dropped).toBe(0);
  });

  it('skips verses without a key or without a counterpart', () => {
    const p = buildSyncPoints([1, null, 2, 3], [1, 2, 99, 3]);
    expect([...p.a]).toEqual([0, 2, 3]);
    expect([...p.b]).toEqual([0, 1, 3]);
  });

  it('drops pairs against the order and counts them', () => {
    // B has key 5 before 2..4 (a rearranged chapter): the longer chain 1..4 wins.
    const p = buildSyncPoints([1, 2, 3, 4, 5], [1, 5, 2, 3, 4]);
    expect([...p.a]).toEqual([0, 1, 2, 3]);
    expect([...p.b]).toEqual([0, 2, 3, 4]);
    expect(p.dropped).toBe(1);
  });

  it('finds anchors by binary search', () => {
    const p = buildSyncPoints([1, 2, 3], [0, 1, 2, 3]);
    expect(syncPointAt(p, 'a', 1)).toBe(1);
    expect(syncPointAt(p, 'b', 0)).toBe(-1);
    expect(syncPointAt(p, 'b', 3)).toBe(2);
  });
});
