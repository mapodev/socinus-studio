import { describe, expect, it } from 'vitest';
import type { ChainHit, CrossLink } from '../../ipc/api';
import { activeHit, chainStep, isPair, marksByVerse, moved, otherEnd, pairOfIds, pairOfPassage, parseTarget, passageOfPair, touches } from './model';

const JOHN_1_1 = 43_001_001;
const GEN_1_1 = 1_001_001;

const link = (id: number, from: [number, number], to: [number, number]): CrossLink => ({ id, from, to, kind: '', label: '', note: '', createdAt: 0, updatedAt: 0 });
const hit = (chainId: number, range: [number, number], index = 0, total = 3): ChainHit => ({ chainId, title: `C${chainId}`, memberId: chainId * 10 + index, range, index, total });

describe('own cross references: passages', () => {
  it('accepts passages of one book only', () => {
    expect(isPair([JOHN_1_1, JOHN_1_1 + 2])).toBe(true);
    expect(isPair([43_001_000, 43_001_999])).toBe(true);
    expect(isPair([JOHN_1_1 + 2, JOHN_1_1])).toBe(false);
    expect(isPair([GEN_1_1, JOHN_1_1])).toBe(false);
    expect(isPair([67_001_001, 67_001_001])).toBe(false);
    expect(isPair([43_000_001, 43_000_001])).toBe(false);
    expect(isPair([1.5, 2])).toBe(false);
    expect(isPair([JOHN_1_1])).toBe(false);
  });

  it('turns passages of the link group into pairs and back', () => {
    expect(pairOfPassage({ book: 43, chapter: 3, verse: 16 })).toEqual([43_003_016, 43_003_016]);
    expect(pairOfPassage({ book: 43, chapter: 3, verse: 16, verseTo: 18 })).toEqual([43_003_016, 43_003_018]);
    expect(pairOfPassage({ book: 19, chapter: 23 })).toEqual([19_023_000, 19_023_999]);
    expect(passageOfPair([43_003_016, 43_003_018])).toEqual({ book: 43, chapter: 3, verse: 16, verseTo: 18 });
    expect(passageOfPair([43_003_016, 43_003_016])).toEqual({ book: 43, chapter: 3, verse: 16 });
    expect(passageOfPair([19_023_000, 19_023_999])).toEqual({ book: 19, chapter: 23 });
    expect(passageOfPair([43_003_016, 43_004_002])).toEqual({ book: 43, chapter: 3, verse: 16 });
  });

  it('takes selected verses as one passage', () => {
    expect(pairOfIds([43_003_018, 43_003_016, 43_003_017])).toEqual([43_003_016, 43_003_018]);
    expect(pairOfIds([GEN_1_1, JOHN_1_1])).toEqual([GEN_1_1, GEN_1_1]);
    expect(pairOfIds([])).toBeNull();
  });

  it('reads typed targets in DE, EN and PL', () => {
    expect(parseTarget('Joh 1,1-3', 'de')).toEqual([JOHN_1_1, 43_001_003]);
    expect(parseTarget('John 1:1', 'en')).toEqual([JOHN_1_1, JOHN_1_1]);
    expect(parseTarget('J 1,1', 'pl')).toEqual([JOHN_1_1, JOHN_1_1]);
    expect(parseTarget('Ps 23', 'de')).toEqual([19_023_000, 19_023_999]);
    expect(parseTarget('nonsense', 'en')).toBeNull();
    expect(parseTarget('', 'de')).toBeNull();
  });
});

describe('own cross references: both ends', () => {
  const l = link(1, [JOHN_1_1, JOHN_1_1 + 2], [GEN_1_1, GEN_1_1]);

  it('shows the target from the start and the start from the target', () => {
    expect(touches(l.from, JOHN_1_1 + 1, JOHN_1_1 + 1)).toBe(true);
    expect(otherEnd(l, JOHN_1_1, JOHN_1_1)).toEqual({ range: [GEN_1_1, GEN_1_1], incoming: false });
    expect(otherEnd(l, GEN_1_1, GEN_1_1)).toEqual({ range: [JOHN_1_1, JOHN_1_1 + 2], incoming: true });
  });

  it('marks verses with their links and chains, not whole-chapter links', () => {
    const rows = [1, 2, 3, 4].map((v) => ({ verse: v, canonIds: [43_001_000 + v] }));
    const links = [l, link(2, [43_001_000, 43_001_999], [GEN_1_1, GEN_1_1]), link(3, [GEN_1_1, GEN_1_1], [43_001_003, 43_001_003])];
    const marks = marksByVerse(rows, links, [hit(7, [43_001_004, 43_001_004]), hit(8, [43_001_004, 43_001_004])]);
    expect(marks.get(1)).toEqual({ links: 1, chains: 0 });
    expect(marks.get(3)).toEqual({ links: 2, chains: 0 });
    expect(marks.get(4)).toEqual({ links: 0, chains: 2 });
    expect(marks.has(5)).toBe(false);
    expect(marksByVerse(rows, [], []).size).toBe(0);
  });
});

describe('chains', () => {
  const members = [10, 11, 12].map((id, i) => ({ id, range: [JOHN_1_1 + i, JOHN_1_1 + i] as [number, number], note: '' }));

  it('steps forward and back and stops at the ends', () => {
    expect(chainStep(members, 11, 1)?.id).toBe(12);
    expect(chainStep(members, 11, -1)?.id).toBe(10);
    expect(chainStep(members, 10, -1)).toBeNull();
    expect(chainStep(members, 12, 1)).toBeNull();
    expect(chainStep(members, 99, 1)).toBeNull();
  });

  it('moves a passage up or down', () => {
    expect(moved([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    expect(moved([1, 2, 3], 1, 1)).toEqual([1, 3, 2]);
    expect(moved([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moved([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });

  it('keeps the chain being walked', () => {
    const hits = [hit(1, [JOHN_1_1, JOHN_1_1]), hit(2, [JOHN_1_1, JOHN_1_1])];
    expect(activeHit(hits, 2)?.chainId).toBe(2);
    expect(activeHit(hits, null)?.chainId).toBe(1);
    expect(activeHit(hits, 99)?.chainId).toBe(1);
    expect(activeHit([], 1)).toBeNull();
  });
});
