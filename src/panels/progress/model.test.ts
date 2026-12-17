import { describe, expect, it } from 'vitest';
import type { PlanProgress } from '../../ipc/api';
import { PLANS, type ReadingPlan } from '../plans/plans';
import {
  bookOfName,
  buildGrid,
  chaptersLabel,
  chaptersOfDay,
  chaptersOfReading,
  chaptersOfText,
  heatLevel,
  percent,
  periodRange,
  planDaysToCount,
  tzOffsetMin,
} from './model';

describe('coverage grid', () => {
  it('has the 66 books with every KJV chapter and totals per testament', () => {
    const g = buildGrid([]);
    expect(g.books).toHaveLength(66);
    expect(g.books[18]!.chapters).toHaveLength(150);
    expect(g.ot).toEqual({ read: 0, total: 929 });
    expect(g.nt).toEqual({ read: 0, total: 260 });
    expect(g.all).toEqual({ read: 0, total: 1189 });
    expect(g.books.every((b) => b.chapters.every((c) => c.level === 0 && c.count === 0))).toBe(true);
  });

  it('places counts, last times and heat levels', () => {
    const g = buildGrid([
      { book: 1, chapter: 1, count: 1, lastAt: 10 },
      { book: 1, chapter: 2, count: 5, lastAt: 20 },
      { book: 43, chapter: 3, count: 9, lastAt: 30 },
    ]);
    expect(g.max).toBe(9);
    expect(g.books[0]!.read).toBe(2);
    expect(g.books[0]!.chapters[1]).toEqual({ chapter: 2, count: 5, lastAt: 20, level: 3 });
    expect(g.books[42]!.chapters[2]!.level).toBe(4);
    expect(g.ot.read).toBe(2);
    expect(g.nt.read).toBe(1);
    expect(percent(g.all)).toBe(0);
    expect(percent({ read: 1188, total: 1189 })).toBe(99);
    expect(percent({ read: 0, total: 0 })).toBe(0);
  });

  it('heat levels: unread, once, then quarters', () => {
    expect([0, 1, 2, 5, 9].map((n) => heatLevel(n, 9))).toEqual([0, 1, 2, 3, 4]);
    expect(heatLevel(1, 1)).toBe(1);
    expect(heatLevel(3, 3)).toBe(4);
  });
});

describe('periods', () => {
  it('all time, this year and the last 30 days', () => {
    const now = new Date(2026, 11, 16, 12);
    expect(periodRange('all', now)).toEqual({ from: null, to: null });
    expect(periodRange('year', now)).toEqual({ from: new Date(2026, 0, 1).getTime(), to: null });
    expect(periodRange('days30', now)).toEqual({ from: now.getTime() - 30 * 86_400_000, to: null });
    expect(Number.isInteger(tzOffsetMin(now))).toBe(true);
  });
});

describe('typed passages', () => {
  it('reads ranges, single chapters and whole books in every UI language', () => {
    expect(chaptersOfText('1Mo 1-3', 'de')).toEqual([1, 2, 3].map((c) => ({ book: 1, chapter: c })));
    expect(chaptersOfText('Gen 1-3', 'en')).toEqual([1, 2, 3].map((c) => ({ book: 1, chapter: c })));
    expect(chaptersOfText('Rdz 1-3', 'pl')).toEqual([1, 2, 3].map((c) => ({ book: 1, chapter: c })));
    expect(chaptersOfText('Joh 3,16', 'de')).toEqual([{ book: 43, chapter: 3 }]);
    expect(chaptersOfText('Ps', 'de')).toHaveLength(150);
    expect(chaptersOfText('Römer', 'de')).toHaveLength(16);
    expect(chaptersOfText('Jude', 'en')).toEqual([{ book: 65, chapter: 1 }]);
    expect(chaptersOfText('Rom 8; Rom 8; Ps 23', 'en')).toEqual([{ book: 45, chapter: 8 }, { book: 19, chapter: 23 }]);
  });

  it('refuses what is no passage', () => {
    expect(chaptersOfText('', 'de')).toBeNull();
    expect(chaptersOfText('hallo welt', 'de')).toBeNull();
    expect(chaptersOfText('Rom 8; xyz', 'en')).toBeNull();
    expect(bookOfName('Psalmen')).toBe(19);
    expect(bookOfName('1. Mose')).toBe(1);
    expect(bookOfName('Nope')).toBeNull();
  });

  it('labels a chapter list', () => {
    expect(chaptersLabel([{ book: 1, chapter: 1 }], 'en')).toBe('Gen 1');
    expect(chaptersLabel([{ book: 1, chapter: 1 }, { book: 1, chapter: 3 }], 'de')).toBe('1Mo 1–3');
    expect(chaptersLabel([{ book: 1, chapter: 50 }, { book: 2, chapter: 1 }], 'en')).toBe('Gen 50 – Exod 1');
    expect(chaptersLabel([], 'en')).toBe('');
  });
});

describe('reading plans', () => {
  it('a reading counts the chapters it reads to their end', () => {
    expect(chaptersOfReading([1_001_000, 1_002_999])).toEqual([{ book: 1, chapter: 1 }, { book: 1, chapter: 2 }]);
    // Psalm 119 split over two days: the first half does not finish it, the second does.
    expect(chaptersOfReading([19_119_001, 19_119_088])).toEqual([]);
    expect(chaptersOfReading([19_119_089, 19_119_176])).toEqual([{ book: 19, chapter: 119 }]);
    expect(chaptersOfReading([43_003_016, 43_003_016])).toEqual([]);
  });

  it('days are deduplicated and ticked days are collected per known plan', () => {
    expect(chaptersOfDay({ readings: [[1_001_000, 1_001_999], [1_001_000, 1_002_999]] })).toEqual([{ book: 1, chapter: 1 }, { book: 1, chapter: 2 }]);
    const plan: ReadingPlan = {
      id: 'p',
      title: { de: 'P', en: 'P', pl: 'P' },
      description: { de: '', en: '', pl: '' },
      days: [
        { day: 1, readings: [[40_001_000, 40_001_999]], verses: 25 },
        { day: 2, readings: [[19_119_001, 19_119_088]], verses: 88 },
      ],
    };
    const progress: PlanProgress[] = [
      { planId: 'p', startDay: 1, active: true, completed: [{ day: 1, completedAt: 5 }, { day: 2, completedAt: 6 }, { day: 9, completedAt: 7 }] },
      { planId: 'unknown', startDay: 1, active: true, completed: [{ day: 1, completedAt: 5 }] },
    ];
    expect(planDaysToCount(progress, [plan])).toEqual([{ planId: 'p', day: 1, chapters: [{ book: 40, chapter: 1 }] }]);
  });
});

describe('bundled plan days (the MCP server counts the same: src-tauri/src/mcp/study.rs)', () => {
  const day = (id: string, n: number) => chaptersOfDay(PLANS.find((p) => p.id === id)!.days[n - 1]!);
  it('day 1 of "Bible in a year" finishes Genesis 1–3; Psalm 119 counts on the day that finishes it', () => {
    expect(day('bible-year', 1)).toEqual([1, 2, 3].map((chapter) => ({ book: 1, chapter })));
    expect(day('bible-year', 187)).not.toContainEqual({ book: 19, chapter: 119 });
    expect(day('bible-year', 188)).toContainEqual({ book: 19, chapter: 119 });
  });
});
