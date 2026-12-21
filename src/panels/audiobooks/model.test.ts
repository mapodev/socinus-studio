/** Plain logic of the audiobooks panel (plan 1.0.0 AB3). */
import { describe, expect, it } from 'vitest';
import type { AudiobookCatalogItem, AudiobookChapter, AudiobookCommit, AudiobookItem, AudiobookStage, AudiobookStagedBook } from '../../ipc/api';
import {
  bookState,
  bookStorage,
  catalogWorks,
  chapterAt,
  chapterHeard,
  chapterSpans,
  continueBook,
  defaultChoices,
  filterBooks,
  importBytes,
  importedBook,
  knownBook,
  libraryStats,
  sortBooks,
  sortedBookmarks,
} from './model';

const chapter = (idx: number, globalStartMs: number, title = `Kapitel ${idx + 1}`): AudiobookChapter => ({ partNo: 1, idx, startMs: globalStartMs, endMs: globalStartMs, globalStartMs, title });

function book(over: Partial<AudiobookItem> = {}): AudiobookItem {
  return {
    id: 'b1',
    bookKey: 'k1',
    deliveryKey: 'd1',
    catalogId: null,
    workSlug: null,
    lang: 'de',
    title: 'Rakower Katechismus',
    author: 'Valentin Schmalz',
    totalMs: 600_000,
    delivery: 'complete',
    chapterSource: 'chpl',
    cover: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    finishedAt: null,
    positionMs: 0,
    rate: 1,
    lastPlayedAt: null,
    parts: 1,
    chapters: 3,
    missing: false,
    ...over,
  } as AudiobookItem;
}

describe('chapters on the timeline', () => {
  const spans = chapterSpans([chapter(0, 0), chapter(1, 100_000), chapter(2, 400_000)], 600_000);

  it('runs every chapter to the next one, the last to the end', () => {
    expect(spans.map((s) => [s.startMs, s.endMs])).toEqual([
      [0, 100_000],
      [100_000, 400_000],
      [400_000, 600_000],
    ]);
  });

  it('finds the chapter of a position (time before the first mark counts to the first)', () => {
    expect(chapterAt(spans, 0)).toBe(0);
    expect(chapterAt(spans, 99_999)).toBe(0);
    expect(chapterAt(spans, 100_000)).toBe(1);
    expect(chapterAt(spans, 599_999)).toBe(2);
    expect(chapterAt(chapterSpans([chapter(0, 5_000)], 10_000), 1_000)).toBe(0);
    expect(chapterAt([], 10)).toBe(-1);
  });

  it('says how much of a chapter is heard', () => {
    expect(chapterHeard(spans[1]!, 50_000)).toBe(0);
    expect(chapterHeard(spans[1]!, 250_000)).toBe(0.5);
    expect(chapterHeard(spans[1]!, 400_000)).toBe(1);
  });
});

