import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PlanSpec } from '../../../ipc/plans';
import { planDayDate, planStatus, planToday, readingPassage, todayReadings, type ReadingPlan } from '../plans';
import { checkSpec, customReadingPlan, generateDays, nthReadingDay, readingDaysBetween, weekdayOf, WORKDAYS } from './generate';
import { parseRanges } from './parseRanges';
import { withinBudget } from '../../../testing/budget';

/** Monday, 2027-01-04. */
const MONDAY = 20_822;

const spec = (over: Partial<PlanSpec>): PlanSpec => ({ v: 1, scope: { kind: 'bible' }, pace: { kind: 'days', days: 365 }, weekdays: 127, startDay: MONDAY, splitLong: false, ...over });

function maxDeviation(verses: number[]): number {
  const mean = verses.reduce((s, v) => s + v, 0) / verses.length;
  return Math.max(...verses.map((v) => Math.abs(v - mean))) / mean;
}

describe('custom plan generator', () => {
  it('spreads the whole Bible over 365 days, balanced by verse count', () => {
    const days = generateDays(spec({ splitLong: true }));
    expect(days).toHaveLength(365);
    expect(days.reduce((s, d) => s + d.verses, 0)).toBe(31_102);
    expect(maxDeviation(days.map((d) => d.verses))).toBeLessThanOrEqual(0.25);
    // Chapter boundaries are preferred: most days still start at a chapter.
    expect(days.filter((d) => d.readings[0]![0] % 1000 === 0).length).toBeGreaterThan(250);
    expect(days[0]!.readings[0]![0]).toBe(1_001_000);
    expect(days[364]!.readings.at(-1)![1]).toBe(66_022_999);
    expect(days.map((d) => d.day)).toEqual(days.map((_, i) => i + 1));
  });

  it('keeps chapter boundaries unless splitting is on', () => {
    const days = generateDays(spec({}));
    expect(days).toHaveLength(365);
    expect(days.reduce((s, d) => s + d.verses, 0)).toBe(31_102);
    for (const d of days) for (const [f, t] of d.readings) expect([f % 1000, t % 1000]).toEqual([0, 999]);
    // Within the range of the bundled "Bible in a year" (55–118 verses a day); only Ps 119 (176 verses) stands out.
    const noPs119 = days.filter((d) => !d.readings.some(([f]) => f === 19_119_000)).map((d) => d.verses);
    expect(Math.max(...noPs119)).toBeLessThanOrEqual(118);
    expect(Math.min(...noPs119)).toBeGreaterThanOrEqual(55);
  });

  it('is deterministic', () => {
    const s = spec({ scope: { kind: 'nt' }, pace: { kind: 'days', days: 90 }, weekdays: WORKDAYS });
    expect(JSON.stringify(generateDays(s))).toBe(JSON.stringify(generateDays(structuredClone(s))));
  });

  it('skips the days outside the reading days', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => weekdayOf(MONDAY + i))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const dates = Array.from({ length: 10 }, (_, i) => nthReadingDay(MONDAY, WORKDAYS, i + 1));
    expect(dates).toEqual([0, 1, 2, 3, 4, 7, 8, 9, 10, 11].map((d) => MONDAY + d));
    // Starting on a Saturday: the first reading day is the Monday after.
    expect(nthReadingDay(MONDAY + 5, WORKDAYS, 1)).toBe(MONDAY + 7);
    expect(readingDaysBetween(MONDAY, MONDAY + 13, WORKDAYS)).toBe(10);
    expect(readingDaysBetween(MONDAY + 5, MONDAY + 6, WORKDAYS)).toBe(0);
    expect(readingDaysBetween(MONDAY, MONDAY + 6, 0b100_0001)).toBe(2);
  });

  it('ends exactly on the end date', () => {
    const end = MONDAY + 7 * 13 + 4; // a Friday, 14 weeks on
    const s = spec({ scope: { kind: 'nt' }, pace: { kind: 'until', endDay: end }, weekdays: WORKDAYS });
    const days = generateDays(s);
    expect(days).toHaveLength(70);
    expect(nthReadingDay(MONDAY, WORKDAYS, days.length)).toBe(end);
    // An end date on a Sunday: the last reading is on the Friday before.
    const sunday = generateDays({ ...s, pace: { kind: 'until', endDay: end + 2 } });
    expect(sunday).toHaveLength(70);
  });

  it('NT in 90 days, Mon–Fri, from 2027-01-04 (acceptance)', () => {
    const s = spec({ scope: { kind: 'nt' }, pace: { kind: 'days', days: 90 }, weekdays: WORKDAYS });
    expect(checkSpec(s)).toEqual({ ok: true, days: 90 });
    const days = generateDays(s);
    expect(days).toHaveLength(90);
    expect(days.reduce((sum, d) => sum + d.verses, 0)).toBe(7957);
    expect(maxDeviation(days.map((d) => d.verses))).toBeLessThanOrEqual(0.45);
    expect(readingPassage(days[0]!.readings[0]!)).toEqual({ book: 40, chapter: 1 });
    // The 90th reading day is a Friday, 18 weeks on.
    expect(nthReadingDay(MONDAY, WORKDAYS, 90)).toBe(MONDAY + 17 * 7 + 4);
  });

  it('chapters per day sets the length', () => {
    expect(generateDays(spec({ scope: { kind: 'nt' }, pace: { kind: 'chapters', perDay: 3 } }))).toHaveLength(87);
    expect(generateDays(spec({ scope: { kind: 'books', books: [19] }, pace: { kind: 'chapters', perDay: 5 } }))).toHaveLength(30);
  });

  it('splits chapters when there are more days than chapters', () => {
    const days = generateDays(spec({ scope: { kind: 'books', books: [65] }, pace: { kind: 'days', days: 5 } }));
    expect(days.map((d) => d.verses)).toEqual([5, 5, 5, 5, 5]);
    expect(days[0]!.readings).toEqual([[65_001_001, 65_001_005]]);
    expect(days[4]!.readings).toEqual([[65_001_021, 65_001_025]]);
  });

  it('keeps the days read verbatim and spreads the rest anew', () => {
    const base = spec({ scope: { kind: 'nt' }, pace: { kind: 'days', days: 90 }, splitLong: true });
    const before = generateDays(base);
    const keep = before.slice(0, 20).map((d) => d.verses);
    // Fewer days, other reading days, no splitting: days 1–20 stay exactly as they were.
    const after = generateDays({ ...base, pace: { kind: 'days', days: 40 }, weekdays: WORKDAYS, splitLong: false, keep });
    expect(after).toHaveLength(40);
    expect(after.slice(0, 20)).toEqual(before.slice(0, 20));
    expect(after.reduce((s, d) => s + d.verses, 0)).toBe(7957);
    expect(after.map((d) => d.day)).toEqual(after.map((_, i) => i + 1));
    // Day 21 starts right after day 20.
    const last = before[19]!.readings.at(-1)![1];
    const next = after[20]!.readings[0]![0];
    expect(next % 1000 === 0 ? next : next - 1).toBe(last % 1000 === 999 ? Math.floor(last / 1000) * 1000 + 1000 : last);
    expect(checkSpec({ ...base, keep: before.map((d) => d.verses) })).toEqual({ ok: false, error: 'plans.builder.err.keep' });
    expect(checkSpec({ ...base, keep: [0] })).toEqual({ ok: false, error: 'plans.builder.err.keep' });
  });

  it('checks the spec as Rust does', () => {
    expect(checkSpec(spec({ weekdays: 0 }))).toEqual({ ok: false, error: 'plans.builder.err.weekdays' });
    expect(checkSpec(spec({ pace: { kind: 'days', days: 3651 } }))).toEqual({ ok: false, error: 'plans.builder.err.length' });
    expect(checkSpec(spec({ scope: { kind: 'books', books: [31] }, pace: { kind: 'days', days: 22 } }))).toEqual({ ok: false, error: 'plans.builder.err.short' });
    expect(checkSpec(spec({ scope: { kind: 'books', books: [] } }))).toEqual({ ok: false, error: 'plans.builder.err.scope' });
    expect(checkSpec(spec({ pace: { kind: 'until', endDay: MONDAY - 1 } }))).toEqual({ ok: false, error: 'plans.builder.err.end' });
    expect(checkSpec(spec({ pace: { kind: 'days', days: 3650 } })).ok).toBe(true);
    const all: [number, number] = [1_001_001, 66_022_021];
    expect(checkSpec(spec({ scope: { kind: 'ranges', ranges: [all, all] } })).ok).toBe(true);
    expect(checkSpec(spec({ scope: { kind: 'ranges', ranges: [all, all, all] } }))).toEqual({ ok: false, error: 'plans.builder.err.big' });
    expect(checkSpec(spec({ pace: { kind: 'days', days: 3000 }, keep: Array.from({ length: 2999 }, () => 10) }))).toEqual({ ok: false, error: 'plans.builder.err.big' });
  });

  it('knows only spec v1', () => {
    expect(generateDays({ ...spec({}), v: 2 as 1 })).toEqual([]);
  });

  it('stays fast: ten years', () => {
    const days = generateDays(spec({ pace: { kind: 'days', days: 3650 } }));
    expect(days).toHaveLength(3650);
    expect(days.reduce((s, d) => s + d.verses, 0)).toBe(31_102);
    const r = withinBudget('reading plan, ten years of days', 1500, () => generateDays(spec({ pace: { kind: 'days', days: 3650 } })), 3);
    expect(r.median, r.line).toBeLessThanOrEqual(r.limit);
  });
});

