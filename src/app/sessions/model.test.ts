import { describe, expect, it } from 'vitest';
import { restoreHistory, savedHistory, isPassage } from '../../panels/reader/history';
import { autoName, channelName, channelOf, linkTargets, linksAt, nextParts, parseLinks, parseMeta, passageTitle, recentSessions, sessionWindowTitle } from './model';
import { newSessionEntries, passageOfCanon } from './contextMenu';
import { newSessionPlan } from './sessions';

const JOHN_1 = { book: 43, chapter: 1 };

describe('session link data', () => {
  it('reads saved groups, fills damaged ones and accepts the old local-storage shape', () => {
    const saved = { passage: { A: { book: 45, chapter: 8, verse: 28 }, B: { book: 0, chapter: 1 }, C: 'x' }, word: { A: { testament: 'NT', strong: 26 }, B: { testament: 'XX', strong: 1 } } };
    const links = parseLinks(saved, JOHN_1)!;
    expect(links.passage.A).toEqual({ book: 45, chapter: 8, verse: 28 });
    expect(links.passage.B).toEqual(JOHN_1);
    expect(links.passage.C).toEqual(JOHN_1);
    expect(links.word).toEqual({ A: { testament: 'NT', strong: 26 }, B: null, C: null });
    // zustand's persist format of older versions.
    expect(parseLinks({ state: saved, version: 0 }, JOHN_1)?.passage.A.book).toBe(45);
    expect(parseLinks(null, JOHN_1)).toBeNull();
    expect(parseLinks({ passage: {} }, JOHN_1)).toBeNull();
    expect(linksAt({ book: 1, chapter: 3 }).passage).toEqual({ A: { book: 1, chapter: 3 }, B: { book: 1, chapter: 3 }, C: { book: 1, chapter: 3 } });
  });
});

describe('automatic session title', () => {
  it('takes the first passage and the first search, then stays', () => {
    let parts = nextParts([], { kind: 'passage', text: 'Johannes 1' });
    expect(autoName(parts)).toBe('Johannes 1');
    parts = nextParts(parts, { kind: 'passage', text: 'Johannes 2' });
    expect(autoName(parts)).toBe('Johannes 1');
    parts = nextParts(parts, { kind: 'search', text: '  Logos   Begriff ' });
    expect(autoName(parts)).toBe('Johannes 1 – Logos Begriff');
    parts = nextParts(parts, { kind: 'search', text: 'Wort' });
    expect(autoName(parts)).toBe('Johannes 1 – Logos Begriff');
    // A search first, then a passage.
    expect(autoName(nextParts(nextParts([], { kind: 'search', text: 'Gnade' }), { kind: 'passage', text: 'Römer 3' }))).toBe('Gnade – Römer 3');
    // Long queries are clipped; empty ones change nothing.
    expect(autoName(nextParts([], { kind: 'search', text: 'x'.repeat(100) })).length).toBe(40);
    expect(nextParts([], { kind: 'search', text: '   ' })).toEqual([]);
  });

  it('names passages by book and chapter in the UI language', () => {
    expect(passageTitle({ book: 43, chapter: 1, verse: 14 }, 'de')).toBe('Johannes 1');
    expect(passageTitle({ book: 43, chapter: 1 }, 'en')).toBe('John 1');
  });

  it('reads meta defensively', () => {
    expect(parseMeta({ parts: [{ kind: 'passage', text: 'Joh 1' }, { kind: 'evil', text: 'x' }, { kind: 'search', text: '' }] })).toEqual({ parts: [{ kind: 'passage', text: 'Joh 1' }] });
    expect(parseMeta(undefined)).toEqual({ parts: [] });
  });

  it('keeps the task checklist of the session (read by src/app/tasks), objects only', () => {
    const task = { id: 'sermon', done: ['passage'] };
    expect(parseMeta({ parts: [], task })).toEqual({ parts: [], task });
    expect(parseMeta({ parts: [], task: 'sermon' })).toEqual({ parts: [] });
  });

  it('titles the window by the session, else by its panels', () => {
    expect(sessionWindowTitle('Socinus Studio', 'Johannes 1 – Logos', ['Reader'])).toBe('Socinus Studio — Johannes 1 – Logos');
    expect(sessionWindowTitle('Socinus Studio', '', ['Reader', 'Lexicon'])).toBe('Socinus Studio — Reader, Lexicon');
    expect(sessionWindowTitle('Socinus Studio', ' ', [])).toBe('Socinus Studio');
  });
});

