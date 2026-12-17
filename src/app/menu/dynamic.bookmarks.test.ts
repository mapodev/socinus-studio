/** The bookmark menus load a bounded slice (`bookmarks_menu`), never the whole bookmark list. */
import { describe, expect, it, vi } from 'vitest';
import type { BookmarkEntry } from '../../ipc/bookmarks';

const calls = vi.hoisted(() => ({ list: 0, menu: [] as [number, number][] }));
const entry = (id: number, categoryId: number | null): BookmarkEntry =>
  ({ id, label: `B${id}`, createdAt: id, anchor: { type: 'bible', canonFrom: 1_001_001, canonTo: 1_001_001 }, categoryId, position: id, note: '' }) as unknown as BookmarkEntry;

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  api: { listVersions: async () => [{ code: 'KJV' }], listWorks: async () => [{ id: 1 }] },
}));
vi.mock('../../ipc/bookmarks', () => ({
  bookmarksApi: {
    list: async () => {
      calls.list++;
      return [];
    },
    menu: async (perGroup: number, groups: number) => {
      calls.menu.push([perGroup, groups]);
      return { bookmarks: [entry(2, 7), entry(1, null)], more: true };
    },
    categories: async () => [{ id: 7, name: 'Predigt', color: 'blue', position: 1, createdAt: 0, updatedAt: 0, count: 500 }],
  },
}));

const { dynamicEntries, refreshMenuData, useMenuData } = await import('./dynamic');

describe('bookmark menu data', () => {
  it('asks for the bounded menu slice and offers "All bookmarks" when some were left out', async () => {
    await refreshMenuData(['bookmarks']);
    expect(calls.list).toBe(0);
    expect(calls.menu).toEqual([[25, 30]]);
    const entries = dynamicEntries('bookmarks', 'en', useMenuData.getState());
    expect(entries.map((e) => e.id)).toEqual(['bookmark-category:7', 'bookmark:1', 'bookmarks-all:']);
    expect(entries[0]!.items?.map((e) => e.id)).toEqual(['bookmark:2']);
  });
});
