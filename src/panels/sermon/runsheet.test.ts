import { describe, expect, it } from 'vitest';
import type { SermonDoc, SermonItem } from './model';
import { parseSermon } from './model';
import { estimate, rangeKey } from './timing';
import {
  DEFAULT_CUE_S,
  MAX_CUES,
  MAX_CUE_S,
  PASSAGE_SRC,
  addCue,
  buildRunSheet,
  cueItems,
  mergeRunSheet,
  moveCue,
  parseDuration,
  parseRunSheet,
  removeCue,
  runningClock,
  setStart,
  timeOfDay,
  updateCue,
  type RunSheet,
} from './runsheet';
import { runSheetRanges, slidesFromRunSheet } from './runSlides';
import type { PassageInput } from '../slides/deck';

const ROM_8 = { canonFrom: 45_008_028, canonTo: 45_008_039 };
const JOHN_3_16 = { canonFrom: 43_003_016, canonTo: 43_003_016 };

function ids() {
  let n = 0;
  return () => `id${++n}`;
}

function item(id: string, kind: SermonItem['kind'], level: number, text: string, extra: Partial<SermonItem> = {}): SermonItem {
  return { id, kind, level, text, refs: [], ...extra };
}

/** Rom 8 sermon: two sections, a passage line, an illustration, a main sub-point, a note. */
function sermon(): SermonDoc {
  return {
    type: 'sermon',
    passage: ROM_8,
    version: 'KJV',
    lang: 'en',
    items: [
      item('a', 'point', 0, 'God works all things for good'),
      item('b', 'point', 1, 'even suffering'),
      item('c', 'passage', 1, 'Hear the gospel', { refs: [JOHN_3_16] }),
      item('d', 'point', 1, 'after the reading'),
      item('e', 'point', 0, 'Nothing can separate us'),
      item('f', 'illustration', 1, 'The weaver works from the back\nwe see knots'),
      item('g', 'note', 1, 'look at the clock'),
      item('h', 'point', 1, 'More than conquerors', { main: true }),
      item('i', 'point', 2, 'in all these things'),
    ],
  };
}

const WORDS = new Map<string, number | null>([
  [rangeKey(ROM_8), 270],
  [rangeKey(JOHN_3_16), 25],
]);

describe('buildRunSheet (from the sermon outline)', () => {
  const sheet = buildRunSheet(sermon(), 120, WORDS, 'en', ids());

  it('makes ordered cues: sermon text, sections, passage lines, illustrations and main points', () => {
    expect(sheet.cues.map((c) => [c.kind, c.src, c.title])).toEqual([
      ['reading', PASSAGE_SRC, 'Rom 8:28-39'],
      ['point', 'a', 'God works all things for good'],
      ['reading', 'c', 'Hear the gospel'],
      ['point', 'd', 'after the reading'],
      ['point', 'e', 'Nothing can separate us'],
      ['illustration', 'f', 'The weaver works from the back'],
      ['point', 'h', 'More than conquerors'],
    ]);
    expect(sheet.cues[0]!.refs).toEqual([ROM_8]);
    expect(sheet.cues[2]!.refs).toEqual([JOHN_3_16]);
    expect(sheet.cues[6]!.main).toBe(true);
    expect(new Set(sheet.cues.map((c) => c.id)).size).toBe(sheet.cues.length);
  });

  it('times every cue with the speaking-time model (words and read-aloud passages at the rate)', () => {
    // sermon text: 270 words at 120 wpm = 135 s
    expect(sheet.cues[0]!.plannedS).toBe(135);
    // section a: "God works all things for good" + "even suffering" = 8 words = 4 s
    expect(sheet.cues[1]!.plannedS).toBe(4);
    // passage line: "Hear the gospel" (3) + John 3:16 (25) = 28 words = 14 s
    expect(sheet.cues[2]!.plannedS).toBe(14);
    // the note to self is not spoken: illustration has 9 words
    expect(sheet.cues[5]!.plannedS).toBe(Math.round((9 / 120) * 60));
    // the total is close to the outline's estimate (both round per part)
    const total = runningClock(sheet).total;
    expect(Math.abs(total - estimate(sermon(), 120, WORDS).totalSeconds)).toBeLessThanOrEqual(sheet.cues.length);
  });

  it('works without a sermon text and with unknown passage lengths', () => {
    const doc = { ...sermon(), passage: null };
    const s = buildRunSheet(doc, 120, new Map(), 'de', ids());
    expect(s.cues[0]!.src).toBe('a');
    expect(s.cues.find((c) => c.src === 'c')!.plannedS).toBe(Math.round((3 / 120) * 60));
    // an empty outline gives an empty sheet
    expect(buildRunSheet({ ...doc, items: [] }, 120, new Map(), 'de').cues).toEqual([]);
  });

  it('labels the sermon text in the UI language', () => {
    expect(buildRunSheet(sermon(), 120, WORDS, 'de', ids()).cues[0]!.title).toBe('Röm 8,28-39');
    expect(buildRunSheet(sermon(), 120, WORDS, 'pl', ids()).cues[0]!.title).toMatch(/^Rz 8,28/);
  });

  it('gives every item to one cue for the prompter, in outline order', () => {
    const items = cueItems(sermon(), sheet);
    const of = (i: number) => items.get(sheet.cues[i]!.id)!.map((x) => x.id);
    expect(of(0)).toEqual([]);
    expect(of(1)).toEqual(['a', 'b']);
    expect(of(2)).toEqual(['c']);
    expect(of(5)).toEqual(['f', 'g']);
    expect(of(6)).toEqual(['h', 'i']);
    expect([...items.values()].flat()).toHaveLength(sermon().items.length);
  });
});