describe('session lists and channels', () => {
  const s = (id: string, name: string, lastUsed: number, window: string | null = null, linkedTo: string | null = null) => ({ id, name, lastUsed, window, linkedTo });
  const list = [s('s-a', 'Johannes 1', 10, 'main'), s('s-b', '', 30, 'win-2', 's-a'), s('s-c', 'Römer 8', 20), s('s-d', '', 5), s('s-e', 'Galater', 40, 'win-3')];

  it('lists named sessions other than this one, most recent first', () => {
    expect(recentSessions(list, 's-a').map((x) => x.id)).toEqual(['s-e', 's-c']);
    expect(recentSessions(list, 's-x', 1).map((x) => x.id)).toEqual(['s-e']);
    // Unnamed but with several panels: worth coming back to.
    expect(recentSessions([...list, { ...s('s-f', '', 50), panels: 3 }], 's-a').map((x) => x.id)).toEqual(['s-f', 's-e', 's-c']);
  });

  it('links by channel: joining a linked session joins its group', () => {
    expect(channelOf('s-a', null)).toBe('s-a');
    expect(channelOf('s-b', 's-a')).toBe('s-a');
    expect(channelOf('s-b', 's-b')).toBe('s-b');
    expect(linkTargets(list, 's-e').map((t) => [t.session.id, t.channel])).toEqual([
      ['s-a', 's-a'],
      ['s-b', 's-a'],
    ]);
    expect(channelName(list, 's-a')).toBe('Johannes 1');
    expect(channelName(list, 's-zz')).toBe('');
  });
});

describe('open in new session', () => {
  it('builds panels and a named seed for a passage, a search and a word', () => {
    const p = newSessionPlan({ kind: 'passage', passage: { book: 43, chapter: 1, verse: 1 }, version: 'KJV' }, 'de');
    expect(p.panels.map((x) => x.component)).toEqual(['reader']);
    expect(p.panels[0]!.params).toEqual({ group: 'A', version: 'KJV' });
    expect(p.seed.name).toBe('Johannes 1');
    expect((p.seed.links as { passage: { B: unknown } }).passage.B).toEqual({ book: 43, chapter: 1, verse: 1 });

    const q = newSessionPlan({ kind: 'search', query: ' Logos ' }, 'en');
    expect(q.panels[0]).toMatchObject({ component: 'search', params: { group: 'A', query: 'Logos', tab: 'bible' } });
    expect(q.seed.meta).toEqual({ parts: [{ kind: 'search', text: 'Logos' }] });

    const w = newSessionPlan({ kind: 'word', word: { testament: 'NT', strong: 3056 }, passage: JOHN_1 }, 'en');
    expect(w.panels.map((x) => x.component)).toEqual(['lexicon', 'wordstudy']);
    expect(w.seed.name).toBe('G3056');
    expect((w.seed.links as { word: { A: unknown } }).word.A).toEqual({ testament: 'NT', strong: 3056 });
  });

  it('offers the entries in the context menus of verses, searches and words', () => {
    const runs: unknown[] = [];
    const run = (t: unknown) => void runs.push(t);
    const verses = newSessionEntries({ kind: 'verses', canonIds: [43001003, 43001001], version: 'KJV', query: 'logos' }, run);
    expect(verses).toHaveLength(2);
    verses.forEach((e) => e.run());
    expect(runs[0]).toEqual({ kind: 'passage', passage: { book: 43, chapter: 1, verse: 1, verseTo: 3 }, version: 'KJV' });
    expect(runs[1]).toEqual({ kind: 'search', query: 'logos', version: 'KJV' });
    expect(newSessionEntries({ kind: 'search', query: 'g', canonIds: [], total: 0 }, run)).toEqual([]);
    expect(newSessionEntries({ kind: 'word', testament: 'OT', number: 430 }, run)).toHaveLength(1);
    expect(newSessionEntries({ kind: 'collection', id: 1, title: 'x' }, run)).toEqual([]);
    expect(passageOfCanon(43001001, 43002001)).toEqual({ book: 43, chapter: 1, verse: 1 });
  });
});

describe('reader history in the session', () => {
  it('is saved bounded and read back defensively', () => {
    const past = Array.from({ length: 50 }, (_, i) => ({ book: 1, chapter: i + 1 }));
    const saved = savedHistory({ past, future: [{ book: 2, chapter: 1 }] });
    expect(saved.past).toHaveLength(30);
    expect(saved.past[0]).toEqual({ book: 1, chapter: 21 });
    const back = restoreHistory(JSON.parse(JSON.stringify({ ...saved, future: [...saved.future, { book: 'x' }, null] })), isPassage);
    expect(back).toEqual(saved);
    expect(restoreHistory(undefined, isPassage)).toEqual({ past: [], future: [] });
  });
});
