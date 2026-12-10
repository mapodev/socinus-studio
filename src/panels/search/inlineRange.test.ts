import { describe, expect, it } from 'vitest';
import type { SearchRange } from '../../ipc/searches';
import { extractInlineRange } from './inlineRange';
import { builtinSpans } from './ranges';

const own: SearchRange[] = [{ id: 3, name: 'Mein Paulus', spec: 'Röm; Gal', spans: [[45_000_000, 45_999_999], [48_000_000, 48_999_999]], createdAt: 0, updatedAt: 0 }];

describe('range typed into the search field', () => {
  it('leaves an input without a directive alone', () => {
    expect(extractInlineRange('Gnade Liebe', 'de', [])).toEqual({ rest: 'Gnade Liebe', spans: null, labels: [], keys: [], unknown: [], raw: [] });
    expect(extractInlineRange('Glaube "in Christus"', 'de', []).spans).toBeNull();
  });

  it('takes built-in names in any language, quoted or not, and cuts them from the query', () => {
    const de = extractInlineRange('Glaube in:Paulusbriefe', 'de', []);
    expect(de.rest).toBe('Glaube');
    expect(de.spans).toEqual(builtinSpans('pauline'));
    expect(de.labels).toEqual(['Paulusbriefe']);
    expect(de.keys).toEqual(['builtin:pauline']);
    const en = extractInlineRange('range:"Pauline letters" faith', 'en', []);
    expect(en.rest).toBe('faith');
    expect(en.spans).toEqual(builtinSpans('pauline'));
    expect(en.raw).toEqual(['range:"Pauline letters"']);
    const pl = extractInlineRange('wiara zakres:„Listy Pawła“', 'pl', []);
    expect(pl.rest).toBe('wiara');
    expect(pl.labels).toEqual(['Listy Pawła']);
    // A built-in name typed in another UI language is shown in the UI language.
    expect(extractInlineRange('faith in:Evangelien', 'en', []).labels).toEqual(['Gospels']);
  });

  it('accepts the unique beginning of a name ("Paulus") and the user’s own ranges', () => {
    expect(extractInlineRange('Liebe in:Paulus', 'de', []).spans).toEqual(builtinSpans('pauline'));
    expect(extractInlineRange('love in:Paul', 'en', []).labels).toEqual(['Pauline letters']);
    // "Paulus" now begins two names: own range and built-in → not understood.
    expect(extractInlineRange('Liebe in:Paulus', 'de', own).unknown).toEqual(['Paulus']);
    const mine = extractInlineRange('Liebe in:"Mein Paulus"', 'de', own);
    expect(mine.spans).toEqual(own[0]!.spans);
    expect(mine.labels).toEqual(['Mein Paulus']);
    expect(mine.keys).toEqual(['saved:3']);
    expect(extractInlineRange('Wort in:Joh', 'de', []).keys).toEqual([null]);
  });

  it('reads books, chapters and range texts like the range manager, Polish abbreviations included', () => {
    expect(extractInlineRange('Wort in:Joh', 'de', []).spans).toEqual([[43_000_000, 43_999_999]]);
    expect(extractInlineRange('Wort bereich:Röm–Phlm', 'de', []).spans).toEqual([[45_000_000, 57_999_999]]);
    expect(extractInlineRange('słowo in:J', 'pl', []).spans).toEqual([[43_000_000, 43_999_999]]);
    // The examples of the Polish help and hint text.
    expect(extractInlineRange('wiara in:"Rz; Ga"', 'pl', []).spans).toEqual([[45_000_000, 45_999_999], [48_000_000, 48_999_999]]);
    expect(extractInlineRange('wiara in:Pawła', 'pl', []).labels).toEqual(['Listy Pawła']);
    expect(extractInlineRange('wiara in:Ewangelie', 'pl', []).keys).toEqual(['builtin:gospels']);
    expect(extractInlineRange('faith in:"Rom; 1 Cor 1–4"', 'en', []).unknown).toEqual([]);
    const several = extractInlineRange('Geist in:"Röm; 1 Kor 1–4" in:Gal', 'de', []);
    expect(several.spans).toEqual([[45_000_000, 45_999_999], [46_001_000, 46_004_999], [48_000_000, 48_999_999]]);
  });

  it('reports what it did not understand and keeps the search from running', () => {
    const bad = extractInlineRange('Gnade in:Xyzbuch', 'de', []);
    expect(bad).toEqual({ rest: 'Gnade', spans: null, labels: [], keys: [], unknown: ['Xyzbuch'], raw: ['in:Xyzbuch'] });
    expect(extractInlineRange('Gnade in:Prop', 'en', []).unknown).toEqual(['Prop']);
  });
});
