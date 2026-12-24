// @vitest-environment happy-dom
/**
 * The work of the one box per key stroke: the menus, panels, actions and layouts are built once for
 * a query, however many sources answer it one after another, and their texts are folded once.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaletteItem } from './sources';

const count = vi.hoisted(() => ({ built: 0, folded: 0 }));
vi.mock('./featureSources', () => ({}));
vi.mock('./builtins', () => ({
  dynamicItems: () => [],
  staticItems: () => {
    count.built++;
    return [{ id: 'open-notes', label: 'Notes', keywords: 'Notizen\nNotatki', run: () => undefined }];
  },
}));
vi.mock('./intents', async (orig) => {
  const real = await orig<typeof import('./intents')>();
  return { ...real, fold: (s: string) => (count.folded++, real.fold(s)) };
});

const { usePaletteItems } = await import('./usePaletteItems');
const { rankItems } = await import('./rank');
const { sources } = await import('./sources');

afterEach(() => void sources.splice(0));

describe('the one box', () => {
  it('builds its own items once per query, not for every source that answers', async () => {
    const answers: ((items: PaletteItem[]) => void)[] = [];
    for (let k = 0; k < 3; k++) sources.push(() => new Promise((r) => answers.push(r)));
    const { result, rerender } = renderHook(({ query }) => usePaletteItems(query), { initialProps: { query: 'not' } });
    expect(count.built).toBe(1);
    for (let k = 0; k < 3; k++) await act(async () => answers[k]!([{ id: `hit-${k}`, label: `Hit ${k}`, run: () => undefined }]));
    expect(result.current.map((i) => i.id)).toEqual(['open-notes', 'hit-0', 'hit-1', 'hit-2']);
    expect(count.built).toBe(1);
    // The next key builds them anew: menu entries follow the state of the app.
    rerender({ query: 'note' });
    expect(count.built).toBe(2);
    expect(result.current.map((i) => i.id)).toEqual(['open-notes']);
  });

  it('folds the texts it matches once, then only the query', () => {
    const items = [{ id: 'a', label: 'Übersicht', keywords: 'Overview\nPrzegląd' }, { id: 'b', label: 'Lesen' }];
    expect(rankItems(items, 'przeglad').map((i) => i.id)).toEqual(['a']);
    count.folded = 0;
    expect(rankItems(items, 'LES').map((i) => i.id)).toEqual(['b']);
    expect(count.folded).toBe(1);
  });
});
