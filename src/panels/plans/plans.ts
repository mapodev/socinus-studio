/**
 * Reading plans (FEATURES B18): the bundled plans of Socinus Bible (`plans.json`, imported by
 * `scripts/import-study.mjs`) and the schedule logic of the app (`study/plans/schedule.ts` there).
 *
 * A reading is a canon range within one book (KJV numbering; whole chapters run from verse 0 to
 * 999). Days of "socinian-core-30" carry the number of work passages on the chapter (`refs`), which
 * the panel pairs with the top passage from the works. Progress (start day, completed days) lives in
 * `user.db` (`userApi.plans`), so it survives a restart and a backup.
 */
import data from './plans.json';
import { formatReference } from '../../core/bibleref';
import type { PlanProgress } from '../../ipc/api';
import type { AppPlan, CustomPlan } from '../../ipc/plans';
import type { UiLang } from '../../app/i18n';
import { nthReadingDay, readingDaysBetween } from './builder/generate';

export type Localized = Record<UiLang, string>;

export interface PlanDay {
  /** Day of the plan, from 1. */
  day: number;
  /** Canon ranges [from, to]. */
  readings: [number, number][];
  /** Verses (KJV count). */
  verses: number;
  /** "socinian-core-30": rank among the chapters most expounded in the works. */
  rank?: number;
  /** "socinian-core-30": number of work passages on the day's chapter per language. */
  refs?: { de: number; en: number };
}

export interface ReadingPlan {
  id: string;
  title: Localized;
  description: Localized;
  days: PlanDay[];
  /** Reading days (bit 0 = Monday); absent = every day. Custom plans only. */
  weekdays?: number;
  /** The stored plan, for custom plans (`u-…`). */
  custom?: CustomPlan;
  /** A plan of Socinus Bible from sync (`custom:…`, `import:…`): read-only here. */
  app?: AppPlan;
}

interface RawPlan {
  id: string;
  title: Localized;
  description: Localized;
  days: { v: number; r: number[][]; rank?: number; refs?: { de: number; en: number } }[];
}

export const PLANS: readonly ReadingPlan[] = (data as { plans: RawPlan[] }).plans.map((p) => ({
  id: p.id,
  title: p.title,
  description: p.description,
  days: p.days.map((d, i) => ({
    day: i + 1,
    readings: d.r.map(([f, t]) => [f, t] as [number, number]),
    verses: d.v,
    ...(d.rank === undefined ? {} : { rank: d.rank }),
    ...(d.refs === undefined ? {} : { refs: d.refs }),
  })),
}));

/** A plan of Socinus Bible as a reading plan (every day a reading day, as in the app). */
export function appReadingPlan(plan: AppPlan, description: string): ReadingPlan {
  const name = { de: plan.name, en: plan.name, pl: plan.name };
  const text = { de: description, en: description, pl: description };
  return { id: plan.id, title: name, description: text, days: plan.days, app: plan };
}

/** Plan ids of the user's own plans (Studio `u-…`, Socinus Bible `custom:…` / `import:…`), loaded at run time. */
export function isOwnPlanId(id: string): boolean {
  return id.startsWith('u-') || id.startsWith('custom:') || id.startsWith('import:');
}

/** A plan by id among `plans` (the bundled plans, or those plus the custom plans). */
export function planById(id: string, plans: readonly ReadingPlan[] = PLANS): ReadingPlan | undefined {
  return plans.find((p) => p.id === id);
}

const DAY_MS = 86_400_000;

/** Calendar day of a local date as days since 1970-01-01 (the same day in every time zone). */
export function dayNumber(date: Date): number {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

/** Start day of a plan: today, or the later start chosen for a custom plan. */
export function startDayFor(plan: Pick<ReadingPlan, 'custom'>, today: number): number {
  return Math.max(today, plan.custom?.spec.startDay ?? today);
}

/** Local date of a calendar day number (noon, so DST shifts never change the date). */
export function dateOfDay(day: number): Date {
  const d = new Date(day * DAY_MS);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12);
}

const everyDay = (plan: ReadingPlan) => plan.weekdays === undefined || (plan.weekdays & 0x7f) === 0x7f;

/** Calendar day of plan day `day` for a plan started on `startDay` (reading days only). */
export function planDayDate(plan: ReadingPlan, startDay: number, day: number): number {
  return everyDay(plan) ? startDay + day - 1 : nthReadingDay(startDay, plan.weekdays!, day);
}

