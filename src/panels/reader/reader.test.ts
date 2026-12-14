import { describe, expect, it } from 'vitest';
import { decodeTokens } from '../../core/tokens';
import type { Heading, LayoutLine, VerseNote } from '../../ipc/reader';
import { buildBlocks, buildInlines, isTitleVerse } from './layout';
import { alignParallel } from './parallel';
import { emptyHistory, goBack, goForward, pushHistory } from './history';
import { noteParts } from './noteText';
import { alignmentIndex, buildLookups, chapterAlignIndex, cleanSurface, entriesForToken, linkOf } from './words';

const note = (anchor: number | null, letter: string | null, ordinal = 1): VerseNote => ({
  verse: 1,
  ordinal,
  letter,
  anchor,
  kind: 'stelle',
  text: 'x',
  refsJson: null,
  spansJson: null,
});

describe('buildBlocks', () => {
  const verses = [
    { verse: 0, canonId: 19003000, text: 'A Psalm of David.' },
    { verse: 1, canonId: 19003001, text: 'O LORD, how my foes have increased! How many rise up against me!' },
    { verse: 2, canonId: 19003002, text: 'Many say of me.' },
  ];

  it('without layout: one block per verse, psalm title as title line', () => {
    const blocks = buildBlocks(verses, [], []);
    expect(blocks.map((b) => (b.type === 'para' ? b.style : b.kind))).toEqual(['d', 'verse', 'verse']);
  });

  it('with layout: poetry lines where the source starts them, heading before', () => {
    const layout: LayoutLine[] = [
      { verse: 0, offset: 0, style: 'd', starts: true, stanzaBefore: false },
      { verse: 1, offset: 0, style: 'q1', starts: true, stanzaBefore: true },
      { verse: 1, offset: 36, style: 'q2', starts: true, stanzaBefore: false },
      { verse: 2, offset: 0, style: 'q2', starts: false, stanzaBefore: false },
    ];
    const headings: Heading[] = [{ verse: 0, ordinal: 1, kind: 's1', offset: 0, text: 'Deliver Me', refsJson: null }];
    const blocks = buildBlocks(verses, layout, headings);
    expect(blocks[0]).toMatchObject({ type: 'heading', kind: 's1' });
    expect(blocks[1]).toMatchObject({ type: 'para', style: 'd' });
    expect(blocks[2]).toMatchObject({ type: 'para', style: 'q1', stanzaBefore: true });
    const q2 = blocks[3];
    expect(q2).toMatchObject({ type: 'para', style: 'q2' });
    // Verse 2 continues the line of verse 1 (starts = false).
    if (q2?.type !== 'para') throw new Error();
    expect(q2.pieces).toEqual([
      { verseIdx: 1, from: 36, to: verses[1]!.text.length, first: false },
      { verseIdx: 2, from: 0, to: verses[2]!.text.length, first: true },
    ]);
  });

  it('a heading in mid-verse splits the verse', () => {
    const blocks = buildBlocks([{ verse: 5, canonId: 22001005, text: 'aaa bbb' }], [], [
      { verse: 5, ordinal: 1, kind: 's2', offset: 4, text: 'Sie', refsJson: null },
    ]);
    expect(blocks.map((b) => b.type)).toEqual(['para', 'heading', 'para']);
  });

  it('recognises Luther psalm titles by canon ID', () => {
    expect(isTitleVerse({ verse: 1, canonId: 19003000, text: '' })).toBe(true);
    expect(isTitleVerse({ verse: 1, canonId: 19003001, text: '' })).toBe(false);
  });
});

