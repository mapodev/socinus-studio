/** The comparison's "On air" entries (package S6): free editions only, two or three, the base first. */
import { describe, expect, it } from 'vitest';
import { compareEntry, freeColumns, liveEditions, toggleEdition } from './live';

const COLUMNS = [
  { version: 'LUT1912', protected: false },
  { version: 'RNT1630', protected: false },
  { version: 'ELB1905', protected: false },
  { version: 'KJV', protected: false },
  { version: 'U_NIV', protected: false },
  { version: 'XPROT', protected: true },
];

describe('compare on air', () => {
  it('offers free editions only (no protected edition, no imported module)', () => {
    expect(freeColumns(COLUMNS)).toEqual(['LUT1912', 'RNT1630', 'ELB1905', 'KJV']);
  });

  it('takes the user\'s choice in the panel order, else the base and the next ones', () => {
    const free = freeColumns(COLUMNS);
    expect(liveEditions(free, undefined, null)).toEqual(['LUT1912', 'RNT1630', 'ELB1905']);
    expect(liveEditions(free, undefined, 'KJV')).toEqual(['KJV', 'LUT1912', 'RNT1630']);
    expect(liveEditions(free, ['KJV', 'LUT1912', 'RNT1630'], null)).toEqual(['LUT1912', 'RNT1630', 'KJV']);
    // A choice of one, or of editions no longer shown, falls back to the default.
    expect(liveEditions(free, ['KJV', 'U_NIV'], null)).toEqual(['LUT1912', 'RNT1630', 'ELB1905']);
    expect(liveEditions(free, ['KJV', 'XPROT', 'LUT1912'], null)).toEqual(['LUT1912', 'KJV']);
  });

  it('switches editions on up to three and off down to two', () => {
    expect(toggleEdition(['LUT1912', 'RNT1630', 'KJV'], 'ELB1905')).toEqual(['LUT1912', 'RNT1630', 'KJV']);
    expect(toggleEdition(['LUT1912', 'RNT1630', 'KJV'], 'RNT1630')).toEqual(['LUT1912', 'KJV']);
    expect(toggleEdition(['LUT1912', 'KJV'], 'KJV')).toEqual(['LUT1912', 'KJV']);
    expect(toggleEdition(['LUT1912', 'KJV'], 'RNT1630')).toEqual(['LUT1912', 'KJV', 'RNT1630']);
  });

  it('sends the passage as canon ids and edition codes only', () => {
    expect(compareEntry(43001001, 43001003, ['LUT1912', 'RNT1630', 'KJV'])).toMatchObject({ kind: 'compare', ranges: [[43001001, 43001003]], editions: ['LUT1912', 'RNT1630', 'KJV'] });
    expect(compareEntry(43001001, 43001001, ['LUT1912'])).toBeNull();
  });
});
