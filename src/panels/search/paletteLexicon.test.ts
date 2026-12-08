import { describe, expect, it } from 'vitest';
import type { StrongHit } from '../../ipc/api';
import { isPassageInput, lexiconSuggestions } from './paletteLexicon';

const hit = (number: number, gloss: string, translit: string): StrongHit => ({
  testament: 'NT',
  number,
  lemma: null,
  translit,
  gloss: { text: gloss, lang: 'de', fallback: false },
});
const JONA = hit(2495, 'Jona', 'Iōnas');
const JOHANNA = hit(2489, 'Johanna', 'Iōanna');
const JOHANNES = hit(2491, 'Johannes', 'Iōannēs');
const LOVE = hit(26, 'Liebe', 'agapē');

describe('lexicon suggestions of the one-box', () => {
  it('knows passages from names', () => {
    expect(isPassageInput('Joh 1,1', 'de')).toBe(true);
    expect(isPassageInput('John 1:1', 'en')).toBe(true);
    expect(isPassageInput('Röm 8', 'de')).toBe(true);
    expect(isPassageInput('Johannes', 'de')).toBe(false);
    expect(isPassageInput('1 Joh', 'de')).toBe(false);
    expect(isPassageInput('Liebe', 'de')).toBe(false);
  });

  it('drops loose name matches behind an abbreviated passage', () => {
    expect(lexiconSuggestions([JONA, JOHANNA, JOHANNES], 'Joh 1,1', 'de')).toEqual([]);
  });

  it('keeps real headword prefixes behind a passage written out, at most two', () => {
    expect(lexiconSuggestions([JONA, JOHANNA, JOHANNES], 'Johannes 1,1', 'de')).toEqual([JOHANNES]);
    expect(lexiconSuggestions([JOHANNES, JOHANNES, JOHANNES], 'Johannes 3,16', 'de')).toHaveLength(2);
  });

  it('leaves word searches alone', () => {
    expect(lexiconSuggestions([JONA, JOHANNA, LOVE], 'Joh', 'de')).toEqual([JONA, JOHANNA, LOVE]);
    expect(lexiconSuggestions([LOVE], 'Liebe', 'de')).toEqual([LOVE]);
  });
});
