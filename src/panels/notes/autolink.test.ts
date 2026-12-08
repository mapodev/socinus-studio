import { describe, expect, it } from 'vitest';
import { findPassageSpans, sameSpans } from './autolink';

describe('findPassageSpans', () => {
  it('links German references with comma notation', () => {
    const text = 'Vgl. Joh 3,16 und Röm 8,1-4.';
    const spans = findPassageSpans(text, 'de');
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['Joh 3,16', 'Röm 8,1-4']);
    expect(spans[0]).toMatchObject({ canonFrom: 43_003_016, canonTo: 43_003_016 });
    expect(spans[1]).toMatchObject({ canonFrom: 45_008_001, canonTo: 45_008_004 });
  });

  it('links English references', () => {
    const text = 'See John 1:1-3.';
    const spans = findPassageSpans(text, 'en');
    expect(spans).toHaveLength(1);
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe('John 1:1-3');
  });

  it('ignores text without references', () => {
    expect(findPassageSpans('Am 3. Tag geschah es.', 'de')).toEqual([]);
    expect(findPassageSpans('Nur Worte', 'de')).toEqual([]);
  });

  it('grows with the typed reference', () => {
    const a = findPassageSpans('Joh 3', 'de');
    const b = findPassageSpans('Joh 3,16', 'de');
    expect(a[0]?.end).toBe(5);
    expect(b[0]?.end).toBe(8);
    expect(sameSpans(a, b)).toBe(false);
    expect(sameSpans(b, findPassageSpans('Joh 3,16', 'de'))).toBe(true);
  });
});
