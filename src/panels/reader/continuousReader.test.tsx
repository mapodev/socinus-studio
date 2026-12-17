// @vitest-environment happy-dom
/**
 * Continuous scroll in the Bible reader panel (FEATURES C6): the neighbouring chapters with their
 * own headings around the current one, the chapter loads (a protected edition loads exactly what
 * chapter-by-chapter reading loads) and the per-chapter modes that keep one chapter.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import { FOCUS_READING_DEFAULTS, useFocusReading } from '../../app/appearance/focusReading';
import type { BookInfo } from '../../ipc/api';
import type { ChapterData } from '../../ipc/reader';
import type { PanelProps } from '../registry';

const JOHN: BookInfo = { book: 43, osis: 'John', testament: 'NT', nameDe: 'Johannes', nameEn: 'John', abbrDe: 'Joh', abbrEn: 'John', nameLocal: null, chapterCount: 21 };
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object }>();
  return {
    ...real,
    inTauri: () => false,
    markStartup: () => undefined,
    api: { ...real.api, listVersions: () => Promise.resolve([]), listBooks: () => Promise.resolve([JOHN]) },
  };
});
let protectedText = false;
const chapterOf = (b: number, c: number): ChapterData => ({
  version: 'X',
  protected: protectedText,
  verses: [{ book: b, chapter: c, verse: 1, canonId: b * 1_000_000 + c * 1000 + 1, canonIds: [b * 1_000_000 + c * 1000 + 1], text: `text ${c}`, tokensJson: '[]' }],
  headings: [], layout: [], redLetters: [], notes: [], styles: [], xrefs: [], tokenStrongs: [], words: [], strongs: [],
});
const chapterFn = vi.fn((_v: string, b: number, c: number) => Promise.resolve(chapterOf(b, c)));
vi.mock('../../ipc/reader', async (orig) => ({
  ...(await orig<object>()),
  readerApi: { chapter: (v: string, b: number, c: number) => chapterFn(v, b, c), interlinear: () => new Promise(() => undefined), parallel: () => Promise.resolve([]) },
}));
vi.mock('../../ipc/context', async (orig) => ({ ...(await orig<object>()), contextApi: { heat: () => Promise.resolve([]) } }));
vi.mock('../../app/workspaceApi', async (orig) => ({ ...(await orig<object>()), openPanel: () => undefined }));
// The chapter view as its heading: enough to see which chapters are drawn, in which order.
vi.mock('./ChapterView', async (orig) => ({
  ...(await orig<object>()),
  ChapterView: (p: { title: string }) => <h1 className="stub-title">{p.title}</h1>,
}));

const { ReaderPanel } = await import('./ReaderPanel');

const api = { id: 'r1', isActive: true, isVisible: true, updateParameters: vi.fn(), onDidActiveChange: () => ({ dispose: () => undefined }), onDidVisibilityChange: () => ({ dispose: () => undefined }) };
const props = (extra: Record<string, unknown> = {}) => ({ params: { version: 'X', passage: { book: 43, chapter: 3 }, ...extra }, api }) as unknown as PanelProps;
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await act(async () => undefined);
};
const titles = (c: HTMLElement) => [...c.querySelectorAll('.stub-title')].map((e) => e.textContent);
const loads = () => chapterFn.mock.calls.map(([, b, c]) => `${b}:${c}`);

beforeEach(() => {
  useSettings.getState().setUiLang('en');
  useFocusReading.setState({ ...FOCUS_READING_DEFAULTS });
  protectedText = false;
  chapterFn.mockClear();
});
afterEach(cleanup);

describe('continuous scroll in the reader', () => {
  it('reads one chapter at a time while it is off', async () => {
    const { container } = render(<ReaderPanel {...props()} />);
    await flush();
    expect(titles(container)).toEqual(['John 3']);
    expect(loads()).toEqual(['43:3']);
    expect(container.querySelector('[data-cs]')).toBeNull();
  });

  it('draws the previous and next chapter with their own headings (free edition)', async () => {
    useFocusReading.getState().set({ continuous: true });
    const { container } = render(<ReaderPanel {...props()} />);
    await flush();
    expect(titles(container)).toEqual(['John 2', 'John 3', 'John 4']);
    expect([...container.querySelectorAll('[data-cs]')].map((e) => e.getAttribute('data-cs'))).toEqual(['43:2', '43:3', '43:4']);
    // Each chapter once.
    expect(loads().sort()).toEqual(['43:2', '43:3', '43:4']);
    expect(container.querySelector('.rd-scroll')!.classList.contains('rd-continuous')).toBe(true);
  });

  it('loads a protected edition exactly as chapter-by-chapter reading does: nothing ahead', async () => {
    protectedText = true;
    useFocusReading.getState().set({ continuous: true });
    const { container } = render(<ReaderPanel {...props()} />);
    await flush();
    expect(titles(container)).toEqual(['John 3']);
    expect(loads()).toEqual(['43:3']);
  });

  it('keeps the chapter on screen when it is turned on or off (no second load)', async () => {
    protectedText = true;
    const { container } = render(<ReaderPanel {...props()} />);
    await flush();
    act(() => useFocusReading.getState().set({ continuous: true }));
    await flush();
    act(() => useFocusReading.getState().set({ continuous: false }));
    await flush();
    expect(titles(container)).toEqual(['John 3']);
    expect(loads()).toEqual(['43:3']);
  });

  it('stops at the first chapter of the book list', async () => {
    useFocusReading.getState().set({ continuous: true });
    const { container } = render(<ReaderPanel {...props({ passage: { book: 43, chapter: 1 } })} />);
    await flush();
    expect(titles(container)).toEqual(['John 1', 'John 2']);
  });

  it('shows one chapter in the interlinear mode (per chapter only)', async () => {
    useFocusReading.getState().set({ continuous: true });
    const { container } = render(<ReaderPanel {...props({ mode: 'interlinear' })} />);
    await flush();
    expect(container.querySelector('[data-cs]')).toBeNull();
    expect(loads()).toEqual(['43:3']);
  });
});
