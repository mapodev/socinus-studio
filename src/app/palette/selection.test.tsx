// @vitest-environment happy-dom
/**
 * The selected row of the palette and the start-page box: sources publish their results one after
 * another, so the list grows while the user moves through it (QA round 1, finding 4).
 */
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePaletteIndex } from '../CommandPalette';
import type { PaletteItem } from './sources';

const item = (id: string): PaletteItem => ({ id, label: id, run: () => undefined });

describe('palette selection', () => {
  it('keeps a picked row on its item while sources add results, and starts over on a new query', () => {
    let items = [item('a'), item('b'), item('c')];
    let query = 'gr';
    const { result, rerender } = renderHook(() => usePaletteIndex(items, query));
    expect(result.current.index).toBe(0);
    act(() => result.current.setIndex(2));
    expect(result.current.index).toBe(2);
    // A slower source publishes two results above: the selection follows "c".
    items = [item('x'), item('y'), ...items];
    rerender();
    expect(items[result.current.index]!.id).toBe('c');
    // A new query starts at the first row.
    query = 'gra';
    rerender();
    expect(result.current.index).toBe(0);
  });

  it('without a pick the first row stays selected; a vanished pick keeps its place within the list', () => {
    let items = [item('a'), item('b')];
    const { result, rerender } = renderHook(() => usePaletteIndex(items, 'q'));
    items = [item('z'), ...items];
    rerender();
    expect(result.current.index).toBe(0);
    act(() => result.current.setIndex(2));
    items = [item('z')];
    rerender();
    expect(result.current.index).toBe(0);
    act(() => result.current.reset());
    expect(result.current.index).toBe(0);
  });
});
