import { describe, expect, it } from 'vitest';
import { LOOKUP_CHUNK, missingChunks } from './HitsIn';

describe('hits in another edition', () => {
  it('loads only missing verses, in bounded chunks', () => {
    const ids = Array.from({ length: 130 }, (_, i) => 43001001 + i);
    const loaded = new Map<number, string | null>([[43001001, 'x'], [43001002, null]]);
    const chunks = missingChunks([...ids, 43001003], loaded);
    expect(chunks.map((c) => c.length)).toEqual([LOOKUP_CHUNK, LOOKUP_CHUNK, 8]);
    expect(chunks[0]![0]).toBe(43001003);
    expect(missingChunks([43001001], loaded)).toEqual([]);
  });
});