describe('buildInlines', () => {
  const text = 'In the beginning was the Word';
  const tokens = decodeTokens('[[0,2,11],[1,3,1],[1,9,1],[1,3,2],[1,-3,1],[1,4,2]]');

  it('splits words, gaps, red letters and italics', () => {
    const inl = buildInlines({ text, tokens, from: 0, to: text.length, red: [[17, 29]] });
    const runs = inl.flatMap((i) => (i.type === 'run' ? [i.run] : []));
    expect(runs.map((r) => text.slice(r.start, r.end)).join('')).toBe(text);
    expect(runs.find((r) => text.slice(r.start, r.end) === 'the' && r.start === 21)?.italic).toBe(true);
    expect(runs.filter((r) => r.red).map((r) => text.slice(r.start, r.end)).join('')).toBe('was the Word');
    expect(runs.find((r) => r.start === 3)?.token?.index).toBe(1);
  });

  it('places note marks before their position, end-of-verse marks at the end', () => {
    const inl = buildInlines({ text, tokens, from: 0, to: text.length, notes: [note(7, 'a'), note(29, 'b', 2)] });
    const idxA = inl.findIndex((i) => i.type === 'note' && i.note.letter === 'a');
    const next = inl[idxA + 1];
    expect(next?.type === 'run' && next.run.start).toBe(7);
    expect(inl.at(-1)).toMatchObject({ type: 'note', note: { letter: 'b' } });
  });

  it('a piece without the verse end gets no end mark', () => {
    const inl = buildInlines({ text, tokens, from: 0, to: 6, notes: [note(29, 'b')] });
    expect(inl.some((i) => i.type === 'note')).toBe(false);
  });
});

describe('alignParallel', () => {
  it('aligns over canon IDs, 1:n and n:1 in one row', () => {
    const kjv = [{ id: 'k0', canonIds: [19003000] }, { id: 'k1', canonIds: [19003001] }, { id: 'k2', canonIds: [19003002] }];
    // Luther: title as verse 1, verse 2 = KJV 1.
    const lut = [{ id: 'l1', canonIds: [19003000] }, { id: 'l2', canonIds: [19003001] }, { id: 'l3', canonIds: [19003002] }];
    // A version merging KJV 1-2 into one verse.
    const other = [{ id: 'o1', canonIds: [19003001, 19003002] }];
    const rows = alignParallel([kjv, lut, other]);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.cells.map((c) => c.map((v) => v.id))).toEqual([['k0'], ['l1'], []]);
    expect(rows[1]!.canonIds).toEqual([19003001, 19003002]);
    expect(rows[1]!.cells.map((c) => c.map((v) => v.id))).toEqual([['k1', 'k2'], ['l2', 'l3'], ['o1']]);
  });
});

describe('history', () => {
  it('back and forward like a browser', () => {
    let h = emptyHistory<number>();
    h = pushHistory(h, 1);
    h = pushHistory(h, 2);
    const b = goBack(h, 3)!;
    expect(b.value).toBe(2);
    const f = goForward(b.history, 2)!;
    expect(f.value).toBe(3);
    expect(goForward(f.history, 3)).toBeNull();
    expect(pushHistory(b.history, 2).future).toEqual([]);
    expect(goBack(emptyHistory<number>(), 1)).toBeNull();
  });
});

describe('noteParts', () => {
  it('splits into references and italics', () => {
    const parts = noteParts('Mat. 3,1; Mar. 1,4', '[{"s":0,"e":8,"from":40003001,"to":40003001},{"s":10,"e":18,"from":41001004,"to":41001004}]');
    expect(parts.map((p) => [p.text, p.ref?.from ?? null])).toEqual([
      ['Mat. 3,1', 40003001],
      ['; ', null],
      ['Mar. 1,4', 41001004],
    ]);
    expect(noteParts('MT; Syriac and over', null, '[[4,10,"i"]]')[1]).toEqual({ text: 'Syriac', ref: null, italic: true });
    expect(noteParts('kaputt', '{nicht json')).toEqual([{ text: 'kaputt', ref: null, italic: false }]);
  });
});

