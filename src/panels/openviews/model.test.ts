import { describe, expect, it } from 'vitest';
import {
  CHRISTOLOGICAL,
  FULL_VIEW,
  agreement,
  christologicalNote,
  fitAspect,
  fitPoints,
  labelThreshold,
  placeLabels,
  project,
  sectionColumns,
  stem,
  tokenize,
  uniqueStems,
  verdict,
  wordKey,
  zoomView,
} from './model';
import { studyChildren } from './ctxItems';
import type { StudyLinks } from '../../ipc/openviews';

describe('words', () => {
  it('compares Greek and Hebrew without accents, breathings, points and final sigma', () => {
    expect(wordKey('Θεὸς')).toBe('θεοσ');
    expect(wordKey('θεός,')).toBe('θεοσ');
    expect(wordKey('בְּרֵאשִׁ֖ית')).toBe('בראשית');
    expect(wordKey('God’s')).toBe('gods');
  });

  it('tokenizes into words and the text between them, losslessly', () => {
    const text = 'Ἰδοὺ ἡ παρθένος ἐν γαστρὶ ἕξει, καὶ τέξεται υἱόν.';
    const tokens = tokenize(text);
    expect(tokens.map((t) => t.text).join('')).toBe(text);
    expect(tokens.filter((t) => t.key).length).toBe(9);
    expect(tokens.find((t) => t.text === ', ')?.key).toBe('');
  });

  it('marks stems that occur in no other column, ignoring empty columns', () => {
    const a = tokenize('Ἰδοὺ ἡ παρθένος ἐν γαστρὶ ἕξει');
    const b = tokenize('ἰδοὺ ἡ νεᾶνις ἐν γαστρὶ λήμψεται');
    const [ua, ub, uc] = uniqueStems([a, b, []]);
    expect([...ua!]).toEqual(['παρθε', 'εξει']);
    expect([...ub!]).toEqual(['νεανι', 'λημψε']);
    expect(uc!.size).toBe(0);
    expect(uniqueStems([a, []])[0]!.size).toBe(0);
  });

  it('estimates the agreement of NT and LXX by shared stems', () => {
    const nt = tokenize('Ἰδοὺ ἡ παρθένος ἐν γαστρὶ ἕξει καὶ τέξεται υἱόν');
    const lxx = tokenize('ἰδοὺ ἡ παρθένος ἐν γαστρὶ ἕξει καὶ τέξεται υἱόν καὶ καλέσεις');
    expect(agreement(nt, lxx)).toBe(1);
    expect(verdict(agreement(nt, lxx), true)).toBe('close');
    const free = tokenize('ὅτι ἐκ σοῦ ἐξελεύσεται ἡγούμενος');
    expect(verdict(agreement(free, lxx), true)).toBe('differs');
    expect(verdict(0.4, true)).toBe('partly');
    expect(verdict(1, false)).toBe('unknown');
    expect(agreement([], lxx)).toBe(0);
    expect(stem('παρθενοσ')).toBe('παρθε');
  });
});

describe('harmonies', () => {
  it('orders the columns of a section as the harmony prints them', () => {
    const refs = [
      { col: 'mt', from: 40_019_016, to: 40_019_030 },
      { col: 'lk', from: 42_018_018, to: 42_018_030 },
      { col: 'mk', from: 41_010_017, to: 41_010_031 },
    ];
    expect(sectionColumns('robertson-harmony', refs).map((c) => c.col)).toEqual(['mt', 'mk', 'lk']);
    const kings = [
      { col: 'chr', from: 14_032_001, to: 14_032_019 },
      { col: 'samkgs', from: 12_018_013, to: 12_018_037 },
      { col: 'samkgs', from: 12_019_001, to: 12_019_037 },
    ];
    const cols = sectionColumns('crockett-harmony', kings);
    expect(cols.map((c) => c.col)).toEqual(['samkgs', 'chr']);
    expect(cols[0]!.ranges).toEqual([
      [12_018_013, 12_018_037],
      [12_019_001, 12_019_037],
    ]);
  });

  it('finds the curated Christological note of a section', () => {
    const rich = [
      { col: 'mt', from: 40_019_016, to: 40_019_030 },
      { col: 'mk', from: 41_010_017, to: 41_010_031 },
    ];
    expect(christologicalNote(rich)?.anchor).toBe(41_010_018);
    expect(christologicalNote([{ col: 'mt', from: 40_001_001, to: 40_001_017 }])).toBeNull();
    for (const n of CHRISTOLOGICAL) {
      expect(n.verses).toContain(n.anchor);
      expect(n.note.de && n.note.en && n.note.pl).toBeTruthy();
    }
  });
});

