import { describe, expect, it } from 'vitest';
import type { HistoryEntry, NoteDocumentSummary, WorkInfo } from '../../ipc/api';
import { continueItems, continueKindKey, greetingKey, localDate } from './home';

describe('continueKindKey', () => {
  it('names studies and sermons by their editor, other notes as notes', () => {
    expect(continueKindKey({ kind: 'note', documentKind: 'sermon' })).toBe('panel.sermon');
    expect(continueKindKey({ kind: 'note', documentKind: 'study' })).toBe('panel.study');
    expect(continueKindKey({ kind: 'note', documentKind: 'note' })).toBe('home.kind.note');
    expect(continueKindKey({ kind: 'passage' })).toBe('home.kind.passage');
  });
});

describe('greeting', () => {
  it('follows the time of day', () => {
    expect(greetingKey(6)).toBe('home.greeting.morning');
    expect(greetingKey(12)).toBe('home.greeting.day');
    expect(greetingKey(18)).toBe('home.greeting.evening');
    expect(greetingKey(23)).toBe('home.greeting.night');
    expect(greetingKey(3)).toBe('home.greeting.night');
  });

  it('formats the local date for the Today card', () => {
    expect(localDate(new Date(2026, 11, 7, 23, 59))).toBe('2026-12-07');
    expect(localDate(new Date(2027, 0, 1, 0, 1))).toBe('2027-01-01');
  });
});

describe('continueItems', () => {
  const h = (id: number, canon: number, at: number): HistoryEntry => ({
    id,
    anchor: { type: 'bible', version: 'LUT1912', canonFrom: canon, canonTo: canon + 999 },
    visitedAt: at,
  });
  const works = [{ id: 7, title: 'De Iesu Christo Servatore', author: 'Fausto Sozzini' } as WorkInfo];
  const doc = (id: number, at: number): NoteDocumentSummary => ({ id, title: `Note ${id}`, kind: 'note', folderId: null, tags: [], snippet: '', createdAt: at, updatedAt: at });

  it('lists one entry per chapter, newest first, with every kind represented', () => {
    const history = [h(1, 43_001_000, 100), h(2, 43_001_000, 500), h(3, 45_008_000, 400), h(4, 1_001_000, 300), h(5, 2_001_000, 200)];
    const items = continueItems({ history, docs: [doc(9, 10)], works, recentWorks: [{ workId: 7, blockId: 3, at: 50 }], lang: 'de' }, 4);
    expect(items.map((i) => i.key)).toEqual(['p-43-1', 'p-45-8', 'w-7', 'n-9']);
    expect(items[0]).toMatchObject({ kind: 'passage', title: 'Johannes 1', passage: { book: 43, chapter: 1 }, subtitle: 'LUT1912' });
    expect(items[2]).toMatchObject({ kind: 'work', workId: 7, blockId: 3, subtitle: 'Fausto Sozzini' });
  });

  it('skips works that are no longer in the library and is empty without data', () => {
    expect(continueItems({ history: [], docs: [], works, recentWorks: [{ workId: 99, blockId: null, at: 1 }], lang: 'en' }, 6)).toEqual([]);
  });
});
