// @vitest-environment happy-dom
/**
 * Reader panel wiring: the book list belongs to the edition shown even when answers arrive out of
 * order, and hovering words does not re-render the reader or its context rail.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { memo } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import { useRail } from '../context/railStore';
import type { BookInfo } from '../../ipc/api';
import type { ChapterData, InterlinearData, ReaderVerse } from '../../ipc/reader';
import type { PanelProps } from '../registry';
import type { VerseHandlers } from './ChapterView';

const listBooks = vi.fn();
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object }>();
  return {
    ...real,
    inTauri: () => false,
    markStartup: () => undefined,
    api: { ...real.api, listVersions: () => Promise.resolve([]), listBooks: (v: string) => listBooks(v) },
  };
});
const verse: ReaderVerse = { book: 43, chapter: 3, verse: 16, canonId: 43_003_016, canonIds: [43_003_016], text: 'For God so loved', tokensJson: '[]' };
const chapter: ChapterData = {
  version: 'KJV',
  protected: false,
  verses: [verse],
  headings: [],
  layout: [],
  redLetters: [],
  notes: [],
  styles: [],
  xrefs: [],
  tokenStrongs: [{ canonId: 43_003_016, tokenIndex: 0, testament: 'NT', strong: 2316 }],
  words: [],
  strongs: [],
};
const chapterFn = vi.fn((_v: string, _b: number, _c: number) => Promise.resolve(chapter));
const interlinearFn = vi.fn((_v: string, _b: number, _c: number): Promise<InterlinearData> => new Promise(() => undefined));
vi.mock('../../ipc/reader', async (orig) => ({
  ...(await orig<object>()),
  readerApi: { chapter: (v: string, b: number, c: number) => chapterFn(v, b, c), interlinear: (v: string, b: number, c: number) => interlinearFn(v, b, c), parallel: () => Promise.resolve([]) },
}));
vi.mock('../../ipc/context', async (orig) => ({ ...(await orig<object>()), contextApi: { heat: () => Promise.resolve([]) } }));
vi.mock('../../app/workspaceApi', async (orig) => ({ ...(await orig<object>()), openPanel: () => undefined }));

/** Renders of the reader (the chapter view stand-in is not memoised) and of the rail (memoised, as the real one). */
const renders = { reader: 0, rail: 0 };
let handlers: VerseHandlers | null = null;
vi.mock('./ChapterView', async (orig) => ({
  ...(await orig<object>()),
  ChapterView: (p: { handlers: VerseHandlers }) => {
    renders.reader += 1;
    handlers = p.handlers;
    return null;
  },
}));
vi.mock('../context/ContextRail', async (orig) => ({
  ...(await orig<object>()),
  ContextRail: memo(() => {
    renders.rail += 1;
    return null;
  }),
}));

const { ReaderPanel } = await import('./ReaderPanel');

const book = (name: string): BookInfo => ({ book: 43, osis: 'John', testament: 'NT', nameDe: name, nameEn: name, abbrDe: name, abbrEn: name, nameLocal: null, chapterCount: 21 });

