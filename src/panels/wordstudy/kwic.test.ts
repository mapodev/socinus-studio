import { describe, expect, it } from 'vitest';
import { clip, kwicParts } from './kwic';

// Luther 1912, John 3:16 (start); the backend sends the keyword range with each row.
const TEXT = 'Also hat Gott die Welt geliebt, daß er';

describe('clip', () => {
  it('keeps short text', () => {
    expect(clip('kurz', 10, false)).toBe('kurz');
  });
  it('cuts at word boundaries', () => {
    expect(clip('eins zwei drei vier fünf', 12, false)).toBe('eins zwei…');
    expect(clip('eins zwei drei vier fünf', 12, true)).toBe('… vier fünf');
  });
});

describe('kwicParts', () => {
  it('splits around the keyword', () => {
    expect(kwicParts({ text: TEXT, highlight: [18, 22] })).toEqual({
      before: 'Also hat Gott die ',
      keyword: 'Welt',
      after: ' geliebt, daß er',
      found: true,
    });
  });

  it('uses the source-text highlight', () => {
    expect(kwicParts({ text: 'οὕτως γὰρ', highlight: [6, 9] })).toMatchObject({ keyword: 'γὰρ', found: true });
  });

  it('shows the verse when the word is not aligned', () => {
    expect(kwicParts({ text: TEXT, highlight: null })).toMatchObject({ keyword: '', found: false, after: TEXT });
    expect(kwicParts({ text: '', highlight: [3, 5] })).toMatchObject({ found: false });
  });

  it('splits each row once while the list re-renders', () => {
    const row = { text: TEXT, highlight: [18, 22] as [number, number] };
    expect(kwicParts(row)).toBe(kwicParts(row));
    expect(kwicParts({ ...row })).not.toBe(kwicParts(row));
  });
});
