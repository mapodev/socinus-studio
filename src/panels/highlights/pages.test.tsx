// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HighlightFilter, HighlightPage, HighlightRow } from '../../ipc/highlights';

const list = vi.fn<(filter: HighlightFilter, offset: number, limit: number) => Promise<HighlightPage>>();
let changed: (() => void) | null = null;

vi.mock('../../ipc/highlights', async (orig) => ({
  ...(await orig<typeof import('../../ipc/highlights')>()),
  highlightsApi: { list: (f: HighlightFilter, o: number, l: number) => list(f, o, l) },
}));
vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  listenUserDataChanged: async (cb: (area: string, change: unknown) => void) => {
    changed = () => cb('highlights', { area: 'highlights' });
    return () => undefined;
  },
}));

const { useHighlightPages } = await import('./pages');

function rows(n: number): HighlightRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    anchor: { type: 'bible', canonFrom: 40_001_001 + i, canonTo: 40_001_001 + i },
    color: 'yellow',
    style: 'fill',
    createdAt: 0,
    updatedAt: 0,
    place: null,
  }));
}

/** A store of `n` highlights answering pages like `highlights_list` (limit capped at 500). */
function serve(all: HighlightRow[]) {
  list.mockImplementation((_f, offset, limit) => Promise.resolve({ items: all.slice(offset, offset + Math.min(limit, 500)), total: all.length }));
}

afterEach(cleanup);
beforeEach(() => {
  list.mockReset();
});

const blue: HighlightFilter = { colors: ['blue'] };

describe('highlight pages', () => {
  it('appends one page per loadMore and stops at the end (1,200 highlights)', async () => {
    serve(rows(1200));
    const { result } = renderHook(() => useHighlightPages(blue, true));
    await waitFor(() => expect(result.current.rows).toHaveLength(500));
    expect(result.current.total).toBe(1200);

    // Repeated calls while a page loads (MeasuredList near the end) fetch it once.
    act(() => {
      result.current.loadMore();
      result.current.loadMore();
      result.current.loadMore();
    });
    await waitFor(() => expect(result.current.rows).toHaveLength(1000));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(1200));
    act(() => result.current.loadMore());

    expect(list.mock.calls.map((c) => c[1])).toEqual([0, 500, 1000]);
    expect(result.current.rows.map((r) => r.id)).toEqual(rows(1200).map((r) => r.id));
  });

  it('keeps loadMore stable, so the list does not re-trigger it on every render', async () => {
    serve(rows(800));
    const { result } = renderHook(() => useHighlightPages(blue, true));
    const first = result.current.loadMore;
    await waitFor(() => expect(result.current.rows).toHaveLength(500));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(800));
    expect(result.current.loadMore).toBe(first);
  });

  it('reloads the loaded rows once after a data change (no page fetched twice per load)', async () => {
    const all = rows(1200);
    serve(all);
    const { result } = renderHook(() => useHighlightPages(blue, true));
    await waitFor(() => expect(result.current.rows).toHaveLength(500));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(1000));
    list.mockClear();

    serve(all.slice(1)); // one deleted
    act(() => changed!());
    await waitFor(() => expect(result.current.total).toBe(1199));
    expect(list.mock.calls.map((c) => c[1])).toEqual([0, 500]);
    expect(result.current.rows).toHaveLength(1000);
    expect(result.current.rows[0]!.id).toBe(2);
  });

  it('a burst of changes reloads at once and then once more, not once per change', async () => {
    const all = rows(600);
    serve(all);
    const { result } = renderHook(() => useHighlightPages(blue, true));
    await waitFor(() => expect(result.current.rows).toHaveLength(500));
    await waitFor(() => expect(changed).not.toBeNull());
    list.mockClear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      vi.setSystemTime(Date.now() + 60_000);
      for (let i = 0; i < 10; i++) act(() => changed!());
      // the first change reloads at once
      expect(list.mock.calls.map((c) => c[1])).toEqual([0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(list.mock.calls.map((c) => c[1])).toEqual([0, 0]));
  });

  it('a hidden panel reloads once when shown, not on every change', async () => {
    serve(rows(300));
    const { result, rerender } = renderHook(({ visible }) => useHighlightPages(blue, true, visible), { initialProps: { visible: false } });
    await waitFor(() => expect(result.current.rows).toHaveLength(300));
    await waitFor(() => expect(changed).not.toBeNull());
    list.mockClear();
    for (let i = 0; i < 5; i++) act(() => changed!());
    expect(list).not.toHaveBeenCalled();
    rerender({ visible: true });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  });

  it('a new filter stops the running load between pages and drops its result', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const all = rows(1200);
    list.mockImplementation(async (f, offset, limit) => {
      if (f.colors?.[0] === 'blue') await gate;
      const mine = f.colors?.[0] === 'blue' ? all : all.slice(0, 3);
      return { items: mine.slice(offset, offset + limit), total: mine.length };
    });
    const { result, rerender } = renderHook(({ f }) => useHighlightPages(f, true), { initialProps: { f: blue } });
    rerender({ f: { colors: ['green'] } });
    await waitFor(() => expect(result.current.total).toBe(3));
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(result.current.total).toBe(3);
    expect(list.mock.calls.filter((c) => c[0].colors?.[0] === 'blue')).toHaveLength(1);
  });

  it('drops the rows of the previous filter at once', async () => {
    serve(rows(30));
    const { result, rerender } = renderHook(({ f }) => useHighlightPages(f, true), { initialProps: { f: blue } });
    await waitFor(() => expect(result.current.rows).toHaveLength(30));
    list.mockImplementation(() => new Promise(() => undefined)); // the new filter's page never comes
    rerender({ f: { colors: ['green'] } });
    expect(result.current.rows).toEqual([]);
    expect(result.current.total).toBeNull();
    expect(list.mock.calls.at(-1)![0]).toEqual({ colors: ['green'] });
  });

  it('does nothing outside the app', () => {
    const { result } = renderHook(() => useHighlightPages(blue, false));
    act(() => result.current.loadMore());
    expect(list).not.toHaveBeenCalled();
    expect(result.current.total).toBeNull();
  });
});
