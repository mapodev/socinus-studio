import { describe, expect, it } from 'vitest';
import type { DrillCardState } from '../../ipc/dossier';
import { buildQueue, cardId, MAX_EASE, MIN_EASE, nextEase, nextInterval, previewIntervals, review, splitCardId, START_EASE, type Grade } from './sm2';

const TODAY = 20_430;

describe('SM-2 ease', () => {
  it('follows the SM-2 formula and stays in bounds', () => {
    // q = 4 (good) leaves the ease unchanged, q = 5 (easy) adds 0.1, q = 3 (hard) subtracts 0.14.
    expect(nextEase(2.5, 2)).toBeCloseTo(2.5);
    expect(nextEase(2.5, 3)).toBeCloseTo(2.6);
    expect(nextEase(2.5, 1)).toBeCloseTo(2.36);
    expect(nextEase(2.5, 0)).toBeCloseTo(2.3);
    expect(nextEase(MIN_EASE, 0)).toBe(MIN_EASE);
    expect(nextEase(MIN_EASE, 1)).toBe(MIN_EASE);
    expect(nextEase(MAX_EASE, 3)).toBe(MAX_EASE);
  });
});

describe('SM-2 intervals', () => {
  it('first, second and later reviews', () => {
    expect(nextInterval(null, 2)).toBe(1);
    expect(nextInterval(null, 3)).toBe(4);
    const one = { reps: 1, interval: 1, ease: START_EASE };
    expect([nextInterval(one, 1), nextInterval(one, 2), nextInterval(one, 3)]).toEqual([3, 6, 8]);
    const later = { reps: 2, interval: 6, ease: 2.5 };
    expect(nextInterval(later, 2)).toBe(15);
    expect(nextInterval(later, 1)).toBe(7);
    expect(nextInterval(later, 3)).toBe(20);
    expect(nextInterval(later, 0)).toBe(1);
  });

  it('grows monotonically with better grades', () => {
    for (const card of [null, { reps: 1, interval: 1, ease: 2.5 }, { reps: 5, interval: 40, ease: 1.3 }]) {
      const p = previewIntervals(card as DrillCardState | null);
      expect(p[0]).toBeLessThanOrEqual(p[1]);
      expect(p[1]).toBeLessThanOrEqual(p[2]);
      expect(p[2]).toBeLessThanOrEqual(p[3]);
    }
  });

  it('never exceeds the maximum interval', () => {
    let card: DrillCardState | null = null;
    for (let i = 0; i < 60; i += 1) card = review(card, 'joh-1-1:f', 3, TODAY);
    expect(card!.interval).toBe(36_500);
    expect(card!.ease).toBe(MAX_EASE);
  });
});

describe('review', () => {
  it('schedules, counts lapses and resets the streak', () => {
    const a = review(null, 'joh-1-1:f', 2, TODAY);
    expect(a).toMatchObject({ cardId: 'joh-1-1:f', reps: 1, lapses: 0, interval: 1, dueDay: TODAY + 1, lastDay: TODAY, lastGrade: 2 });
    const b = review(a, 'joh-1-1:f', 2, TODAY + 1);
    expect(b).toMatchObject({ reps: 2, interval: 6, dueDay: TODAY + 7 });
    const c = review(b, 'joh-1-1:f', 0, TODAY + 7);
    expect(c).toMatchObject({ reps: 0, lapses: 1, interval: 1, dueDay: TODAY + 8 });
    expect(c.ease).toBeCloseTo(2.3);
    // A new card answered "again" is not a lapse.
    expect(review(null, 'x:r', 0, TODAY).lapses).toBe(0);
  });

  it('produces states user.db accepts', () => {
    for (const g of [0, 1, 2, 3] as Grade[]) {
      const s = review({ cardId: 'a:f', ease: MIN_EASE, interval: 0, reps: 0, lapses: 0, dueDay: TODAY, lastDay: TODAY, lastGrade: 0 }, 'a:f', g, TODAY);
      expect(s.ease).toBeGreaterThanOrEqual(1.3);
      expect(s.ease).toBeLessThanOrEqual(5);
      expect(s.lastGrade).toBe(g);
    }
  });
});

describe('card ids', () => {
  it('round-trips and rejects junk', () => {
    expect(splitCardId(cardId('phil-2-6-11', 'r'))).toEqual({ dossierId: 'phil-2-6-11', dir: 'r' });
    expect(splitCardId('joh-1-1')).toBeNull();
    expect(splitCardId(':f')).toBeNull();
    expect(splitCardId('a:x')).toBeNull();
  });
});

describe('queue', () => {
  const state = (id: string, dueDay: number): DrillCardState => ({ cardId: id, ease: 2.5, interval: 3, reps: 1, lapses: 0, dueDay, lastDay: dueDay - 3, lastGrade: 2 });

  it('puts overdue cards first, then new ones up to the limit', () => {
    const states = new Map([
      ['b:f', state('b:f', TODAY)],
      ['a:f', state('a:f', TODAY - 2)],
      ['c:f', state('c:f', TODAY + 5)],
    ]);
    const q = buildQueue(states, TODAY, { dossiers: ['a', 'b', 'c', 'd', 'e', 'f'], directions: ['f'], newLimit: 2 });
    expect(q.cards).toEqual(['a:f', 'b:f', 'd:f', 'e:f']);
    expect([q.due, q.fresh, q.waiting]).toEqual([2, 2, 1]);
  });

  it('respects directions and an empty limit', () => {
    const q = buildQueue(new Map(), TODAY, { dossiers: ['a', 'b'], directions: ['f', 'r'], newLimit: 0 });
    expect(q.cards).toEqual([]);
    expect(q.waiting).toBe(4);
    const r = buildQueue(new Map(), TODAY, { dossiers: ['a'], directions: ['r'], newLimit: 5 });
    expect(r.cards).toEqual(['a:r']);
  });
});
