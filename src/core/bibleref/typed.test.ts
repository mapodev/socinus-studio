import { describe, expect, it } from 'vitest';
import { parseTypedReferences } from './typed';
import { parseSpans } from '../../panels/preachinglog/passages';
import { parseChips } from '../../panels/sermon/model';

const spans = (text: string, lang: 'de' | 'en' | 'pl') => parseTypedReferences(text, lang).map((r) => [r.canonFrom, r.canonTo]);

describe('parseTypedReferences', () => {
  it('reads German, English and Polish book names in every UI language', () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      expect(spans('Röm 8,28', lang)).toEqual([[45008028, 45008028]]);
      expect(spans('John 3:16', lang)).toEqual([[43003016, 43003016]]);
      expect(spans('Dz 2,1', lang)).toEqual([[44002001, 44002001]]);
    }
  });

  it('keeps the part of a list that only another language understands', () => {
    // Before: an English UI dropped "Röm 8", a German UI dropped "John 3:16" (the other part parsed).
    expect(spans('Röm 8,28; John 3:16', 'en')).toEqual([[45008028, 45008028], [43003016, 43003016]]);
    expect(spans('Röm 8,28; John 3:16', 'de')).toEqual([[45008028, 45008028], [43003016, 43003016]]);
    expect(spans('John 3:16; Rz 8,28', 'de')).toEqual([[43003016, 43003016], [45008028, 45008028]]);
  });

  it('keeps continuations of the UI language and finds nothing in non-references', () => {
    expect(spans('Röm 8,28; 9,1', 'de')).toEqual([[45008028, 45008028], [45009001, 45009001]]);
    expect(spans('hello; world', 'en')).toEqual([]);
    expect(spans('  ', 'de')).toEqual([]);
  });
});

describe('typed passage fields', () => {
  it('the preaching log search finds a German reference in an English UI', () => {
    expect(parseSpans('Röm 8', 'en')).toEqual([[45008000, 45008999]]);
    expect(parseSpans('Röm 8; John 3:16', 'en')).toEqual([[45008000, 45008999], [43003016, 43003016]]);
  });

  it('sermon chips take a German reference in an English UI', () => {
    expect(parseChips('Röm 8,28', 'en')).toEqual([{ canonFrom: 45008028, canonTo: 45008028 }]);
  });
});
