import { afterEach, describe, expect, it } from 'vitest';
import type { HistoryEntry } from '../../ipc/api';
import type { BookmarkEntry } from '../../ipc/bookmarks';
import { filterBookmarks, groupByDay, localDay, moveBefore, moveBy, sortBookmarks } from './model';

const bm = (id: number, canon: number, createdAt: number, position: number, categoryId: number | null = null, label = '', note = ''): BookmarkEntry => ({
  id,
  anchor: { type: 'bible', version: null, canonFrom: canon, canonTo: canon },
  label,
  note,
  createdAt,
  position,
  categoryId,
});

const work = (id: number, slug: string, block: number): BookmarkEntry => ({
  ...bm(id, 0, 0, id),
  anchor: { type: 'work', workSlug: slug, lang: 'de', blockId: block, charStart: 0, charEnd: 5 },
});

const visit = (id: number, visitedAt: number): HistoryEntry => ({ id, visitedAt, anchor: { type: 'bible', version: null, canonFrom: 1_001_000, canonTo: 1_001_999 } });

describe('sortBookmarks', () => {
  const list = [bm(1, 43_003_016, 300, 2), bm(2, 1_001_001, 100, 3), work(3, 'catechism', 4), bm(4, 45_008_028, 200, 1), work(5, 'catechism', 2)];

  it('sorts in canon order with works after the Bible', () => {
    expect(sortBookmarks(list, 'canon').map((b) => b.id)).toEqual([2, 1, 4, 5, 3]);
  });

  it('sorts by date (newest first) and manually', () => {
    expect(sortBookmarks(list, 'date').map((b) => b.id)).toEqual([1, 4, 2, 5, 3]); // equal times: newer id first
    expect(sortBookmarks(list, 'manual').map((b) => b.id)).toEqual([4, 1, 2, 3, 5]);
  });
});

describe('filterBookmarks', () => {
  const list = [bm(1, 43_003_016, 0, 1, 7, 'Liebe Gottes'), bm(2, 1_001_001, 0, 2, null, '', 'Predigt Sonntag'), bm(3, 45_008_028, 0, 3, 8)];
  const refOf = (b: BookmarkEntry) => (b.id === 1 ? 'Joh 3,16' : b.id === 2 ? '1Mo 1,1' : 'Röm 8,28');

  it('filters by category and by missing category', () => {
    expect(filterBookmarks(list, { kind: 'all' }, '', refOf).map((b) => b.id)).toEqual([1, 2, 3]);
    expect(filterBookmarks(list, { kind: 'category', id: 8 }, '', refOf).map((b) => b.id)).toEqual([3]);
    expect(filterBookmarks(list, { kind: 'none' }, '', refOf).map((b) => b.id)).toEqual([2]);
  });

  it('matches reference, label and note, every word, case-insensitive', () => {
    expect(filterBookmarks(list, { kind: 'all' }, 'röm', refOf).map((b) => b.id)).toEqual([3]);
    expect(filterBookmarks(list, { kind: 'all' }, 'LIEBE joh', refOf).map((b) => b.id)).toEqual([1]);
    expect(filterBookmarks(list, { kind: 'all' }, 'sonntag', refOf).map((b) => b.id)).toEqual([2]);
    expect(filterBookmarks(list, { kind: 'all' }, 'liebe röm', refOf)).toEqual([]);
    expect(filterBookmarks(list, { kind: 'category', id: 7 }, 'sonntag', refOf)).toEqual([]);
  });
});

describe('moveBefore', () => {
  it('moves one or several ids before a target or to the end', () => {
    expect(moveBefore([1, 2, 3, 4], [4], 2)).toEqual([1, 4, 2, 3]);
    expect(moveBefore([1, 2, 3, 4], [1, 3], null)).toEqual([2, 4, 1, 3]);
    expect(moveBefore([1, 2, 3, 4], [3, 1], 2)).toEqual([1, 3, 2, 4]);
  });
});

describe('moveBy', () => {
  it('moves a row or a block one step and stops at the ends', () => {
    expect(moveBy([1, 2, 3, 4], [3], -1)).toEqual([1, 3, 2, 4]);
    expect(moveBy([1, 2, 3, 4], [2], 1)).toEqual([1, 3, 2, 4]);
    expect(moveBy([1, 2, 3, 4], [3], 1)).toEqual([1, 2, 4, 3]);
    expect(moveBy([1, 2, 3, 4], [2, 3], -1)).toEqual([2, 3, 1, 4]);
    expect(moveBy([1, 2, 3, 4], [1], -1)).toEqual([1, 2, 3, 4]);
    expect(moveBy([1, 2, 3, 4], [4], 1)).toEqual([1, 2, 3, 4]);
    expect(moveBy([1, 2, 3, 4], [9], 1)).toEqual([1, 2, 3, 4]);
  });
});

describe('groupByDay', () => {
  const original = process.env.TZ;
  afterEach(() => {
    process.env.TZ = original;
  });

  it('splits at local midnight, not at UTC midnight (Berlin)', () => {
    process.env.TZ = 'Europe/Berlin';
    // 2026-12-08 23:30 UTC is already 2026-12-09 00:30 in Berlin.
    const now = Date.UTC(2026, 11, 9, 10, 0);
    const lateUtc = Date.UTC(2026, 11, 8, 23, 30);
    const earlier = Date.UTC(2026, 11, 8, 22, 30); // 23:30 Berlin, still Dec 8
    const groups = groupByDay([visit(1, lateUtc), visit(2, earlier), visit(3, Date.UTC(2026, 11, 1, 12, 0))], now);
    expect(groups.map((g) => [g.day, g.ago, g.entries.map((e) => e.id)])).toEqual([
      ['2026-12-09', 0, [1]],
      ['2026-12-08', 1, [2]],
      ['2026-12-01', 8, [3]],
    ]);
  });

  it('splits at local midnight west of UTC (Los Angeles)', () => {
    process.env.TZ = 'America/Los_Angeles';
    // 2026-12-09 05:00 UTC is 2026-12-08 21:00 in Los Angeles.
    const at = Date.UTC(2026, 11, 9, 5, 0);
    expect(localDay(at)).toBe('2026-12-08');
    const groups = groupByDay([visit(1, at), visit(2, Date.UTC(2026, 11, 9, 9, 0))], Date.UTC(2026, 11, 9, 20, 0));
    expect(groups.map((g) => [g.day, g.ago])).toEqual([
      ['2026-12-09', 0],
      ['2026-12-08', 1],
    ]);
  });

  it('counts calendar days across a daylight-saving change', () => {
    process.env.TZ = 'Europe/Berlin';
    // Clocks go forward on 2027-03-28: Saturday 23:30 CET to Monday 00:00 CEST is 2 calendar days.
    const groups = groupByDay([visit(1, Date.UTC(2027, 2, 27, 22, 30))], Date.UTC(2027, 2, 28, 22, 0));
    expect(groups[0]).toMatchObject({ day: '2027-03-27', ago: 2 });
  });
});
