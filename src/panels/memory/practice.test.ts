import { describe, expect, it } from 'vitest';
import type { MemoryVerse } from '../../ipc/memory';
import { nextInterval, type Grade } from '../drill/sm2';
import { clozeHidden, CLOZE_LEVELS, deckCounts, diffWords, firstLetters, normalizeWord, sessionQueue, statusOf, suggestedGrade, tokenize, toReview, wordsOf } from './practice';

function verse(over: Partial<MemoryVerse> = {}): MemoryVerse {
  return {
    id: 1,
    version: 'KJV',
    canonFrom: 45_008_028,
    canonTo: 45_008_028,
    deck: '',
    ease: 2.5,
    interval: 0,
    reps: 0,
    lapses: 0,
    dueDay: 100,
    lastDay: null,
    lastGrade: null,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

describe('tokenize and first letters', () => {
  it('keeps punctuation between words and joins back to the text', () => {
    const text = 'Denn also hat Gott die Welt geliebt, daß er seinen eingebornen Sohn gab.';
    expect(tokenize(text).map((t) => t.text).join('')).toBe(text);
    expect(wordsOf(text)).toHaveLength(13);
    expect(firstLetters('In the beginning, God.')).toBe('I t b, G.');
  });

  it('keeps accents and vowel points with the first letter', () => {
    expect(firstLetters('Ἐν ἀρχῇ ἦν ὁ λόγος')).toBe('Ἐ ἀ ἦ ὁ λ');
    const hebrew = 'בְּרֵאשִׁית בָּרָא';
    expect(firstLetters(hebrew)).toBe('בְּ בָּ');
    expect(wordsOf("don't stop")).toEqual(["don't", 'stop']);
  });
});

describe('progressive cloze', () => {
  const words = 20;
  it('is deterministic per verse', () => {
    expect([...clozeHidden('7:KJV', words, 50)]).toEqual([...clozeHidden('7:KJV', words, 50)]);
    expect([...clozeHidden('7:KJV', words, 50)].sort()).not.toEqual([...clozeHidden('8:KJV', words, 50)].sort());
  });

  it('hides 25/50/75/100 % and each level contains the lower one', () => {
    const sets = CLOZE_LEVELS.map((l) => clozeHidden('3:LUT1912', words, l));
    expect(sets.map((s) => s.size)).toEqual([5, 10, 15, 20]);
    for (let i = 1; i < sets.length; i++) for (const w of sets[i - 1]!) expect(sets[i]!.has(w)).toBe(true);
    // Scattered over the verse, not the first or last half.
    const half = [...clozeHidden('1:LUT1912', words, 50)];
    expect(half.some((i) => i < 10) && half.some((i) => i >= 10)).toBe(true);
    expect(clozeHidden('x', 2, 25).size).toBe(1);
    expect(clozeHidden('x', 0, 50).size).toBe(0);
  });
});

describe('normalization and diff', () => {
  it('ignores case, punctuation and accents in every script', () => {
    expect(normalizeWord('Größe,')).toBe('grosse');
    expect(normalizeWord('daß')).toBe(normalizeWord('dass'));
    expect(normalizeWord('Über')).toBe('uber');
    expect(normalizeWord('źdźbło')).toBe('zdzblo');
    expect(normalizeWord('Łódź')).toBe('lodz');
    expect(normalizeWord('ἀρχῇ')).toBe(normalizeWord('αρχη'));
    expect(normalizeWord('λόγος')).toBe(normalizeWord('λογοσ'));
    expect(normalizeWord('ϲοφίαϲ')).toBe(normalizeWord('σοφιας'));
    expect(normalizeWord('ﬁnd')).toBe('find');
    expect(normalizeWord('בְּרֵאשִׁית')).toBe('בראשית');
    expect(normalizeWord('אֱלֹהִים')).toBe(normalizeWord('אלהימ'));
  });

  it('marks missing, extra and wrong words', () => {
    const d = diffWords('Jesus wept, and the Jews said', 'jesus wept and Jews sayd today');
    expect(d.total).toBe(6);
    expect(d.correct).toBe(4);
    expect(d.parts.map((p) => p.kind)).toEqual(['ok', 'ok', 'ok', 'missing', 'ok', 'wrong', 'extra']);
    expect(suggestedGrade(d)).toBe(0);
    const right = diffWords('Ἐν ἀρχῇ ἦν ὁ λόγος,', 'εν αρχη ην ο λογος');
    expect(right.correct).toBe(5);
    expect(suggestedGrade(right)).toBe(2);
    expect(suggestedGrade(diffWords('a b c d e', 'a b c d x'))).toBe(1);
  });
});

describe('scheduling through sm2', () => {
  it('a new verse graded good is due tomorrow, then after 6 days', () => {
    const first = toReview(verse(), 2, 100);
    expect(first).toMatchObject({ interval: 1, reps: 1, dueDay: 101, lastDay: 100, lastGrade: 2, lapses: 0 });
    const second = toReview(verse({ ...first, lastDay: 100 }), 2, 101);
    expect(second).toMatchObject({ interval: 6, reps: 2, dueDay: 107 });
    const third = toReview(verse({ ...second }), 3, 107);
    expect(third.interval).toBe(nextInterval({ reps: 2, interval: 6, ease: second.ease }, 3));
    const forgot = toReview(verse({ ...third }), 0, 130);
    expect(forgot).toMatchObject({ interval: 1, reps: 0, lapses: 1, dueDay: 131 });
  });

  it('counts decks and builds the session queue', () => {
    const vs = [
      verse({ id: 1, deck: 'A' }),
      verse({ id: 2, deck: 'A', lastDay: 90, dueDay: 99, interval: 9, reps: 2 }),
      verse({ id: 3, deck: 'B', lastDay: 90, dueDay: 130, interval: 40, reps: 5 }),
      verse({ id: 4, deck: 'B', lastDay: 99, dueDay: 103, interval: 4, reps: 1, createdAt: 0 }),
    ];
    expect(vs.map((v) => statusOf(v, 100))).toEqual(['new', 'due', 'learned', 'learning']);
    expect(deckCounts(vs, 100).get('A')).toEqual({ total: 2, due: 1, fresh: 1, learned: 0 });
    expect(deckCounts(vs, 100).get('B')).toEqual({ total: 2, due: 0, fresh: 0, learned: 1 });
    expect(sessionQueue(vs, 100, 10)).toEqual([2, 1]);
    expect(sessionQueue(vs, 100, 0)).toEqual([2]);
  });
});

describe('the SM-2 schedule the MCP server ports', () => {
  // `user::memory::review` (Rust) must give exactly these states (`review_matches_the_ui` in
  // src-tauri/src/user/memory.rs pins the same table): the MCP tool review_memory_verse records a
  // practice without the UI. Change both together, never one.
  it('gives the same states for a fixed run of grades', () => {
    const table: [Grade, number, number, number, number, number][] = [
      [2, 2.5, 1, 1, 0, 20431],
      [2, 2.5, 6, 2, 0, 20437],
      [3, 2.6, 20, 3, 0, 20457],
      [1, 2.46, 24, 4, 0, 20481],
      [0, 2.26, 1, 0, 1, 20482],
      [2, 2.26, 1, 1, 1, 20483],
      [3, 2.36, 8, 2, 1, 20491],
      [3, 2.46, 25, 3, 1, 20516],
      [1, 2.32, 30, 4, 1, 20546],
      [2, 2.32, 70, 5, 1, 20616],
      [0, 2.1199999999999997, 1, 0, 2, 20617],
      [0, 1.9199999999999997, 1, 0, 3, 20618],
      [3, 2.02, 4, 1, 3, 20622],
      [2, 2.02, 6, 2, 3, 20628],
    ];
    let v = verse({ dueDay: 20430 });
    let day = 20430;
    for (const [grade, ease, interval, reps, lapses, due] of table) {
      const r = toReview(v, grade, day);
      expect([r.ease, r.interval, r.reps, r.lapses, r.dueDay, r.lastGrade]).toEqual([ease, interval, reps, lapses, due, grade]);
      v = { ...v, ...r };
      day = r.dueDay;
    }
  });
});
