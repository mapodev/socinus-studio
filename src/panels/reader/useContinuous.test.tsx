// @vitest-environment happy-dom
/**
 * Continuous scroll in a reader (FEATURES C6): what `useContinuous` loads through the chapter
 * command (protected editions: nothing ahead of the reader), the neighbours it draws, the chapter
 * it reports at the reading line and the edges it notes while scrolling.
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChapterData } from '../../ipc/reader';
import type { UiLang } from '../../app/i18n';
import { SECTION_ATTR, useContinuous, type ContinuousOptions } from './useContinuous';
import type { ChapterRef } from './navigate';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.reject(new Error('no backend in tests')) }));

const BOOKS = [
  { book: 39, chapterCount: 4 },
  { book: 40, chapterCount: 28 },
];
const chapter = (book: number, ch: number, prot: boolean) => ({ protected: prot, version: 'X', verses: [{ book, chapter: ch }] }) as unknown as ChapterData;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Props = Pick<ContinuousOptions, 'enabled' | 'center' | 'have' | 'version'>;

function setup(prot: boolean, initial: Partial<Props> = {}) {
  const loads: string[] = [];
  const load = vi.fn((_v: string, b: number, c: number, _l: UiLang) => {
    loads.push(`${b}:${c}`);
    return Promise.resolve(chapter(b, c, prot));
  });
  const visible: ChapterRef[] = [];
  const scroller = document.createElement('div');
  document.body.appendChild(scroller);
  const scrollRef = { current: scroller };
  const props: Props = { enabled: true, center: { book: 40, chapter: 1 }, have: null, version: 'X', ...initial };
  const hook = renderHook(
    (p: Props) => useContinuous({ ...p, lang: 'en', books: BOOKS, scrollRef, onError: () => undefined, onVisible: (r) => visible.push(r), load }),
    { initialProps: props },
  );
  return { ...hook, loads, visible, scroller, props };
}

describe('useContinuous', () => {
  it('loads nothing while continuous scroll is off', async () => {
    const h = setup(false, { enabled: false });
    await act(async () => undefined);
    expect(h.loads).toEqual([]);
    expect(h.result.current.active).toBe(false);
  });

  it('loads a free edition\'s whole window and draws the neighbours', async () => {
    const h = setup(false);
    await waitFor(() => expect(h.result.current.after).not.toBeNull());
    expect(h.loads).toEqual(['40:1', '39:4', '40:2']);
    expect(h.result.current.before?.ref).toEqual({ book: 39, chapter: 4 });
    expect(h.result.current.after?.ref).toEqual({ book: 40, chapter: 2 });
    expect(h.result.current.cached({ book: 40, chapter: 1 })).not.toBeNull();
  });

  it('loads a protected edition\'s neighbour only at the edge the reader reached', async () => {
    const h = setup(true);
    await waitFor(() => expect(h.result.current.cached({ book: 40, chapter: 1 })).not.toBeNull());
    await act(async () => undefined);
    expect(h.loads).toEqual(['40:1']);
    expect(h.result.current.after).toBeNull();
    await act(async () => h.result.current.reach('after'));
    await waitFor(() => expect(h.result.current.after).not.toBeNull());
    expect(h.loads).toEqual(['40:1', '40:2']);
    // The next chapter becomes the current one: nothing more loads until its end is reached.
    h.rerender({ ...h.props, center: { book: 40, chapter: 2 } });
    await act(async () => undefined);
    expect(h.loads).toEqual(['40:1', '40:2']);
    expect(h.result.current.before?.ref).toEqual({ book: 40, chapter: 1 });
  });

  it('takes the chapter the reader loaded already instead of loading it again', async () => {
    const h = setup(true, { have: chapter(40, 1, true) });
    await act(async () => undefined);
    expect(h.loads).toEqual([]);
    expect(h.result.current.cached({ book: 40, chapter: 1 })).not.toBeNull();
  });

  it('starts a new window for another edition', async () => {
    const h = setup(true);
    await waitFor(() => expect(h.loads).toEqual(['40:1']));
    h.rerender({ ...h.props, version: 'Y' });
    await waitFor(() => expect(h.loads).toEqual(['40:1', '40:1']));
  });

  it('reports the chapter at the reading line and the edges while scrolling', async () => {
    const h = setup(true);
    await waitFor(() => expect(h.result.current.cached({ book: 40, chapter: 1 })).not.toBeNull());
    // Two sections on screen: 40:1 ends 100 px below the top of a 600 px view, 40:2 follows.
    const sections = [
      { key: '40:1', top: -1500, bottom: 100 },
      { key: '40:2', top: 100, bottom: 1900 },
    ];
    for (const s of sections) {
      const el = document.createElement('div');
      el.setAttribute(SECTION_ATTR, s.key);
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top: s.top, bottom: s.bottom } as DOMRect);
      h.scroller.appendChild(el);
    }
    vi.spyOn(h.scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 600 } as DOMRect);
    vi.spyOn(h.scroller, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(h.scroller, 'scrollHeight', 'get').mockReturnValue(3400);
    h.scroller.scrollTop = 1500;
    act(() => h.result.current.onScroll());
    expect(h.visible).toEqual([{ book: 40, chapter: 2 }]);
    expect(h.loads).toEqual(['40:1']);
    // The bottom of the text: the edge loads the next chapter (protected: only now).
    vi.spyOn(h.scroller, 'scrollHeight', 'get').mockReturnValue(2100);
    await act(async () => h.result.current.onScroll());
    expect(h.loads).toEqual(['40:1', '40:2']);
    expect(h.result.current.topOf({ book: 40, chapter: 2 })).toBe(1600);
  });

  it('notes a wheel at the very top of a protected text as the upper edge', async () => {
    const h = setup(true, { center: { book: 40, chapter: 3 } });
    await waitFor(() => expect(h.loads).toEqual(['40:3']));
    vi.spyOn(h.scroller, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(h.scroller, 'scrollHeight', 'get').mockReturnValue(3000);
    h.scroller.scrollTop = 0;
    await act(async () => h.result.current.onWheel(40)); // down: not an edge
    expect(h.loads).toEqual(['40:3']);
    await act(async () => h.result.current.onWheel(-40));
    expect(h.loads).toEqual(['40:3', '40:2']);
  });
});
