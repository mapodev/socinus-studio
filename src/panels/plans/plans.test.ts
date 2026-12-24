import { describe, expect, it } from 'vitest';
import { PLANS, appReadingPlan, dateOfDay, dayLabel, dayNumber, isOwnPlanId, planById, planStatus, readingPassage, todayReadings } from './plans';
import type { AppPlan } from '../../ipc/plans';
import type { PlanProgress } from '../../ipc/api';

const progress = (planId: string, startDay: number, days: number[], active = true): PlanProgress => ({
  planId,
  startDay,
  active,
  completed: days.map((day) => ({ day, completedAt: 0 })),
});

describe('bundled plans', () => {
  it('has all seven plans of the mobile app with their lengths', () => {
    expect(PLANS.map((p) => [p.id, p.days.length])).toEqual([
      ['bible-year', 365],
      ['bible-year-ot-nt', 365],
      ['nt-90', 90],
      ['gospels-30', 30],
      ['psalms-30', 30],
      ['proverbs-31', 31],
      ['socinian-core-30', 30],
    ]);
    for (const p of PLANS) {
      expect(p.title.de && p.title.en && p.title.pl).toBeTruthy();
      for (const d of p.days) {
        expect(d.readings.length).toBeGreaterThan(0);
        for (const [f, t] of d.readings) {
          expect(Math.floor(f / 1_000_000)).toBe(Math.floor(t / 1_000_000));
          expect(t).toBeGreaterThanOrEqual(f);
        }
        expect(() => dayLabel(d, 'de')).not.toThrow();
      }
    }
  });

  it('pairs every day of the Socinian plan with its work passages (B18)', () => {
    const core = planById('socinian-core-30')!;
    expect(core.days.every((d) => (d.refs?.de ?? 0) > 0 && (d.refs?.en ?? 0) > 0 && d.rank !== undefined)).toBe(true);
    expect(dayLabel(core.days[0]!, 'de')).toBe('Mt 5');
    expect(planById('nt-90')!.days.some((d) => d.refs)).toBe(false);
  });
});

describe('schedule', () => {
  it('counts calendar days independent of the time of day', () => {
    const d = new Date(2026, 11, 7, 23, 30);
    expect(dayNumber(d)).toBe(dayNumber(new Date(2026, 11, 7, 0, 5)));
    expect(dayNumber(dateOfDay(dayNumber(d)))).toBe(dayNumber(d));
  });

  it('started, advanced and resumed', () => {
    const start = 20_000;
    // Day 3 of the plan, days 1 and 2 read.
    let s = planStatus(90, progress('nt-90', start, [1, 2]), start + 2);
    expect(s).toMatchObject({ today: 3, behind: [], nextOpen: 3, finished: false });
    // Two days later without reading: days 3 and 4 are open.
    s = planStatus(90, progress('nt-90', start, [1, 2]), start + 4);
    expect(s.today).toBe(5);
    expect(s.behind).toEqual([3, 4]);
    // Paused: today is the next open day, nothing is behind.
    s = planStatus(90, progress('nt-90', start, [1, 2], false), start + 40);
    expect(s).toMatchObject({ today: 3, behind: [] });
    // After the end the last open days stay due.
    s = planStatus(30, progress('psalms-30', start, []), start + 100);
    expect(s.today).toBe(30);
    expect(s.behind).toHaveLength(30);
  });

  it("today's reading per running plan; read today moves on to an open day", () => {
    const start = 20_000;
    const list = [progress('nt-90', start, [1]), progress('psalms-30', start, [], false), progress('unknown-plan', start, [])];
    let items = todayReadings(list, start + 1);
    expect(items.map((i) => [i.plan.id, i.day.day, i.done])).toEqual([['nt-90', 2, false]]);
    items = todayReadings([progress('nt-90', start, [2])], start + 1);
    expect(items.map((i) => [i.day.day, i.done])).toEqual([[1, false]]);
    items = todayReadings([progress('nt-90', start, [1, 2])], start + 1);
    expect(items.map((i) => [i.day.day, i.done])).toEqual([[2, true]]);
  });

  it('opens readings at the first chapter or the verse range', () => {
    expect(readingPassage([40_005_000, 40_006_999])).toEqual({ book: 40, chapter: 5 });
    expect(readingPassage([19_119_001, 19_119_088])).toEqual({ book: 19, chapter: 119, verse: 1, verseTo: 88 });
    expect(readingPassage([19_119_089, 19_119_999])).toEqual({ book: 19, chapter: 119, verse: 89 });
  });
});

describe('plans of Socinus Bible (sync)', () => {
  const app: AppPlan = {
    id: 'custom:0123456789abcdef',
    name: 'Psalmen',
    abbreviation: 'Ps',
    origin: 'custom',
    sourceLabel: null,
    createdAt: 1,
    days: [
      { day: 1, readings: [[19001000, 19002999], [20001000, 20001999]], verses: 51 },
      { day: 2, readings: [[19003000, 19003999]], verses: 8 },
    ],
  };

  it('reads as a read-only plan of every day, with its progress like any plan', () => {
    const plan = appReadingPlan(app, 'Aus Socinus Bible · eigener Plan');
    expect(plan).toMatchObject({ id: app.id, title: { de: 'Psalmen', en: 'Psalmen', pl: 'Psalmen' }, app });
    expect(plan.custom).toBeUndefined();
    expect(plan.weekdays).toBeUndefined();
    const plans = [plan, ...PLANS];
    expect(planById(app.id, plans)).toBe(plan);
    const today = todayReadings([progress(app.id, 20_000, [1])], 20_001, plans);
    expect(today.map((r) => [r.plan.id, r.day.day, r.done])).toEqual([[app.id, 2, false]]);
    expect(dayLabel(plan.days[0]!, 'en')).toBe('Ps 1-2; Prov 1');
  });

  it('tells own plan ids from bundled ones', () => {
    expect(['u-0011', 'custom:0123456789abcdef', 'import:0123456789abcdef'].every(isOwnPlanId)).toBe(true);
    expect(['nt-90', 'bible-year', 'customs'].some(isOwnPlanId)).toBe(false);
  });
});
