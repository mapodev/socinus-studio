import { describe, expect, it } from 'vitest';
import { builtinSpans, normalizeSpans, parseRangeKey, parseRangeSpec, rangeKey, subtractSpans, testamentsOf } from './ranges';

describe('search ranges', () => {
  it('merges and subtracts spans', () => {
    expect(normalizeSpans([[5, 9], [1, 3], [4, 4], [20, 30]])).toEqual([[1, 9], [20, 30]]);
    expect(subtractSpans([[1, 100]], [[10, 20], [50, 200]])).toEqual([[1, 9], [21, 49]]);
    expect(subtractSpans([[1, 5]], [[1, 5]])).toEqual([]);
  });

  it('has built-in ranges', () => {
    expect(builtinSpans('pauline')).toEqual([[45_000_000, 57_999_999]]);
    expect(builtinSpans('johannine')).toEqual([[43_000_000, 43_999_999], [62_000_000, 64_999_999], [66_000_000, 66_999_999]]);
    expect(testamentsOf(builtinSpans('law'))).toEqual({ ot: true, nt: false });
  });

  it('parses books, chapters, passages and book ranges (DE/EN/PL)', () => {
    const de = parseRangeSpec('Röm; 1 Kor 1–4; Gal', 'de');
    expect(de.unknown).toEqual([]);
    expect(de.spans).toEqual([[45_000_000, 45_999_999], [46_001_000, 46_004_999], [48_000_000, 48_999_999]]);
    expect(parseRangeSpec('Rom-Phlm', 'en').spans).toEqual([[45_000_000, 57_999_999]]);
    expect(parseRangeSpec('Rz; 1 Kor 13', 'pl').spans).toEqual([[45_000_000, 45_999_999], [46_013_000, 46_013_999]]);
    const jn = parseRangeSpec('John 3:16-18', 'en').spans;
    expect(jn).toEqual([[43_003_016, 43_003_018]]);
  });

  it('accepts built-in names and exclusions', () => {
    const r = parseRangeSpec('Evangelien; -Mk 16,9-20', 'de');
    expect(r.unknown).toEqual([]);
    expect(r.spans).toEqual([[40_000_000, 41_016_008], [41_016_021, 43_999_999]]);
    expect(parseRangeSpec('Tora', 'de').spans).toEqual([[1_000_000, 5_999_999]]);
    expect(parseRangeSpec('Pauline letters; without Phlm', 'en').spans).toEqual([[45_000_000, 56_999_999]]);
  });

  it('reports what it does not understand', () => {
    const r = parseRangeSpec('Röm; Quatsch 7', 'de');
    expect(r.unknown).toEqual(['Quatsch 7']);
    expect(r.spans).toEqual([[45_000_000, 45_999_999]]);
  });

  it('round-trips range keys', () => {
    expect(parseRangeKey(rangeKey({ kind: 'builtin', id: 'gospels' }))).toEqual({ kind: 'builtin', id: 'gospels' });
    expect(parseRangeKey(rangeKey({ kind: 'saved', id: 7 }))).toEqual({ kind: 'saved', id: 7 });
    expect(parseRangeKey('builtin:nope')).toBeNull();
    expect(parseRangeKey('')).toBeNull();
  });
});
