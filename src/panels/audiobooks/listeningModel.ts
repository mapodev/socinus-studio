/**
 * The listening statistics view (plan 1.0.0 AB4), pure logic: which period the Rust statistics are
 * asked for (`audiobooks::stats::View`, the app's views: the last 7 or 30 days, a month, a year,
 * everything), moving between months and years, the bar heights and labels, and the way to the
 * next milestone. The figures themselves are computed in Rust by the app's rules.
 */
import type { UiLang } from '../../app/i18n';
import type { ListeningStats, ListeningView } from '../../ipc/api';

export type ListeningPeriod = 'week' | 'days30' | 'month' | 'year' | 'total';
export const LISTENING_PERIODS: readonly ListeningPeriod[] = ['week', 'days30', 'month', 'year', 'total'];

/** The month (1–12) and year a month or year view shows. */
export interface Cursor {
  year: number;
  month: number;
}

/** The cursor of a day `YYYY-MM-DD` (today when the view opens). */
export function cursorOf(day: string): Cursor {
  const [y, m] = day.split('-').map(Number);
  return {
    year: Number.isFinite(y) ? y! : 1970,
    month: Number.isFinite(m) && m! >= 1 && m! <= 12 ? m! : 1,
  };
}

/** The view Rust computes for a period at the cursor. */
export function viewOf(period: ListeningPeriod, cursor: Cursor): ListeningView {
  switch (period) {
    case 'week':
      return { period: 'days', count: 7 };
    case 'days30':
      return { period: 'days', count: 30 };
    case 'month':
      return { period: 'month', year: cursor.year, month: cursor.month };
    case 'year':
      return { period: 'year', year: cursor.year };
    case 'total':
      return { period: 'total' };
  }
}

/** Whether the period has earlier and later pages (months and years). */
export function navigable(period: ListeningPeriod): boolean {
  return period === 'month' || period === 'year';
}

/** The cursor one month or year earlier (`delta` −1) or later (+1). */
export function shift(period: ListeningPeriod, c: Cursor, delta: -1 | 1): Cursor {
  if (period === 'year') return { year: c.year + delta, month: c.month };
  if (period !== 'month') return c;
  const m = c.month + delta;
  return m < 1 ? { year: c.year - 1, month: 12 } : m > 12 ? { year: c.year + 1, month: 1 } : { year: c.year, month: m };
}

const monthIndex = (c: Cursor) => c.year * 12 + (c.month - 1);

/** Whether the page one step away still holds days that can have been heard: not after today, not before the first listening day. */
export function canShift(period: ListeningPeriod, c: Cursor, delta: -1 | 1, today: string, firstDay: string | null): boolean {
  if (!navigable(period)) return false;
  const next = shift(period, c, delta);
  const now = cursorOf(today);
  const first = cursorOf(firstDay ?? today);
  if (period === 'year') return delta > 0 ? next.year <= now.year : next.year >= first.year;
  return delta > 0 ? monthIndex(next) <= monthIndex(now) : monthIndex(next) >= monthIndex(first);
}

/** Bar heights 0 … 1 against the period's longest bar (a bar with time stays visible). */
export function barHeights(bars: readonly { listenedMs: number }[]): number[] {
  const max = bars.reduce((m, b) => Math.max(m, b.listenedMs), 0);
  if (max <= 0) return bars.map(() => 0);
  return bars.map((b) => (b.listenedMs <= 0 ? 0 : Math.max(0.04, b.listenedMs / max)));
}

const utc = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
};

/** The short label under a bar: the weekday for a week, the day of the month for longer spans, the month of a year. */
export function barLabel(key: string, period: ListeningPeriod, lang: UiLang): string {
  if (key.length === 7)
    return new Intl.DateTimeFormat(lang, {
      month: 'narrow',
      timeZone: 'UTC',
    }).format(utc(`${key}-01`));
  if (period === 'week')
    return new Intl.DateTimeFormat(lang, {
      weekday: 'short',
      timeZone: 'UTC',
    }).format(utc(key));
  return String(Number(key.slice(8, 10)));
}

/** The full name of a bar's day or month (tooltip, screen readers). */
export function barTitle(key: string, lang: UiLang): string {
  if (key.length === 7)
    return new Intl.DateTimeFormat(lang, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(utc(`${key}-01`));
  return new Intl.DateTimeFormat(lang, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(utc(key));
}

/** Whether every n-th bar label is enough (30 and 31 bars do not fit side by side). */
export function labelEvery(count: number): number {
  return count > 14 ? 5 : 1;
}

/** The heading of a month or year page. */
export function pageTitle(period: ListeningPeriod, c: Cursor, lang: UiLang): string {
  if (period === 'year') return String(c.year);
  return new Intl.DateTimeFormat(lang, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(c.year, c.month - 1, 1)));
}

/** How far the overall listening time is on the way from the last milestone reached to the next (0 … 1). */
export function milestoneProgress(s: Pick<ListeningStats, 'overall' | 'milestones'>): number {
  const next = s.milestones.next;
  if (next == null) return 1;
  const from = s.milestones.reached.at(-1) ?? 0;
  const hours = s.overall.listenedMs / 3_600_000;
  return Math.min(1, Math.max(0, (hours - from) / (next - from)));
}
