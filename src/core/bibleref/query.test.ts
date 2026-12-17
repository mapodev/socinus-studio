import { describe, expect, it } from 'vitest';
import { canonId } from './canon';
import { findPericopes, interpretQuery, parseReferenceHits, parseTail, normalizeTail, type QueryLang } from './query';
import { PERICOPES } from './pericopes';
import { parsePolishReferences, parseQuery } from './parser';
import { withinBudget } from '../../testing/budget';

const c = (book: number, chapter: number, verse: number) => canonId({ book, chapter, verse });

/** [input, lang, book, chapter, first canon, last canon] */
const SINGLE: [string, QueryLang, number, number, number, number][] = [
  ['jn 1 1', 'en', 43, 1, c(43, 1, 1), c(43, 1, 1)],
  ['jn 1 1', 'de', 43, 1, c(43, 1, 1), c(43, 1, 1)],
  ['Joh 1,1', 'de', 43, 1, c(43, 1, 1), c(43, 1, 1)],
  ['Joh. 1,1', 'de', 43, 1, c(43, 1, 1), c(43, 1, 1)],
  ['John 1:1', 'en', 43, 1, c(43, 1, 1), c(43, 1, 1)],
  ['J 1,1', 'de', 43, 1, c(43, 1, 1), c(43, 1, 1)],
  ['J 1,1', 'pl', 43, 1, c(43, 1, 1), c(43, 1, 1)],
  ['J 3:16', 'en', 43, 3, c(43, 3, 16), c(43, 3, 16)],
  ['1 J 1,1', 'de', 62, 1, c(62, 1, 1), c(62, 1, 1)],
  ['1J 1,1', 'pl', 62, 1, c(62, 1, 1), c(62, 1, 1)],
  ['I J 1,1', 'pl', 62, 1, c(62, 1, 1), c(62, 1, 1)],
  ['3 J 4', 'pl', 64, 1, c(64, 1, 4), c(64, 1, 4)],
  ['1 Kor 13', 'de', 46, 13, c(46, 13, 1), c(46, 13, 13)],
  ['1Kor13', 'de', 46, 13, c(46, 13, 1), c(46, 13, 13)],
  ['1 Kor. 13,4-7', 'de', 46, 13, c(46, 13, 4), c(46, 13, 7)],
  ['1 Cor 13:4-7', 'en', 46, 13, c(46, 13, 4), c(46, 13, 7)],
  ['2 Kor 5,17', 'pl', 47, 5, c(47, 5, 17), c(47, 5, 17)],
  ['Rz 8,28', 'pl', 45, 8, c(45, 8, 28), c(45, 8, 28)],
  ['Rz 8,28', 'de', 45, 8, c(45, 8, 28), c(45, 8, 28)],
  ['Rdz 1,1', 'pl', 1, 1, c(1, 1, 1), c(1, 1, 1)],
  ['Rdz 1,1-3', 'pl', 1, 1, c(1, 1, 1), c(1, 1, 3)],
  ['Wj 20,1-17', 'pl', 2, 20, c(2, 20, 1), c(2, 20, 17)],
  ['Łk 15,11-32', 'pl', 42, 15, c(42, 15, 11), c(42, 15, 32)],
  ['Lk 15,11', 'pl', 42, 15, c(42, 15, 11), c(42, 15, 11)],
  ['Mt 5,3-12', 'pl', 40, 5, c(40, 5, 3), c(40, 5, 12)],
  ['Dz 2,38', 'pl', 44, 2, c(44, 2, 38), c(44, 2, 38)],
  ['Flp 2,5-11', 'pl', 50, 2, c(50, 2, 5), c(50, 2, 11)],
  ['Hbr 11,1', 'pl', 58, 11, c(58, 11, 1), c(58, 11, 1)],
  ['1 P 2,24', 'pl', 60, 2, c(60, 2, 24), c(60, 2, 24)],
  ['Ap 21,4', 'pl', 66, 21, c(66, 21, 4), c(66, 21, 4)],
  ['Ps 23', 'de', 19, 23, c(19, 23, 1), c(19, 23, 6)],
  ['psalm 23', 'en', 19, 23, c(19, 23, 1), c(19, 23, 6)],
  ['Ps 119,105', 'pl', 19, 119, c(19, 119, 105), c(19, 119, 105)],
  ['Rom 8', 'en', 45, 8, c(45, 8, 1), c(45, 8, 39)],
  ['gen 1:1-3', 'en', 1, 1, c(1, 1, 1), c(1, 1, 3)],
  ['Phil 1 1', 'de', 50, 1, c(50, 1, 1), c(50, 1, 1)],
  ['Phlm 5', 'de', 57, 1, c(57, 1, 5), c(57, 1, 5)],
  ['Jude 4', 'en', 65, 1, c(65, 1, 4), c(65, 1, 4)],
  ['Joh 3,16f', 'de', 43, 3, c(43, 3, 16), c(43, 3, 17)],
  ['Joh 3,16ff', 'de', 43, 3, c(43, 3, 16), c(43, 3, 36)],
  ['Joh 3,16-4,2', 'de', 43, 3, c(43, 3, 16), c(43, 4, 2)],
  ['John 3:16-4:2', 'en', 43, 3, c(43, 3, 16), c(43, 4, 2)],
  ['Joh 3 bis 5', 'de', 43, 3, c(43, 3, 1), c(43, 5, 47)],
  ['John 3 to 5', 'en', 43, 3, c(43, 3, 1), c(43, 5, 47)],
  ['J 3 do 5', 'pl', 43, 3, c(43, 3, 1), c(43, 5, 47)],
  ['Joh 3 – 5', 'de', 43, 3, c(43, 3, 1), c(43, 5, 47)],
  ['John 3-5', 'en', 43, 3, c(43, 3, 1), c(43, 5, 47)],
  ['Mk 1-3', 'de', 41, 1, c(41, 1, 1), c(41, 3, 35)],
  ['Joh 3,16 bis 18', 'de', 43, 3, c(43, 3, 16), c(43, 3, 18)],
  ['John 3:16 through 18', 'en', 43, 3, c(43, 3, 16), c(43, 3, 18)],
  ['  Joh   3 ,  16  ', 'de', 43, 3, c(43, 3, 16), c(43, 3, 16)],
];

