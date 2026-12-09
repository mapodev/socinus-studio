import { afterEach, describe, expect, it } from 'vitest';
import type { BookInfo } from '../../ipc/api';
import { BOOKS } from '../../core/bibleref';
import { setNativeBookNames } from '../../core/bibleref/nativeNames';
import { bookAbbrLabel, bookNameLabel, MAX_OWN_ABBR } from './bookLabels';
import { filterBooks, typedPassage } from './PassagePicker';

/** Full names of Biblia Warszawska as an imported MyBible module carries them. */
const BW: Record<number, [string, string]> = {
  1: ['Pierwsza Księga Mojżeszowa', '1 Moj'],
  2: ['Druga Księga Mojżeszowa', 'Druga Księga Mojżeszowa'],
  43: ['Ewangelia według św. Jana', 'Jan'],
  58: ['List do Hebrajczyków', 'Hebr'],
  62: ['Pierwszy list św. Jana', '1 Jana'],
  64: ['Trzeci list św. Jana', 'Trzeci list'],
};

function info(id: number, local: [string, string] | null = null): BookInfo {
  const b = BOOKS[id - 1]!;
  return {
    book: id,
    osis: b.osis,
    testament: b.testament === 'AT' ? 'OT' : 'NT',
    nameDe: b.nameDe,
    nameEn: b.nameEn,
    abbrDe: b.abbrDe,
    abbrEn: b.abbrEn,
    nameLocal: local?.[0] ?? null,
    abbrLocal: local && local[1] !== local[0] ? local[1] : null,
    chapterCount: b.chapterCount,
  };
}

const module = BOOKS.map((b) => info(b.id, BW[b.id] ?? [`Księga ${b.nameEn}`, `Księga ${b.nameEn}`]));
const luther = BOOKS.map((b) => info(b.id));

describe('book picker labels', () => {
  it('never shows a cut-off name: own short forms, else the edition language table', () => {
    const labels = module.map((b) => bookAbbrLabel(b, 'pl', 'de'));
    expect(labels[0]).toBe('1 Moj');
    expect(labels[1]).toBe('Wj');
    expect(labels[42]).toBe('Jan');
    expect(labels[57]).toBe('Hebr');
    expect(labels[63]).toBe('3 J');
    expect(labels[44]).toBe('Rz');
    for (const l of labels) expect([...l].length, l).toBeLessThanOrEqual(MAX_OWN_ABBR);
    expect(new Set(labels).size).toBe(66);
  });

  it('uses the UI language when the edition language has no table', () => {
    expect(bookAbbrLabel(luther[42]!, 'grc', 'pl')).toBe('J');
    expect(bookAbbrLabel(luther[42]!, 'grc', 'en')).toBe('John');
    expect(bookAbbrLabel(luther[42]!, undefined, 'de')).toBe('Joh');
    expect(bookAbbrLabel(luther[42]!, 'de', 'pl')).toBe('Joh');
  });

  it('gives the full name for tooltips and titles, in Polish for a Polish UI', () => {
    expect(bookNameLabel(module[63]!, 'pl', 'de')).toBe('Trzeci list św. Jana');
    expect(bookNameLabel(luther[57]!, undefined, 'pl')).toBe('List do Hebrajczyków');
    expect(bookNameLabel(luther[57]!, 'de', 'en')).toBe('Hebräer');
    expect(bookNameLabel(luther[57]!, undefined, 'en')).toBe('Hebrews');
  });
});

describe('book picker input', () => {
  afterEach(() => setNativeBookNames([]));

  it('reads Polish references in a German UI', () => {
    expect(typedPassage(module, 'Jana 1,1', 'de')).toEqual({ book: 43, chapter: 1, verse: 1 });
    expect(typedPassage(module, 'J 1,1', 'de')).toEqual({ book: 43, chapter: 1, verse: 1 });
    expect(typedPassage(module, 'Hebrajczyków 1,5', 'de')).toEqual({ book: 58, chapter: 1, verse: 5 });
    expect(typedPassage(module, 'Pierwszy list św. Jana 4,8', 'de')).toEqual({ book: 62, chapter: 4, verse: 8 });
    expect(typedPassage(luther, 'Joel 4,1', 'de')).toEqual({ book: 29, chapter: 4, verse: 1 });
  });

  it('reads the names of the edition itself', () => {
    setNativeBookNames(module.map((b) => ({ book: b.book, name: b.nameLocal!, abbr: b.abbrLocal })));
    expect(typedPassage(module, 'Druga Księga Mojżeszowa 20', 'de')).toMatchObject({ book: 2, chapter: 20 });
    expect(typedPassage(module, 'Hebr 1,5', 'pl')).toEqual({ book: 58, chapter: 1, verse: 5 });
  });

  it('filters books by any of their names, diacritic-insensitive', () => {
    expect(filterBooks(module, 'Jana', 'de').map((b) => b.book)).toContain(43);
    expect(filterBooks(module, 'lukasza', 'de').map((b) => b.book)).toEqual([42]);
    expect(filterBooks(module, 'Hebr', 'de').map((b) => b.book)).toEqual([58]);
    expect(filterBooks(module, 'Joh 3,16', 'de')).toHaveLength(66);
  });
});
