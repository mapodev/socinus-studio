/** Today's reading on air (package S7): the plan card, and its readings queued as verse entries. */
import { describe, expect, it } from 'vitest';
import type { PlanProgress } from '../../ipc/api';
import { cleanRunItem } from '../../live/scene/model';
import { readingsToday, todayEntries } from './live';
import { PLANS } from './plans';

const plan = PLANS[0]!;
const progress = (startDay: number): PlanProgress => ({ planId: plan.id, startDay, active: true, completed: [] }) as unknown as PlanProgress;

describe('reading plan entries', () => {
  it("queues the plan card and then each of the day's readings as a verse entry", () => {
    const today = 20000;
    const readings = readingsToday([progress(today - 2)], PLANS, null, today);
    expect(readings).toHaveLength(1);
    const entries = todayEntries(readings, 'en', 'KJV');
    const day = readings[0]!.day;
    expect(entries[0]).toMatchObject({ kind: 'plan', plan: plan.title.en, day: day.day, readings: day.readings });
    expect(entries.slice(1)).toEqual(day.readings.map((r) => expect.objectContaining({ kind: 'verse', ranges: [r], edition: 'KJV' })));
    for (const e of entries) expect(cleanRunItem(e)).toEqual(e);
  });

  it('limits to the open plan and offers nothing without a running one', () => {
    expect(readingsToday([progress(20000)], PLANS, 'other-plan', 20000)).toEqual([]);
    expect(readingsToday([], PLANS, null, 20000)).toEqual([]);
  });
});
