import { describe, expect, it } from 'vitest';
import type { GuideHit } from '../../ipc/api';
import { excerptSegments, groupByWork } from './excerpt';

describe('excerptSegments', () => {
  it('highlights the reference and adds ellipses at cut edges', () => {
    const segs = excerptSegments({ text: 'wie Joh 1,1 sagt', highlightStart: 4, highlightEnd: 11, cutStart: true, cutEnd: true });
    expect(segs).toEqual([
      { text: '…wie ', highlighted: false },
      { text: 'Joh 1,1', highlighted: true },
      { text: ' sagt…', highlighted: false },
    ]);
  });

  it('handles references at the edge and uncut excerpts', () => {
    expect(excerptSegments({ text: 'Röm 9,5', highlightStart: 0, highlightEnd: 7, cutStart: false, cutEnd: false })).toEqual([
      { text: 'Röm 9,5', highlighted: true },
    ]);
  });

  it('clamps ranges outside the excerpt', () => {
    const segs = excerptSegments({ text: 'abc', highlightStart: 2, highlightEnd: 99, cutStart: false, cutEnd: false });
    expect(segs.map((s) => s.text).join('')).toBe('abc');
    expect(segs.find((s) => s.highlighted)?.text).toBe('c');
  });
});

describe('groupByWork', () => {
  const hit = (refId: number, workId: number): GuideHit => ({
    refId,
    tier: 'verse',
    workId,
    workTitle: `W${workId}`,
    workAuthor: null,
    workLang: 'de',
    sectionId: 1,
    sectionTitle: '',
    blockId: 1,
    inFootnote: false,
    raw: '',
    canonFrom: 1,
    canonTo: 1,
    excerpt: { text: '', highlightStart: 0, highlightEnd: 0, cutStart: false, cutEnd: false },
  });

  it('keeps the relevance order of works and hits', () => {
    const groups = groupByWork([hit(1, 7), hit(2, 3), hit(3, 7)]);
    expect(groups.map((g) => g.workId)).toEqual([7, 3]);
    expect(groups[0]?.hits.map((h) => h.refId)).toEqual([1, 3]);
  });
});
