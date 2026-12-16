import { describe, expect, it } from 'vitest';
import type { SermonDoc } from '../sermon/model';
import { buildRunSheet, type RunSheet } from '../sermon/runsheet';
import {
  DEFAULT_SETTINGS,
  FONT_MAX,
  FONT_MIN,
  IDLE_CLOCK,
  SPEED_MAX,
  SPEED_MIN,
  applySetting,
  cleanSettings,
  cueAt,
  elapsedS,
  prompterBlocks,
  prompterKey,
  prompterRanges,
  pxPerSecond,
  runS,
  scrollStep,
  startClock,
  stopClock,
  switchClock,
  timeStatus,
} from './model';

describe('scroll speed', () => {
  it('scales with the speed level and the font size', () => {
    expect(pxPerSecond({ speed: 5, fontPx: 56 })).toBeCloseTo(28);
    expect(pxPerSecond({ speed: 10, fontPx: 56 })).toBeCloseTo(56);
    expect(pxPerSecond({ speed: 5, fontPx: 112 })).toBeCloseTo(56);
  });

  it('advances by elapsed time, within the text, and does not jump after a stalled frame', () => {
    const s = { speed: 5, fontPx: 56 };
    expect(scrollStep(100, s, 250, 10_000)).toBeCloseTo(107);
    expect(scrollStep(100, s, 125, 10_000)).toBeCloseTo(103.5);
    expect(scrollStep(9_999, s, 100, 10_000)).toBe(10_000);
    expect(scrollStep(100, s, 5_000, 10_000)).toBeCloseTo(107); // capped at 250 ms
    expect(scrollStep(100, s, -20, 10_000)).toBe(100);
  });

  it('keeps settings within their bounds', () => {
    let s = DEFAULT_SETTINGS;
    for (let i = 0; i < 30; i++) s = applySetting(s, 'faster');
    expect(s.speed).toBe(SPEED_MAX);
    for (let i = 0; i < 30; i++) s = applySetting(s, 'slower');
    expect(s.speed).toBe(SPEED_MIN);
    for (let i = 0; i < 30; i++) s = applySetting(s, 'bigger');
    expect(s.fontPx).toBe(FONT_MAX);
    for (let i = 0; i < 30; i++) s = applySetting(s, 'smaller');
    expect(s.fontPx).toBe(FONT_MIN);
    expect(applySetting(s, 'mirror').mirror).toBe(true);
    expect(applySetting(s, 'toggle')).toBe(s);
    expect(cleanSettings({ speed: 99, fontPx: 3, mirror: 'yes' as unknown as boolean })).toEqual({ speed: SPEED_MAX, fontPx: FONT_MIN, mirror: false });
    expect(cleanSettings(null)).toEqual(DEFAULT_SETTINGS);
  });
});

describe('keys (keyboard, presenter remote, foot pedal)', () => {
  it('maps space, arrows and page keys', () => {
    expect(prompterKey(' ')).toBe('toggle');
    expect(prompterKey('ArrowDown')).toBe('faster');
    expect(prompterKey('ArrowUp')).toBe('slower');
    expect(prompterKey('PageDown')).toBe('nextCue');
    expect(prompterKey('ArrowRight')).toBe('nextCue');
    expect(prompterKey('PageUp')).toBe('prevCue');
    expect(prompterKey('ArrowLeft')).toBe('prevCue');
    expect(prompterKey('Home')).toBe('top');
    expect(prompterKey('m')).toBe('mirror');
    expect(prompterKey('+')).toBe('bigger');
    expect(prompterKey('-')).toBe('smaller');
    expect(prompterKey('Escape')).toBe('pause');
    expect(prompterKey('x')).toBeNull();
    expect(prompterKey('Enter')).toBeNull();
  });
});

