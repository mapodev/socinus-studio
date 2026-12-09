/**
 * Prayer list logic of the UI (V030 F6): schedule strings (same format as `user::prayer` in Rust,
 * which decides what is due), their labels, the calendar day number and the Markdown export
 * (own text and references only).
 */
import type { UiLang } from '../../app/i18n';
import { anchorLabel } from '../../app/userData';
import type { PrayerItem, PrayerList } from '../../ipc/prayer';

export type Schedule = { kind: 'none' } | { kind: 'daily' } | { kind: 'weekdays'; mask: number } | { kind: 'monthly'; day: number };

/** Mon–Fri (bit 0 = Monday … bit 6 = Sunday). */
export const WORKDAYS = 0b0011111;

export function parseSchedule(s: string): Schedule {
  if (s === 'daily') return { kind: 'daily' };
  const m = /^(weekdays|monthly):(\d{1,3})$/.exec(s);
  if (m) {
    const n = Number(m[2]);
    if (m[1] === 'weekdays' && n >= 1 && n <= 127) return { kind: 'weekdays', mask: n };
    if (m[1] === 'monthly' && n >= 1 && n <= 31) return { kind: 'monthly', day: n };
  }
  return { kind: 'none' };
}

export function formatSchedule(s: Schedule): string {
  switch (s.kind) {
    case 'daily':
      return 'daily';
    case 'weekdays':
      return s.mask >= 1 && s.mask <= 127 ? `weekdays:${s.mask}` : 'none';
    case 'monthly':
      return `monthly:${Math.min(31, Math.max(1, Math.round(s.day)))}`;
    default:
      return 'none';
  }
}

/** Toggles weekday `i` (0 = Monday) in a mask. */
export function toggleDay(mask: number, i: number): number {
  return mask ^ (1 << i);
}

/** Short weekday names Monday…Sunday in the UI language. */
export function weekdayNames(lang: UiLang): string[] {
  const fmt = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2024, 0, 1 + i))));
}

type T = (key: string, vars?: Record<string, string | number>) => string;

/** "Täglich", "Mo, Mi, Fr", "Werktags", "Monatlich am 15." … */
export function scheduleLabel(s: Schedule, t: T, lang: UiLang): string {
  switch (s.kind) {
    case 'daily':
      return t('prayer.schedule.daily');
    case 'weekdays': {
      if (s.mask === 127) return t('prayer.schedule.daily');
      if (s.mask === WORKDAYS) return t('prayer.schedule.workdays');
      const names = weekdayNames(lang);
      return names.filter((_, i) => s.mask & (1 << i)).join(', ');
    }
    case 'monthly':
      return t('prayer.schedule.monthlyOn', { n: s.day });
    default:
      return t('prayer.schedule.none');
  }
}

const DAY_MS = 86_400_000;

/** Calendar day of a local date as days since 1970-01-01 (as in reading plans and in Rust). */
export function dayNumber(date: Date): number {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

/** Milliseconds from `now` to the next local midnight (plus a second, so the new day has begun). */
export function msToMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime() + 1000;
}

/** Local date of a day number (noon, so DST never shifts it). */
export function dateOfDay(day: number): Date {
  const d = new Date(day * DAY_MS);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12);
}

function dateText(ms: number, lang: UiLang): string {
  return new Date(ms).toLocaleDateString(lang, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** Markdown of one list: the user's own titles, texts, notes and verse references; never verse text. */
export function listMarkdown(list: Pick<PrayerList, 'name'>, items: readonly PrayerItem[], t: T, lang: UiLang): string {
  const out: string[] = [`# ${list.name}`, ''];
  const groups: [string, PrayerItem[]][] = [
    ['prayer.filter.open', items.filter((i) => i.status === 'open')],
    ['prayer.filter.answered', items.filter((i) => i.status === 'answered')],
    ['prayer.filter.archived', items.filter((i) => i.status === 'archived')],
  ];
  for (const [key, group] of groups) {
    if (group.length === 0) continue;
    out.push(`## ${t(key)}`, '');
    for (const i of group) {
      out.push(`### ${i.title}`, '');
      if (i.body.trim()) out.push(i.body.trim(), '');
      if (i.refs.length) out.push(`${t('prayer.verses')}: ${i.refs.map((r) => anchorLabel(r, lang)).join('; ')}`, '');
      const s = parseSchedule(i.schedule);
      if (s.kind !== 'none') out.push(`${t('prayer.schedule')}: ${scheduleLabel(s, t, lang)}`, '');
      if (i.status === 'answered' && i.answeredAt != null) {
        out.push(`${t('prayer.answeredOn', { date: dateText(i.answeredAt, lang) })}${i.answerNote ? ` — ${i.answerNote}` : ''}`, '');
      }
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}
