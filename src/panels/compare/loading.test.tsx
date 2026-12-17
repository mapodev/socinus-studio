// @vitest-environment happy-dom
/**
 * Compare and Cross references load per verse of the link group: a background tab loads nothing
 * until shown, and a held arrow key loads only the verse it stops at (both used to load every
 * verse passed, every edition and up to 400 previews each, also as hidden tabs).
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks } from '../../app/store';
import type { PanelProps } from '../registry';

const compare = vi.fn();
const crossrefs = vi.fn();
vi.mock('../../ipc/reader', async (orig) => ({
  ...(await orig<object>()),
  readerApi: { compare: (...a: unknown[]) => compare(...a), crossrefs: (...a: unknown[]) => crossrefs(...a) },
}));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object }>();
  return { ...real, inTauri: () => false, api: { ...real.api, listVersions: () => Promise.resolve([]) } };
});

const { ComparePanel } = await import('./ComparePanel');
const { CrossrefsPanel } = await import('../crossrefs/CrossrefsPanel');

/** A dock api whose visibility the test switches. */
function dockApi(visible: boolean) {
  let listener: ((e: { isVisible: boolean }) => void) | null = null;
  const api = {
    id: 'p1',
    isVisible: visible,
    updateParameters: vi.fn(),
    onDidVisibilityChange: (fn: (e: { isVisible: boolean }) => void) => {
      listener = fn;
      return { dispose: () => (listener = null) };
    },
  };
  const show = (v: boolean) => {
    api.isVisible = v;
    act(() => listener?.({ isVisible: v }));
  };
  return { api, show };
}

const step = (verse: number) => act(() => useLinks.getState().setPassage('A', { book: 43, chapter: 3, verse }, { history: false }));

beforeEach(() => {
  vi.useFakeTimers();
  compare.mockReset().mockResolvedValue([]);
  crossrefs.mockReset().mockResolvedValue([]);
  act(() => useLinks.getState().setPassage('A', { book: 43, chapter: 3, verse: 1 }, { history: false }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const panels = [
  { name: 'Compare', Panel: ComparePanel, calls: compare, verseOf: (c: unknown[]) => (c[0] as number) % 1000 },
  { name: 'Cross references', Panel: CrossrefsPanel, calls: crossrefs, verseOf: (c: unknown[]) => (c[0] as number) % 1000 },
];

describe.each(panels)('$name panel', ({ Panel, calls, verseOf }) => {
  it('loads a clicked verse at once and of a held arrow key only the verse it stops at', () => {
    const { api } = dockApi(true);
    render(<Panel {...({ params: { group: 'A' }, api } as unknown as PanelProps)} />);
    expect(calls).toHaveBeenCalledTimes(1);
    for (const v of [2, 3, 4, 5, 6]) {
      step(v);
      act(() => vi.advanceTimersByTime(30));
    }
    // The first step is taken at once, the rest of the burst is passed over.
    expect(calls.mock.calls.map(verseOf)).toEqual([1, 2]);
    act(() => vi.advanceTimersByTime(200));
    expect(calls.mock.calls.map(verseOf)).toEqual([1, 2, 6]);
  });

  it('loads nothing as a background tab and catches up when shown', () => {
    const { api, show } = dockApi(true);
    render(<Panel {...({ params: { group: 'A' }, api } as unknown as PanelProps)} />);
    show(false);
    for (const v of [2, 3, 4]) {
      step(v);
      act(() => vi.advanceTimersByTime(500));
    }
    expect(calls).toHaveBeenCalledTimes(1);
    show(true);
    expect(calls.mock.calls.map(verseOf)).toEqual([1, 4]);
  });
});
