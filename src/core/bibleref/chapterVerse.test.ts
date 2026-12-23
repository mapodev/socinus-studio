import { describe, expect, it } from 'vitest';
import { chapterVerse } from './format';

describe('chapterVerse', () => {
  it('writes chapter and verse the way the language does', () => {
    expect(chapterVerse(27, 4, 'en')).toBe('27:4');
    expect(chapterVerse(27, 4, 'de')).toBe('27,4');
    expect(chapterVerse(27, 4, 'pl')).toBe('27,4');
  });
});
