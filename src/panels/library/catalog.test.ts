import { describe, expect, it } from 'vitest';
import type { WorkInfo } from '../../ipc/api';
import { catalog, groupKey, type CatalogFilter } from './LibraryPanel';

const work = (id: number, author: string, lang: string, title = `W${id}`): WorkInfo => ({ id, author, lang, title, yearOrig: null }) as unknown as WorkInfo;
const all: CatalogFilter = { query: '', lang: '', author: '', year: '' };

describe('catalogue row keys', () => {
  const works = [work(1, 'Sozzini', 'de'), work(2, 'Sozzini', 'en'), work(3, 'Sozzini', 'de'), work(4, 'Crell', 'de')];

  it('change when a filter changes what an author group shows', () => {
    const before = catalog(works, all).find((g) => g.author === 'Sozzini')!;
    const after = catalog(works, { ...all, lang: 'en' }).find((g) => g.author === 'Sozzini')!;
    expect(after.works).toHaveLength(1);
    expect(groupKey(after)).not.toBe(groupKey(before));
  });

  it('stay the same for a group that shows the same works', () => {
    const a = catalog(works, all).find((g) => g.author === 'Crell')!;
    const b = catalog(works, { ...all, lang: 'de' }).find((g) => g.author === 'Crell')!;
    expect(groupKey(b)).toBe(groupKey(a));
    const keys = catalog(works, all).map(groupKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
