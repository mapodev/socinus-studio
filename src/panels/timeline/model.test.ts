import { describe, expect, it } from 'vitest';
import type { FatherCite } from '../../ipc/timeline';
import { datedVoices, groupFathers, matchCounts, voiceDate } from './model';

const cite = (author: string, year: number, matched: FatherCite['matched'] = 'quote'): FatherCite => ({
  author,
  authorDates: '',
  year,
  work: 'W',
  locus: '',
  quote: 'q',
  footnote: '',
  matched,
  workNote: '',
  volume: 1,
  source: '',
  dateSource: '',
});

describe('interpretation timeline model', () => {
  it('dates a voice by its own year, then by the timeline, then by the author’s life', () => {
    expect(voiceDate({ year: 1600, slug: 'rakower-katechismus' })).toEqual({ kind: 'work', year: 1600 });
    expect(voiceDate({ year: null, slug: 'rakower-katechismus' })).toEqual({ kind: 'work', year: 1605 });
    expect(voiceDate({ year: null, slug: 'gegen-eutropius' })).toEqual({ kind: 'life', born: 1539, died: 1604 });
    expect(voiceDate({ year: null, slug: 'no-such-work' })).toEqual({ kind: 'none' });
  });

  it('orders voices oldest first, undated last, ties in rank order', () => {
    const order = datedVoices([
      { year: null, slug: 'religio-rationalis' },
      { year: null, slug: 'unknown' },
      { year: null, slug: 'gegen-eutropius' },
      { year: null, slug: 'rakower-katechismus' },
      { year: null, slug: 'ueber-die-kirche' },
    ]).map((x) => x.voice.slug);
    expect(order).toEqual(['gegen-eutropius', 'ueber-die-kirche', 'rakower-katechismus', 'religio-rationalis', 'unknown']);
  });

  it('groups fathers by author in order of their earliest cite', () => {
    const g = groupFathers([cite('Irenaeus', 180), cite('Tertullian', 200), cite('Irenaeus', 185), cite('Justin', 150)]);
    expect(g.map((x) => [x.author, x.year, x.cites.length])).toEqual([
      ['Justin', 150, 1],
      ['Irenaeus', 180, 2],
      ['Tertullian', 200, 1],
    ]);
  });

  it('counts match labels', () => {
    expect(matchCounts([cite('a', 1), cite('b', 2, 'allusion'), cite('c', 3, 'allusion')])).toEqual({ quote: 1, partial: 0, allusion: 2 });
  });
});
