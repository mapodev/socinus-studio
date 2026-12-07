import { describe, expect, it } from 'vitest';
import type { WordInfo } from '../../ipc/reader';
import { markedWords, repetitionSlots, REP_COLORS, wordsByVerse } from './original';

const w = (id: number, canonId: number, strong: number | null): WordInfo => ({
  id,
  testament: 'NT',
  canonId,
  ordinal: id,
  surface: `w${id}`,
  strong,
  morph: null,
  morphDe: null,
  morphEn: null,
  glossEn: null,
  glossDe: null,
});

// "ἦν ὁ λόγος … ἦν ὁ λόγος" in two verses
const words = [w(1, 43001001, 1510), w(2, 43001001, 3588), w(3, 43001001, 3056), w(4, 43001002, 2532), w(5, 43001002, 1510), w(6, 43001002, 3588), w(7, 43001002, 3056)];

describe('original words of the passage page', () => {
  it('groups words by verse in order', () => {
    const g = wordsByVerse(words);
    expect(g.map((v) => v.canonId)).toEqual([43001001, 43001002]);
    expect(g[1]?.words.map((x) => x.id)).toEqual([4, 5, 6, 7]);
  });

  it('gives repeated lemmas cycling colour slots', () => {
    const reps = Array.from({ length: 7 }, (_, i) => ({ testament: 'NT' as const, strong: i + 1, count: 2, verses: [] }));
    const slots = repetitionSlots(reps);
    expect(slots.get('NT1')).toBe(0);
    expect(slots.get('NT6')).toBe(0);
    expect(Math.max(...slots.values())).toBe(REP_COLORS - 1);
  });

  it('marks all forms of a lemma or every occurrence of a phrase', () => {
    expect([...markedWords(words, [], { kind: 'lemma', key: 'NT3056' })]).toEqual([3, 7]);
    const phrase = { testament: 'NT' as const, strongs: [1510, 3588, 3056], text: 'ἦν ὁ λόγος', count: 2, starts: [1, 5] };
    expect([...markedWords(words, [phrase], { kind: 'phrase', index: 0 })].sort()).toEqual([1, 2, 3, 5, 6, 7]);
    expect(markedWords(words, [phrase], null).size).toBe(0);
  });
});
