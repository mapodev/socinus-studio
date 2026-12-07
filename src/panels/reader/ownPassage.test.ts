import { describe, expect, it } from 'vitest';
import { DEFAULT_PASSAGE, ownPassageOf } from './ownPassage';

describe('ownPassageOf (unlinked reader, session restore)', () => {
  it('reads the stored passage', () => {
    expect(ownPassageOf({ passage: { book: 45, chapter: 8, verse: 28 } })).toEqual({ book: 45, chapter: 8, verse: 28 });
    expect(ownPassageOf({ passage: { book: 46, chapter: 13, verse: 4, verseTo: 7 } })).toEqual({ book: 46, chapter: 13, verse: 4, verseTo: 7 });
  });

  it('survives the JSON round trip of the saved layout', () => {
    const params = JSON.parse(JSON.stringify({ group: null, version: 'KJV', passage: { book: 19, chapter: 119, verse: 105 } }));
    expect(ownPassageOf(params)).toEqual({ book: 19, chapter: 119, verse: 105 });
  });

  it('falls back to John 1 for missing or broken values', () => {
    expect(ownPassageOf({})).toEqual(DEFAULT_PASSAGE);
    expect(ownPassageOf({ passage: 'Joh 1' })).toEqual(DEFAULT_PASSAGE);
    expect(ownPassageOf({ passage: { book: 0, chapter: 1 } })).toEqual(DEFAULT_PASSAGE);
    expect(ownPassageOf({ passage: { book: 43, chapter: 1.5 } })).toEqual(DEFAULT_PASSAGE);
    expect(ownPassageOf({ passage: { book: 43, chapter: 3, verse: 16, verseTo: 2 } })).toEqual({ book: 43, chapter: 3, verse: 16 });
  });
});
