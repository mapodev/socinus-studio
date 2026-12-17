/**
 * Reading progress and coverage (FEATURES A2), the pure part: the 66 books as a grid of chapters
 * with read counts and heat levels, totals per testament and book, the period filters, typed
 * passages ("Gen 1-11", "Ps", "Röm") as chapter lists for marking, and the chapters of reading
 * plan days (a plan day counts the chapters it reads to their end; a long chapter split between
 * days counts on the day that finishes it).
 */
import { ALIASES_DE, ALIASES_EN, BOOKS, bookAbbr, bookName, chapterCount, foldForLookup } from '../../core/bibleref';
import type { UiLang } from '../../app/i18n';
import { READING_LIMITS, type ChapterRef, type ChapterStat, type PlanDayChapters, type PlanProgress } from '../../ipc/api';
import { parseSpans } from '../preachinglog/passages';
import type { ReadingPlan } from '../plans/plans';
import { chaptersOfDay } from './planChapters';

export { chaptersOfDay, chaptersOfReading } from './planChapters';

export const PERIODS = ['all', 'year', 'days30'] as const;
export type Period = (typeof PERIODS)[number];

const DAY_MS = 86_400_000;

/** Time range of a period (`from` inclusive); `null` = open. */
export function periodRange(period: Period, now: Date): { from: number | null; to: number | null } {
  if (period === 'all') return { from: null, to: null };
  if (period === 'year') return { from: new Date(now.getFullYear(), 0, 1).getTime(), to: null };
  return { from: now.getTime() - 30 * DAY_MS, to: null };
}

/** Minutes east of UTC at `date` (the streaks count calendar days of this zone). */
export function tzOffsetMin(date: Date): number {
  return -date.getTimezoneOffset() || 0;
}

export interface ChapterCell {
  chapter: number;
  count: number;
  lastAt: number | null;
  /** 0 = unread, 1–4 = more readings relative to the most read chapter. */
  level: number;
}

export interface BookRow {
  book: number;
  testament: 'OT' | 'NT';
  chapters: ChapterCell[];
  /** Chapters with at least one reading. */
  read: number;
}

export interface Totals {
  read: number;
  total: number;
}

export interface Grid {
  books: BookRow[];
  ot: Totals;
  nt: Totals;
  all: Totals;
  /** Most readings of one chapter. */
  max: number;
}

/** Heat level 0–4 of a count: 0 unread, 1 read once, then quarters up to the maximum. */
export function heatLevel(count: number, max: number): number {
  if (count <= 0) return 0;
  if (count === 1 || max <= 1) return 1;
  return Math.min(4, 1 + Math.ceil(((count - 1) / (max - 1)) * 3));
}

/** The 66 books with every chapter (KJV numbering) and the stats of the coverage. */
export function buildGrid(stats: readonly ChapterStat[]): Grid {
  const byKey = new Map<number, ChapterStat>();
  let max = 0;
  for (const s of stats) {
    byKey.set(s.book * 1000 + s.chapter, s);
    max = Math.max(max, s.count);
  }
  const books: BookRow[] = BOOKS.map((b) => {
    const chapters: ChapterCell[] = [];
    let read = 0;
    for (let c = 1; c <= b.chapterCount; c += 1) {
      const s = byKey.get(b.id * 1000 + c);
      const count = s?.count ?? 0;
      if (count > 0) read += 1;
      chapters.push({ chapter: c, count, lastAt: s?.lastAt ?? null, level: heatLevel(count, max) });
    }
    return { book: b.id, testament: b.testament === 'AT' ? 'OT' : 'NT', chapters, read };
  });
  const sum = (rows: BookRow[]): Totals => ({ read: rows.reduce((n, r) => n + r.read, 0), total: rows.reduce((n, r) => n + r.chapters.length, 0) });
  const ot = sum(books.filter((b) => b.testament === 'OT'));
  const nt = sum(books.filter((b) => b.testament === 'NT'));
  return { books, ot, nt, all: { read: ot.read + nt.read, total: ot.total + nt.total }, max };
}

/** Whole percent, rounded down (a 99.9 % Bible is not "100 %"). */
export function percent(t: Totals): number {
  return t.total === 0 ? 0 : Math.floor((t.read / t.total) * 100);
}

