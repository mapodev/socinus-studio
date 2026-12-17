// @vitest-environment happy-dom
/** Shared list previews (verse lists, bookmarks): late answers are kept, failed rows are asked again. */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Anchor, ResolvedQuote } from '../ipc/api';

type Pending = { resolve: (q: ResolvedQuote[]) => void; reject: (e: unknown) => void; count: number };
const calls = vi.hoisted(() => [] as Pending[]);
vi.mock('../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../ipc/api')>()),
  userApi: {
    resolveQuotes: (anchors: unknown[]) =>
      new Promise<ResolvedQuote[]>((resolve, reject) => {
        calls.push({ resolve, reject, count: anchors.length });
      }),
  },
}));

const { useQuotePreviews, RESOLVE_BATCH } = await import('./quotePreviews');

const item = (id: number) => ({ id, anchor: { type: 'bible', version: null, canonFrom: 43_001_000 + id, canonTo: 43_001_000 + id } as Anchor });
const quote = (text: string, prot = false): ResolvedQuote => ({ parts: [{ canonId: null, text }], source: 'RNT1630', protected: prot, error: null }) as unknown as ResolvedQuote;
const list = [item(1), item(2), item(3), item(4)];

afterEach(() => {
  cleanup();
  calls.length = 0;
  vi.useRealTimers();
});

describe('useQuotePreviews', () => {
  it('keeps an answer that arrives after the list scrolled on (verse lists lost these for good)', async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ range }) => useQuotePreviews(list, range, 'KJV'), { initialProps: { range: [0, 2] as [number, number] } });
    act(() => void vi.advanceTimersByTime(60));
    rerender({ range: [2, 4] });
    act(() => void vi.advanceTimersByTime(60));
    expect(calls).toHaveLength(2);
    await act(async () => calls[0]!.resolve([quote('eins', true), quote('zwei')]));
    await act(async () => calls[1]!.resolve([quote('drei'), quote('vier')]));
    expect(Object.keys(result.current).sort()).toEqual(['1', '2', '3', '4']);
    // without a `keeps` filter protected display text is shown too
    expect(result.current[1]!.protected).toBe(true);
  });

  it('frees the rows of a failed call and reports the error', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const { result, rerender } = renderHook(({ range }) => useQuotePreviews(list, range, 'KJV', { onError }), { initialProps: { range: [0, 2] as [number, number] } });
    act(() => void vi.advanceTimersByTime(60));
    await act(async () => calls[0]!.reject(new Error('busy')));
    expect(onError).toHaveBeenCalledTimes(1);
    rerender({ range: [0, 3] });
    act(() => void vi.advanceTimersByTime(60));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.count).toBe(3);
    await act(async () => calls[1]!.resolve([quote('a'), quote('b'), quote('c')]));
    expect(Object.keys(result.current).sort()).toEqual(['1', '2', '3']);
  });

  it('drops answers of an older edition and asks again', async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ v }) => useQuotePreviews(list, [0, 2], v), { initialProps: { v: 'KJV' } });
    act(() => void vi.advanceTimersByTime(60));
    rerender({ v: 'LUT1912' });
    act(() => void vi.advanceTimersByTime(60));
    expect(calls).toHaveLength(2);
    await act(async () => calls[0]!.resolve([quote('old'), quote('old')]));
    expect(result.current).toEqual({});
    await act(async () => calls[1]!.resolve([quote('neu'), quote('neu')]));
    expect(result.current[1]!.parts[0]!.text).toBe('neu');
  });

  it('keeps previews when an entry is added and asks only for the new one', async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ l }) => useQuotePreviews(l, [0, 10], 'KJV'), { initialProps: { l: list.slice(0, 2) } });
    act(() => void vi.advanceTimersByTime(60));
    await act(async () => calls[0]!.resolve([quote('a'), quote('b')]));
    rerender({ l: [...list.slice(0, 2), item(9)] });
    act(() => void vi.advanceTimersByTime(60));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.count).toBe(1);
    expect(Object.keys(result.current).sort()).toEqual(['1', '2']);
  });

  it('asks for at most one batch per call', () => {
    vi.useFakeTimers();
    const many = Array.from({ length: 120 }, (_, i) => item(i + 1));
    renderHook(() => useQuotePreviews(many, [0, 120], 'KJV'));
    act(() => void vi.advanceTimersByTime(60));
    expect(calls[0]!.count).toBe(RESOLVE_BATCH);
  });
});
