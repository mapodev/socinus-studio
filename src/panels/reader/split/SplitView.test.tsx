// @vitest-environment happy-dom
/**
 * Navigation coupling of the split view: a new leader alone moves no other pane (translating a chapter
 * there and back is not the identity), a chapter change of the leader moves the coupled panes, and the
 * primary pane's own continuous scroll does not make it the leader.
 */
import { act, cleanup, render } from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../../app/store';
import type { VersionInfo } from '../../../ipc/api';
import type { ChapterRef } from '../navigate';
import type { CompanionPaneProps } from './CompanionPane';
import type { SplitHost } from './SplitView';
import type { SplitState } from './state';

/** KJV Malachi 4 is Luther's 3:19–24; every other chapter keeps its number. */
const parallel = vi.fn((versions: string[], book: number, chapter: number) => {
  const [from, to] = versions;
  const mapped = from === 'KJV' && to === 'LUT1912' && book === 39 && chapter === 4 ? 3 : chapter;
  return Promise.resolve([
    { verses: [{ book, chapter }] },
    { verses: [{ book, chapter: mapped }] },
  ]);
});
vi.mock('../../../ipc/reader', async (orig) => ({ ...(await orig<object>()), readerApi: { parallel: (v: string[], b: number, c: number) => parallel(v, b, c) } }));

/** Companion stand-in: a scroll element registered like the real pane, and its last center. */
const centers: Record<string, ChapterRef | null> = {};
const visible: Record<string, (r: ChapterRef) => void> = {};
vi.mock('./CompanionPane', () => ({
  CompanionPane: (p: CompanionPaneProps) => {
    const ref = useRef<HTMLDivElement>(null);
    centers[p.id] = p.center;
    visible[p.id] = (r) => p.onCenter(p.id, r);
    const { id, register } = p;
    useLayoutEffect(() => {
      register(id, ref.current);
      return () => register(id, null);
    }, [id, register]);
    return <div ref={ref} data-stub={p.id} />;
  },
}));

const { SplitView } = await import('./SplitView');
const { clearTranslations } = await import('./translate');

const versions = ['KJV', 'LUT1912'].map((code) => ({ code, title: code, lang: code === 'KJV' ? 'en' : 'de' })) as unknown as VersionInfo[];
const state: SplitState = {
  tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }], sizes: [0.5, 0.5] },
  panes: { p2: { source: 'LUT1912', mode: 'read', coupled: true } },
};
const flush = () => act(async () => new Promise((r) => setTimeout(r, 30)));

function setup(chapter: number) {
  const scroll = document.createElement('div');
  const body = document.createElement('div');
  body.appendChild(scroll);
  document.body.appendChild(body);
  const go = vi.fn();
  // Stable like the reader's own refs.
  const scrollRef = { current: scroll };
  const bodyRef = { current: body };
  const host = (c: number): SplitHost => ({
    panelId: 'r1',
    group: null,
    scrollRef,
    bodyRef,
    version: 'KJV',
    mode: 'read',
    passage: { book: 39, chapter: c },
    versions,
    books: [],
    go,
    ownScroll,
    save: vi.fn(),
  });
  const ownScroll = { current: null as string | null };
  const view = render(<SplitView state={state} host={host(chapter)} />);
  const leads = (id: string) => document.querySelector(`[data-pane="${id}"]`)!.classList.contains('sv-lead');
  return { go, ownScroll, leads, rerender: (c: number) => view.rerender(<SplitView state={state} host={host(c)} />) };
}

beforeEach(() => {
  useSettings.getState().setUiLang('en');
  clearTranslations();
  parallel.mockClear();
});
afterEach(cleanup);

describe('SplitView navigation coupling', () => {
  it('moves no pane when only the leader changes, and the others when its chapter changes', async () => {
    const { go, leads } = setup(4);
    await flush();
    // KJV Malachi 4 in the main pane: the Luther pane shows its chapter 3 (3:19–24).
    expect(centers.p2).toEqual({ book: 39, chapter: 3 });
    // The user scrolls the Luther pane: it leads. Luther 3 translates back to KJV 3, but the main pane's
    // Malachi 4 already starts in Luther 3, so it stays.
    act(() => {
      document.querySelector('[data-stub="p2"]')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    });
    await flush();
    expect(leads('p2')).toBe(true);
    expect(go).not.toHaveBeenCalled();
    // The Luther pane scrolls into its chapter 2: the main pane follows to KJV 2, quietly.
    act(() => visible.p2!({ book: 39, chapter: 2 }));
    await flush();
    expect(go).toHaveBeenCalledWith({ book: 39, chapter: 2 }, false);
  });

  it('keeps the companion leading while the primary pane scrolls on by itself, not after a jump', async () => {
    const { ownScroll, leads, rerender } = setup(4);
    await flush();
    act(() => {
      document.querySelector('[data-stub="p2"]')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    });
    await flush();
    expect(leads('p2')).toBe(true);
    // The reader reports its own continuous scroll into chapter 3 before the passage changes.
    ownScroll.current = '39:3';
    rerender(3);
    await flush();
    expect(leads('p2')).toBe(true);
    // A jump (picker, another panel): the primary pane leads.
    rerender(1);
    await flush();
    expect(leads('main')).toBe(true);
  });
});
