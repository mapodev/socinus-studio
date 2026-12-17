import { describe, expect, it } from 'vitest';
import { insertItem, newSermon, updateItem, addChips, setDocOption, type SermonDoc } from './model';
import { DEFAULT_WPM, clock, countWords, effectiveWpm, estimate, minutes, rangeKey, readAloudRanges, targetStatus } from './timing';

function ids(): () => string {
  let n = 0;
  return () => `t${++n}`;
}

const ROM8_28_39 = { canonFrom: 45_008_028, canonTo: 45_008_039 };
const JOHN_3_16 = { canonFrom: 43_003_016, canonTo: 43_003_016 };
const PS_23 = { canonFrom: 19_023_000, canonTo: 19_023_000 };

/** Opening line, two sections; a passage line reads John 3:16 and Ps 23; a note is not spoken. */
function sample(): SermonDoc {
  const id = ids();
  let d = newSermon(ROM8_28_39, 'LUT1912', 'de', id);
  d = updateItem(d, d.items[0]!.id, { kind: 'note', text: 'Begrüßung nicht vergessen bitte' }); // 4 words, not spoken
  let r = insertItem(d, 0, 'point', id);
  d = updateItem(r.doc, r.id, { level: 0, text: 'Gott wirkt alles zum Guten' }); // 5
  r = insertItem(d, 1, 'passage', id);
  d = updateItem(r.doc, r.id, { text: 'Wir lesen dazu' }); // 3
  d = addChips(d, r.id, [JOHN_3_16, PS_23]);
  r = insertItem(d, 2, 'illustration', id);
  d = updateItem(r.doc, r.id, { text: 'Der Weber webt, und wir sehen nur die Rückseite.' }); // 9
  r = insertItem(d, 3, 'point', id);
  d = updateItem(r.doc, r.id, { level: 0, text: 'Nichts kann uns scheiden' }); // 4
  r = insertItem(d, 4, 'point', id);
  d = updateItem(r.doc, r.id, { level: 1, text: 'weder Tod noch Leben' }); // 4
  return d;
}

describe('word count', () => {
  it('counts words with letters or digits, not dashes or quotes (DE, EN, PL)', () => {
    expect(countWords('Denn ich bin gewiß, daß – weder Tod noch Leben')).toBe(9);
    expect(countWords('For God so loved the world — that he gave')).toBe(9);
    expect(countWords('Bo tak Bóg umiłował świat, że Syna swego jednorodzonego dał')).toBe(10);
    expect(countWords('  „ ” … ')).toBe(0);
    expect(countWords('Joh 3,16')).toBe(2);
  });
});

describe('speaking rate', () => {
  it('has a default per UI language, slower for the longer German and Polish words', () => {
    expect(Object.keys(DEFAULT_WPM).sort()).toEqual(['de', 'en', 'pl']);
    expect(DEFAULT_WPM.en).toBeGreaterThan(DEFAULT_WPM.de);
    expect(DEFAULT_WPM.en).toBeGreaterThan(DEFAULT_WPM.pl);
    const d = sample();
    expect(effectiveWpm(d, 'en')).toBe(DEFAULT_WPM.en);
    expect(effectiveWpm(d, 'pl')).toBe(DEFAULT_WPM.pl);
    expect(effectiveWpm(setDocOption(d, { wpm: 150 }), 'pl')).toBe(150);
  });
});

describe('read-aloud passages', () => {
  it('are the sermon text and the chips of passage lines, each once', () => {
    const d = sample();
    expect(readAloudRanges(d)).toEqual([ROM8_28_39, JOHN_3_16, PS_23]);
    // a whole chapter (verse 0) ends in verse 999 in its key
    expect(rangeKey(PS_23)).toBe('19023000-19023999');
    expect(rangeKey(JOHN_3_16)).toBe('43003016-43003016');
    const noText = { ...d, passage: null };
    expect(readAloudRanges(noText)).toEqual([JOHN_3_16, PS_23]);
  });
});

describe('estimate', () => {
  const words = new Map<string, number | null>([
    [rangeKey(ROM8_28_39), 240],
    [rangeKey(JOHN_3_16), 25],
    [rangeKey(PS_23), 115],
  ]);

  it('adds own words and the passages read aloud per section at the rate', () => {
    const d = sample();
    const e = estimate(d, 120, words);
    expect(e.sections.map((s) => [s.id, s.words, s.passageWords, s.unknown])).toEqual([
      [null, 0, 240, 0], // opening: the sermon text is read, the note is not spoken
      [d.items[1]!.id, 5 + 3 + 9, 25 + 115, 0],
      [d.items[4]!.id, 4 + 4, 0, 0],
    ]);
    expect(e.sections.map((s) => s.seconds)).toEqual([120, 79, 4]);
    expect(e.totalSeconds).toBe(203);
    expect(e.unknown).toBe(0);
    // a faster rate: shorter
    expect(estimate(d, 240, words).totalSeconds).toBeLessThan(e.totalSeconds);
  });

  it('counts passages in the chosen edition by their real length and flags unknown ones', () => {
    const d = sample();
    const other = new Map(words);
    other.set(rangeKey(PS_23), null); // not in this edition
    other.delete(rangeKey(JOHN_3_16)); // not answered yet
    const e = estimate(d, 120, other);
    expect(e.unknown).toBe(2);
    expect(e.sections[1]!.passageWords).toBe(0);
    // longer edition text, longer time
    const longer = new Map(words);
    longer.set(rangeKey(ROM8_28_39), 360);
    expect(estimate(d, 120, longer).sections[0]!.seconds).toBe(180);
  });

  it('has no opening section when nothing comes before the first point', () => {
    const id = ids();
    let d = newSermon(null, 'KJV', 'en', id);
    d = updateItem(d, d.items[0]!.id, { text: 'One two three' });
    const e = estimate(d, 60, new Map());
    expect(e.sections.map((s) => [s.id, s.seconds])).toEqual([[d.items[0]!.id, 3]]);
  });
});

describe('target', () => {
  it('is on time within 10 %, else under or over', () => {
    expect(targetStatus(25 * 60, 25)).toBe('on');
    expect(targetStatus(27 * 60, 25)).toBe('on');
    expect(targetStatus(28 * 60, 25)).toBe('over');
    expect(targetStatus(20 * 60, 25)).toBe('under');
    expect(targetStatus(20 * 60, undefined)).toBeNull();
  });

  it('formats section clocks and total minutes', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(245)).toBe('4:05');
    expect(clock(3725)).toBe('1:02:05');
    expect(minutes(0)).toBe(0);
    expect(minutes(20)).toBe(1);
    expect(minutes(24 * 60 + 40)).toBe(25);
  });
});
