import { describe, expect, it } from 'vitest';
import { groupByLanguage, languageName, sortByLanguage } from './editions';

const versions = [
  { code: 'LUT1912', lang: 'de' },
  { code: 'KJV', lang: 'en' },
  { code: 'BSB', lang: 'en' },
  { code: 'PLBG', lang: 'pl' },
  { code: 'RNT1630', lang: 'de' },
  { code: 'M_LXXG', lang: 'grc' },
  { code: 'TB1906', lang: 'de' },
  { code: 'ASV', lang: 'en' },
  { code: 'LSG', lang: 'fr' },
  { code: 'RUSV', lang: 'ru' },
  { code: 'KAR1908', lang: 'hu' },
  { code: 'X', lang: 'zz' },
];

describe('groupByLanguage', () => {
  it('puts the UI language first and keeps the package order inside a group', () => {
    const groups = groupByLanguage(versions, 'pl');
    expect(groups.map((g) => g.lang)).toEqual(['pl', 'de', 'en', 'grc', 'fr', 'ru', 'hu', 'zz']);
    expect(groups[1]!.versions.map((v) => v.code)).toEqual(['LUT1912', 'RNT1630', 'TB1906']);
    expect(groups[2]!.versions.map((v) => v.code)).toEqual(['KJV', 'BSB', 'ASV']);
  });

  it('names languages in their own language', () => {
    expect(groupByLanguage(versions, 'en').map((g) => g.name).slice(0, 3)).toEqual(['English', 'Deutsch', 'Polski']);
    expect(languageName('ru')).toBe('Русский');
    expect(languageName('uk')).toBe('Українська');
    expect(languageName('zz')).toBe('zz');
  });

  it('treats a missing language as its own group', () => {
    const groups = groupByLanguage([{ code: 'A' }, { code: 'B', lang: 'de' }], 'de');
    expect(groups.map((g) => g.lang)).toEqual(['de', '']);
  });
});

describe('sortByLanguage', () => {
  it('flattens the groups in display order', () => {
    expect(sortByLanguage(versions, 'de').map((v) => v.code).slice(0, 5)).toEqual(['LUT1912', 'RNT1630', 'TB1906', 'KJV', 'BSB']);
  });
});

describe('languageName', () => {
  it('names every language of the works catalogue natively', () => {
    expect(languageName('ja')).toBe('日本語');
    for (const code of ['de', 'en', 'pl', 'fr', 'es', 'it', 'nl', 'ja']) expect(languageName(code)).not.toBe(code);
  });
});