/** Every chapter a canon range touches, in the KJV canon. */
function chaptersOfSpan(from: number, to: number): ChapterRef[] {
  const book = Math.floor(from / 1_000_000);
  const lastBook = Math.floor(to / 1_000_000);
  const out: ChapterRef[] = [];
  for (let b = book; b <= lastBook && b <= 66; b += 1) {
    const first = b === book ? Math.max(1, Math.floor(from / 1000) % 1000) : 1;
    const last = b === lastBook ? Math.min(chapterCount(b), Math.floor(to / 1000) % 1000) : chapterCount(b);
    for (let c = first; c <= last; c += 1) out.push({ book: b, chapter: c });
  }
  return out;
}

const fold = (s: string) => foldForLookup(s).replace(/[\s.]/g, '');

/** Folded book names and short forms of every UI language, and the plain aliases → book. */
let names: Map<string, number> | null = null;
function bookNames(): Map<string, number> {
  if (names) return names;
  names = new Map();
  for (const a of [...ALIASES_DE, ...ALIASES_EN]) if (a.plain !== undefined) names.set(fold(a.stem), a.plain);
  for (const b of BOOKS) {
    for (const lang of ['de', 'en', 'pl'] as const) {
      for (const n of [bookName(b.id, lang), bookAbbr(b.id, lang)]) if (n) names.set(fold(n), b.id);
    }
  }
  return names;
}

/** A whole book by name or short form in any UI language ("Ps", "Psalmen", "Römer", "Rz"). */
export function bookOfName(text: string): number | null {
  const key = fold(text);
  return key ? (bookNames().get(key) ?? null) : null;
}

/**
 * Chapters of a typed passage list ("Gen 1-11; Ps 23", "Röm", "Mt 5,1-12" = Mt 5), without
 * duplicates; `null` if nothing could be read. At most `READING_LIMITS.mark` chapters.
 */
export function chaptersOfText(text: string, lang: UiLang): ChapterRef[] | null {
  const out: ChapterRef[] = [];
  const seen = new Set<number>();
  const add = (list: ChapterRef[]) => {
    for (const c of list) {
      const k = c.book * 1000 + c.chapter;
      if (!seen.has(k) && out.length < READING_LIMITS.mark) {
        seen.add(k);
        out.push(c);
      }
    }
  };
  for (const part of text.split(';').map((p) => p.trim()).filter(Boolean)) {
    const book = bookOfName(part);
    if (book !== null) {
      add(chaptersOfSpan(book * 1_000_000, book * 1_000_000 + 999_999));
      continue;
    }
    const spans = parseSpans(part, lang);
    if (spans.length === 0) return null;
    for (const [from, to] of spans) add(chaptersOfSpan(from, to));
  }
  return out.length > 0 ? out : null;
}

/** Ticked days of every known plan with their chapters (for counting earlier plan days once). */
export function planDaysToCount(progress: readonly PlanProgress[], plans: readonly ReadingPlan[]): PlanDayChapters[] {
  const out: PlanDayChapters[] = [];
  for (const p of progress) {
    const plan = plans.find((x) => x.id === p.planId);
    if (!plan) continue;
    for (const d of p.completed) {
      const day = plan.days[d.day - 1];
      if (!day || out.length >= READING_LIMITS.planDays) continue;
      const chapters = chaptersOfDay(day);
      if (chapters.length > 0) out.push({ planId: p.planId, day: d.day, chapters });
    }
  }
  return out;
}

/** "Gen 1–3" / "1Mo 1–3": a short label of a chapter list (first and last chapter). */
export function chaptersLabel(chapters: readonly ChapterRef[], lang: UiLang): string {
  if (chapters.length === 0) return '';
  const first = chapters[0]!;
  const last = chapters[chapters.length - 1]!;
  const name = (b: number) => bookAbbr(b, lang) ?? String(b);
  if (chapters.length === 1) return `${name(first.book)} ${first.chapter}`;
  if (first.book === last.book) return `${name(first.book)} ${first.chapter}–${last.chapter}`;
  return `${name(first.book)} ${first.chapter} – ${name(last.book)} ${last.chapter}`;
}