describe('reference interpretation: single results', () => {
  it.each(SINGLE)('%s (%s)', (input, lang, book, chapter, from, to) => {
    const hits = parseReferenceHits(input, lang);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.ref.book).toBe(book);
    expect(hits[0]!.ref.chapter).toBe(chapter);
    expect(hits[0]!.ref.canonFrom).toBe(from);
    expect(hits[0]!.ref.canonTo).toBe(to);
  });
});

describe('verse lists', () => {
  it('reads Mt 5,3.5.7 as three spans', () => {
    for (const [q, lang] of [['Mt 5,3.5.7', 'de'], ['Mt 5:3,5,7', 'en'], ['Mt 5,3.5.7', 'pl']] as const) {
      const [hit] = parseReferenceHits(q, lang);
      expect(hit!.spans).toEqual([
        { from: c(40, 5, 3), to: c(40, 5, 3) },
        { from: c(40, 5, 5), to: c(40, 5, 5) },
        { from: c(40, 5, 7), to: c(40, 5, 7) },
      ]);
      expect(hit!.ref.verseFrom).toBe(3);
      expect(hit!.ref.verseTo).toBe(7);
      expect(hit!.ref.canonFrom).toBe(c(40, 5, 3));
      expect(hit!.ref.canonTo).toBe(c(40, 5, 7));
    }
  });
  it('mixes ranges and single verses', () => {
    const [hit] = parseReferenceHits('Röm 8,1-4.28', 'de');
    expect(hit!.spans).toEqual([
      { from: c(45, 8, 1), to: c(45, 8, 4) },
      { from: c(45, 8, 28), to: c(45, 8, 28) },
    ]);
  });
});

