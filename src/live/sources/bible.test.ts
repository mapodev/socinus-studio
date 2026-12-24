/** Bible layers' controller (package E): verses, paging, editions, recent verses, quiz cards, run sheet. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import { SessionRecorder } from '../../panels/preachinglog/recorder';
import { checkShow, MAX_RUN_ITEMS, type RunItem } from '../scene/model';
import { createLiveStore, type LiveStore } from '../store';
import { HISTORY_KEY, readingMs } from '../verses';
import { LONG_VERSE } from './bibleFakes';

const ipc = vi.hoisted(() => ({ chapters: 0 }));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  api: {
    listVersions: async () => (await import('./bibleFakes')).EDITIONS,
    getChapter: async (version: string, book: number, chapter: number) => {
      ipc.chapters++;
      return (await import('./bibleFakes')).fakeChapter(version, book, chapter);
    },
  },
}));

const { BibleLayers, bibleLayersOf, moveRunItem, runSheetOf, withRunSheet } = await import('./bible');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

let live: LiveStore;
let said: (string | null)[];
let storage: Storage;
let bible: InstanceType<typeof BibleLayers>;

beforeEach(async () => {
  live = createLiveStore(settings);
  said = [];
  storage = memoryStorage();
  bible = new BibleLayers(live, { say: (key) => void said.push(key), fail: (e) => void said.push(`fail:${String(e)}`) }, storage);
  await bible.loadEditions();
  ipc.chapters = 0;
});

afterEach(() => {
  bible.dispose();
  vi.useRealTimers();
});

describe('editions', () => {
  it('offers the free editions only and remembers the others as not free', async () => {
    const s = bible.state.getState();
    expect(s.editions.map((e) => e.code)).toEqual(['LUT1912', 'KJV']);
    expect(s.notFree).toEqual(['U_NIV']);
    expect(await bible.showRanges([{ book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 }], 'U_NIV')).toBe(false);
    expect(said.at(-1)).toBe('live.bible.notFree');
    expect(await bible.showRanges([{ book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 }], 'XYZ')).toBe(false);
    expect(said.at(-1)).toBe('live.editionMissing');
    expect(bible.state.getState().verse).toBeNull();
  });
});

describe('verse box', () => {
  it('shows a typed passage in the chosen edition: one page per verse, long verses in parts', async () => {
    await bible.setEdition('LUT1912');
    expect(await bible.showText('Joh 3,16-18', 'de')).toBe(true);
    const s = bible.state.getState();
    expect(s.shown).toBe(true);
    expect(s.verse!.pages.map((p) => [p.at.verse, p.part?.index ?? 0])).toEqual([
      [16, 0],
      [17, 1],
      [17, 2],
      [18, 0],
    ]);
    expect(s.verse!.pages[1]!.text + ' ' + s.verse!.pages[2]!.text).toBe(LONG_VERSE);
    expect(s.verse!.pages.every((p) => p.edition === 'Lutherbibel 1912')).toBe(true);
    expect(said.at(-1)).toBeNull();
  });

  it('reads English and Polish references and says when a passage is not recognised', async () => {
    await bible.setEdition('KJV');
    expect(await bible.showText('John 3:16', 'en')).toBe(true);
    expect(bible.current()!.canonIds).toEqual([43_003_016]);
    await bible.setEdition('LUT1912');
    expect(await bible.showText('J 3,16', 'pl')).toBe(true);
    expect(bible.current()!.canonIds).toEqual([43_003_016]);
    expect(await bible.showText('no such book 99', 'de')).toBe(false);
    expect(said.at(-1)).toBe('live.badPassage');
  });

  it('pages through parts and verses, and steps to the neighbouring verse beyond the passage', async () => {
    await bible.showText('Joh 3,16-17', 'de');
    expect(bible.page(-1)).toBe(false);
    expect(bible.page(1)).toBe(true);
    expect(bible.current()!.part).toEqual({ index: 1, count: 2 });
    // Next verse from the first part of 3,17: no further verse in the passage → 3,18 alone.
    expect(await bible.verseStep(1)).toBe(true);
    expect(bible.state.getState().verse!.pages.map((p) => p.at.verse)).toEqual([18]);
    // Back: 3,17 alone, starting at its first part.
    expect(await bible.verseStep(-1)).toBe(true);
    expect(bible.current()!.at.verse).toBe(17);
    expect(bible.current()!.part!.index).toBe(1);
    // Within a passage the step is a jump to the verse's first part.
    await bible.showText('Joh 3,16-18', 'de');
    expect(await bible.verseStep(1)).toBe(true);
    expect(bible.state.getState().verse!.page).toBe(1);
    expect(await bible.verseStep(1)).toBe(true);
    expect(bible.current()!.at.verse).toBe(18);
  });

  it('crosses chapter ends and stops at the end of the book', async () => {
    await bible.showText('Joh 3,36', 'de');
    expect(await bible.verseStep(1)).toBe(true);
    expect(bible.current()!.at).toEqual({ book: 43, chapter: 4, verse: 1 });
    expect(await bible.verseStep(-1)).toBe(true);
    expect(bible.current()!.at).toEqual({ book: 43, chapter: 3, verse: 36 });
    await bible.showText('Offb 22,21', 'de');
    expect(await bible.verseStep(1)).toBe(false);
    expect(said.at(-1)).toBe('live.bible.bookEnd');
    expect(bible.current()!.at.verse).toBe(21);
  });

  it('switches the edition on the fly: same passage and page, shown as before', async () => {
    await bible.showText('Joh 3,16-18', 'de');
    bible.page(1);
    bible.page(1);
    bible.setShown(false);
    await bible.setEdition('KJV');
    const s = bible.state.getState();
    expect(s.verse!.edition.code).toBe('KJV');
    expect(s.verse!.page).toBe(2);
    expect(s.shown).toBe(false);
    expect(s.verse!.pages[0]!.reference).toBe('John 3:16');
  });

  it('remembers recent passages (references only) on this computer, newest first, without repeats', async () => {
    await bible.showText('Joh 3,16', 'de');
    await bible.showText('Joh 4,1-2', 'de');
    await bible.showText('Joh 3,16', 'de');
    const recent = bible.state.getState().recent;
    expect(recent.map((r) => r.label)).toEqual(['Joh 3,16', 'Joh 4,1–2']);
    expect(recent[0]).toEqual({ ranges: [[43_003_016, 43_003_016]], edition: 'LUT1912', label: 'Joh 3,16' });
    expect(JSON.parse(storage.getItem(HISTORY_KEY)!)).toEqual(recent);
    expect(storage.getItem(HISTORY_KEY)).not.toContain('LUT1912 43:3:16');
    // A new window starts with them.
    const again = new BibleLayers(live, { say: () => undefined, fail: () => undefined }, storage);
    expect(again.state.getState().recent).toEqual(recent);
    again.dispose();
    expect(await bible.showRecent(recent[1]!)).toBe(true);
    expect(bible.current()!.at).toEqual({ book: 43, chapter: 4, verse: 1 });
  });

  it('a slower, older load never overwrites a newer one', async () => {
    const a = bible.showText('Joh 3,16', 'de');
    const b = bible.showText('Joh 4,1', 'de');
    expect(await a).toBe(false);
    expect(await b).toBe(true);
    expect(bible.current()!.at.chapter).toBe(4);
  });

  it('turns pages by itself after their reading time and stops at the last one', async () => {
    await bible.showText('Joh 3,16-17', 'de');
    vi.useFakeTimers();
    bible.setAuto(true);
    const first = bible.current()!;
    vi.advanceTimersByTime(readingMs(first.text) - 1);
    expect(bible.state.getState().verse!.page).toBe(0);
    vi.advanceTimersByTime(1);
    expect(bible.state.getState().verse!.page).toBe(1);
    vi.advanceTimersByTime(readingMs(bible.current()!.text));
    expect(bible.state.getState().verse!.page).toBe(2);
    expect(bible.state.getState().auto).toBe(false);
    // Hiding the verse stops it too.
    bible.page(-1);
    bible.setAuto(true);
    bible.setShown(false);
    expect(bible.state.getState().auto).toBe(false);
  });

  it('marks every verse shown while live in the session log', async () => {
    const recorder = new SessionRecorder(Date.now());
    live.setState({ recorder, phase: 'live' });
    await bible.showText('Joh 3,16-17', 'de');
    bible.page(1);
    bible.page(1);
    expect(recorder.marks.map((m) => m.range?.[0])).toEqual([43_003_016, 43_003_017]);
  });
});

describe('quiz card', () => {
  it('needs two answers, hides the verse, reveals and hides', async () => {
    await bible.showText('Joh 3,16', 'de');
    expect(bible.showQuiz({ question: 'Wer?', options: ['Noah', '  '], answer: 0 })).toBe(false);
    expect(said.at(-1)).toBe('live.bible.quizOptions');
    expect(bible.showQuiz({ question: ' Wer baute die Arche? ', options: ['Noah', '', 'Mose'], answer: 5 })).toBe(true);
    let s = bible.state.getState();
    expect(s.quiz).toEqual({ question: 'Wer baute die Arche?', options: ['Noah', 'Mose'], answer: 1, revealed: false });
    expect(s.shown).toBe(false);
    bible.reveal();
    expect(bible.state.getState().quiz!.revealed).toBe(true);
    // Showing the verse again takes the quiz card off.
    bible.setShown(true);
    s = bible.state.getState();
    expect([s.shown, s.quiz]).toEqual([true, null]);
  });

  it("keeps a workspace quiz's unchanged card", () => {
    const card = { reference: 'Frage 1 von 3', text: 'Wer?', edition: '' };
    bible.setExternal(card);
    const before = bible.state.getState();
    bible.setExternal({ ...card });
    expect(bible.state.getState()).toBe(before);
    bible.setExternal(null);
    expect(bible.state.getState().external).toBeNull();
  });
});

describe('run sheet', () => {
  const run = () => runSheetOf(live.getState().show);

  it('collects passages and quiz cards as references, saved with the show', async () => {
    expect(bible.addVerse()).toBe(false);
    await bible.showText('Joh 3,16-18; Joh 4,1', 'de');
    expect(bible.addVerse()).toBe(true);
    expect(bible.addQuiz({ question: 'Wer?', options: ['A', ''], answer: 0 })).toBe(false);
    expect(bible.addQuiz({ question: 'Wer?', options: ['Noah', 'Mose'], answer: 1 })).toBe(true);
    const list = run();
    expect(list.map((r) => r.kind)).toEqual(['verse', 'quiz']);
    expect(list[0]).toMatchObject({ kind: 'verse', ranges: [[43_003_016, 43_003_018], [43_004_001, 43_004_001]], edition: 'LUT1912' });
    // No verse text in the show; checkShow keeps the run sheet as it is.
    expect(JSON.stringify(live.getState().show)).not.toContain('43:3:16');
    const checked = checkShow(JSON.parse(JSON.stringify(live.getState().show)));
    expect(checked.ok && checked.show.runSheet).toEqual(list);
  });

  it('reorders, removes and steps through the entries, putting each on air', async () => {
    await bible.showText('Joh 3,16', 'de');
    bible.addVerse();
    bible.addQuiz({ question: 'Wer?', options: ['Noah', 'Mose'], answer: 0 });
    await bible.showText('Joh 4,1', 'de');
    bible.addVerse();
    const [a, q, b] = run().map((r) => r.id);
    bible.moveRun(b!, 0);
    expect(run().map((r) => r.id)).toEqual([b, a, q]);

    expect(await bible.stepRun(1)).toBe(true);
    expect(bible.state.getState().runItem).toBe(b);
    expect(bible.current()!.at).toMatchObject({ chapter: 4, verse: 1 });
    expect(await bible.stepRun(1)).toBe(true);
    expect(bible.current()!.at).toMatchObject({ chapter: 3, verse: 16 });
    expect(await bible.stepRun(1)).toBe(true);
    let s = bible.state.getState();
    expect([s.runItem, s.shown, s.quiz?.options]).toEqual([q, false, ['Noah', 'Mose']]);
    expect(await bible.stepRun(1)).toBe(false);
    expect(await bible.stepRun(-1)).toBe(true);
    expect(bible.state.getState().runItem).toBe(a);

    // A verse typed in the box is not a run-sheet entry.
    await bible.showText('Joh 2,1', 'de');
    expect(bible.state.getState().runItem).toBeNull();
    expect(await bible.goRun(q!)).toBe(true);
    bible.removeRun(q!);
    s = bible.state.getState();
    expect(s.runItem).toBeNull();
    expect(run().map((r) => r.id)).toEqual([b, a]);
  });

  it('stops at the limit and drops the field when the last entry goes', async () => {
    const many: RunItem[] = Array.from({ length: MAX_RUN_ITEMS }, (_, i) => ({ id: `q${i}`, kind: 'quiz', question: '', options: ['a', 'b'], answer: 0 }));
    live.setState((s) => ({ show: withRunSheet(s.show, many) }));
    expect(bible.addQuiz({ question: '', options: ['a', 'b'], answer: 0 })).toBe(false);
    expect(said.at(-1)).toBe('live.bible.runFull');
    live.setState((s) => ({ show: withRunSheet(s.show, many.slice(0, 1)) }));
    bible.removeRun('q0');
    expect('runSheet' in live.getState().show).toBe(false);
  });

  it('moves entries within the list', () => {
    const items = ['a', 'b', 'c'].map((id) => ({ id, kind: 'quiz', question: '', options: ['x', 'y'], answer: 0 }) as RunItem);
    expect(moveRunItem(items, 'a', 2).map((r) => r.id)).toEqual(['b', 'c', 'a']);
    expect(moveRunItem(items, 'c', -5).map((r) => r.id)).toEqual(['c', 'a', 'b']);
    expect(moveRunItem(items, 'x', 0).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('is found by its window for hotkeys', () => {
    expect(bibleLayersOf(live)).toBeNull();
    bible.register();
    expect(bibleLayersOf(live)).toBe(bible);
    bible.dispose();
    expect(bibleLayersOf(live)).toBeNull();
  });
});
