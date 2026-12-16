import { describe, expect, it } from 'vitest';
import { chapterPieces, MAX_CHAPTERS, MAX_VERSES, overLimit, parsePassages, sizeOf, verseIds, wholeChapters } from './passages';
import { passageTextOf } from './ctxItems';
import { parseIntent } from '../palette/intents';
import { dynamicItems } from '../palette/builtins';
import { useCopyVerses } from './store';
import { useCopyVersesPrefs } from './templates';
import { actionDef } from '../actions';
import { useLinks, useSettings } from '../store';

describe('parsePassages', () => {
  it('reads several German ranges separated by semicolons', () => {
    const p = parsePassages('Röm 8,28-30; Joh 3,16', 'de');
    expect(p.invalid).toEqual([]);
    expect(p.ranges).toEqual([
      { from: 45008028, to: 45008030 },
      { from: 43003016, to: 43003016 },
    ]);
  });

  it('reads English and Polish forms', () => {
    expect(parsePassages('Rom 8:28-30; John 3:16', 'en').ranges).toEqual([
      { from: 45008028, to: 45008030 },
      { from: 43003016, to: 43003016 },
    ]);
    expect(parsePassages('Rz 8,28-30; J 3,16', 'pl').ranges).toEqual([
      { from: 45008028, to: 45008030 },
      { from: 43003016, to: 43003016 },
    ]);
  });

  it('carries the book over to a segment without one', () => {
    expect(parsePassages('Joh 3,16; 4,1-2', 'de').ranges).toEqual([
      { from: 43003016, to: 43003016 },
      { from: 43004001, to: 43004002 },
    ]);
  });

  it('keeps verse lists as separate ranges and reports what it cannot read', () => {
    const p = parsePassages('Mt 5,3.5; Quatsch 1; ', 'de');
    expect(p.ranges).toEqual([
      { from: 40005003, to: 40005003 },
      { from: 40005005, to: 40005005 },
    ]);
    expect(p.invalid).toEqual(['Quatsch 1']);
  });

  it('expands whole chapters', () => {
    const [r] = parsePassages('Joh 3', 'de').ranges;
    expect(r).toEqual({ from: 43003001, to: 43003036 });
    expect(wholeChapters(r!)).toBe(true);
    expect(wholeChapters({ from: 43003016, to: 43003036 })).toBe(false);
  });
});

describe('limits', () => {
  it('splits chapter-crossing ranges into chapter pieces', () => {
    expect(chapterPieces({ from: 43003035, to: 43004002 })).toEqual([
      { from: 43003035, to: 43003036 },
      { from: 43004001, to: 43004002 },
    ]);
  });

  it('counts verses and chapters', () => {
    expect(sizeOf(parsePassages('Röm 8,28-30; Joh 3,16', 'de').ranges)).toEqual({ verses: 4, chapters: 2 });
    expect(sizeOf(parsePassages('Ps 119', 'de').ranges)).toEqual({ verses: 176, chapters: 1 });
  });

  it('enforces 10 chapters and 1,000 verses per copy', () => {
    expect(MAX_CHAPTERS).toBe(10);
    expect(MAX_VERSES).toBe(1000);
    expect(overLimit(parsePassages('Gen 1-10', 'de').ranges)).toBe(false);
    expect(overLimit(parsePassages('Gen 1-11', 'de').ranges)).toBe(true);
    // The same chapter asked six times: one chapter, 1,056 verses.
    const many = parsePassages(Array(6).fill('Ps 119').join('; '), 'de').ranges;
    expect(sizeOf(many)).toEqual({ verses: 1056, chapters: 1 });
    expect(overLimit(many)).toBe(true);
  });

  it('lists verse ids up to a cap', () => {
    expect(verseIds([{ from: 43003016, to: 43003018 }], 50)).toEqual({ ids: [43003016, 43003017, 43003018], cut: false });
    const r = verseIds([{ from: 43001001, to: 43001051 }], 50);
    expect(r.ids).toHaveLength(50);
    expect(r.cut).toBe(true);
  });
});

describe('entry points', () => {
  it('turns a verse selection into the passage field text', () => {
    expect(passageTextOf([43003018, 43003016, 43003017, 43003020], 'de')).toBe('Joh 3,16–18; Joh 3,20');
    expect(passageTextOf([43003016], 'en')).toBe('John 3:16');
    // In the form of the UI language (Polish abbreviations), parsed back to the same ranges.
    expect(passageTextOf([43003016, 43003017], 'pl')).toBe('J 3,16–17');
    expect(parsePassages(passageTextOf([43003016, 43003017, 43003020], 'pl'), 'pl').ranges).toEqual([
      { from: 43003016, to: 43003017 },
      { from: 43003020, to: 43003020 },
    ]);
  });

  it('recognises the copy intent in three languages', () => {
    expect(parseIntent('copy Joh 3,16-18')).toEqual({ kind: 'copy', rest: 'Joh 3,16-18' });
    expect(parseIntent('kopiere Röm 8,28-30; Joh 3,16')).toEqual({ kind: 'copy', rest: 'Röm 8,28-30; Joh 3,16' });
    expect(parseIntent('kopiuj J 3,16')).toEqual({ kind: 'copy', rest: 'J 3,16' });
  });

  it('offers the copy command in the one box and opens the dialog with the passages', () => {
    const items = dynamicItems('kopiere Röm 8,28-30; Joh 3,16', 'de').filter((i) => i.id === 'intent-copy');
    expect(items.map((i) => i.label)).toEqual(['Bibelverse kopieren: Röm 8,28-30; Joh 3,16']);
    items[0]!.run();
    expect(useCopyVerses.getState().request).toEqual({ passage: 'Röm 8,28-30; Joh 3,16' });
    expect(dynamicItems('copy nonsense words', 'en').some((i) => i.id === 'intent-copy')).toBe(false);
  });

  it('Edit › Copy Bible Verses starts an empty field with the passage of link group A', () => {
    useSettings.setState({ uiLang: 'de' }); // the expected labels are German, whatever the OS language
    useLinks.getState().setPassage('A', { book: 45, chapter: 8, verse: 28, verseTo: 30 });
    useCopyVersesPrefs.setState({ passage: '' });
    void actionDef('copy-verses')!.run();
    expect(useCopyVerses.getState().request).toEqual({ passage: 'Röm 8,28–30' });
    useCopyVersesPrefs.setState({ passage: 'Joh 3,16' });
    void actionDef('copy-verses')!.run();
    expect(useCopyVerses.getState().request).toEqual({});
  });
});