/**
 * Golden output of spec v1. Progress is stored as day numbers: if one of these changes, running plans
 * shift silently. Never update a digest to make a test pass; a new algorithm needs spec v2.
 * The Rust port (`src-tauri/src/user/custom_plans/generate.rs`, used by the MCP server to count a
 * ticked day's chapters) pins the same digests in `same_days_as_the_ui`.
 */
describe('spec v1 is frozen', () => {
  const digest = (s: PlanSpec) => createHash('sha256').update(JSON.stringify(generateDays(s))).digest('hex').slice(0, 16);
  const nt90 = spec({ scope: { kind: 'nt' }, pace: { kind: 'days', days: 90 }, weekdays: WORKDAYS });
  const golden: [string, PlanSpec, number, string][] = [
    ['Bible / 365', spec({}), 365, 'ab613796bb65df06'],
    ['Bible / 365, split', spec({ splitLong: true }), 365, 'b1cce3152d2258d7'],
    ['NT / 90, Mon–Fri', nt90, 90, '124838eb29df6ddd'],
    ['OT / 3 chapters a day', spec({ scope: { kind: 'ot' }, pace: { kind: 'chapters', perDay: 3 } }), 310, '251892ddd83f0cbb'],
    ['Psalms / 60, split', spec({ scope: { kind: 'books', books: [19] }, pace: { kind: 'days', days: 60 }, splitLong: true }), 60, 'd3cdbe02748bbe44'],
    ['Jude / 5 (forced split)', spec({ scope: { kind: 'books', books: [65] }, pace: { kind: 'days', days: 5 } }), 5, '46a3f9544e2d3da8'],
    [
      'ranges / until, Sat+Sun',
      spec({ scope: { kind: 'ranges', ranges: [[45_001_001, 45_008_039], [19_001_001, 19_041_014], [43_003_016, 43_021_025]] }, pace: { kind: 'until', endDay: MONDAY + 69 }, weekdays: 0b110_0000 }),
      20,
      '98f96e69f2ce5c27',
    ],
    ['NT / 120, keep 20', { ...nt90, pace: { kind: 'days', days: 120 }, keep: generateDays(nt90).slice(0, 20).map((d) => d.verses) }, 120, '815a190fc14304e9'],
  ];
  it.each(golden)('%s', (_, s, length, hash) => {
    expect(generateDays(s)).toHaveLength(length);
    expect(digest(s)).toBe(hash);
  });
});

