// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOLLOW_DELAY_MS, useFollowWhileVisible } from './useFollowWhileVisible';

type Word = { strong: number } | null;
const key = (w: Word) => (w ? String(w.strong) : '');
const useFollow = (props: { value: Word; visible: boolean }) => useFollowWhileVisible(props.value, props.visible, { key, idle: null });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useFollowWhileVisible', () => {
  it('follows only the value the user stops at while visible', () => {
    const { result, rerender } = renderHook(useFollow, { initialProps: { value: { strong: 1 }, visible: true } });
    expect(result.current).toEqual({ strong: 1 });
    rerender({ value: { strong: 2 }, visible: true });
    act(() => vi.advanceTimersByTime(FOLLOW_DELAY_MS / 2));
    rerender({ value: { strong: 3 }, visible: true });
    act(() => vi.advanceTimersByTime(FOLLOW_DELAY_MS / 2));
    expect(result.current).toEqual({ strong: 1 });
    act(() => vi.advanceTimersByTime(FOLLOW_DELAY_MS));
    expect(result.current).toEqual({ strong: 3 });
  });

  it('keeps its value while hidden and catches up at once when shown', () => {
    const { result, rerender } = renderHook(useFollow, { initialProps: { value: { strong: 1 }, visible: true } });
    rerender({ value: { strong: 2 }, visible: false });
    rerender({ value: { strong: 4 }, visible: false });
    act(() => vi.advanceTimersByTime(10 * FOLLOW_DELAY_MS));
    expect(result.current).toEqual({ strong: 1 });
    rerender({ value: { strong: 4 }, visible: true });
    expect(result.current).toEqual({ strong: 4 });
  });

  it('shows the idle value until a background panel is first shown', () => {
    const { result, rerender } = renderHook(useFollow, { initialProps: { value: { strong: 7 } as Word, visible: false } });
    expect(result.current).toBeNull();
    rerender({ value: { strong: 7 }, visible: true });
    expect(result.current).toEqual({ strong: 7 });
  });

  it('treats a rebuilt value with the same key as unchanged', () => {
    const { result, rerender } = renderHook(useFollow, { initialProps: { value: { strong: 5 } as Word, visible: true } });
    const first = result.current;
    for (let i = 0; i < 5; i++) {
      rerender({ value: { strong: 5 }, visible: true });
      act(() => vi.advanceTimersByTime(FOLLOW_DELAY_MS));
    }
    expect(result.current).toBe(first);
  });
});
