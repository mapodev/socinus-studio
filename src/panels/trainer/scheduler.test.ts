import { describe, expect, it } from 'vitest';
import type { DayTally, VocabCard } from '../../ipc/api';
import { buildQueue, cardKey, deckStats, MIN_NEW, newCardsFor, percent, previewIntervals, reviewCard, reviewsOn, streak, type WordKey } from './scheduler';

const logos: WordKey = { testament: 'NT', strong: 3056 };
const theos: WordKey = { testament: 'NT', strong: 2316 };
const elohim: WordKey = { testament: 'OT', strong: 430 };
const DAY = 20_000;

function state(word: WordKey, over: Partial<VocabCard> = {}): VocabCard {
  return { ...word, ease: 2.5, interval: 6, reps: 2, lapses: 0, dueDay: DAY, lastDay: DAY - 6, lastGrade: 2, updatedAt: 1, ...over };
}

describe('vocabulary scheduler (SM-2)', () => {
  it('grows the intervals: 1, 6, then × ease', () => {
    let c = reviewCard(null, logos, 2, DAY);
    expect([c.interval, c.reps, c.dueDay, c.lapses]).toEqual([1, 1, DAY + 1, 0]);
    c = reviewCard(c, logos, 2, DAY + 1);
    expect([c.interval, c.reps]).toEqual([6, 2]);
    c = reviewCard(c, logos, 2, DAY + 7);
    expect(c.interval).toBe(15); // 6 × 2.5
    expect(c.dueDay).toBe(DAY + 22);
    // Easy jumps further, hard less.
    expect(previewIntervals(c)).toEqual({ 0: 1, 1: 18, 2: 38, 3: 49 });
    expect(reviewCard(null, logos, 3, DAY).interval).toBe(4);
  });

  it('a lapse resets the streak, counts, lowers the ease and comes back tomorrow', () => {
    const learned = state(logos, { interval: 30, reps: 5, ease: 2.5 });
    const c = reviewCard(learned, logos, 0, DAY);
    expect([c.interval, c.reps, c.lapses, c.dueDay, c.lastGrade]).toEqual([1, 0, 1, DAY + 1, 0]);
    expect(c.ease).toBeCloseTo(2.3);
    // "Again" on a new card or one already forgotten is no further lapse.
    expect(reviewCard(null, logos, 0, DAY).lapses).toBe(0);
    expect(reviewCard(c, logos, 0, DAY + 1).lapses).toBe(1);
    // The ease never drops below 1.3.
    let low = state(logos, { ease: 1.35 });
    for (let i = 0; i < 5; i++) low = reviewCard(low, logos, 0, DAY + i);
    expect(low.ease).toBe(1.3);
  });

  it('queues due cards first (most overdue), then new cards in deck order', () => {
    const states = new Map([
      [cardKey(logos), state(logos, { dueDay: DAY - 1 })],
      [cardKey(theos), state(theos, { dueDay: DAY - 5 })],
      [cardKey(elohim), state(elohim, { dueDay: DAY + 3 })],
    ]);
    const words: WordKey[] = [logos, theos, elohim, { testament: 'NT', strong: 1 }, { testament: 'NT', strong: 2 }, { testament: 'NT', strong: 3 }, logos];
    const q = buildQueue(states, words, DAY, 2);
    expect(q.cards).toEqual(['NT:2316', 'NT:3056', 'NT:1', 'NT:2']);
    expect([q.due, q.fresh, q.waiting]).toEqual([2, 2, 1]);
    expect(buildQueue(states, words, DAY + 3, 0).due).toBe(3);
    expect(buildQueue(states, words, DAY - 10, 0).cards).toEqual([]);
  });

  it('fills the daily goal with new cards', () => {
    expect(newCardsFor(20, 0, 5)).toBe(15);
    expect(newCardsFor(20, 18, 5)).toBe(0);
    expect(newCardsFor(20, 25, 0)).toBe(MIN_NEW);
  });

  it('counts due, learned and mature cards of a deck', () => {
    const states = new Map([
      [cardKey(logos), state(logos, { interval: 30, dueDay: DAY + 10 })],
      [cardKey(theos), state(theos, { reps: 0, interval: 1, dueDay: DAY })],
    ]);
    expect(deckStats(states, [logos, theos, elohim], DAY)).toEqual({ words: 3, learned: 1, mature: 1, due: 1, fresh: 1 });
  });

  it('sums the day and the streak', () => {
    const days: DayTally[] = [
      { day: DAY, kind: 'vocab', reviews: 7, correct: 5 },
      { day: DAY, kind: 'parse', reviews: 3, correct: 1 },
      { day: DAY - 1, kind: 'vocab', reviews: 2, correct: 2 },
      { day: DAY - 3, kind: 'vocab', reviews: 2, correct: 2 },
    ];
    expect(reviewsOn(days, DAY)).toBe(10);
    expect(streak(days, DAY)).toBe(2);
    expect(streak(days, DAY + 1)).toBe(2);
    expect(streak(days, DAY + 2)).toBe(0);
    expect(percent(1, 3)).toBe(33);
    expect(percent(0, 0)).toBe(0);
  });
});
