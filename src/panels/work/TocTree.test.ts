import { describe, expect, it } from 'vitest';
import type { TocEntry } from '../../ipc/api';
import { visibleRows } from './TocTree';

const e = (id: number, parentId: number | null = null): TocEntry => ({ id, parentId, title: `s${id}` }) as unknown as TocEntry;

describe('visibleRows', () => {
  const roots = [e(1), e(2), e(3)];
  const children = new Map<number, TocEntry[]>([
    [1, [e(11, 1), e(12, 1)]],
    [12, [e(121, 12)]],
  ]);

  it('shows only the roots while everything is closed', () => {
    const rows = visibleRows(roots, children, new Set());
    expect(rows.map((r) => r.entry.id)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.hasKids)).toEqual([true, false, false]);
    expect(rows.map((r) => [r.pos, r.size])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('flattens open branches depth first with their depth', () => {
    const rows = visibleRows(roots, children, new Set([1, 12]));
    expect(rows.map((r) => [r.entry.id, r.depth])).toEqual([
      [1, 0],
      [11, 1],
      [12, 1],
      [121, 2],
      [2, 0],
      [3, 0],
    ]);
  });

  it('hides the children of an open entry below a closed parent', () => {
    expect(visibleRows(roots, children, new Set([12])).map((r) => r.entry.id)).toEqual([1, 2, 3]);
  });
});
