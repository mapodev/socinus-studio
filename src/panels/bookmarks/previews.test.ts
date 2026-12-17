// @vitest-environment happy-dom
/** Bookmark previews: answers that arrive after the list was scrolled on are kept; failed rows are asked again. */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedQuote, VersionInfo } from '../../ipc/api';
import type { BookmarkEntry } from '../../ipc/bookmarks';

type Pending = { resolve: (q: ResolvedQuote[]) => void; reject: (e: unknown) => void; count: number };
const calls = vi.hoisted(() => [] as Pending[]);
vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  userApi: {
    resolveQuotes: (anchors: unknown[]) =>
      new Promise<ResolvedQuote[]>((resolve, reject) => {
        calls.push({ resolve, reject, count: anchors.length });
      }),
  },
}));

const { useBookmarkPreviews } = await import('./previews');

const bm = (id: number): BookmarkEntry => ({ id, anchor: { type: 'bible', version: null, canonFrom: 43_003_000 + id, canonTo: 43_003_000 + id } }) as unknown as BookmarkEntry;
const quote = (text: string): ResolvedQuote => ({ parts: [{ canonId: null, text }], source: 'KJV', protected: false, error: null }) as unknown as ResolvedQuote;
const versions = [{ code: 'KJV', protected: false }] as unknown as VersionInfo[];
const list = [bm(1), bm(2), bm(3), bm(4)];

afterEach(() => {
  cleanup();
  calls.length = 0;
  vi.useRealTimers();
});

describe('useBookmarkPreviews', () => {
  it('keeps an answer that arrives after the list scrolled on', async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ range }) => useBookmarkPreviews(list, range, 'KJV', versions), { initialProps: { range: [0, 2] as [number, number] } });
    act(() => void vi.advanceTimersByTime(60));
    expect(calls).toHaveLength(1);
    // scrolled on while the answer is on its way
    rerender({ range: [2, 4] });
    act(() => void vi.advanceTimersByTime(60));
    expect(calls).toHaveLength(2);
    await act(async () => calls[0]!.resolve([quote('eins'), quote('zwei')]));
    await act(async () => calls[1]!.resolve([quote('drei'), quote('vier')]));
    expect(Object.keys(result.current).sort()).toEqual(['1', '2', '3', '4']);
  });

  it('asks again for rows whose call failed', async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ range }) => useBookmarkPreviews(list, range, 'KJV', versions), { initialProps: { range: [0, 2] as [number, number] } });
    act(() => void vi.advanceTimersByTime(60));
    await act(async () => calls[0]!.reject(new Error('busy')));
    rerender({ range: [0, 3] });
    act(() => void vi.advanceTimersByTime(60));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.count).toBe(3);
    await act(async () => calls[1]!.resolve([quote('a'), quote('b'), quote('c')]));
    expect(Object.keys(result.current).sort()).toEqual(['1', '2', '3']);
  });
});
