/**
 * Spaced repetition for the objection trainer (FEATURES N01): SM-2 with four grades and the session
 * queue. Pure functions; the card states live in user.db (`user::drill`).
 *
 * - A card is one dossier in one direction: `f` shows the received reading's argument and asks for
 *   the Socinian answer, `r` shows the Socinian answer and asks for the received argument.
 * - Grades: 0 again, 1 hard, 2 good, 3 easy (SM-2 quality 1, 3, 4, 5).
 * - Intervals: first success 1 day (easy 4), second 6 days (hard 3, easy 8), then interval × ease
 *   (hard × 1.2, easy × ease × 1.3), never shorter than the last interval + 1 for good and easy.
 *   "Again" resets the streak and brings the card back tomorrow; the session repeats it once more.
 * - Ease starts at 2.5 and moves by the SM-2 formula, bounded to 1.3–5.0 (as in user.db).
 */
import type { DrillCardState } from '../../ipc/dossier';

export type Grade = 0 | 1 | 2 | 3;
export type Direction = 'f' | 'r';

export const GRADES: readonly Grade[] = [0, 1, 2, 3];
export const START_EASE = 2.5;
export const MIN_EASE = 1.3;
export const MAX_EASE = 5.0;
export const MAX_INTERVAL = 36_500;
/** New cards per session unless the user asks for more. */
export const NEW_PER_SESSION = 10;

const QUALITY: Record<Grade, number> = { 0: 1, 1: 3, 2: 4, 3: 5 };

export function cardId(dossierId: string, dir: Direction): string {
  return `${dossierId}:${dir}`;
}

export function splitCardId(id: string): { dossierId: string; dir: Direction } | null {
  const i = id.lastIndexOf(':');
  const dir = id.slice(i + 1);
  if (i <= 0 || (dir !== 'f' && dir !== 'r')) return null;
  return { dossierId: id.slice(0, i), dir };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Ease after a review (SM-2): EF' = EF + 0.1 − (5 − q)(0.08 + (5 − q)·0.02); "again" −0.2. */
export function nextEase(ease: number, grade: Grade): number {
  if (grade === 0) return clamp(ease - 0.2, MIN_EASE, MAX_EASE);
  const q = QUALITY[grade];
  const e = ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  return clamp(Math.round(e * 1000) / 1000, MIN_EASE, MAX_EASE);
}

/** Interval in days after a review with `grade`, given the state before it (`null` = new card). */
export function nextInterval(card: Pick<DrillCardState, 'reps' | 'interval' | 'ease'> | null, grade: Grade): number {
  if (grade === 0) return 1;
  const reps = card?.reps ?? 0;
  const prev = card?.interval ?? 0;
  const ease = card?.ease ?? START_EASE;
  let days: number;
  if (reps === 0) days = grade === 3 ? 4 : 1;
  else if (reps === 1) days = grade === 1 ? 3 : grade === 2 ? 6 : 8;
  else if (grade === 1) days = Math.max(prev + 1, Math.round(prev * 1.2));
  else if (grade === 2) days = Math.max(prev + 1, Math.round(prev * ease));
  else days = Math.max(prev + 2, Math.round(prev * ease * 1.3));
  return clamp(days, 1, MAX_INTERVAL);
}

/** The state of a card after a review on calendar day `today`. */
export function review(card: DrillCardState | null, id: string, grade: Grade, today: number): DrillCardState {
  const interval = nextInterval(card, grade);
  return {
    cardId: id,
    ease: nextEase(card?.ease ?? START_EASE, grade),
    interval,
    reps: grade === 0 ? 0 : (card?.reps ?? 0) + 1,
    lapses: (card?.lapses ?? 0) + (grade === 0 && card ? 1 : 0),
    dueDay: today + interval,
    lastDay: today,
    lastGrade: grade,
  };
}

/** Interval per grade for the buttons ("Good · 6 d"). */
export function previewIntervals(card: DrillCardState | null): Record<Grade, number> {
  return { 0: nextInterval(card, 0), 1: nextInterval(card, 1), 2: nextInterval(card, 2), 3: nextInterval(card, 3) };
}

export interface QueueOptions {
  /** Dossier ids in the order of the plan (the scope chosen by the user). */
  dossiers: readonly string[];
  directions: readonly Direction[];
  /** New cards allowed in this session. */
  newLimit: number;
}

export interface Queue {
  /** Card ids to review now: due cards (most overdue first), then new cards in plan order. */
  cards: string[];
  due: number;
  fresh: number;
  /** Cards not yet seen beyond the new-card limit. */
  waiting: number;
}

/** Cards due on `today` plus up to `newLimit` new cards, within the chosen dossiers and directions. */
export function buildQueue(states: ReadonlyMap<string, DrillCardState>, today: number, opts: QueueOptions): Queue {
  const due: DrillCardState[] = [];
  const fresh: string[] = [];
  for (const d of opts.dossiers) {
    for (const dir of opts.directions) {
      const id = cardId(d, dir);
      const s = states.get(id);
      if (!s) fresh.push(id);
      else if (s.dueDay <= today) due.push(s);
    }
  }
  due.sort((a, b) => a.dueDay - b.dueDay || a.cardId.localeCompare(b.cardId));
  const take = fresh.slice(0, Math.max(0, opts.newLimit));
  return { cards: [...due.map((s) => s.cardId), ...take], due: due.length, fresh: take.length, waiting: fresh.length - take.length };
}

