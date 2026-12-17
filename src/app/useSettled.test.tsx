// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettledValue } from './useSettled';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useSettledValue', () => {
  it('takes a single change at once and a burst once it stops', () => {
    const { result, rerender } = renderHook(({ v }) => useSettledValue(v, 150), { initialProps: { v: 1 } });
    expect(result.current).toBe(1);
    // A click after a quiet spell: at once.
    rerender({ v: 2 });
    expect(result.current).toBe(2);
    // A held arrow key: 3, 4, 5 within the delay are passed over.
    for (const v of [3, 4, 5]) {
      rerender({ v });
      act(() => vi.advanceTimersByTime(50));
      expect(result.current).toBe(2);
    }
    act(() => vi.advanceTimersByTime(150));
    expect(result.current).toBe(5);
    // Quiet again: the next click is immediate.
    act(() => vi.advanceTimersByTime(500));
    rerender({ v: 9 });
    expect(result.current).toBe(9);
  });

  it('freezes while held and catches up at once when released', () => {
    const { result, rerender } = renderHook(({ v, hold }) => useSettledValue(v, 150, hold), { initialProps: { v: 1, hold: false } });
    rerender({ v: 2, hold: true });
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(1);
    rerender({ v: 3, hold: true });
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(1);
    rerender({ v: 3, hold: false });
    expect(result.current).toBe(3);
  });

  it('stays put when the value returns before the delay', () => {
    const { result, rerender } = renderHook(({ v }) => useSettledValue(v, 150), { initialProps: { v: 'a' } });
    rerender({ v: 'b' });
    expect(result.current).toBe('b');
    rerender({ v: 'c' });
    act(() => vi.advanceTimersByTime(100));
    rerender({ v: 'b' });
    act(() => vi.advanceTimersByTime(500));
    expect(result.current).toBe('b');
  });
});
