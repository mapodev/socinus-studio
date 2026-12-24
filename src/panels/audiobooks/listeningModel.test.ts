import { describe, expect, it } from 'vitest';
import { barHeights, barLabel, barTitle, canShift, cursorOf, labelEvery, milestoneProgress, navigable, pageTitle, shift, viewOf } from './listeningModel';

describe('listening statistics view', () => {
  it('asks Rust for the app’s periods', () => {
    const c = cursorOf('2026-12-21');
    expect(c).toEqual({ year: 2026, month: 12 });
    expect(viewOf('week', c)).toEqual({ period: 'days', count: 7 });
    expect(viewOf('days30', c)).toEqual({ period: 'days', count: 30 });
    expect(viewOf('month', c)).toEqual({
      period: 'month',
      year: 2026,
      month: 12,
    });
    expect(viewOf('year', c)).toEqual({ period: 'year', year: 2026 });
    expect(viewOf('total', c)).toEqual({ period: 'total' });
    expect(cursorOf('kaputt')).toEqual({ year: 1970, month: 1 });
  });

  it('moves between months and years, never past today or before the first listening day', () => {
    expect(shift('month', { year: 2026, month: 1 }, -1)).toEqual({
      year: 2025,
      month: 12,
    });
    expect(shift('month', { year: 2025, month: 12 }, 1)).toEqual({
      year: 2026,
      month: 1,
    });
    expect(shift('year', { year: 2026, month: 5 }, -1)).toEqual({
      year: 2025,
      month: 5,
    });
    expect(shift('week', { year: 2026, month: 5 }, 1)).toEqual({
      year: 2026,
      month: 5,
    });
    expect(navigable('month') && navigable('year') && !navigable('week') && !navigable('total')).toBe(true);
    const today = '2026-12-21';
    expect(canShift('month', { year: 2026, month: 12 }, 1, today, '2026-10-02')).toBe(false);
    expect(canShift('month', { year: 2026, month: 12 }, -1, today, '2026-10-02')).toBe(true);
    expect(canShift('month', { year: 2026, month: 10 }, -1, today, '2026-10-02')).toBe(false);
    expect(canShift('year', { year: 2026, month: 12 }, -1, today, '2025-03-01')).toBe(true);
    expect(canShift('year', { year: 2025, month: 12 }, -1, today, '2025-03-01')).toBe(false);
    expect(canShift('month', { year: 2026, month: 12 }, -1, today, null)).toBe(false);
    expect(canShift('total', { year: 2026, month: 12 }, -1, today, '2020-01-01')).toBe(false);
  });

  it('scales the bars to the longest and keeps short ones visible', () => {
    expect(barHeights([{ listenedMs: 0 }, { listenedMs: 60_000 }, { listenedMs: 600_000 }, { listenedMs: 1 }])).toEqual([0, 0.1, 1, 0.04]);
    expect(barHeights([{ listenedMs: 0 }, { listenedMs: 0 }])).toEqual([0, 0]);
    expect(barHeights([])).toEqual([]);
  });

  it('labels days, months and pages in the interface language', () => {
    expect(barLabel('2026-12-21', 'week', 'de')).toBe('Mo');
    expect(barLabel('2026-12-21', 'week', 'en')).toBe('Mon');
    expect(barLabel('2026-12-05', 'month', 'de')).toBe('5');
    expect(barLabel('2026-03', 'year', 'en')).toBe('M');
    expect(barTitle('2026-12-21', 'en')).toBe('Monday, December 21');
    expect(barTitle('2026-03', 'de')).toBe('März 2026');
    expect(pageTitle('month', { year: 2026, month: 12 }, 'pl')).toMatch(/grudzień 2026/i);
    expect(pageTitle('year', { year: 2026, month: 12 }, 'de')).toBe('2026');
    expect(labelEvery(7)).toBe(1);
    expect(labelEvery(31)).toBe(5);
  });

  it('measures the way to the next milestone from the last one reached', () => {
    const at = (h: number, reached: number[], next: number | null) =>
      milestoneProgress({
        overall: {
          listenedMs: h * 3_600_000,
          contentMs: 0,
          elapsedDays: 0,
          averageMs: 0,
          listeningDays: 0,
        },
        milestones: { reached, next },
      });
    expect(at(0.5, [], 1)).toBe(0.5);
    expect(at(7.5, [1, 5], 10)).toBe(0.5);
    expect(at(1200, [1, 5, 10, 25, 50, 100, 250, 500, 1000], null)).toBe(1);
  });
});