describe('ambiguity', () => {
  it('offers Philippians and Philemon for "ph 1 1"', () => {
    const hits = parseReferenceHits('ph 1 1', 'de');
    expect(hits.map((h) => h.ref.book).sort()).toEqual([50, 57]);
  });
  it('drops candidates whose chapter does not exist', () => {
    // Philemon has one chapter, so "ph 2 1" can only be Philippians.
    expect(parseReferenceHits('ph 2 1', 'en').map((h) => h.ref.book)).toEqual([50]);
  });
  it('offers John, Joel, Jonah and Job for "jo 1 1"', () => {
    expect(parseReferenceHits('jo 1 1', 'en').map((h) => h.ref.book).sort((a, b) => a - b)).toEqual([18, 29, 32, 43]);
  });
  it('does not treat a numbered form as ambiguous', () => {
    expect(parseReferenceHits('1 jo 1 1', 'en').map((h) => h.ref.book)).toEqual([62]);
  });
});

describe('rejections', () => {
  it.each([
    ['Joh 99,1', 'de'],
    ['Joh 3,99', 'de'],
    ['Joh 3,0', 'de'],
    ['Joh 5-3', 'de'],
    ['', 'de'],
    ['hello world 1,1', 'en'],
    ['Mt 5,3.x', 'de'],
    ['1 4 5', 'de'],
  ] as const)('%s yields nothing', (q, lang) => {
    expect(parseReferenceHits(q, lang)).toEqual([]);
  });
});

describe('range words and tails', () => {
  it('normalizes range words', () => {
    expect(normalizeTail('3 bis 5')).toBe('3-5');
    expect(normalizeTail('3 to 5')).toBe('3-5');
    expect(normalizeTail('3 do 5')).toBe('3-5');
    expect(normalizeTail('3 – 5')).toBe('3-5');
    expect(normalizeTail('3 , 16')).toBe('3,16');
  });
  it('treats a bare number in a one-chapter book as a verse', () => {
    expect(parseTail('5', true)).toMatchObject({ chapter: 1, verses: [{ from: 5, to: 5 }] });
    expect(parseTail('5', false)).toMatchObject({ chapter: 5 });
  });
});

describe('passages by name', () => {
  it.each([
    ['Bergpredigt', 'Mt 5-7', c(40, 5, 1), c(40, 7, 29)],
    ['Sermon on the Mount', 'Mt 5-7', c(40, 5, 1), c(40, 7, 29)],
    ['Kazanie na górze', 'Mt 5-7', c(40, 5, 1), c(40, 7, 29)],
    ['kazanie na gorze', 'Mt 5-7', c(40, 5, 1), c(40, 7, 29)],
    ['Prodigal son', 'Lk 15:11-32', c(42, 15, 11), c(42, 15, 32)],
    ['verlorener sohn', 'Lk 15:11-32', c(42, 15, 11), c(42, 15, 32)],
    ['Syn marnotrawny', 'Lk 15:11-32', c(42, 15, 11), c(42, 15, 32)],
    ['Vaterunser', 'Mt 6:9-13', c(40, 6, 9), c(40, 6, 13)],
    ['Good Samaritan', 'Lk 10:25-37', c(42, 10, 25), c(42, 10, 37)],
    ['Zehn Gebote', 'Ex 20:1-17', c(2, 20, 1), c(2, 20, 17)],
    ['Hohelied der Liebe', '1 Kor 13', c(46, 13, 1), c(46, 13, 13)],
    ['Beatitudes', 'Mt 5:3-12', c(40, 5, 3), c(40, 5, 12)],
    ['Sintflut', 'Gen 6-9', c(1, 6, 1), c(1, 9, 29)],
  ])('%s', (name, ref, from, to) => {
    const [hit] = findPericopes(name);
    expect(hit).toBeDefined();
    expect(PERICOPES[hit!.pericope!]!.ref).toBe(ref);
    expect(hit!.kind).toBe('pericope');
    expect(hit!.ref.canonFrom).toBe(from);
    expect(hit!.ref.canonTo).toBe(to);
  });
  it('matches prefixes of names', () => {
    expect(findPericopes('bergpre')).toHaveLength(1);
    expect(findPericopes('sermon')).toHaveLength(1);
    expect(findPericopes('prodigal')).toHaveLength(1);
  });
  it('does not match short or numeric input', () => {
    expect(findPericopes('be')).toEqual([]);
    expect(findPericopes('3,16')).toEqual([]);
    expect(findPericopes('')).toEqual([]);
  });
  it('every table entry resolves to a valid passage', () => {
    for (const p of PERICOPES) {
      const hits = parseReferenceHits(p.ref, 'en');
      expect(hits, p.ref).toHaveLength(1);
      expect(p.names.de.length && p.names.en.length && p.names.pl.length, p.ref).toBeTruthy();
    }
  });
  it('interpretQuery returns references before names', () => {
    const hits = interpretQuery('Joh 3,16', 'de');
    expect(hits[0]!.kind).toBe('reference');
    expect(interpretQuery('Bergpredigt', 'de')[0]!.kind).toBe('pericope');
  });
});