describe('run sheet editing', () => {
  const base = buildRunSheet(sermon(), 120, WORDS, 'en', ids());

  it('adds own cues with a default duration and edits them', () => {
    const { sheet, id } = addCue(base, -1, 'song', 'Opening hymn', () => 'song1');
    expect(sheet.cues[0]).toEqual({ id: 'song1', kind: 'song', title: 'Opening hymn', plannedS: DEFAULT_CUE_S.song });
    const edited = updateCue(sheet, id, { title: 'Hymn 12', notes: 'verses 1–3', plannedS: 200 });
    expect(edited.cues[0]).toMatchObject({ title: 'Hymn 12', notes: 'verses 1–3', plannedS: 200, fixed: true });
    expect(updateCue(edited, id, { notes: '' }).cues[0]!.notes).toBeUndefined();
    expect(updateCue(edited, id, { plannedS: 99_999 }).cues[0]!.plannedS).toBe(MAX_CUE_S);
    expect(updateCue(edited, id, { kind: 'prayer' }).cues[0]!.kind).toBe('prayer');
  });

  it('moves and removes cues; the ends stay put', () => {
    const first = base.cues[0]!.id;
    expect(moveCue(base, first, 1).cues[1]!.id).toBe(first);
    expect(moveCue(base, first, -1)).toBe(base);
    expect(removeCue(base, first).cues).toHaveLength(base.cues.length - 1);
  });

  it('refuses more than the most cues', () => {
    const full: RunSheet = { cues: Array.from({ length: MAX_CUES }, (_, i) => ({ id: `c${i}`, kind: 'song' as const, title: '', plannedS: 1 })) };
    expect(addCue(full, 0, 'prayer', 'x').sheet).toBe(full);
  });

  it('rebuilding keeps own cues after their sermon cue, ids and durations set by hand', () => {
    let sheet = addCue(base, 0, 'prayer', 'Prayer', () => 'pray').sheet; // after the sermon text
    sheet = addCue(sheet, -1, 'song', 'Welcome', () => 'welcome').sheet; // at the top
    sheet = addCue(sheet, sheet.cues.findIndex((c) => c.src === 'f'), 'announcement', 'Notices', () => 'notice').sheet; // after the illustration
    const section = sheet.cues.find((c) => c.src === 'e')!;
    sheet = updateCue(sheet, section.id, { plannedS: 600 });
    sheet = setStart(sheet, '10:00');
    // the illustration is gone from the outline, a section is renamed
    const doc = sermon();
    doc.items = doc.items.filter((i) => i.id !== 'f').map((i) => (i.id === 'a' ? { ...i, text: 'All things for good' } : i));
    const merged = mergeRunSheet(sheet, buildRunSheet(doc, 120, WORDS, 'en', ids()));
    expect(merged.cues.map((c) => c.src ?? c.id)).toEqual([PASSAGE_SRC, 'a', 'c', 'd', 'e', 'h', 'notice'].flatMap((x) => (x === PASSAGE_SRC ? ['welcome', x, 'pray'] : [x])));
    expect(merged.cues.find((c) => c.src === 'a')!.title).toBe('All things for good');
    expect(merged.cues.find((c) => c.src === 'e')).toMatchObject({ id: section.id, plannedS: 600, fixed: true });
    expect(merged.start).toBe('10:00');
    expect(mergeRunSheet(null, base)).toBe(base);
  });
});

