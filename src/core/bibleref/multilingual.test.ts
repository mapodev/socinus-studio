import { afterEach, describe, expect, it } from 'vitest';
import { canonId } from './canon';
import { bookAbbr, bookName } from './books';
import { ABBR_PL, NAME_PL } from './books.pl';
import { formatReference } from './format';
import { nativeBooks, setNativeBookNames } from './nativeNames';
import { parseQuery } from './parser';
import { parseReferenceHits, type QueryLang } from './query';

const c = (book: number, chapter: number, verse: number) => canonId({ book, chapter, verse });

function first(input: string, lang: QueryLang): [number, number] | null {
  const hit = parseReferenceHits(input, lang)[0];
  return hit ? [hit.ref.canonFrom, hit.ref.canonTo] : null;
}

/** [input, book, chapter, verse] read in every UI language. */
const POLISH: [string, number, number, number][] = [
  ['Jana 1,1', 43, 1, 1],
  ['J 1,1', 43, 1, 1],
  ['Hebrajczyków 1,5', 58, 1, 5],
  ['Hebrajczykow 1,5', 58, 1, 5],
  ['Lukasza 15,11', 42, 15, 11],
  ['Łukasza 15,11', 42, 15, 11],
  ['Pierwszy list św. Jana 4,8', 62, 4, 8],
  ['Pierwszy list sw. Jana 4,8', 62, 4, 8],
  ['Ewangelia według św. Mateusza 5,3', 40, 5, 3],
  ['Ewangelia wg Marka 1,1', 41, 1, 1],
  ['List do Hebrajczyków 1,5', 58, 1, 5],
  ['List św. Pawła do Rzymian 8,28', 45, 8, 28],
  ['Drugi list do Koryntian 5,17', 47, 5, 17],
  ['2 List do Tymoteusza 3,16', 55, 3, 16],
  ['Pierwsza Księga Mojżeszowa 1,1', 1, 1, 1],
  ['Czwarta Księga Mojżeszowa 6,24', 4, 6, 24],
  ['Księga Rodzaju 1,1', 1, 1, 1],
  ['Rodzaju 1,1', 1, 1, 1],
  ['Wyjścia 20,1', 2, 20, 1],
  ['Psalm 23,1', 19, 23, 1],
  ['Psalmy 23,1', 19, 23, 1],
  ['Księga Psalmów 23,1', 19, 23, 1],
  ['Izajasza 53,5', 23, 53, 5],
  ['Księga Powtórzonego Prawa 6,4', 5, 6, 4],
  ['Pieśń nad pieśniami 2,1', 22, 2, 1],
  ['Dzieje Apostolskie 2,38', 44, 2, 38],
  ['Objawienie św. Jana 21,4', 66, 21, 4],
  ['Apokalipsa 21,4', 66, 21, 4],
  ['Galacjan 2,20', 48, 2, 20],
  ['Efezjan 2,8', 49, 2, 8],
  ['Filipian 2,5', 50, 2, 5],
  ['Kolosan 1,15', 51, 1, 15],
  ['Pierwszy list do Tesaloniczan 4,16', 52, 4, 16],
  ['Tytusa 2,11', 56, 2, 11],
  ['Filemona 4', 57, 1, 4],
  ['Jakuba 1,5', 59, 1, 5],
  ['Drugi list św. Piotra 1,21', 61, 1, 21],
  ['Trzeci list św. Jana 4', 64, 1, 4],
  ['Judy 3', 65, 1, 3],
  ['List św. Judy 3', 65, 1, 3],
];