describe('words', () => {
  const lk = buildLookups(
    [
      {
        id: 10,
        testament: 'NT',
        canonId: 43001001,
        ordinal: 2,
        surface: 'λόγος,',
        strong: 3056,
        morph: 'N-NSM',
        glossEn: 'Word,',
        gloss: { text: 'Wort', lang: 'de', fallback: false },
        morphLabel: { text: 'Substantiv', lang: 'de', fallback: false },
      },
    ],
    [
      { testament: 'NT', number: 3056, lemma: 'λόγος', translit: 'lógos', gloss: { text: 'Wort', lang: 'de', fallback: false } },
      { testament: 'OT', number: 853, lemma: 'אֵת', translit: 'ʾēt', gloss: { text: 'object marker', lang: 'en', fallback: true } },
    ],
    [{ canonId: 1001001, tokenIndex: 3, testament: 'OT', strong: 853 }],
  );

  it('tooltip entries from the source word, else the own number', () => {
    const [e] = entriesForToken(lk, { index: 0, start: 0, end: 4, srcWordIds: [10, 10], confidence: null, italic: false }, 43001001);
    expect(e).toMatchObject({ surface: 'λόγος', strong: 3056, translit: 'lógos' });
    expect(e?.gloss?.text).toBe('Wort');
    expect(e?.morphLabel?.text).toBe('Substantiv');
    const own = entriesForToken(lk, { index: 3, start: 0, end: 4, srcWordIds: [], confidence: null, italic: false }, 1001001);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ testament: 'OT', strong: 853, srcWordId: null });
    expect(own[0]?.gloss).toEqual({ text: 'object marker', lang: 'en', fallback: true });
  });

  it('cleans forms', () => {
    expect(cleanSurface('בְּ/רֵאשִׁ֖ית')).toBe('בְּרֵאשִׁ֖ית');
    expect(cleanSurface('θεόν,')).toBe('θεόν');
  });
});

describe('alignment links (word_align)', () => {
  const word = (id: number, strong: number) => ({ id, testament: 'NT' as const, canonId: 43_001_001, ordinal: id, surface: `w${id}`, strong, morph: null, glossEn: null, gloss: null, morphLabel: null });
  const tok = (index: number, srcWordIds: number[] = []) => ({ index, start: 0, end: 1, italic: false, srcWordIds, confidence: null }) as unknown as Parameters<typeof entriesForToken>[1];
  // Verse 1: token 1 a reliable link, token 4 a likely candidate, token 3 an uncertain one, token 5 unknown word.
  const lk = buildLookups([word(10, 746), word(11, 3588), word(12, 3056)], [], [], [
    [1, 1, 10, 0, 1000],
    [1, 3, 11, 1, 373],
    [1, 4, 12, 1, 951],
    [1, 5, 99, 1, 900],
  ]);

  it('links every aligned word and sets uncertain ones apart', () => {
    expect(linkOf(lk, tok(1), 43_001_001, 1)).toBe('linked');
    expect(linkOf(lk, tok(4), 43_001_001, 1)).toBe('linked');
    expect(linkOf(lk, tok(3), 43_001_001, 1)).toBe('cand');
    // No alignment, or one to a word the chapter did not load: plain text.
    expect(linkOf(lk, tok(0), 43_001_001, 1)).toBeNull();
    expect(linkOf(lk, tok(5), 43_001_001, 1)).toBeNull();
    // A link of its own wins; another verse with the same token number is not this one.
    expect(linkOf(lk, tok(0, [10]), 43_001_001, 1)).toBe('linked');
    expect(linkOf(lk, tok(4), 43_001_002, 2)).toBeNull();
  });

  it('tooltip entries fall back to the alignment, with kind and confidence', () => {
    expect(entriesForToken(lk, tok(4), 43_001_001)).toEqual([]);
    const [e] = entriesForToken(lk, tok(4), 43_001_001, 1);
    expect(e).toMatchObject({ strong: 3056, kind: 'kandidat', confidence: 0.951 });
    expect(entriesForToken(lk, tok(1), 43_001_001, 1)[0]).toMatchObject({ strong: 746, kind: null });
  });

  it('indexes every ordinal of the interlinear alignments in one pass', () => {
    const idx = alignmentIndex([
      { verse: 1, tokenIndex: 4, ordinal: 0, kind: 'kandidat', srcWordId: 12, confidence: 951 },
      { verse: 1, tokenIndex: 4, ordinal: 1, kind: 'kandidat', srcWordId: 11, confidence: 400 },
    ]);
    expect(idx.get('1:4')?.map((a) => a.id)).toEqual([12, 11]);
    expect(entriesForToken(lk, tok(4), 43_001_001, 1, idx).map((x) => x.strong)).toEqual([3056, 3588]);
    expect(chapterAlignIndex(undefined).size).toBe(0);
  });
});

