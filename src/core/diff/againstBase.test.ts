/** Marking any editions against a base (CW1a): same language by word, other languages by lemma, else none. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, wordsOf, type DiffOptions } from './words';
import { hasLemmas, markWords, marksAgainstBase, needsLemmas, pairMode, sameLanguage, type MarkEdition, type MarkWord } from './againstBase';
import { chapterLinks, collectStrongLinks, likelyLemma, strongLinks } from './lemmas';

const EXACT: DiffOptions = { ignoreCase: false, ignorePunct: false, ignoreAccents: false, byLemma: false };

/** Links of a word: a lemma key (certain), `key@‰`, or several separated by "|". */
type Spec = string | null;
const linksOf = (spec: Spec) =>
  (spec ?? '')
    .split('|')
    .filter(Boolean)
    .map((p) => {
      const [key, pm] = p.split('@');
      return { key: key!, confidence: pm ? Number(pm) : 1000 };
    });

/** An edition from verse texts; `lemmas[v][w]` gives word w of verse v its links. */
function edition(code: string, lang: string, texts: string[], lemmas?: Spec[][], firstCanon = 43_001_001): MarkEdition {
  return {
    code,
    lang,
    verses: texts.map((text, v) => ({
      canonIds: [firstCanon + v],
      words: wordsOf(text, '[]', firstCanon + v).map((w, i): MarkWord => {
        const links = linksOf(lemmas?.[v]?.[i] ?? null);
        return { ...w, lemma: links.find((l) => l.confidence >= 500)?.key ?? null, links };
      }),
    })),
  };
}

const marked = (e: MarkEdition, m: Map<number, Set<number>> | undefined) =>
  e.verses.map((v, i) => [...(m?.get(i) ?? [])].sort((a, b) => a - b).map((w) => v.words[w]!.form));

describe('pair modes', () => {
  const lut = edition('LUT1912', 'de', ['Im Anfang war das Wort'], [['NT1722', 'NT746', 'NT2258', null, 'NT3056']]);
  const elb = edition('ELB1905', 'de', ['Im Anfang war das Wort']);
  const kjv = edition('KJV', 'en', ['In the beginning was the Word'], [['NT1722', null, 'NT746', 'NT2258', null, 'NT3056']]);
  const plbg = edition('PLBG', 'pl', ['Na początku było Słowo']);

  it('compares one language by word, another by lemma when both link Strong numbers, else not at all', () => {
    expect(pairMode(lut, lut)).toBe('base');
    expect(pairMode(lut, elb)).toBe('word');
    expect(pairMode(lut, kjv)).toBe('lemma');
    expect(pairMode(lut, plbg)).toBe('none');
    expect(pairMode(elb, kjv)).toBe('none');
    expect(sameLanguage('de', 'de-1912')).toBe(true);
    expect(hasLemmas(elb)).toBe(false);
  });

  it('asks for lemma data only where a pair needs it', () => {
    expect(needsLemmas(lut, [lut, elb], DEFAULT_OPTIONS)).toEqual([]);
    expect(needsLemmas(lut, [lut, elb, kjv], DEFAULT_OPTIONS)).toEqual(['LUT1912', 'KJV']);
    expect(needsLemmas(lut, [lut, elb], { byLemma: true })).toEqual(['LUT1912', 'ELB1905']);
  });
});

