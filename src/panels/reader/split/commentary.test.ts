import { describe, expect, it } from 'vitest';
import type { CommentaryItem } from '../../../ipc/modules';
import { chapterOfCanon, commentaryId, commentarySource, entryFor, isCommentary } from './commentary';

const item = (id: number, from: number, to = from): CommentaryItem => ({ id, canonFrom: from, canonTo: to, marker: null, body: '[]' });

describe('commentary panes', () => {
  it('names a commentary module as a pane source, distinct from every edition code', () => {
    expect(commentarySource(7)).toBe('cmt:7');
    expect(commentaryId('cmt:7')).toBe(7);
    expect(commentaryId('KJV')).toBeNull();
    expect(commentaryId('U_CMT')).toBeNull();
    expect(commentaryId('cmt:x')).toBeNull();
    expect(commentaryId(undefined)).toBeNull();
    expect(isCommentary('cmt:12')).toBe(true);
    expect(isCommentary('LUT1912')).toBe(false);
  });

  it('splits a canon id into book and chapter', () => {
    expect(chapterOfCanon(43_003_016)).toEqual({ book: 43, chapter: 3 });
    expect(chapterOfCanon(19_119_176)).toEqual({ book: 19, chapter: 119 });
  });

  it('finds the comment on a verse: verse-exact first, then the narrowest passage, never a chapter introduction', () => {
    const items = [item(1, 43_003_000), item(2, 43_003_014, 43_003_018), item(3, 43_003_016), item(4, 43_003_010, 43_003_030), item(5, 43_003_015, 43_003_017)];
    expect(entryFor(items, 43_003_016)?.id).toBe(3);
    expect(entryFor(items, 43_003_015)?.id).toBe(5);
    expect(entryFor(items, 43_003_014)?.id).toBe(2);
    expect(entryFor(items, 43_003_011)?.id).toBe(4);
    // No entry covers verse 31; the introduction (verse 0) covers no verse.
    expect(entryFor(items, 43_003_031)).toBeNull();
    expect(entryFor([item(1, 43_003_000)], 43_003_001)).toBeNull();
    // As the importer stores them: a chapter introduction up to verse 999, a book introduction to 999:999.
    expect(entryFor([item(1, 43_003_000, 43_003_999), item(2, 43_000_000, 43_999_999)], 43_003_025)).toBeNull();
  });

  it('prefers the earlier start among passages of the same length', () => {
    expect(entryFor([item(1, 43_003_016, 43_003_017), item(2, 43_003_015, 43_003_016)], 43_003_016)?.id).toBe(2);
  });
});
