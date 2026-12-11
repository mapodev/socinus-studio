import { describe, expect, it } from 'vitest';
import type { HitAnalysis, VerseRef } from '../../../ipc/hits';
import type { SavedSearch } from '../../../ipc/searches';
import {
  anchorIds,
  bookBars,
  chapterBars,
  combine,
  combinedName,
  head,
  kwicLine,
  NO_SELECTION,
  rate,
  selectedIndices,
  sortKwic,
  tail,
  toAnchors,
} from './model';
import { expandRange, operandKey, parseOperandKey, savedSource } from './operands';

const refs: VerseRef[] = [
  [43_003_016, 43, 3],
  [43_003_017, 43, 3],
  [43_015_013, 43, 15],
  [62_004_008, 62, 4],
];
const words: HitAnalysis['words'] = [
  [43, 3, 800],
  [43, 15, 500],
  [43, 16, 0],
  [62, 4, 400],
];
const analysis = {
  refs,
  forms: [{ form: 'love', count: 3, verses: [0, 2, 3] }],
  originals: [{ form: 'ἀγάπη', count: 1, verses: [3] }],
};

describe('distribution', () => {
  it('counts per book, absolute and per 1,000 words', () => {
    expect(bookBars(refs, words, 'abs')).toEqual([
      { key: 43, count: 3, words: 1300, value: 3 },
      { key: 62, count: 1, words: 400, value: 1 },
    ]);
    const r = bookBars(refs, words, 'rate');
    expect(r[1]!.value).toBeCloseTo(2.5);
    expect(rate(1, 0)).toBe(0);
  });

  it('lists every chapter of the book, also those without hits', () => {
    const c = chapterBars(refs, words, 43, 'abs');
    expect(c.map((b) => [b.key, b.count])).toEqual([
      [3, 2],
      [15, 1],
      [16, 0],
    ]);
    expect(chapterBars(refs, words, 43, 'rate')[0]!.value).toBeCloseTo(2.5);
  });
});

describe('selection', () => {
  it('filters by book, chapter and form', () => {
    expect(selectedIndices(analysis, NO_SELECTION)).toEqual([0, 1, 2, 3]);
    expect(selectedIndices(analysis, { book: 43, chapter: null, form: null })).toEqual([0, 1, 2]);
    expect(selectedIndices(analysis, { book: 43, chapter: 3, form: null })).toEqual([0, 1]);
    expect(selectedIndices(analysis, { book: null, chapter: null, form: { table: 'forms', index: 0 } })).toEqual([0, 2, 3]);
    expect(selectedIndices(analysis, { book: 43, chapter: null, form: { table: 'forms', index: 0 } })).toEqual([0, 2]);
    expect(selectedIndices(analysis, { book: null, chapter: null, form: { table: 'originals', index: 0 } })).toEqual([3]);
  });
});

describe('set operations', () => {
  const a = [3, 1, 2, 2];
  const b = [2, 4, 3];
  it('builds union, intersection and difference, ascending without repeats', () => {
    expect(combine(a, b, 'union')).toEqual([1, 2, 3, 4]);
    expect(combine(a, b, 'and')).toEqual([2, 3]);
    expect(combine(a, b, 'minus')).toEqual([1]);
    expect(combine([], b, 'minus')).toEqual([]);
  });

  it('names the result', () => {
    expect(combinedName('Liebe', 'Glaube', 'and')).toBe('Liebe ∩ Glaube');
    expect(combinedName('x'.repeat(200), 'y', 'minus', 20)).toHaveLength(20);
  });
});

describe('verse list anchors', () => {
  it('joins consecutive verses of one chapter, never across chapters', () => {
    expect(toAnchors([43_003_017, 43_003_016, 43_003_018, 43_004_001, 43_003_020])).toEqual([
      { type: 'bible', version: null, canonFrom: 43_003_016, canonTo: 43_003_018 },
      { type: 'bible', version: null, canonFrom: 43_003_020, canonTo: 43_003_020 },
      { type: 'bible', version: null, canonFrom: 43_004_001, canonTo: 43_004_001 },
    ]);
  });

  it('expands list passages into verses (KJV counting), skipping work passages', () => {
    expect(expandRange(43_003_035, 43_004_002)).toEqual([43_003_035, 43_003_036, 43_004_001, 43_004_002]);
    // "Whole chapter" end (verse 999) stops at the last verse: Jude has 25 verses.
    expect(expandRange(65_001_024, 65_001_999)).toEqual([65_001_024, 65_001_025]);
    const ids = anchorIds(
      [
        { type: 'bible', canonFrom: 43_003_017, canonTo: 43_003_016 },
        { type: 'work', workSlug: 'x', lang: 'de', blockId: 1, charStart: 0, charEnd: 1 },
        { type: 'bible', canonFrom: 43_003_016, canonTo: 43_003_016 },
      ],
      expandRange,
      100,
    );
    expect(ids).toEqual([43_003_016, 43_003_017]);
    expect(anchorIds([{ type: 'bible', canonFrom: 43_003_001, canonTo: 43_003_036 }], expandRange, 5)).toHaveLength(5);
  });
});