describe('marks against a base', () => {
  it('marks the words of a same-language edition that the base does not have (LCS)', () => {
    const lut = edition('LUT1912', 'de', ['Im Anfang war das Wort, und das Wort war bei Gott.']);
    const elb = edition('ELB1905', 'de', ['Im Anfang war das Wort, und das Wort war bei Gott.', 'Dieses war im Anfang bei Gott.'], undefined);
    const lutTwo = edition('LUT1912', 'de', ['Im Anfang war das Wort, und das Wort war bei Gott.', 'Dasselbe war im Anfang bei Gott.']);
    const r = marksAgainstBase(lutTwo, [lutTwo, elb], DEFAULT_OPTIONS);
    expect(r.get('LUT1912')).toMatchObject({ mode: 'base', count: 0 });
    expect(marked(elb, r.get('ELB1905')?.marks)).toEqual([[], ['Dieses']]);
    expect(r.get('ELB1905')?.count).toBe(1);
    // A verse the base lacks is marked whole.
    const only = marksAgainstBase(lut, [elb], DEFAULT_OPTIONS).get('ELB1905')!;
    expect(marked(elb, only.marks)[1]).toEqual(['Dieses', 'war', 'im', 'Anfang', 'bei', 'Gott.']);
  });

  it('follows the case, punctuation and accent options', () => {
    const base = edition('A', 'de', ['Und Gott sprach: Es werde Licht']);
    const other = edition('B', 'de', ['und Gott sprach, es werde Lícht']);
    const words = (o: DiffOptions) => marked(other, marksAgainstBase(base, [other], o).get('B')?.marks)[0];
    expect(words(EXACT)).toEqual(['und', 'sprach,', 'es', 'Lícht']);
    expect(words({ ...EXACT, ignoreCase: true })).toEqual(['sprach,', 'Lícht']);
    expect(words({ ...EXACT, ignoreCase: true, ignorePunct: true })).toEqual(['Lícht']);
    expect(words({ ...EXACT, ignoreCase: true, ignorePunct: true, ignoreAccents: true })).toEqual([]);
  });

  it('marks a cross-language edition by lemma, whatever the word order', () => {
    // LUT: "Denn also hat Gott die Welt geliebt" ↔ KJV: "For God so loved the world" (+ "only begotten" only in KJV).
    const lut = edition('LUT1912', 'de', ['Also hat Gott die Welt geliebt'], [['NT3779', null, 'NT2316', null, 'NT2889', 'NT25']]);
    const kjv = edition('KJV', 'en', ['For God so loved the world his only begotten'], [['NT1063', 'NT2316', 'NT3779', 'NT25', null, 'NT2889', null, 'NT3439', null]]);
    const r = marksAgainstBase(lut, [kjv], DEFAULT_OPTIONS).get('KJV')!;
    expect(r.mode).toBe('lemma');
    expect(marked(kjv, r.marks)).toEqual([['For', 'only']]);
    // The options do not change a lemma comparison.
    expect(marksAgainstBase(lut, [kjv], EXACT).get('KJV')!.count).toBe(2);
  });

  it('counts repeated lemmas: a second occurrence the base lacks is marked', () => {
    const base = edition('A', 'de', ['Wort und'], [['NT3056', 'NT2532']]);
    const other = edition('B', 'en', ['Word and Word'], [['NT3056', 'NT2532', 'NT3056']]);
    expect(marked(other, marksAgainstBase(base, [other], DEFAULT_OPTIONS).get('B')?.marks)).toEqual([['Word']]);
  });

  it('lets a word linked to several original words use up each of them', () => {
    const base = edition('A', 'de', ['das Wort und'], [['NT3588', 'NT3056', 'NT2532']]);
    const other = edition('B', 'en', ['the Word and Word'], [['NT3588|NT3056', 'NT3588|NT3056', 'NT2532', 'NT3056']]);
    expect(marked(other, marksAgainstBase(base, [other], DEFAULT_OPTIONS).get('B')?.marks)).toEqual([['Word']]);
  });

  it('counts a phrase tagged to one original word once (KJV "the beginning")', () => {
    // John 1:1 as the packages link it: KJV tags "the beginning" and "the Word" as phrases.
    const lut = edition('LUT1912', 'de', ['Im Anfang war das Wort, und das Wort war bei Gott, und Gott war das Wort.'], [
      ['NT1722', 'NT746', 'NT1510', 'NT3588@373', 'NT3056', 'NT2532', 'NT3588@365', 'NT3056', 'NT1510', 'NT4314', 'NT2316', 'NT2532', 'NT2316', 'NT1510', 'NT3588@458', 'NT3056'],
    ]);
    const kjv = edition('KJV', 'en', ['In the beginning was the Word, and the Word was with God, and the Word was God.'], [
      ['NT1722', 'NT746', 'NT746', 'NT1510', 'NT3588|NT3056', 'NT3588|NT3056', 'NT2532', 'NT3588|NT3056', 'NT3588|NT3056', 'NT1510', 'NT4314', 'NT3588|NT2316', 'NT2532', 'NT3588|NT3056', 'NT3588|NT3056', 'NT1510', 'NT2316'],
    ]);
    expect(marked(kjv, marksAgainstBase(lut, [kjv], DEFAULT_OPTIONS).get('KJV')?.marks)).toEqual([[]]);
  });

  it('does not mark a verse whose base text links no original words', () => {
    const base = edition('A', 'de', ['Wort', 'ohne Zuordnung'], [['NT3056'], [null, null]]);
    const other = edition('B', 'en', ['Word', 'without links'], [['NT3056'], ['NT5565', null]]);
    expect(marked(other, marksAgainstBase(base, [other], DEFAULT_OPTIONS).get('B')?.marks)).toEqual([[], []]);
  });

  it('compares by lemma in one language only where both editions link, else by word', () => {
    const base = edition('KJV', 'en', ['In the beginning was the Word'], [['NT1722', null, 'NT746', 'NT2258', null, 'NT3056']]);
    const unlinked = edition('WEB', 'en', ['In the beginning was the Word']);
    const linked = edition('BSB', 'en', ['At the start was the Word'], [['NT1722', null, 'NT746', 'NT2258', null, 'NT3056']]);
    const byLemma = { ...DEFAULT_OPTIONS, byLemma: true };
    const r = marksAgainstBase(base, [unlinked, linked], byLemma);
    // The same text without links is not marked because the base's words carry lemma keys.
    expect(r.get('WEB')?.count).toBe(0);
    // Linked words with the same original word are equal whatever the rendering.
    expect(r.get('BSB')?.count).toBe(0);
    expect(marksAgainstBase(base, [linked], DEFAULT_OPTIONS).get('BSB')?.count).toBe(2);
  });

  it('matches any of a word’s original words, and only likely links mark', () => {
    // LUT "Wort" links the article and the noun; KJV "Word" only the noun.
    const lut = edition('LUT1912', 'de', ['das Wort Gott'], [[null, 'NT3588|NT3056', 'NT2316@300']]);
    const kjv = edition('KJV', 'en', ['the Word God Lord'], [['NT3588', 'NT3056', 'NT2316', 'NT2962@300']]);
    const r = marksAgainstBase(lut, [kjv], DEFAULT_OPTIONS).get('KJV')!;
    // "God" counts against the base's uncertain link; "Lord" is uncertain itself and stays unmarked.
    expect(marked(kjv, r.marks)).toEqual([[]]);
    const other = edition('X', 'en', ['the Word Spirit'], [['NT3588', 'NT3056', 'NT4151']]);
    expect(marked(other, marksAgainstBase(lut, [other], DEFAULT_OPTIONS).get('X')?.marks)).toEqual([['Spirit']]);
  });

  it('marks the linked words of a verse the base lacks, by lemma too', () => {
    const base = edition('A', 'de', ['Wort'], [['NT3056']]);
    const other = edition('B', 'en', ['Word', 'and more'], [['NT3056'], ['NT2532', null]]);
    expect(marked(other, marksAgainstBase(base, [other], DEFAULT_OPTIONS).get('B')?.marks)).toEqual([[], ['and']]);
  });

  it('leaves editions without a way to compare unmarked', () => {
    const lut = edition('LUT1912', 'de', ['Im Anfang war das Wort'], [['NT1722', 'NT746', 'NT2258', null, 'NT3056']]);
    const plbg = edition('PLBG', 'pl', ['Na początku było Słowo']);
    expect(marksAgainstBase(lut, [plbg], DEFAULT_OPTIONS).get('PLBG')).toEqual({ mode: 'none', marks: new Map(), count: 0 });
  });

  it('pairs verses by canon id, also where an edition joins two verses in one', () => {
    const base = edition('A', 'de', ['Erster Vers.', 'Zweiter Vers.']);
    const joined: MarkEdition = { code: 'B', lang: 'de', verses: [{ canonIds: [43_001_001, 43_001_002], words: markWords('Erster Vers. Zweiter Vers.', '[]', 43_001_001) }] };
    expect(marksAgainstBase(base, [joined], DEFAULT_OPTIONS).get('B')?.count).toBe(0);
  });
});

