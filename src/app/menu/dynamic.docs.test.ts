/** The recent-documents menu loads a bounded slice of the newest documents, never the whole list. */
import { describe, expect, it, vi } from 'vitest';
import type { DocumentFilter, NoteDocumentSummary } from '../../ipc/api';

const calls = vi.hoisted(() => ({ filters: [] as (DocumentFilter | undefined)[] }));
const doc = (id: number, updatedAt: number): NoteDocumentSummary =>
  ({ id, title: `D${id}`, kind: 'note', folderId: null, snippet: '', createdAt: 0, updatedAt, tags: [] }) as unknown as NoteDocumentSummary;

vi.mock('../../ipc/api', async (original) => {
  const real = await original<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    userApi: {
      ...real.userApi,
      listDocuments: async (filter?: DocumentFilter) => {
        calls.filters.push(filter);
        return [doc(2, 20), doc(1, 10)];
      },
    },
  };
});

const { dynamicEntries, refreshMenuData, useMenuData } = await import('./dynamic');

describe('recent documents menu data', () => {
  it('asks for the newest documents only', async () => {
    await refreshMenuData(['docs']);
    expect(calls.filters).toHaveLength(1);
    const limit = calls.filters[0]?.limit;
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThanOrEqual(20);
    expect(dynamicEntries('recentDocs', 'en', useMenuData.getState()).map((e) => e.id)).toEqual(['doc:note:2', 'doc:note:1']);
  });
});