/**
 * The calendar day to pass to `planStatus` as "today": for plans with reading days, the day on
 * which as many plan days are due as there were reading days since the start.
 */
export function planToday(plan: ReadingPlan, startDay: number, todayDay: number): number {
  return everyDay(plan) ? todayDay : startDay + readingDaysBetween(startDay, todayDay, plan.weekdays!) - 1;
}

export interface PlanStatus {
  length: number;
  /** The plan day due today, clamped to 1…length (the next open day while paused). */
  today: number;
  /** Calendar days since the start (unclamped). */
  elapsed: number;
  completed: number[];
  /** Open days before today (to catch up). */
  behind: number[];
  /** First open day; `null` when all are done. */
  nextOpen: number | null;
  fraction: number;
  finished: boolean;
}

/** Status of a plan on `todayDay` (port of `planStatus` of Socinus Bible). */
export function planStatus(length: number, progress: Pick<PlanProgress, 'startDay' | 'active' | 'completed'>, todayDay: number): PlanStatus {
  const done = new Set(progress.completed.map((c) => c.day).filter((d) => Number.isInteger(d) && d >= 1 && d <= length));
  let nextOpen: number | null = null;
  for (let d = 1; d <= length && nextOpen === null; d += 1) if (!done.has(d)) nextOpen = d;
  const paused = !progress.active;
  const elapsed = paused ? (nextOpen ?? length) : todayDay - progress.startDay + 1;
  const today = Math.min(length, Math.max(1, elapsed));
  const behind: number[] = [];
  for (let d = 1; d <= length && !paused; d += 1) if (!done.has(d) && (d < today || elapsed > length)) behind.push(d);
  const completed = [...done].sort((a, b) => a - b);
  return { length, today, elapsed, completed, behind, nextOpen, fraction: length ? completed.length / length : 0, finished: completed.length === length };
}

/** "Mt 5-6" / "Ps 119,1-88". */
export function readingLabel([from, to]: [number, number], lang: UiLang): string {
  return formatReference(from, to, lang, 'short');
}

/** All readings of a day, joined ("Gen 1-2; Mt 1"). */
export function dayLabel(day: PlanDay, lang: UiLang): string {
  return day.readings.map((r) => readingLabel(r, lang)).join('; ');
}

/** Passage to open in the reader for a reading: its first chapter, and the verse range if partial. */
export function readingPassage([from, to]: [number, number]): { book: number; chapter: number; verse?: number; verseTo?: number } {
  const book = Math.floor(from / 1_000_000);
  const chapter = Math.floor((from % 1_000_000) / 1000);
  const verse = from % 1000;
  const sameChapter = Math.floor(to / 1000) === Math.floor(from / 1000);
  const endsInside = sameChapter && to % 1000 < 999;
  if (verse === 0 && !endsInside) return { book, chapter };
  return endsInside ? { book, chapter, verse: Math.max(1, verse), verseTo: to % 1000 } : { book, chapter, verse: Math.max(1, verse) };
}

/** The day to read now: today's day, or once that is done the oldest day left behind (never ahead). */
export function dueDay(status: PlanStatus): number {
  return status.completed.includes(status.today) ? (status.behind[0] ?? status.today) : status.today;
}

/** The reading due today for each running plan (home card). */
export interface TodayReading {
  plan: ReadingPlan;
  status: PlanStatus;
  day: PlanDay;
  done: boolean;
}

/** Whether a running plan has not reached its first reading day on `todayDay` (started for later). */
export function notStarted(plan: ReadingPlan, progress: Pick<PlanProgress, 'startDay' | 'active'>, todayDay: number): boolean {
  return progress.active && todayDay < planDayDate(plan, progress.startDay, 1);
}

/** Running plans that have begun (a plan starting on a later day has no reading due yet). */
export function todayReadings(progress: readonly PlanProgress[], todayDay: number, plans: readonly ReadingPlan[] = PLANS): TodayReading[] {
  const out: TodayReading[] = [];
  for (const p of progress) {
    const plan = planById(p.planId, plans);
    if (!plan || !p.active || notStarted(plan, p, todayDay)) continue;
    const status = planStatus(plan.days.length, p, planToday(plan, p.startDay, todayDay));
    if (status.finished) continue;
    const dayNo = dueDay(status);
    const day = plan.days[dayNo - 1];
    if (day) out.push({ plan, status, day, done: status.completed.includes(dayNo) });
  }
  return out;
}
