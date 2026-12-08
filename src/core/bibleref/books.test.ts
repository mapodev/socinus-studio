import { describe, expect, it } from 'vitest';
import { BOOKS, bookAbbr } from './books';
import { canonId } from './canon';
import { formatReference } from './format';
import { parseReferences } from './parser';
import { parseReferenceHits } from './query';
import type { Lang } from './types';

/** Abbreviations used for display before 0.2.0; stored text may still contain them. */
const LEGACY_EN = 'Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev'.split(' ');
const LEGACY_DE = '1Mo 2Mo 3Mo 4Mo 5Mo Jos Ri Ru 1Sa 2Sa 1Kön 2Kön 1Ch 2Ch Esr Ne Es Hio Ps Spr Pre Hoh Jes Jer Kla Hes Da Hos Joe Am Ob Jon Mic Na Hab Zef Hag Sac Mal Mt Mr Lu Joh Apg Rö 1Kor 2Kor Ga Eph Php Kol 1Th 2Th 1Ti 2Ti Tit Phm Heb Jak 1Pe 2Pe 1Jo 2Jo 3Jo Juda Off'.split(' ');

function parsedBook(text: string, lang: Lang): number | undefined {
  return parseReferences(text, { lang })[0]?.book;
}

describe('book abbreviations', () => {
  it('uses conventional display forms (SBL in English, Loccum in German)', () => {
    expect(bookAbbr(43, 'en')).toBe('John');
    expect(bookAbbr(2, 'en')).toBe('Exod');
    expect(bookAbbr(41, 'en')).toBe('Mark');
    expect(bookAbbr(46, 'en')).toBe('1 Cor');
    expect(bookAbbr(41, 'de')).toBe('Mk');
    expect(bookAbbr(45, 'de')).toBe('Röm');
    expect(bookAbbr(66, 'de')).toBe('Offb');
    expect(formatReference(canonId({ book: 43, chapter: 1, verse: 1 }), undefined, 'en', 'short')).toBe('John 1:1');
    expect(formatReference(canonId({ book: 9, chapter: 3, verse: 4 }), undefined, 'en', 'short')).toBe('1 Sam 3:4');
  });

  it('parses every display abbreviation back to its book', () => {
    for (const b of BOOKS) {
      expect(parsedBook(`${b.abbrEn} 1:1`, 'en'), b.abbrEn).toBe(b.id);
      expect(parsedBook(`${b.abbrDe} 1,1`, 'de'), b.abbrDe).toBe(b.id);
      expect(parseReferenceHits(`${b.abbrEn} 1:1`, 'en')[0]?.ref.book, `query ${b.abbrEn}`).toBe(b.id);
    }
  });

  it('keeps accepting the abbreviations shown before 0.2.0', () => {
    LEGACY_EN.forEach((abbr, i) => expect(parsedBook(`${abbr} 1:1`, 'en'), abbr).toBe(i + 1));
    LEGACY_DE.forEach((abbr, i) => expect(parsedBook(`${abbr} 1,1`, 'de'), abbr).toBe(i + 1));
  });
});