describe('original-word links', () => {
  it('reads the parallel reader’s rows: every link of a token, the first likely one as its lemma', () => {
    const map = collectStrongLinks([
      {
        canonIds: [43_001_001],
        strongs: [
          [0, 1722, 0, 1000],
          [2, 746, 0, 400],
          [2, 747, 0, 900],
          [4, 430, 1],
        ],
      },
    ]);
    const links = strongLinks(map);
    expect(links(43_001_001, { index: 2, srcWordIds: [] })).toEqual([
      { key: 'NT746', confidence: 400 },
      { key: 'NT747', confidence: 900 },
    ]);
    const lemmaOf = likelyLemma(links);
    expect(lemmaOf(43_001_001, { index: 0, srcWordIds: [] })).toBe('NT1722');
    expect(lemmaOf(43_001_001, { index: 2, srcWordIds: [] })).toBe('NT747');
    expect(lemmaOf(43_001_001, { index: 4, srcWordIds: [] })).toBe('OT430');
    expect(lemmaOf(43_001_001, { index: 1, srcWordIds: [] })).toBeNull();
    expect(lemmaOf(43_001_002, { index: 0, srcWordIds: [] })).toBeNull();
  });

  it('reads a chapter: tagged words first, then the edition’s own numbers, then the alignment', () => {
    const links = chapterLinks({
      verses: [{ canonId: 43_001_001, verse: 1 }],
      words: [
        { id: 7, testament: 'NT', strong: 3056 },
        { id: 8, testament: 'NT', strong: 2316 },
        { id: 9, testament: 'NT', strong: 746 },
      ],
      tokenStrongs: [{ canonId: 43_001_001, tokenIndex: 1, testament: 'NT', strong: 2258 }],
      aligns: [
        [1, 2, 8, 0, 300],
        [1, 2, 9, 1, 800],
        [1, 3, 9, 1, 420],
        [1, 1, 9, 0, 1000],
      ],
    })!;
    expect(links(43_001_001, { index: 0, srcWordIds: [7] })).toEqual([{ key: 'NT3056', confidence: 1000 }]);
    expect(links(43_001_001, { index: 1, srcWordIds: [] })).toEqual([{ key: 'NT2258', confidence: 1000 }]);
    // A reliable alignment counts in full, a candidate with its confidence.
    expect(links(43_001_001, { index: 2, srcWordIds: [] })).toEqual([{ key: 'NT2316', confidence: 1000 }]);
    expect(likelyLemma(links)(43_001_001, { index: 3, srcWordIds: [] })).toBeNull();
    expect(chapterLinks({ words: [], tokenStrongs: [] })).toBeNull();
  });

  it('gives each word the links of the tokens it covers', () => {
    // "Wort," is one word over two tokens ("Wort" and ","), the second unlinked.
    const words = markWords('das Wort,', JSON.stringify([[0, 3], [1, 4], [0, 1]]), 43_001_001, strongLinks(collectStrongLinks([{ canonIds: [43_001_001], strongs: [[1, 3056, 0, 1000], [0, 3588, 0, 200]] }])));
    expect(words.map((w) => [w.form, w.lemma, w.links.map((l) => l.key)])).toEqual([
      ['das', null, ['NT3588']],
      ['Wort,', 'NT3056', ['NT3056']],
    ]);
  });
});