describe('parseQuery in Polish (QA 0.4.0 round 4)', () => {
  // Fields that take one typed passage (verse lists, prayer list, note embeds, studies, sermons)
  // use `parseQuery` with the UI language; Polish users type the Polish forms.
  it.each([
    ['J 3,16', 43, 3, 16],
    ['Jana 3,16', 43, 3, 16],
    ['Rz 8,28', 45, 8, 28],
    ['Dz 2,1', 44, 2, 1],
    ['Łk 2,1', 42, 2, 1],
    ['Rdz 1,1', 1, 1, 1],
    ['Hbr 1,8', 58, 1, 8],
    ['Joh 3,16', 43, 3, 16],
    ['Mt 5,3', 40, 5, 3],
  ])('%s', (input, book, chapter, verse) => {
    const r = parseQuery(input, 'pl');
    expect(r && [r.book, r.chapter, r.verseFrom]).toEqual([book, chapter, verse]);
  });
  it('keeps German and English unchanged', () => {
    expect(parseQuery('J 3,16', 'de')).toBeNull();
    expect(parseQuery('Joh 3,16', 'de')?.book).toBe(43);
    expect(parseQuery('John 3:16', 'en')?.book).toBe(43);
  });
});

describe('long input (review 0.4.0 round 4)', () => {
  // "1" + 40,000 spaces + "!" took 3.4 s: `\s*\.?\s*` after the book number backtracked quadratically.
  it.each([
    ['digit + spaces', '1' + ' '.repeat(40_000) + '!'],
    ['numeral + spaces', 'ii' + ' '.repeat(40_000) + '!'],
    ['words', 'Jana '.repeat(8_000) + '!'],
  ])('stays fast: %s', (name, input) => {
    expect(parseReferenceHits(input, 'pl')).toEqual([]);
    expect(parsePolishReferences(input)).toEqual([]);
    expect(parsePolishReferences(`${input};${input}`)).toEqual([]);
    expect(parseQuery(input, 'pl')).toBeNull();
    const r = withinBudget(`reference parser, long input: ${name}`, 50, () => {
      parseReferenceHits(input, 'pl');
      parsePolishReferences(input);
      parsePolishReferences(`${input};${input}`);
      parseQuery(input, 'pl');
    });
    expect(r.median, r.line).toBeLessThanOrEqual(r.limit);
  });
  it('still reads numbered books with a dot', () => {
    expect(parseReferenceHits('1. Kor 13,4', 'de')[0]?.ref.book).toBe(46);
    expect(parseReferenceHits('1.Kor 13', 'de')[0]?.ref.book).toBe(46);
    expect(parseReferenceHits('II Kor 3', 'pl')[0]?.ref.book).toBe(47);
  });
});
