import { describe, expect, it } from 'vitest';
import { baseName, emptyMeta, filterShelf, folded, isBookFile, langOptions, metaChanged, metaOf, shelfErrorKey, sortShelf } from './model';

const books = [
  { title: 'Sabbat, Debatte, alles', author: 'Jan Kowalski', bookType: 'study' as const, sourceFile: 'sabbat.docx' },
  { title: 'Präsenz Jesu', author: '', bookType: '' as const, sourceFile: 'praesenz.md' },
  { title: 'Kirchengeschichte', author: 'Łukasz', bookType: 'sermon' as const, sourceFile: 'kg.odt' },
];

describe('personal books shelf model', () => {
  it('filters by every word in title, author, type label and file, ignoring case and accents', () => {
    expect(filterShelf(books, '').length).toBe(3);
    expect(filterShelf(books, 'praesenz').map((b) => b.title)).toEqual(['Präsenz Jesu']);
    expect(filterShelf(books, 'präsenz').map((b) => b.title)).toEqual(['Präsenz Jesu']);
    expect(filterShelf(books, 'lukasz').map((b) => b.title)).toEqual(['Kirchengeschichte']);
    expect(filterShelf(books, 'sabbat jan').length).toBe(1);
    expect(filterShelf(books, 'sabbat lukasz').length).toBe(0);
    expect(filterShelf(books, 'predigt', (k) => (k === 'sermon' ? 'Predigt' : k)).map((b) => b.title)).toEqual(['Kirchengeschichte']);
    expect(filterShelf(books, '.odt').length).toBe(1);
  });

  it('detects real changes of the bibliographic data only', () => {
    const m = { ...emptyMeta(), title: 'A', lang: 'de' };
    expect(metaChanged(m, { ...m, title: ' A ' })).toBe(false);
    expect(metaChanged(m, { ...m, bookType: 'notes' })).toBe(true);
    expect(metaOf({ title: 'T', author: 'X', license: 'L', lang: 'pl', description: 'D', bookType: 'other' })).toEqual({
      title: 'T',
      author: 'X',
      license: 'L',
      lang: 'pl',
      description: 'D',
      bookType: 'other',
    });
  });

  it('offers the known languages plus the book’s own', () => {
    expect(langOptions('')).toEqual(['de', 'en', 'pl', 'la']);
    expect(langOptions('de')).toEqual(['de', 'en', 'pl', 'la']);
    expect(langOptions('fr')).toEqual(['de', 'en', 'pl', 'la', 'fr']);
  });

  it('sorts by date, title, author and type, empty values last, and filters one type', () => {
    const shelf = [
      { title: 'Zeugen', author: '', bookType: 'notes' as const, importedAt: 3 },
      { title: 'Ährenlese', author: 'Bauer', bookType: '' as const, importedAt: 1 },
      { title: 'Buße', author: 'Adam', bookType: 'sermon' as const, importedAt: 2 },
    ];
    const titles = (l: { title: string }[]) => l.map((b) => b.title);
    expect(titles(sortShelf(shelf, 'new'))).toEqual(['Zeugen', 'Buße', 'Ährenlese']);
    expect(titles(sortShelf(shelf, 'title'))).toEqual(['Ährenlese', 'Buße', 'Zeugen']);
    expect(titles(sortShelf(shelf, 'author'))).toEqual(['Buße', 'Ährenlese', 'Zeugen']);
    const label = (k: string) => ({ notes: 'Notizen', sermon: 'Predigt' })[k] ?? k;
    expect(titles(sortShelf(shelf, 'type', '', label))).toEqual(['Zeugen', 'Buße', 'Ährenlese']);
    expect(titles(sortShelf(shelf, 'title', 'sermon'))).toEqual(['Buße']);
    expect(titles(shelf)).toEqual(['Zeugen', 'Ährenlese', 'Buße']);
  });

  it('sends documents to the shelf and everything else to the module manager', () => {
    for (const f of ['a.docx', 'A.DOCX', 'm.docm', 'v.dotx', 'B.ODT', 'c.md', 'd.txt', 'e.html', 'f.htm', 'g.pdf', 'h.epub', '/x/y z.markdown']) expect(isBookFile(f), f).toBe(true);
    for (const f of ['bible.SQLite3', 'zefania.xml', 'mod.zip', 'study.sstudy', 'noext']) expect(isBookFile(f), f).toBe(false);
  });

  it('names files and folds text', () => {
    expect(baseName('/Users/x/Sabbat Debatte.docx')).toBe('Sabbat Debatte.docx');
    expect(baseName('C:\\Docs\\a.odt')).toBe('a.odt');
    expect(folded('Łódź Über')).toBe('lodz uber');
  });
});

describe('shelfErrorKey', () => {
  it('words a duplicate as a book, other module errors keep their text', () => {
    expect(shelfErrorKey('[module:duplicate] this file is already installed as another book')).toBe('books.err.duplicate');
    expect(shelfErrorKey('[module:pick] choose the document again')).toBeNull();
    expect(shelfErrorKey(new Error('boom'))).toBeNull();
  });
});