describe('map', () => {
  it('projects lon/lat to x/−y and fits points with a margin and a minimum size', () => {
    const [x, y] = project(35.2, 31.8);
    expect(x).toBeGreaterThan(29);
    expect(y).toBeCloseTo(-31.8);
    const v = fitPoints([project(35, 31), project(35.4, 31.5)], 0.1, 1);
    expect(v.w).toBeCloseTo(1.2);
    expect(v.h).toBeCloseTo(1.2);
    expect(v.x + v.w / 2).toBeCloseTo((project(35, 31)[0] + project(35.4, 31.5)[0]) / 2);
    expect(fitPoints([])).toEqual(FULL_VIEW);
  });

  it('keeps the element aspect and zooms around a point', () => {
    const v = fitAspect({ x: 0, y: 0, w: 10, h: 10 }, 200, 100);
    expect(v).toEqual({ x: -5, y: 0, w: 20, h: 10 });
    const z = zoomView({ x: 0, y: 0, w: 10, h: 10 }, 0.5, 0, 0);
    expect(z).toEqual({ x: 0, y: 0, w: 5, h: 5 });
    const c = zoomView({ x: 0, y: 0, w: 10, h: 10 }, 0.5);
    expect(c).toEqual({ x: 2.5, y: 2.5, w: 5, h: 5 });
    expect(zoomView({ x: 0, y: 0, w: 1, h: 1 }, 0.001).w).toBeCloseTo(0.15);
  });

  it('places labels by rank without overlaps', () => {
    const c = (id: string, x: number, y: number, rank: number) => ({ id, text: 'Jerusalem', at: [x, y] as [number, number], rank, kind: 'place' });
    const placed = placeLabels([c('low', 0, 0, 1), c('high', 0.1, 0.05, 9), c('far', 0, 5, 2)], 0.1, 1);
    expect(placed.map((l) => l.id)).toEqual(['high', 'far']);
    expect(placed[0]!.x).toBeCloseTo(0.2);
  });

  it('labels fewer places on wide views', () => {
    expect(labelThreshold(50)).toBe(Infinity);
    expect(labelThreshold(10)).toBeGreaterThan(labelThreshold(2));
  });
});

describe('verse context menu', () => {
  const tr = (key: string) => key;
  const links: StudyLinks = {
    available: true,
    places: [{ id: 'a1', name: 'Bethlehem' }],
    placesTotal: 1,
    sections: [],
    topics: [{ id: 7, topic: 'BETHLEHEM', refs: 40 }],
    topicsTotal: 3,
    quotes: [],
  };

  it('lists the four views and enables only those with links', () => {
    const items = studyChildren(links, 33_005_002, 'A', tr);
    expect(items).toHaveLength(4);
    const [atlas, synopsis, topics, quotes] = items as { label: string; enabled?: boolean }[];
    expect(atlas).toMatchObject({ label: 'ctx.verse.atlas (1)', enabled: true });
    expect(synopsis!.enabled).toBe(false);
    expect(topics).toMatchObject({ label: 'ctx.verse.topics (3)', enabled: true });
    expect(quotes!.enabled).toBe(false);
  });

  it('says so when the open data package is missing', () => {
    expect(studyChildren({ ...links, available: false }, 1_001_001, 'A', tr)).toEqual([{ label: 'ov.missing', enabled: false }]);
  });
});
