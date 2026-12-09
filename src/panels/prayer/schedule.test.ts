import { describe, expect, it } from 'vitest';
import { translate } from '../../app/i18n';
import type { PrayerItem } from '../../ipc/prayer';
import { dateOfDay, dayNumber, formatSchedule, msToMidnight, listMarkdown, parseSchedule, scheduleLabel, toggleDay, weekdayNames, WORKDAYS } from './schedule';
import './texts';

const de = (key: string, vars?: Record<string, string | number>) => translate('de', key, vars);
const en = (key: string, vars?: Record<string, string | number>) => translate('en', key, vars);

function item(over: Partial<PrayerItem>): PrayerItem {
  return {
    id: 1,
    listId: 1,
    title: 'Anna',
    body: '',
    status: 'open',
    schedule: 'none',
    answeredAt: null,
    answerNote: null,
    position: 0,
    refs: [],
    prayedDays: 0,
    lastPrayed: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

describe('prayer schedules', () => {
  it('round-trips the Rust format and rejects anything else as none', () => {
    for (const s of ['none', 'daily', 'weekdays:31', 'weekdays:127', 'monthly:1', 'monthly:31']) expect(formatSchedule(parseSchedule(s))).toBe(s);
    for (const bad of ['', 'weekly', 'weekdays:0', 'weekdays:128', 'monthly:32', 'monthly:0', 'daily:1']) expect(parseSchedule(bad)).toEqual({ kind: 'none' });
    expect(formatSchedule({ kind: 'weekdays', mask: 0 })).toBe('none');
    expect(formatSchedule({ kind: 'monthly', day: 40 })).toBe('monthly:31');
  });

  it('toggles weekdays in the Monday-first mask', () => {
    expect(toggleDay(WORKDAYS, 0)).toBe(0b0011110);
    expect(toggleDay(toggleDay(WORKDAYS, 5), 6)).toBe(127);
    expect(weekdayNames('en')).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  });

  it('labels schedules', () => {
    expect(scheduleLabel(parseSchedule('daily'), de, 'de')).toBe('Täglich');
    expect(scheduleLabel(parseSchedule('weekdays:127'), en, 'en')).toBe('Daily');
    expect(scheduleLabel(parseSchedule('weekdays:31'), en, 'en')).toBe('Weekdays');
    expect(scheduleLabel(parseSchedule('weekdays:21'), en, 'en')).toBe('Mon, Wed, Fri');
    expect(scheduleLabel(parseSchedule('monthly:31'), de, 'de')).toBe('Monatlich am 31.');
  });

  it('counts calendar days like Rust (1970-01-01 = 0)', () => {
    expect(dayNumber(new Date(1970, 0, 1, 23, 30))).toBe(0);
    const d = dayNumber(new Date(2026, 11, 7));
    expect(dateOfDay(d).getDate()).toBe(7);
    expect(dayNumber(new Date(2027, 1, 28)) - dayNumber(new Date(2027, 0, 31))).toBe(28);
  });

  it('waits until just after the next local midnight', () => {
    const now = new Date(2026, 11, 9, 23, 59, 0);
    const at = new Date(now.getTime() + msToMidnight(now));
    expect(dayNumber(at)).toBe(dayNumber(now) + 1);
    expect(msToMidnight(new Date(2026, 11, 9, 0, 0, 0))).toBeGreaterThan(23 * 3_600_000);
  });
});

describe('prayer list Markdown', () => {
  it('holds own text and references only, grouped by status', () => {
    const md = listMarkdown(
      { name: 'Familie' },
      [
        item({ title: 'Anna', body: 'Gesundheit', schedule: 'daily', refs: [{ type: 'bible', version: null, canonFrom: 45_008_028, canonTo: 45_008_028 }] }),
        item({ id: 2, title: 'Ben', status: 'answered', answeredAt: Date.UTC(2026, 11, 1, 12), answerNote: 'Neue Arbeit' }),
        item({ id: 3, title: 'Alt', status: 'archived' }),
      ],
      de,
      'de',
    );
    expect(md).toContain('# Familie');
    expect(md).toMatch(/## Offen\n\n### Anna\n\nGesundheit\n\nVerse: Röm 8,28\n\nPlan: Täglich/);
    expect(md).toMatch(/## Erhört\n\n### Ben\n\nErhört am 1\. Dezember 2026 — Neue Arbeit/);
    expect(md).toContain('## Archiv\n\n### Alt');
    expect(md.endsWith('\n')).toBe(true);
  });
});
