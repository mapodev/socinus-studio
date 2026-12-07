import { describe, expect, it } from 'vitest';
import { clip, keywordRange, kwicParts } from './kwic';

// Luther 1912, John 3:16 (start): tokens of "Also hat Gott die Welt geliebt" with source words.
const TEXT = 'Also hat Gott die Welt geliebt, daß er';
// Token encoding (core/tokens.ts): [gap, length, ...word-id deltas], positive delta d adds d - 1.
const TOKENS = JSON.stringify([[0, 4], [1, 3], [1, 4, 101], [1, 3, 2], [1, 4, 2], [1, 7, -4], [2, 3], [1, 2]]);

describe('keywordRange', () => {
  it('finds the token linked to the source word', () => {
    // ids: Gott=100, die=101, Welt=102, geliebt=98
    expect(keywordRange({ text: TEXT, tokensJson: TOKENS, highlight: null, srcWordId: 102 })).toEqual([18, 22]);
    expect(keywordRange({ text: TEXT, tokensJson: TOKENS, highlight: null, srcWordId: 98 })).toEqual([23, 30]);
  });

  it('prefers the given highlight (source text)', () => {
    expect(keywordRange({ text: 'οὕτως γὰρ', tokensJson: null, highlight: [6, 9], srcWordId: 1 })).toEqual([6, 9]);
  });

  it('returns null without tokens or for broken tokens', () => {
    expect(keywordRange({ text: TEXT, tokensJson: null, highlight: null, srcWordId: 1 })).toBeNull();
    expect(keywordRange({ text: TEXT, tokensJson: '[[1]]', highlight: null, srcWordId: 1 })).toBeNull();
    expect(keywordRange({ text: TEXT, tokensJson: TOKENS, highlight: null, srcWordId: 5 })).toBeNull();
  });

  it('joins adjacent tokens of the same word', () => {
    const tokens = JSON.stringify([[0, 3, 11], [1, 4, 1]]); // both → id 10
    expect(keywordRange({ text: 'the love x', tokensJson: tokens, highlight: null, srcWordId: 10 })).toEqual([0, 8]);
  });
});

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
    expect(kwicParts({ text: TEXT, tokensJson: TOKENS, highlight: null, srcWordId: 102 })).toEqual({
      before: 'Also hat Gott die ',
      keyword: 'Welt',
      after: ' geliebt, daß er',
      found: true,
    });
  });
  it('shows the verse when the word is not aligned', () => {
    expect(kwicParts({ text: TEXT, tokensJson: TOKENS, highlight: null, srcWordId: 5 })).toMatchObject({ keyword: '', found: false, after: TEXT });
  });
});
