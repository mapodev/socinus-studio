// @vitest-environment happy-dom
/**
 * Reader panel wiring: the book list belongs to the edition shown even when answers arrive out of
 * order, and hovering words does not re-render the reader or its context rail.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { memo } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import { useRail } from '../context/railStore';
import type { BookInfo } from '../../ipc/api';
import type { ChapterData, ReaderVerse } from '../../ipc/reader';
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
vi.mock('../../ipc/reader', async (orig) => ({
  ...(await orig<object>()),
  readerApi: { chapter: () => Promise.resolve(chapter), interlinear: () => new Promise(() => undefined), parallel: () => Promise.resolve([]) },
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
const props = (version: string) => ({ params: { version, passage: { book: 43, chapter: 3 } }, api }) as unknown as PanelProps;
const flush = () => act(async () => undefined);

beforeEach(() => {
  useSettings.getState().setUiLang('en');
  renders.reader = 0;
  renders.rail = 0;
  handlers = null;
  listBooks.mockReset();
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
});
