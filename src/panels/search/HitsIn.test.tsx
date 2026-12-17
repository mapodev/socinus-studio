// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const lookups: { version: string; ids: number[]; resolve: () => void }[] = [];
vi.mock('../../ipc/lookup', () => ({
  ensureNativeBookNames: () => Promise.resolve(),
  cachedVerses: (version: string, spans: [number, number][]) =>
    new Promise((resolve) => {
      const ids = spans.map(([a]) => a);
      lookups.push({ version, ids, resolve: () => resolve(ids.map((id) => ({ canonIds: [id], text: `${version}:${id}` }))) });
    }),
}));

const { LOOKUP_CHUNK, missingChunks, useVersesIn } = await import('./HitsIn');
const { rowBlock } = await import('./analysis/HitAnalysisView');

afterEach(() => {
  cleanup();
  lookups.length = 0;
});

describe('hits in another edition', () => {
  it('loads only missing verses, in bounded chunks', () => {
    const ids = Array.from({ length: 130 }, (_, i) => 43001001 + i);
    const loaded = new Map<number, string | null>([[43001001, 'x'], [43001002, null]]);
    const chunks = missingChunks([...ids, 43001003], loaded);
    expect(chunks.map((c) => c.length)).toEqual([LOOKUP_CHUNK, LOOKUP_CHUNK, 8]);
    expect(chunks[0]![0]).toBe(43001003);
    expect(missingChunks([43001001], loaded)).toEqual([]);
  });

  it('does not ask again for verses on their way, and keeps them after the ids moved on', async () => {
    const a = [1, 2, 3];
    const b = [2, 3, 4];
    const { result, rerender } = renderHook(({ ids }) => useVersesIn('KJV', ids), { initialProps: { ids: a } });
    rerender({ ids: b });
    expect(lookups.map((l) => l.ids)).toEqual([[1, 2, 3], [4]]);
    await act(async () => {
      for (const l of lookups) l.resolve();
      await Promise.resolve();
    });
    expect([...result.current.entries()].sort()).toEqual([
      [1, 'KJV:1'],
      [2, 'KJV:2'],
      [3, 'KJV:3'],
      [4, 'KJV:4'],
    ]);
  });

  it('drops a late load for an edition no longer chosen', async () => {
    const { result, rerender } = renderHook(({ target }) => useVersesIn(target, [7]), { initialProps: { target: 'KJV' as string | null } });
    rerender({ target: 'BSB' });
    expect(lookups.map((l) => l.version)).toEqual(['KJV', 'BSB']);
    await act(async () => {
      lookups[1]!.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      lookups[0]!.resolve();
      await Promise.resolve();
    });
    expect(result.current.get(7)).toBe('BSB:7');
    expect(lookups).toHaveLength(2);
  });
});

describe('hit analysis rows', () => {
  it('load verse texts in aligned blocks of rows', () => {
    expect(rowBlock(0, 14)).toEqual([0, LOOKUP_CHUNK]);
    expect(rowBlock(10, 30)).toEqual([0, LOOKUP_CHUNK]);
    expect(rowBlock(50, 70)).toEqual([0, 2 * LOOKUP_CHUNK]);
    expect(rowBlock(LOOKUP_CHUNK, LOOKUP_CHUNK + 5)).toEqual([LOOKUP_CHUNK, 2 * LOOKUP_CHUNK]);
    expect(rowBlock(0, 0)).toEqual([0, LOOKUP_CHUNK]);
  });
});
