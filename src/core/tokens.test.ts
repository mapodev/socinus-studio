import { describe, expect, it } from 'vitest';
import { decodeTokens, segmentVerse } from './tokens';

describe('decodeTokens', () => {
  it('dekodiert Abstände, Längen, Wort-Deltas und Konfidenz', () => {
    // "In the beginning": KJV-Muster, zwei Tokens auf dasselbe Wort (Delta 0 → gespeichert 1)
    const tokens = decodeTokens('[[0,2,11],[1,3,1],[1,-9,2,0,85]]');
    expect(tokens.map((t) => [t.start, t.end])).toEqual([[0, 2], [3, 6], [7, 16]]);
    expect(tokens[0]?.srcWordIds).toEqual([10]);
    expect(tokens[1]?.srcWordIds).toEqual([10]);
    expect(tokens[2]?.srcWordIds).toEqual([11]);
    expect(tokens[2]?.italic).toBe(true);
    expect(tokens[2]?.confidence).toBe(0.85);
  });

  it('wirft bei falsch platziertem Trenner', () => {
    expect(() => decodeTokens('[[0,2,0,5,3]]')).toThrow();
  });

  it('zerlegt in Segmente', () => {
    const text = 'Am Anfang war';
    const segs = segmentVerse(text, decodeTokens('[[0,2],[1,6],[1,3]]'));
    expect(segs.map((s) => s.text).join('')).toBe(text);
  });
});