describe('operands', () => {
  it('round-trips operand keys and rejects garbage', () => {
    for (const o of [{ kind: 'tab', tab: 'grammar' }, { kind: 'saved', id: 7 }, { kind: 'list', id: 3 }] as const) {
      expect(parseOperandKey(operandKey(o))).toEqual(o);
    }
    expect(parseOperandKey('tab:works')).toBeNull();
    expect(parseOperandKey('list:-1')).toBeNull();
    expect(parseOperandKey('')).toBeNull();
  });

  const saved = (kind: string, query: string, filters: SavedSearch['filters'] = {}): SavedSearch => ({ id: 1, name: 'n', kind, query, filters, createdAt: 0, updatedAt: 0 });

  it('turns saved Bible and Strong searches into hit sources', () => {
    const b = savedSource(saved('bible', 'Gnade Liebe', { version: 'LUT1912', range: 'builtin:gospels' }), [], 'KJV');
    expect(b?.kind).toBe('bible');
    if (b?.kind === 'bible') {
      expect(b.version).toBe('LUT1912');
      expect(b.query.all).toHaveLength(2);
      expect(b.scope.ranges?.length).toBeGreaterThan(0);
    }
    expect(savedSource(saved('strong', '', { strong: { testament: 'NT', number: 26 } }), [], 'KJV')).toEqual({ kind: 'strong', version: 'KJV', testament: 'NT', number: 26, scope: {} });
    expect(savedSource(saved('bible', 'G26'), [], 'KJV')?.kind).toBe('strong');
    expect(savedSource(saved('works', 'Gnade'), [], 'KJV')).toBeNull();
    expect(savedSource(saved('bible', '-Gnade'), [], 'KJV')).toBeNull();
    // A range typed into the query replaces the picked one; an unknown one makes no operand.
    const typed = savedSource(saved('bible', 'Gnade in:Joh', { range: 'builtin:gospels' }), [], 'KJV', 'de');
    expect(typed?.kind === 'bible' && typed.scope.ranges).toEqual([[43_000_000, 43_999_999]]);
    expect(typed?.kind === 'bible' && typed.query.all).toEqual([[{ kind: 'term', text: 'Gnade' }]]);
    expect(savedSource(saved('bible', 'Gnade in:Xyz'), [], 'KJV', 'de')).toBeNull();
  });

  it('turns a saved grammar search into a grammar hit source with its range and basis', () => {
    const grammar = { testament: 'NT' as const, slots: [{ strongs: [], morph: { pos: ['article'] } }, { strongs: [2316], morph: {} }], links: [{ kind: 'followed' as const, distance: 0, agree: true }] };
    const g = savedSource(saved('grammar', '[art] +0 agree [G2316]', { grammar, basis: 'tr', range: 'builtin:pauline' }), [], 'KJV');
    expect(g?.kind).toBe('grammar');
    if (g?.kind === 'grammar') {
      expect(g.query.basis).toBe('tr');
      expect(g.query.slots.map((s) => s.strongs)).toEqual([[], [2316]]);
      expect(g.query.links).toEqual([{ kind: 'followed', distance: 0, agree: true }]);
      expect(g.query.ranges).toEqual([[45_000_000, 57_999_999]]);
    }
    expect(savedSource(saved('grammar', '[x]', { grammar: { testament: 'NT', slots: [{ strongs: [], morph: {} }], links: [] } }), [], 'KJV')).toBeNull();
  });
});

describe('KWIC', () => {
  const segs = (s: string) => s.split(/(\[[^\]]+\])/).filter(Boolean).map((t) => (t.startsWith('[') ? { t: t.slice(1, -1), h: true } : { t, h: false }));

  it('centres the first marked run, joining marked words split by spaces', () => {
    expect(kwicLine(0, segs('Denn also hat [Gott] die Welt [geliebt]'))).toEqual({ index: 0, left: 'Denn also hat ', key: 'Gott', right: ' die Welt geliebt' });
    expect(kwicLine(1, segs('der [Sohn] [Gottes] ist'))?.key).toBe('Sohn Gottes');
    expect(kwicLine(2, segs('kein Treffer'))).toBeNull();
  });

  it('sorts by left context (nearest word first), keyword or right context', () => {
    const lines = [
      kwicLine(0, segs('und der [Herr] sprach')),
      kwicLine(1, segs('Abram [Herr] gab')),
      kwicLine(2, segs('da sprach der [Herr] aber')),
    ].map((l) => l!);
    // abram | der·sprach | der·und
    expect(sortKwic(lines, 'left', 'de').map((l) => l.index)).toEqual([1, 2, 0]);
    expect(sortKwic(lines, 'right', 'de').map((l) => l.index)).toEqual([2, 1, 0]);
    expect(sortKwic(lines, 'order', 'de').map((l) => l.index)).toEqual([0, 1, 2]);
  });

  it('cuts context at word boundaries', () => {
    expect(tail('eins zwei drei vier', 9)).toBe('…drei vier');
    expect(tail('eins zwei drei vier', 7)).toBe('… vier');
    expect(head('eins zwei drei vier', 10)).toBe('eins zwei…');
    expect(head('kurz', 10)).toBe('kurz');
  });
});