describe('books on the shelf', () => {
  const a = book({ id: 'a', title: 'Über die Kirche', author: 'Fausto Sozzini', createdAt: 3, lastPlayedAt: 50, positionMs: 10 });
  const b = book({ id: 'b', title: 'Ethica Christiana', author: 'Johann Crell', createdAt: 2, lastPlayedAt: 90, finishedAt: 95 });
  const c = book({ id: 'c', title: 'De Ecclesia', author: null, createdAt: 9 });

  it('tells new, started and finished books apart', () => {
    expect(bookState(c)).toBe('new');
    expect(bookState(a)).toBe('listening');
    expect(bookState(b)).toBe('finished');
  });

  it('filters by every word in title or author, ignoring accents and case', () => {
    expect(filterBooks([a, b, c], 'uber kirche').map((x) => x.id)).toEqual(['a']);
    expect(filterBooks([a, b, c], 'CRELL').map((x) => x.id)).toEqual(['b']);
    expect(filterBooks([a, b, c], '  ').length).toBe(3);
  });

  it('sorts by last played, title, author and addition', () => {
    expect(sortBooks([a, b, c], 'recent', 'de').map((x) => x.id)).toEqual(['b', 'a', 'c']);
    expect(sortBooks([a, b, c], 'title', 'de').map((x) => x.id)).toEqual(['c', 'b', 'a']);
    expect(sortBooks([a, b, c], 'author', 'de').map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(sortBooks([a, b, c], 'added', 'de').map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });

  it('continues with the last played book that is neither finished nor missing', () => {
    expect(continueBook([a, b, c])?.id).toBe('a');
    expect(continueBook([{ ...a, missing: true }, b, c])).toBeNull();
  });
});

describe('library statistics', () => {
  it('counts books, lengths, the heard share and what is ahead', () => {
    const s = libraryStats([
      book({ id: 'a', totalMs: 1_000, positionMs: 250, lastPlayedAt: 1 }),
      book({ id: 'b', totalMs: 2_000, finishedAt: 5, positionMs: 0 }),
      book({ id: 'c', totalMs: 3_000 }),
    ]);
    expect(s).toEqual({ books: 3, totalMs: 6_000, heardMs: 2_250, finished: 1, listening: 1, untouched: 1, aheadMs: 750 });
  });

  it('sums the files in the app and those kept in place', () => {
    const part = (stored: boolean, sizeBytes: number) => ({ partNo: 1, fileFp: 'x', durationMs: 1, sizeBytes, fileName: 'a.mp3', stored, container: 'mp3', codec: 'mp3', missing: false });
    expect(bookStorage({ parts: [part(true, 100), part(false, 40), part(true, 5)] } as never)).toEqual({ storedBytes: 105, inPlaceBytes: 40 });
  });
});

describe('catalogue', () => {
  const ed = (workId: string, lang: string, rank: number, title: string): AudiobookCatalogItem =>
    ({ id: `${workId}:${lang}`, workId, rank, workSlug: workId, lang, title, author: 'Sozzini', durationSec: 3_600, payhipId: 'b/x', cover: `${workId}-${lang}.jpg`, owned: null }) as AudiobookCatalogItem;
  const items = [ed('kirche', 'pl', 2, 'O Kościele'), ed('kirche', 'de', 2, 'Über die Kirche'), ed('kirche', 'en', 2, 'On the Church'), ed('rakow', 'de', 1, 'Rakower Katechismus')];

  it('groups editions by work in rank order, the title in the UI language', () => {
    const works = catalogWorks(items, 'en');
    expect(works.map((w) => w.workId)).toEqual(['rakow', 'kirche']);
    expect(works[1]!.title).toBe('On the Church');
    expect(works[1]!.editions.map((e) => e.lang)).toEqual(['de', 'en', 'pl']);
  });

  it('filters by language and by words of any edition', () => {
    expect(catalogWorks(items, 'de', { lang: 'pl' }).map((w) => w.workId)).toEqual(['kirche']);
    expect(catalogWorks(items, 'de', { query: 'koscie' }).map((w) => w.workId)).toEqual(['kirche']);
    expect(catalogWorks(items, 'de', { lang: 'pl' })[0]!.cover).toBe('kirche-pl.jpg');
  });
});

describe('bookmarks and import', () => {
  it('orders bookmarks by place, then by age', () => {
    const m = (id: string, positionMs: number, createdAt: number) => ({ id, audiobookId: 'a', positionMs, note: null, createdAt });
    expect(sortedBookmarks([m('x', 50, 2), m('y', 10, 3), m('z', 50, 1)]).map((b) => b.id)).toEqual(['y', 'z', 'x']);
  });

  const staged = (index: number, plan: AudiobookStagedBook['plan'], canKeepInPlace: boolean, sizes: number[]): AudiobookStagedBook =>
    ({
      index,
      title: `Buch ${index}`,
      author: null,
      lang: null,
      catalogId: null,
      workSlug: null,
      recognizedBy: null,
      bookKey: `k${index}`,
      deliveries: sizes.map((sizeBytes) => ({ kind: 'complete', names: ['a.m4b'], totalMs: 1, sizeBytes, chapters: 1, chapterSource: 'chpl', containers: [], codecs: [], deliveryKey: 'd', matchesCatalog: false })),
      problems: [],
      plan,
      cover: null,
      catalogCover: null,
      heAac: false,
      canKeepInPlace,
    }) as AudiobookStagedBook;
  const stage: AudiobookStage = {
    token: 't',
    books: [staged(0, { kind: 'add' }, true, [100, 70]), staged(1, { kind: 'replace', id: 'r', title: 'R' }, false, [30]), staged(2, { kind: 'duplicate', id: 'd', title: 'D' }, true, [5])],
    rejected: [],
    ignored: 0,
  };

  it('proposes add, replace and skip, and keeps files in place only where allowed', () => {
    expect(defaultChoices(stage, true)).toEqual([
      { index: 0, action: 'add', delivery: 0, keepInPlace: true },
      { index: 1, action: 'replace', delivery: 0, keepInPlace: false },
      { index: 2, action: 'skip', delivery: 0, keepInPlace: true },
    ]);
    expect(defaultChoices(stage, false).every((c) => c.keepInPlace === false)).toBe(true);
  });

  it('counts the bytes that will be copied', () => {
    const choices = defaultChoices(stage, false);
    expect(importBytes(stage, choices)).toBe(130);
    expect(importBytes(stage, [{ ...choices[0]!, delivery: 1 }, choices[1]!, choices[2]!])).toBe(100);
    expect(importBytes(stage, [{ ...choices[0]!, keepInPlace: true }, choices[1]!, choices[2]!])).toBe(30);
  });
});

describe('opened files (AB5)', () => {
  const book = (plan: AudiobookStagedBook['plan']) => ({ index: 0, plan }) as AudiobookStagedBook;
  const stage = (books: AudiobookStagedBook[], rejected = 0) => ({ token: 't', books, rejected: Array.from({ length: rejected }, () => ({ name: 'x', reason: 'drm' })), ignored: 0 }) as AudiobookStage;
  const result = (added: string[], replaced: string[] = [], failed = 0): AudiobookCommit => ({ added, replaced, skipped: 0, failed: Array.from({ length: failed }, () => ({ title: 'x', error: 'e' })) });

  it('opens a book the library holds instead of importing it again', () => {
    expect(knownBook(stage([book({ kind: 'duplicate', id: 'b1', title: 'A' })]))).toBe('b1');
    expect(knownBook(stage([book({ kind: 'add' })]))).toBeNull();
    expect(knownBook(stage([book({ kind: 'replace', id: 'b1', title: 'A' })]))).toBeNull();
    expect(knownBook(stage([book({ kind: 'duplicate', id: 'b1', title: 'A' }), book({ kind: 'add' })]))).toBeNull();
    expect(knownBook(stage([book({ kind: 'duplicate', id: 'b1', title: 'A' })], 1)), 'a refused file is worth the preview').toBeNull();
    expect(knownBook(stage([]))).toBeNull();
  });

  it('opens the one book an import added or replaced', () => {
    expect(importedBook(result(['n1']))).toBe('n1');
    expect(importedBook(result([], ['b1']))).toBe('b1');
    expect(importedBook(result(['n1', 'n2']))).toBeNull();
    expect(importedBook(result(['n1'], [], 1))).toBeNull();
    expect(importedBook(result([]))).toBeNull();
  });
});