describe('cue tracking and time', () => {
  it('finds the cue under the reading line', () => {
    const tops = [0, 400, 900, 2000];
    expect(cueAt(tops, 0)).toBe(0);
    expect(cueAt(tops, 399)).toBe(0);
    expect(cueAt(tops, 400)).toBe(1);
    expect(cueAt(tops, 1500)).toBe(2);
    expect(cueAt(tops, 99_999)).toBe(3);
    expect(cueAt([], 10)).toBe(0);
  });

  it('colours elapsed against planned gently', () => {
    expect(timeStatus(10, 0)).toBe('none');
    expect(timeStatus(50, 100)).toBe('ok');
    expect(timeStatus(85, 100)).toBe('near');
    expect(timeStatus(100, 100)).toBe('near');
    expect(timeStatus(101, 100)).toBe('over');
  });

  it('keeps the time per cue across switches, revisits and stops', () => {
    let c = startClock(IDLE_CLOCK, 'a', 1_000);
    expect(startClock(c, 'b', 5_000)).toBe(c);
    expect(elapsedS(c, 'a', 31_000)).toBe(30);
    c = switchClock(c, 'b', 61_000);
    expect(elapsedS(c, 'a', 99_000)).toBe(60);
    expect(elapsedS(c, 'b', 71_000)).toBe(10);
    c = switchClock(c, 'a', 81_000);
    expect(elapsedS(c, 'a', 91_000)).toBe(70);
    c = stopClock(c, 101_000);
    expect(elapsedS(c, 'a', 500_000)).toBe(80);
    expect(elapsedS(c, 'b', 500_000)).toBe(20);
    expect(runS(c, 101_000)).toBe(100);
    expect(runS(IDLE_CLOCK, 5)).toBe(0);
    // switching while stopped only moves the cue
    expect(switchClock(c, 'b', 200_000)).toMatchObject({ cue: 'b', since: null, spent: c.spent });
    expect(stopClock(IDLE_CLOCK, 5)).toBe(IDLE_CLOCK);
  });
});

describe('prompter text', () => {
  const doc: SermonDoc = {
    type: 'sermon',
    passage: { canonFrom: 45_008_028, canonTo: 45_008_028 },
    version: 'KJV',
    lang: 'en',
    items: [
      { id: 'a', kind: 'point', level: 0, text: 'All things for good', refs: [] },
      { id: 'b', kind: 'point', level: 1, text: 'even suffering', refs: [] },
      { id: 'n', kind: 'note', level: 1, text: 'slow down', refs: [] },
      { id: 'c', kind: 'passage', level: 1, text: 'Listen', refs: [{ canonFrom: 43_003_016, canonTo: 43_003_016 }] },
      { id: 'f', kind: 'illustration', level: 1, text: 'The weaver', refs: [] },
    ],
  };
  const sheet: RunSheet = buildRunSheet(doc, 120, new Map(), 'en');
  const withSong: RunSheet = { cues: [{ id: 'song', kind: 'song', title: 'Hymn', plannedS: 240, notes: 'Verse 1\nVerse 2' }, ...sheet.cues] };
  const texts: Record<string, string> = { '45008028-45008028': 'And we know', '43003016-43003016': 'For God so loved' };

  it('makes one block per cue with its items and the passage texts', () => {
    const blocks = prompterBlocks(doc, withSong, (r) => texts[`${r.canonFrom}-${r.canonTo}`], (r) => `ref${r.canonFrom}`);
    expect(blocks.map((b) => [b.kind, b.title])).toEqual([
      ['song', 'Hymn'],
      ['reading', 'Rom 8:28'],
      ['point', 'All things for good'],
      ['reading', 'Listen'],
      ['illustration', 'The weaver'],
    ]);
    expect(blocks[0]!.paragraphs).toEqual([
      { kind: 'cue', text: 'Verse 1' },
      { kind: 'cue', text: 'Verse 2' },
    ]);
    expect(blocks[1]!.paragraphs).toEqual([{ kind: 'verse', text: 'And we know', ref: 'ref45008028' }]);
    // the point that is the title is the heading; sub-points and notes follow
    expect(blocks[2]!.paragraphs).toEqual([
      { kind: 'sub', text: 'even suffering' },
      { kind: 'note', text: 'slow down' },
    ]);
    expect(blocks[3]!.paragraphs).toEqual([
      { kind: 'passage', text: 'Listen' },
      { kind: 'verse', text: 'For God so loved', ref: 'ref43003016' },
    ]);
    expect(blocks[4]!.paragraphs).toEqual([{ kind: 'illustration', text: 'The weaver' }]);
  });

  it('shows only the reference while a text is missing and lists every passage once', () => {
    const blocks = prompterBlocks(doc, sheet, () => undefined, () => 'Rom 8:28');
    expect(blocks[0]!.paragraphs[0]).toEqual({ kind: 'verse', text: '', ref: 'Rom 8:28' });
    expect(prompterRanges(doc, { cues: [...sheet.cues, { id: 'r', kind: 'reading', title: '', plannedS: 0, refs: [{ canonFrom: 43_003_016, canonTo: 43_003_016 }] }] })).toEqual([
      { canonFrom: 45_008_028, canonTo: 45_008_028 },
      { canonFrom: 43_003_016, canonTo: 43_003_016 },
    ]);
  });
});