describe('Polish references in every UI language', () => {
  for (const lang of ['pl', 'de', 'en'] as const) {
    it.each(POLISH)(`%s (${lang})`, (input, book, chapter, verse) => {
      expect(first(input, lang)).toEqual([c(book, chapter, verse), c(book, chapter, verse)]);
    });
  }

  it('reads "1 Kor 13" as the whole chapter', () => {
    for (const lang of ['pl', 'de', 'en'] as const) expect(first('1 Kor 13', lang)).toEqual([c(46, 13, 1), c(46, 13, 13)]);
  });

  it('keeps German and English names working', () => {
    expect(first('Joh 3,16', 'pl')).toEqual([c(43, 3, 16), c(43, 3, 16)]);
    expect(first('John 3:16', 'pl')).toEqual([c(43, 3, 16), c(43, 3, 16)]);
    expect(first('Song of Solomon 2:1', 'en')).toEqual([c(22, 2, 1), c(22, 2, 1)]);
  });

  it('reads the Polish "i" as "and", Roman numerals only before numbered books', () => {
    expect(first('i Jana 3', 'pl')).toEqual([c(43, 3, 1), c(43, 3, 36)]);
    expect(first('I Jana 3', 'pl')).toEqual([c(62, 3, 1), c(62, 3, 24)]);
    expect(first('II Kor 5,17', 'pl')).toEqual([c(47, 5, 17), c(47, 5, 17)]);
    expect(first('I John 3:16', 'en')).toEqual([c(62, 3, 16), c(62, 3, 16)]);
    expect(first('II List do Koryntian 5,17', 'de')).toEqual([c(47, 5, 17), c(47, 5, 17)]);
  });

  it('takes "do" and "list" as Polish only beside Polish titles', () => {
    expect(first('what do Mark 3', 'en')).toBeNull();
    expect(first('List do Rzymian 8,28', 'en')).toEqual([c(45, 8, 28), c(45, 8, 28)]);
  });

  it('prefers the Polish reading of an ambiguous short form in Polish', () => {
    expect(parseReferenceHits('Jud 3', 'pl').map((h) => h.ref.book)).toEqual([65]);
  });

  it('parses every Polish display abbreviation back to its book', () => {
    ABBR_PL.forEach((abbr, i) => expect(parseReferenceHits(`${abbr} 1,1`, 'pl')[0]?.ref.book, abbr).toBe(i + 1));
  });

  it('parses every Polish display name back to its book', () => {
    NAME_PL.forEach((name, i) => {
      expect(parseReferenceHits(`${name} 1,1`, 'pl')[0]?.ref.book, name).toBe(i + 1);
      expect(parseReferenceHits(`${name} 1,1`, 'de')[0]?.ref.book, `${name} (de)`).toBe(i + 1);
    });
  });
});

describe('native book names of installed editions', () => {
  afterEach(() => setNativeBookNames([]));

  it('reads the names and short names of an edition, without diacritics too', () => {
    setNativeBookNames([
      { book: 43, name: 'Évangile selon Jean', abbr: 'Jn' },
      { book: 18, name: 'Księga Ijobowa', abbr: 'Ijob' },
      { book: 46, name: '1 Korintským', abbr: '1K' },
    ]);
    expect(first('Évangile selon Jean 3,16', 'de')).toEqual([c(43, 3, 16), c(43, 3, 16)]);
    expect(first('evangile selon jean 3,16', 'en')).toEqual([c(43, 3, 16), c(43, 3, 16)]);
    expect(first('Ijobowa 1,1', 'pl')).toBeNull();
    expect(first('Księga Ijobowa 1,1', 'pl')).toEqual([c(18, 1, 1), c(18, 1, 1)]);
    expect(first('Ijob 1,1', 'de')).toEqual([c(18, 1, 1), c(18, 1, 1)]);
    expect(first('1 Korintskym 13,4', 'de')).toEqual([c(46, 13, 4), c(46, 13, 4)]);
    expect(nativeBooks('1K')).toEqual([46]);
  });

  it('ignores one-letter names and books outside 1-66', () => {
    setNativeBookNames([{ book: 43, name: 'J' }, { book: 70, name: 'Tobiasz' }, { book: 1, name: 'x'.repeat(100) }]);
    expect(nativeBooks('J')).toEqual([]);
    expect(nativeBooks('Tobiasz')).toEqual([]);
    expect(nativeBooks('x'.repeat(100))).toEqual([]);
  });
});

describe('Polish display forms', () => {
  it('formats references with Polish abbreviations and names', () => {
    expect(bookAbbr(43, 'pl')).toBe('J');
    expect(bookName(58, 'pl')).toBe('List do Hebrajczyków');
    expect(formatReference(c(43, 3, 16), undefined, 'pl', 'short')).toBe('J 3,16');
    expect(formatReference(c(46, 13, 4), c(46, 13, 7), 'pl', 'short')).toBe('1 Kor 13,4-7');
    expect(formatReference(c(1, 1, 1), undefined, 'pl', 'long')).toBe('Księga Rodzaju 1,1');
  });

  it('lets the strict parser take Polish as a German-style query', () => {
    expect(parseQuery('Joh 3,16', 'pl')?.canonFrom).toBe(c(43, 3, 16));
  });

  it('has one form per book', () => {
    expect(ABBR_PL).toHaveLength(66);
    expect(NAME_PL).toHaveLength(66);
  });
});
