import { describe, expect, it } from 'vitest';
import type { WorkSection } from '../../ipc/api';
import { SectionCache } from './sectionCache';

const sec = (id: number, blocks: number[] = []): WorkSection => ({
  workId: 7,
  section: { id, parentId: null, ordinal: id, level: 1, title: `S${id}` } as WorkSection['section'],
  prevId: id > 1 ? id - 1 : null,
  nextId: id + 1,
  blocks: blocks.map((b, i) => ({ id: b, sectionId: id, ordinal: i, kind: 'p', text: '', marks: [], level: null, refs: [] })) as unknown as WorkSection['blocks'],
  footnotes: [],
  glossary: [],
});

describe('SectionCache', () => {
  it('returns sections loaded before and evicts the least recently used', () => {
    const cache = new SectionCache(3);
    [1, 2, 3].forEach((id) => cache.put(sec(id)));
    expect(cache.get(1)?.section.id).toBe(1); // 1 is now the most recent
    cache.put(sec(4));
    expect(cache.size).toBe(3);
    expect(cache.get(2)).toBeUndefined();
    expect(cache.get(1)?.section.id).toBe(1);
    expect(cache.get(3)?.section.id).toBe(3);
    expect(cache.get(4)?.section.id).toBe(4);
  });

  it('finds the section of a block and replaces a section put again', () => {
    const cache = new SectionCache();
    cache.put(sec(1, [10, 11]));
    cache.put(sec(2, [20]));
    expect(cache.withBlock(11)?.section.id).toBe(1);
    expect(cache.withBlock(99)).toBeUndefined();
    cache.put({ ...sec(1, [12]) });
    expect(cache.size).toBe(2);
    expect(cache.withBlock(11)).toBeUndefined();
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
