import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ENTER_MS,
  LEAVE_MS,
  clickWord,
  hoverKeys,
  hoverWord,
  leaveWord,
  parallelLemmas,
  parallelMatches,
  reliableLemmas,
  resetWordHover,
  sameWord,
  sharesVerse,
  useWordHover,
  type HoverWord,
} from './hover';
import type { WordEntry } from './words';

const word = (strong: number, source = 'p1'): HoverWord => ({
  source,
  version: 'KJV',
  canonIds: [43_001_001],
  words: [{ testament: 'NT', strong, srcWordId: null }],
});

const entry = (strong: number | null, kind: WordEntry['kind'] = null, confidence: number | null = null): WordEntry => ({
  testament: 'NT',
  strong,
  srcWordId: 7,
  canonId: 43_001_001,
  surface: 'λόγος',
  lemma: 'λόγος',
  translit: null,
  gloss: null,
  morph: null,
  morphLabel: null,
  kind,
  confidence,
});

describe('hover store (debounced)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetWordHover();
  });
  afterEach(() => vi.useRealTimers());

  it('publishes only where the mouse rests', () => {
    hoverWord(word(1));
    vi.advanceTimersByTime(ENTER_MS / 2);
    hoverWord(word(2));
    vi.advanceTimersByTime(ENTER_MS / 2);
    hoverWord(word(3));
    expect(useWordHover.getState().current).toBeNull();
    vi.advanceTimersByTime(ENTER_MS);
    expect(useWordHover.getState().current?.words[0]!.strong).toBe(3);
    expect(useWordHover.getState().last?.words[0]!.strong).toBe(3);
  });

  it('keeps the highlight while moving to the next word and clears it after leaving', () => {
    hoverWord(word(1));
    vi.advanceTimersByTime(ENTER_MS);
    leaveWord();
    vi.advanceTimersByTime(ENTER_MS / 2);
    hoverWord(word(2));
    // No gap: the leave never fired.
    expect(useWordHover.getState().current?.words[0]!.strong).toBe(1);
    vi.advanceTimersByTime(ENTER_MS);
    expect(useWordHover.getState().current?.words[0]!.strong).toBe(2);
    leaveWord();
    vi.advanceTimersByTime(LEAVE_MS);
    expect(useWordHover.getState().current).toBeNull();
    // Instant Details keeps the last word.
    expect(useWordHover.getState().last?.words[0]!.strong).toBe(2);
  });

  it('does not republish the same word (no re-render storm)', () => {
    const listener = vi.fn();
    const unsub = useWordHover.subscribe(listener);
    hoverWord(word(5));
    vi.advanceTimersByTime(ENTER_MS);
    hoverWord(word(5));
    vi.advanceTimersByTime(ENTER_MS);
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
  });

  it('a click counts at once and is marked', () => {
    hoverWord(word(1));
    clickWord(word(9));
    expect(useWordHover.getState().last).toMatchObject({ clicked: true, words: [{ strong: 9 }] });
    vi.advanceTimersByTime(ENTER_MS * 2);
    expect(useWordHover.getState().current?.words[0]!.strong).toBe(9);
  });
});

describe('matching', () => {
  it('compares words by source, verse and lemmas', () => {
    expect(sameWord(word(1), word(1))).toBe(true);
    expect(sameWord(word(1), word(1, 'p2'))).toBe(false);
    expect(sameWord(word(1), null)).toBe(false);
  });

  it('keys and verse overlap', () => {
    expect([...hoverKeys(word(3056))]).toEqual(['NT:3056']);
    expect([...hoverKeys(word(3588))]).toEqual(['NT:3588']);
    const both = { ...word(4655), words: [{ testament: 'NT' as const, strong: 3588, srcWordId: null }, { testament: 'NT' as const, strong: 4655, srcWordId: null }] };
    expect([...hoverKeys(both)]).toEqual(['NT:4655']);
    expect(sharesVerse([1, 2], [2, 3])).toBe(true);
    expect(sharesVerse([1], [2])).toBe(false);
  });

  it('uses tagged words and reliable alignments only', () => {
    expect(reliableLemmas([entry(3056)])).toHaveLength(1);
    expect(reliableLemmas([entry(3056, 'sicher', 0.5)])).toHaveLength(1);
    expect(reliableLemmas([entry(3056, 'kandidat', 0.6)])).toHaveLength(0);
    expect(reliableLemmas([entry(3056, 'kandidat', 0.85)])).toHaveLength(1);
    expect(reliableLemmas([entry(null)])).toHaveLength(0);
    // One lemma once, even if two source words share it.
    expect(reliableLemmas([entry(3588), entry(3588)])).toHaveLength(1);
  });

  it('reads parallel-column Strong numbers', () => {
    const strongs: [number, number, number][] = [
      [0, 3588, 0],
      [1, 3056, 0],
      [4, 430, 1],
      [4, 3068, 1],
    ];
    expect(parallelLemmas(strongs, 1, [77])).toEqual([{ testament: 'NT', strong: 3056, srcWordId: 77 }]);
    expect(parallelLemmas(strongs, 4, [10, 11])).toEqual([
      { testament: 'OT', strong: 430, srcWordId: 10 },
      { testament: 'OT', strong: 3068, srcWordId: 11 },
    ]);
    expect(parallelLemmas(strongs, 2)).toEqual([]);
    expect(parallelLemmas(undefined, 0)).toEqual([]);
    expect(parallelMatches(strongs, new Set(['NT:3056', 'OT:430']))).toEqual([1, 4]);
    // Greek 430 is not Hebrew 430.
    expect(parallelMatches(strongs, new Set(['NT:430']))).toEqual([]);
  });
});