describe('typed ranges', () => {
  it('reads references and bare book names', () => {
    const { ranges, bad } = parseRanges('Röm 1-8; Ps 119,1-88\nJud; Quatsch', 'de');
    expect(ranges).toEqual([
      [45_001_001, 45_008_039],
      [19_119_001, 19_119_088],
      [65_001_001, 65_001_025],
    ]);
    expect(bad).toEqual(['Quatsch']);
    expect(parseRanges('John 3; 1 Cor', 'en').ranges).toEqual([
      [43_003_001, 43_003_036],
      [46_001_001, 46_016_024],
    ]);
  });

  it('builds a plan from ranges in typed order', () => {
    const days = generateDays(spec({ scope: { kind: 'ranges', ranges: [[45_008_001, 45_008_039], [43_001_001, 43_001_018]] }, pace: { kind: 'days', days: 1 } }));
    expect(days).toEqual([{ day: 1, readings: [[45_008_000, 45_008_999], [43_001_001, 43_001_018]], verses: 57 }]);
  });
});

describe('custom plans in the plan list', () => {
  const custom: ReadingPlan = customReadingPlan(
    { id: 'u-1', name: 'NT', spec: spec({ scope: { kind: 'nt' }, pace: { kind: 'days', days: 90 }, weekdays: WORKDAYS }), createdAt: 0, updatedAt: 0 },
    'Eigener Plan · NT',
  );

  it('dates and due days follow the reading days', () => {
    expect(planDayDate(custom, MONDAY, 6)).toBe(MONDAY + 7);
    // Saturday and Sunday of week 1: still day 5 is due; Monday of week 2: day 6.
    expect(planToday(custom, MONDAY, MONDAY + 5) - MONDAY + 1).toBe(5);
    expect(planToday(custom, MONDAY, MONDAY + 7) - MONDAY + 1).toBe(6);
    const progress = { startDay: MONDAY, active: true, completed: [] };
    expect(planStatus(90, progress, planToday(custom, MONDAY, MONDAY + 7)).behind).toEqual([1, 2, 3, 4, 5]);
  });

  it("today's reading of a custom plan", () => {
    const progress = [{ planId: 'u-1', startDay: MONDAY, active: true, completed: [{ day: 1, completedAt: 1 }] }];
    const items = todayReadings(progress, MONDAY + 1, [custom]);
    expect(items.map((i) => [i.plan.id, i.day.day, i.done])).toEqual([['u-1', 2, false]]);
    expect(todayReadings(progress, MONDAY + 1)).toEqual([]);
  });

  it('a plan starting later has no reading due before its start', () => {
    const progress = [{ planId: 'u-1', startDay: MONDAY, active: true, completed: [] }];
    expect(todayReadings(progress, MONDAY - 1, [custom])).toEqual([]);
    expect(todayReadings(progress, MONDAY, [custom]).map((i) => i.day.day)).toEqual([1]);
    // Started on a Saturday, Mon–Fri: nothing is due until the Monday.
    const weekend = [{ ...progress[0]!, startDay: MONDAY + 5 }];
    expect(todayReadings(weekend, MONDAY + 6, [custom])).toEqual([]);
    expect(todayReadings(weekend, MONDAY + 7, [custom]).map((i) => i.day.day)).toEqual([1]);
  });
});
