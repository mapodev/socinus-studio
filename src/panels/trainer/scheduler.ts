/**
 * Spaced repetition of the vocabulary trainer (FEATURES N13). Pure functions; the card states live
 * in user.db (`user::trainer`).
 *
 * The schedule is the SM-2 variant of the objection trainer (`../drill/sm2.ts`), shared so both
 * trainers behave the same:
 *
 * - One card per lemma (`NT:3056`), shared by every deck that holds the word.
 * - Grades: 0 again, 1 hard, 2 good, 3 easy (SM-2 quality 1, 3, 4, 5); "good" and "easy" count as
 *   correct in the statistics.
 * - Intervals: first success 1 day (easy 4), second 6 days (hard 3, easy 8), then interval × ease
 *   (hard × 1.2, easy × ease × 1.3), never shorter than the last interval + 1.
 * - A lapse ("again" on a card that was learned) resets the streak, counts in `lapses`, takes 0.2
 *   off the ease and brings the card back tomorrow; the session shows it once more at its end.
 * - Ease starts at 2.5, bounded to 1.3–5.0.
 * - A session holds every due card of the deck (most overdue first), then new cards in deck order
 *   (most frequent words first) up to what is left of the daily goal, at least `minNew` when
 *   nothing is due. Days are calendar days since 1970-01-01 (`dayNumber`).
 */
import type { DayTally, Testament, VocabCard } from '../../ipc/api';
import { nextEase, nextInterval, START_EASE, type Grade } from '../drill/sm2';

export type { Grade } from '../drill/sm2';
export const GRADES: readonly Grade[] = [0, 1, 2, 3];
/** New cards per session when the daily goal leaves none (the user asked to practise). */
export const MIN_NEW = 5;
/** Interval from which a card counts as "mature" (well known). */
export const MATURE_DAYS = 21;

export interface WordKey {
  testament: Testament;
  strong: number;
}

export const cardKey = (w: WordKey): string => `${w.testament}:${w.strong}`;

/** State of a card after a review with `grade` on calendar day `today`. */
export function reviewCard(card: VocabCard | null, word: WordKey, grade: Grade, today: number): VocabCard {
  const interval = nextInterval(card, grade);
  return {
    testament: word.testament,
    strong: word.strong,
    ease: nextEase(card?.ease ?? START_EASE, grade),
    interval,
    reps: grade === 0 ? 0 : (card?.reps ?? 0) + 1,
    lapses: (card?.lapses ?? 0) + (grade === 0 && card && card.reps > 0 ? 1 : 0),
    dueDay: today + interval,
    lastDay: today,
    lastGrade: grade,
    updatedAt: card?.updatedAt ?? 0,
  };
}

/** Interval per grade for the grade buttons ("Good · 6 d"). */
export function previewIntervals(card: VocabCard | null): Record<Grade, number> {
  return { 0: nextInterval(card, 0), 1: nextInterval(card, 1), 2: nextInterval(card, 2), 3: nextInterval(card, 3) };
}

export interface Queue {
  /** Card keys of the session: due cards (most overdue first), then new cards in deck order. */
  cards: string[];
  due: number;
  fresh: number;
  /** New cards of the deck beyond this session. */
  waiting: number;
}

/**
 * The session of a deck on `today`: every due card, then new cards up to `newLimit` (what is left
 * of the daily goal after the due cards, at least `MIN_NEW` if nothing is due).
 */
export function buildQueue(states: ReadonlyMap<string, VocabCard>, words: readonly WordKey[], today: number, newLimit: number): Queue {
  const due: VocabCard[] = [];
  const fresh: string[] = [];
  const seen = new Set<string>();
  for (const w of words) {
    const key = cardKey(w);
    if (seen.has(key)) continue;
    seen.add(key);
    const s = states.get(key);
    if (!s) fresh.push(key);
    else if (s.dueDay <= today) due.push(s);
  }
  due.sort((a, b) => a.dueDay - b.dueDay || a.testament.localeCompare(b.testament) || a.strong - b.strong);
  const take = fresh.slice(0, Math.max(0, newLimit));
  return { cards: [...due.map(cardKey), ...take], due: due.length, fresh: take.length, waiting: fresh.length - take.length };
}

/** New cards for a session: what the daily goal leaves after `due` cards and `doneToday` reviews. */
export function newCardsFor(goal: number, doneToday: number, due: number): number {
  const left = Math.max(0, goal - doneToday - due);
  return left > 0 ? left : due === 0 ? MIN_NEW : 0;
}

/** Reviews (cards and parsing items) on `day`. */
export function reviewsOn(days: readonly DayTally[], day: number): number {
  return days.filter((d) => d.day === day).reduce((n, d) => n + d.reviews, 0);
}

/** Days in a row with any practice, ending today (or yesterday, if today has none yet). */
export function streak(days: readonly DayTally[], today: number): number {
  const active = new Set(days.filter((d) => d.reviews > 0).map((d) => d.day));
  let day = active.has(today) ? today : today - 1;
  let n = 0;
  while (active.has(day)) {
    n += 1;
    day -= 1;
  }
  return n;
}

export interface DeckStats {
  words: number;
  /** Seen at least once and not forgotten at the last review. */
  learned: number;
  mature: number;
  due: number;
  fresh: number;
}

export function deckStats(states: ReadonlyMap<string, VocabCard>, words: readonly WordKey[], today: number): DeckStats {
  const out: DeckStats = { words: 0, learned: 0, mature: 0, due: 0, fresh: 0 };
  const seen = new Set<string>();
  for (const w of words) {
    const key = cardKey(w);
    if (seen.has(key)) continue;
    seen.add(key);
    out.words += 1;
    const s = states.get(key);
    if (!s) {
      out.fresh += 1;
      continue;
    }
    if (s.reps > 0) out.learned += 1;
    if (s.interval >= MATURE_DAYS && s.reps > 0) out.mature += 1;
    if (s.dueDay <= today) out.due += 1;
  }
  return out;
}

/** Share in percent, rounded (0 for nothing). */
export const percent = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 100) : 0);