/** A promise the test resolves by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const api = { id: 'r1', isActive: false, isVisible: true, updateParameters: vi.fn(), onDidActiveChange: () => ({ dispose: () => undefined }), onDidVisibilityChange: () => ({ dispose: () => undefined }) };
const props = (version: string, extra: Record<string, unknown> = {}) => ({ params: { version, passage: { book: 43, chapter: 3 }, ...extra }, api }) as unknown as PanelProps;
const flush = () => act(async () => undefined);

beforeEach(() => {
  useSettings.getState().setUiLang('en');
  renders.reader = 0;
  renders.rail = 0;
  handlers = null;
  listBooks.mockReset();
  chapterFn.mockReset();
  chapterFn.mockImplementation(() => Promise.resolve(chapter));
  interlinearFn.mockReset();
  interlinearFn.mockImplementation(() => new Promise(() => undefined));
});
afterEach(cleanup);

describe('ReaderPanel', () => {
  it('keeps the book list of the edition shown when an older answer arrives late', async () => {
    const first = deferred<BookInfo[]>();
    const second = deferred<BookInfo[]>();
    listBooks.mockImplementation((v: string) => (v === 'M_LXXE' ? first.promise : second.promise));
    const { rerender } = render(<ReaderPanel {...props('M_LXXE')} />);
    rerender(<ReaderPanel {...props('LUT1912')} />);
    await act(async () => second.resolve([book('Johannes')]));
    await act(async () => first.resolve([book('Septuagint John')]));
    expect(screen.getByRole('button', { name: /Johannes 3/ })).toBeTruthy();
    expect(screen.queryByText(/Septuagint John/)).toBeNull();
  });

  it('shows the word tooltip without re-rendering the reader or the rail', async () => {
    listBooks.mockResolvedValue([book('John')]);
    act(() => useRail.getState().setOpen(true));
    render(<ReaderPanel {...props('KJV')} />);
    await flush();
    await flush();
    expect(handlers).not.toBeNull();
    const before = { ...renders };
    expect(before.rail).toBeGreaterThan(0);
    const word = document.createElement('span');
    document.body.appendChild(word);
    const token = { index: 0, start: 0, end: 3, srcWordIds: [] } as unknown as Parameters<VerseHandlers['onWordEnter']>[1];
    act(() => handlers!.onWordEnter(verse, token, word));
    expect(document.querySelector('.rd-tooltip')).not.toBeNull();
    act(() => handlers!.onWordLeave());
    expect(document.querySelector('.rd-tooltip')).toBeNull();
    expect(renders).toEqual(before);
  });

  it('keeps the rows of the previous chapter only as stale rows while the next one loads', async () => {
    listBooks.mockResolvedValue([book('John')]);
    const { rerender } = render(<ReaderPanel {...props('KJV')} />);
    await flush();
    const scroll = () => document.querySelector('.rd-scroll')!;
    expect(scroll().classList.contains('rd-stale')).toBe(false);
    const next = deferred<ChapterData>();
    chapterFn.mockImplementation(() => next.promise);
    rerender(<ReaderPanel {...props('KJV', { passage: { book: 43, chapter: 4 } })} />);
    await flush();
    // John 3 is still drawn, but marked: not clickable, busy for screen readers.
    expect(scroll().classList.contains('rd-stale')).toBe(true);
    expect(scroll().getAttribute('aria-busy')).toBe('true');
    await act(async () => next.resolve({ ...chapter, verses: [{ ...verse, chapter: 4, canonId: 43_004_016, canonIds: [43_004_016] }] }));
    expect(scroll().classList.contains('rd-stale')).toBe(false);
  });

  it('never uses the interlinear words of another chapter', async () => {
    listBooks.mockResolvedValue([book('John')]);
    // John 3 in interlinear mode: verse 16, token 0 aligned to θεός.
    interlinearFn.mockImplementation(() =>
      Promise.resolve({
        hasAlignments: true,
        alignments: [{ verse: 16, tokenIndex: 0, ordinal: 0, kind: 'kandidat', srcWordId: 5, confidence: 900 }],
        words: [{ id: 5, testament: 'NT', canonId: 43_003_016, ordinal: 1, surface: 'θεός', strong: 2316, morph: null, glossEn: null, gloss: null, morphLabel: null }],
        strongs: [],
      } as unknown as InterlinearData),
    );
    const plain = { ...chapter, tokenStrongs: [] };
    chapterFn.mockImplementation(() => Promise.resolve(plain));
    const { rerender } = render(<ReaderPanel {...props('LUT1912', { mode: 'interlinear' })} />);
    await flush();
    await flush();
    // Read mode, John 4: verse 16, token 0 has no link at all; John 3's alignment must not answer for it.
    const v16 = { ...verse, chapter: 4, canonId: 43_004_016, canonIds: [43_004_016] };
    chapterFn.mockImplementation(() => Promise.resolve({ ...plain, verses: [v16] }));
    rerender(<ReaderPanel {...props('LUT1912', { mode: 'read', passage: { book: 43, chapter: 4 } })} />);
    await flush();
    await flush();
    const word = document.createElement('span');
    document.body.appendChild(word);
    const token = { index: 0, start: 0, end: 3, srcWordIds: [] } as unknown as Parameters<VerseHandlers['onWordEnter']>[1];
    act(() => handlers!.onWordEnter(v16, token, word));
    expect(document.querySelector('.rd-tooltip')).toBeNull();
  });

  it('re-renders on a panel resize only when the rail breakpoint is crossed', async () => {
    listBooks.mockResolvedValue([book('John')]);
    const observers: ResizeObserverCallback[] = [];
    const Original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      render(<ReaderPanel {...props('KJV')} />);
      await flush();
      const resize = (width: number) => act(() => observers.forEach((cb) => cb([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver)));
      const before = renders.reader;
      for (const w of [1300, 1250, 1100, 950]) resize(w);
      expect(renders.reader).toBe(before);
      resize(700);
      expect(renders.reader).toBe(before + 1);
      resize(650);
      expect(renders.reader).toBe(before + 1);
    } finally {
      globalThis.ResizeObserver = Original;
    }
  });

  it('mounts the split view only for two or more panes, and saves its changes into the panel parameter', async () => {
    listBooks.mockResolvedValue([book('John')]);
    api.updateParameters.mockClear();
    const { rerender } = render(<ReaderPanel {...props('KJV')} />);
    await flush();
    expect(document.querySelector('.sv-root')).toBeNull();
    expect(screen.getByRole('button', { name: 'Split view' })).toBeTruthy();
    const body = document.querySelector('.rd-scrollwrap');
    const split = { tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }], sizes: [0.5, 0.5] }, panes: { p2: { source: 'LUT1912', mode: 'read', coupled: true } } };
    rerender(<ReaderPanel {...props('KJV', { split })} />);
    await flush();
    await flush();
    // The reader's own body stays mounted (no remount when the split view opens).
    expect(document.querySelector('.rd-scrollwrap')).toBe(body);
    const pane = screen.getByRole('region', { name: 'Pane 2 of 2, LUT1912, coupled' });
    // The stub parallel read has no verses of the edition: the pane says so.
    expect(within(pane).getByRole('status').textContent).toBe('Not in this edition');
    act(() => within(pane).getByRole('button', { name: 'Decouple: read on its own' }).click());
    const saved = api.updateParameters.mock.calls.at(-1)![0] as { split: { panes: { p2: { coupled: boolean } } } };
    expect(saved.split.panes.p2.coupled).toBe(false);
    act(() => within(pane).getByRole('button', { name: 'Close pane' }).click());
    expect(api.updateParameters.mock.calls.at(-1)![0]).toMatchObject({ split: undefined });
    // A broken or single-pane parameter shows the plain reader.
    rerender(<ReaderPanel {...props('KJV', { split: { tree: { kind: 'pane', id: 'main' }, panes: {} } })} />);
    await flush();
    expect(document.querySelector('.sv-root')).toBeNull();
    expect(document.querySelector('.rd-scrollwrap')!.getAttribute('style') ?? '').toBe('');
  });

  it('mounts the grammar filters: header button, legend from the panel parameter, saved back into it', async () => {
    listBooks.mockResolvedValue([book('John')]);
    api.updateParameters.mockClear();
    const filter = { id: 'f1', preset: 'aoristParticiple', name: '', grammar: { testament: 'NT', slots: [{ strongs: [], morph: { tense: ['aorist'], mood: ['participle'] } }], links: [] }, basis: 'all', on: true };
    render(<ReaderPanel {...props('KJV', { grammarFilters: [filter] })} />);
    await flush();
    expect(screen.getByRole('button', { name: 'Grammar filters' })).toBeTruthy();
    const legend = screen.getByRole('group', { name: 'Grammar filters' });
    const toggle = within(legend).getByRole('button', { pressed: true });
    expect(toggle.textContent).toContain('Aorist participles');
    act(() => toggle.click());
    const saved = api.updateParameters.mock.calls.at(-1)![0] as { grammarFilters: { on: boolean }[] };
    expect(saved.grammarFilters.map((f) => f.on)).toEqual([false]);
  });
});
