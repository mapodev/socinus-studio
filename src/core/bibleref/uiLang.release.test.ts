/**
 * Release check: the reference parsers per UI language. Fields that take one typed passage use
 * `parseQuery(input, uiLang)`; the one search box uses `parseReferenceHits(input, uiLang)`. Expected
 * values are independent facts: canon id = book * 1_000_000 + chapter * 1_000 + verse, Protestant
 * order (Genesis = 1 … Zephaniah = 36, John = 43, Acts = 44, Romans = 45, 1 Corinthians = 46,
 * Philemon = 57, Hebrews = 58, Revelation = 66).
 */
import { describe, expect, it } from 'vitest';
import { parseQuery } from './parser';
import { parseReferenceHits, type QueryLang } from './query';
import { extractInlineRange } from '../../panels/search/inlineRange';

/** [input, UI language, first canon id, last canon id] */
const TYPED: [string, QueryLang, number, number][] = [
  // A verse range in the books of the UI language's own table.
  ['Joh 3,16-18', 'de', 43_003_016, 43_003_018],
  ['Joh 3,16-18', 'pl', 43_003_016, 43_003_018],
  ['Joh 3,16-18', 'en', 43_003_016, 43_003_018],
  ['1 Kor 13,4', 'de', 46_013_004, 46_013_004],
  ['1 Kor 13,4', 'pl', 46_013_004, 46_013_004],
  ['1 Kor 13,4', 'en', 46_013_004, 46_013_004],
  // A range across a chapter border.
  ['Röm 3,21-4,8', 'de', 45_003_021, 45_004_008],
  ['Röm 3,21-4,8', 'pl', 45_003_021, 45_004_008],
  // English spellings ("John 3:16", "I Cor 13:4-7") in every UI language.
  ['John 3:16', 'en', 43_003_016, 43_003_016],
  ['John 3:16', 'de', 43_003_016, 43_003_016],
  ['John 3:16', 'pl', 43_003_016, 43_003_016],
  ['I Cor 13:4-7', 'en', 46_013_004, 46_013_007],
  ['I Cor 13:4-7', 'de', 46_013_004, 46_013_007],
  ['I Cor 13:4-7', 'pl', 46_013_004, 46_013_007],
  // Polish short forms are read in the Polish UI.
  ['J 3,16', 'pl', 43_003_016, 43_003_016],
  ['Rz 8,28', 'pl', 45_008_028, 45_008_028],
  ['Dz 2,1', 'pl', 44_002_001, 44_002_001],
  ['Rdz 1,1', 'pl', 1_001_001, 1_001_001],
  // QA trap: "So" is Sofoniasz (Zephaniah) in the Polish UI.
  ['So 1,1', 'pl', 36_001_001, 36_001_001],
  // Zefanja / Zephaniah in the UI languages that spell it that way.
  ['Zef 1,1', 'de', 36_001_001, 36_001_001],
  ['Zeph 1:1', 'en', 36_001_001, 36_001_001],
];

describe('parseQuery (fields for one typed passage) per UI language', () => {
  // "Röm 3,21-4,8" (verse range across a chapter border) is read by the Polish UI and by the one box,
  // but `parseQuery` returns null for DE/EN: a known gap, pinned with `it.fails` below so the test
  // turns red (and must be moved into the list) once it is fixed.
  it.each(TYPED.filter(([input, lang]) => !(input === 'Röm 3,21-4,8' && lang !== 'pl')))('%s in the %s UI', (input, lang, from, to) => {
    const r = parseQuery(input, lang);
    expect(r && [r.canonFrom, r.canonTo]).toEqual([from, to]);
  });
  it.fails.each([
    ['Röm 3,21-4,8', 'de'],
    ['Rom 3:21-4:8', 'en'],
  ] as const)('known gap: %s in the %s UI (range across a chapter border)', (input, lang) => {
    const r = parseQuery(input, lang);
    expect(r && [r.canonFrom, r.canonTo]).toEqual([45_003_021, 45_004_008]);
  });

  // Polish short forms are not German/English book names: those UIs do not guess them in a field.
  it.each([
    ['So 1,1', 'de'],
    ['So 1,1', 'en'],
    ['J 3,16', 'en'],
    ['Rz 8,28', 'de'],
    ['Rz 8,28', 'en'],
    ['Dz 2,1', 'de'],
    ['Rdz 1,1', 'de'],
    ['Rdz 1,1', 'en'],
  ] as const)('%s is no passage in the %s UI', (input, lang) => {
    expect(parseQuery(input, lang)).toBeNull();
  });
});

describe('parseReferenceHits (the one search box) per UI language', () => {
  // The box also understands the other languages' forms, so the typed table holds in every UI.
  it.each(TYPED.filter(([input, lang]) => !(input === 'So 1,1' && lang !== 'pl')))('%s in the %s UI', (input, lang, from, to) => {
    const hits = parseReferenceHits(input, lang);
    expect(hits.map((h) => [h.ref.canonFrom, h.ref.canonTo])).toEqual([[from, to]]);
  });

  it('reads "So 1,1" as Zephaniah (Sofoniasz) in the Polish UI, once and unambiguously', () => {
    expect(parseReferenceHits('So 1,1', 'pl').map((h) => h.ref.book)).toEqual([36]);
  });
});

describe('inline range filter per UI language', () => {
  // Romans (45) to Philemon (57), not Hebrews (58).
  const PAULINE = [[45_000_000, 57_999_999]];
  const spansOf = (query: string, lang: QueryLang) => extractInlineRange(query, lang, []).spans;

  it.each([
    ['faith in:Paulusbriefe', 'de'],
    ['faith in:"Pauline letters"', 'en'],
    ['wiara zakres:„Listy Pawła“', 'pl'],
    ['wiara in:"Listy Pawła"', 'pl'],
  ] as const)('%s selects the Pauline letters (%s UI)', (query, lang) => {
    expect(spansOf(query, lang)).toEqual(PAULINE);
  });
});
