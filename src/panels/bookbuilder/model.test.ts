import { describe, expect, it } from 'vitest';
import {
  bibleBlock,
  dropIndex,
  fileName,
  isStorable,
  moveItem,
  newBlock,
  parseBookPassages,
  passageRuns,
  passagesLabel,
  setLayout,
  toggleList,
  toggleMarker,
  toggleVersion,
} from './model';

describe('block order', () => {
  it('moves items and clamps the target', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b', 'c'], 1, 99)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });

  it('computes the drop index before and after a target', () => {
    // Dragging block 0 onto block 2: before it → index 1, after it → index 2.
    expect(dropIndex(0, 2, false)).toBe(1);
    expect(dropIndex(0, 2, true)).toBe(2);
    expect(dropIndex(3, 1, false)).toBe(1);
    expect(dropIndex(3, 1, true)).toBe(2);
    const list = ['a', 'b', 'c', 'd'];
    expect(moveItem(list, 3, dropIndex(3, 0, false))).toEqual(['d', 'a', 'b', 'c']);
  });
});

describe('Bible blocks', () => {
  it('keeps verses picked apart as separate passages', () => {
    expect(passageRuns([43_001_005, 43_001_001, 43_001_002, 43_001_003, 43_001_009, 43_001_002])).toEqual([
      { from: 43_001_001, to: 43_001_003 },
      { from: 43_001_005, to: 43_001_005 },
      { from: 43_001_009, to: 43_001_009 },
    ]);
    expect(passageRuns([])).toEqual([]);
  });

  it('parses passages of several books and whole chapters', () => {
    const p = parseBookPassages('Joh 1,1-5; Ps 23', 'de');
    expect(p).toEqual([
      { from: 43_001_001, to: 43_001_005 },
      { from: 19_023_000, to: 19_023_999 },
    ]);
    expect(passagesLabel(p, 'de')).toMatch(/^Joh 1,1.5; Ps 23$/);
    // Polish interface (QA 0.4.0 round 4): typed and shown with Polish short forms.
    const pl = parseBookPassages('J 1,1-5; Ps 23', 'pl');
    expect(pl).toEqual(p);
    expect(passagesLabel(pl, 'pl')).toMatch(/^J 1,1.5; Ps 23$/);
  });

  it('limits editions and keeps four side by side', () => {
    let b = newBlock('bible', ['LUT1912']);
    if (b.kind !== 'bible') throw new Error('kind');
    expect(isStorable(b)).toBe(false);
    b = { ...b, passages: [{ from: 43_001_001, to: 43_001_005 }] };
    expect(isStorable(b)).toBe(true);
    for (const v of ['PLBG', 'KJV', 'BSB', 'ELB1905', 'TISCH8', 'NES1904']) b = toggleVersion(b, v);
    expect(b.versions).toHaveLength(6);
    const side = setLayout(b, 'parallel');
    expect(side.versions).toEqual(['LUT1912', 'PLBG', 'KJV', 'BSB']);
    expect(toggleVersion(side, 'ELB1905').versions).toHaveLength(4);
    expect(toggleVersion(side, 'KJV').versions).toEqual(['LUT1912', 'PLBG', 'BSB']);
  });

  it('builds a block from picked verses', () => {
    expect(bibleBlock([{ from: 45_008_028, to: 45_008_028 }], null, 'LUT1912')).toEqual({
      kind: 'bible',
      passages: [{ from: 45_008_028, to: 45_008_028 }],
      versions: ['LUT1912'],
      layout: 'sequential',
      verseNumbers: true,
    });
  });
});

describe('own text toolbar', () => {
  it('wraps and unwraps bold and italic', () => {
    const b = toggleMarker('Gott ist einer', 9, 14, '**');
    expect(b).toEqual({ text: 'Gott ist **einer**', start: 11, end: 16 });
    expect(toggleMarker(b.text, b.start, b.end, '**').text).toBe('Gott ist einer');
    const i = toggleMarker('ein Wort', 4, 8, '*');
    expect(i.text).toBe('ein *Wort*');
    expect(toggleMarker(i.text, i.start, i.end, '*').text).toBe('ein Wort');
    // Italic inside bold is not mistaken for bold's inner star.
    expect(toggleMarker('**fett**', 2, 6, '*').text).toBe('***fett***');
  });

  it('turns lines into list items and back', () => {
    const t = 'Intro\neins\nzwei\nEnde';
    const l = toggleList(t, 7, 13, 'bullet');
    expect(l.text).toBe('Intro\n- eins\n- zwei\nEnde');
    expect(toggleList(l.text, l.start, l.end, 'bullet').text).toBe(t);
    expect(toggleList(t, 7, 13, 'ordered').text).toBe('Intro\n1. eins\n2. zwei\nEnde');
  });
});

it('makes safe file names', () => {
  expect(fileName('Psalm 23: Der Hirte?', 'pdf')).toBe('Psalm 23_ Der Hirte_.pdf');
  expect(fileName('  ', 'md')).toBe('book.md');
});