describe('times and parsing', () => {
  it('runs the clock from the start and as times of day', () => {
    const sheet: RunSheet = { cues: [60, 300, 90].map((s, i) => ({ id: `c${i}`, kind: 'point' as const, title: '', plannedS: s })), start: '09:58' };
    expect(runningClock(sheet)).toEqual({ starts: [0, 60, 360], total: 450 });
    expect(timeOfDay('09:58', 360)).toBe('10:04');
    expect(timeOfDay('23:50', 1200)).toBe('00:10');
    expect(timeOfDay('nope', 10)).toBe('');
  });

  it('reads typed durations', () => {
    expect(parseDuration('4')).toBe(240);
    expect(parseDuration(' 4:30 ')).toBe(270);
    expect(parseDuration('1:02:00')).toBe(3720);
    for (const bad of ['', 'x', '4:60', '-1', '5:00:01:00', '300']) expect(parseDuration(bad), bad).toBeNull();
  });

  it('sets and clears the start time', () => {
    const s: RunSheet = { cues: [] };
    expect(setStart(s, '9:30').start).toBe('09:30');
    expect(setStart({ ...s, start: '09:30' }, '').start).toBeUndefined();
    expect(setStart(s, '25:00').start).toBeUndefined();
  });

  it('parses stored sheets defensively and keeps them in the sermon document', () => {
    expect(parseRunSheet(null)).toBeNull();
    expect(parseRunSheet({ cues: 'x' })).toBeNull();
    const parsed = parseRunSheet({ start: '7:05', cues: [{ id: 'a', kind: 'dance', title: 3, plannedS: -5, main: 1, extra: 'x' }, null] })!;
    expect(parsed).toEqual({ start: '07:05', cues: [{ id: 'a', kind: 'point', title: '', plannedS: 0, main: true }] });
    const doc = parseSermon({ ...sermon(), runSheet: { cues: [{ id: 'x', kind: 'song', title: 'Hymn', plannedS: 120 }] } })!;
    expect(doc.runSheet?.cues[0]?.title).toBe('Hymn');
    expect(parseSermon(sermon())!.runSheet).toBeUndefined();
  });
});

describe('slidesFromRunSheet', () => {
  const passage = (range: typeof ROM_8, n: number): PassageInput => ({
    range: { book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 8, verseTo: 28 + n - 1 },
    lang: 'en',
    version: 'KJV',
    edition: 'King James Version',
    protected: false,
    verses: Array.from({ length: n }, (_, i) => ({ chapter: 8, verse: 28 + i, canonId: range.canonFrom + i, text: `verse ${i + 1}` })),
  });

  it('makes verse slides for reading cues, numbered slides for main points, title slides for the rest', () => {
    let sheet = buildRunSheet(sermon(), 120, WORDS, 'en', ids());
    sheet = addCue(sheet, -1, 'song', '', () => 'song').sheet;
    const ranges = runSheetRanges(sheet);
    expect([...ranges.keys()]).toEqual([rangeKey(ROM_8), rangeKey(JOHN_3_16)]);
    const loaded = new Map([[rangeKey(ROM_8), [passage(ROM_8, 3)]]]);
    const made = slidesFromRunSheet(sheet, 'Sermon title', loaded, (k) => `[${k}]`, ids());
    const kinds = made.slides.map((s) => s.kind);
    expect(kinds).toEqual(['title', 'title', 'verse', 'verse', 'verse', 'title', 'title', 'title', 'title', 'section']);
    // own cue without a title is named by its kind; a passage that did not load names its cue
    expect(made.slides[1]).toMatchObject({ kind: 'title', title: '[song]' });
    expect(made.slides[6]).toMatchObject({ kind: 'title', title: 'Hear the gospel' });
    expect(made.slides[9]).toMatchObject({ kind: 'section', number: '1', title: 'More than conquerors' });
    // illustrations get no slide; every slide knows its cue
    const cueOf = (i: number) => sheet.cues.find((c) => c.id === made.cueOf[made.slides[i]!.id]);
    expect(cueOf(0)!.id).toBe('song');
    expect(cueOf(2)!.src).toBe(PASSAGE_SRC);
    expect(cueOf(9)!.src).toBe('h');
    expect(Object.keys(made.cueOf)).toHaveLength(made.slides.length);
    expect(made.slides.some((s) => s.kind === 'title' && s.title.startsWith('The weaver'))).toBe(false);
    expect(made.cut).toBe(false);
  });

  it('keeps within the deck limit', () => {
    const sheet: RunSheet = { cues: Array.from({ length: 200 }, (_, i) => ({ id: `c${i}`, kind: 'reading' as const, title: `R${i}`, plannedS: 0, refs: [ROM_8] })) };
    const made = slidesFromRunSheet(sheet, '', new Map([[rangeKey(ROM_8), [passage(ROM_8, 3)]]]), (k) => k);
    expect(made.slides).toHaveLength(500);
    expect(made.cut).toBe(true);
  });
});
