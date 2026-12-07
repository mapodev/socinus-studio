import { describe, expect, it } from 'vitest';
import { parseAsk } from './ask';
import { meaningVersions, pickVersion, sharedLabel, workLangFor } from '../search/meaning';
import type { VersionInfo } from '../../ipc/api';

describe('parseAsk', () => {
  it('takes an explicit keyword in every UI language', () => {
    expect(parseAsk('ask: why did Christ die')).toEqual({ question: 'why did Christ die', explicit: true });
    expect(parseAsk('Frage Ist Christus Gott?')).toEqual({ question: 'Ist Christus Gott?', explicit: true });
    expect(parseAsk('zapytaj: czy Duch jest osobą')).toEqual({ question: 'czy Duch jest osobą', explicit: true });
  });

  it('recognises questions without a keyword', () => {
    expect(parseAsk('Ist Jesus Christus Gott?')).toEqual({ question: 'Ist Jesus Christus Gott?', explicit: false });
    expect(parseAsk('why did Christ die')?.explicit).toBe(false);
    expect(parseAsk('Dlaczego Chrystus umarł')).not.toBeNull();
  });

  it('leaves references, short input and plain words alone', () => {
    expect(parseAsk('Joh 3,16')).toBeNull();
    expect(parseAsk('Gnade')).toBeNull();
    expect(parseAsk('Gnade und Liebe Gottes')).toBeNull();
    expect(parseAsk('ask: x')).toBeNull();
  });
});

const v = (code: string, lang: string, isProtected = false): VersionInfo => ({
  code,
  lang,
  title: code,
  license: '',
  attribution: '',
  protected: isProtected,
  testaments: ['OT', 'NT'],
  module: false,
  short: '',
});

describe('meaning tab helpers', () => {
  const versions = [v('LUT1912', 'de'), v('RNT1630', 'de', true), v('KJV', 'en'), v('M_LXXE', 'en'), v('PLBG', 'pl'), v('X', 'grc')];

  it('offers only free editions with verse vectors', () => {
    expect(meaningVersions(versions).map((x) => x.code)).toEqual(['LUT1912', 'KJV', 'PLBG']);
  });

  it('picks the wanted edition, else one of the UI language', () => {
    const usable = meaningVersions(versions);
    expect(pickVersion(usable, 'KJV', 'de')).toBe('KJV');
    expect(pickVersion(usable, 'RNT1630', 'de')).toBe('LUT1912');
    expect(pickVersion(usable, null, 'pl')).toBe('PLBG');
    expect(pickVersion(usable, null, 'fr')).toBe('LUT1912');
    expect(pickVersion([], null, 'de')).toBeNull();
  });

  it('maps UI languages to work languages and labels shared words', () => {
    expect(workLangFor('pl')).toBe('pl');
    expect(workLangFor('ja')).toBe('en');
    expect(sharedLabel([{ testament: 'NT', strong: 3056, lemma: 'λόγος' }, { testament: 'OT', strong: 430, lemma: null }])).toBe('λόγος (G3056), (H430)');
  });
});
