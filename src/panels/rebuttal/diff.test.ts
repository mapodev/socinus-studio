import { describe, expect, it } from 'vitest';
import { defaultEditions, markDifferences } from './diff';

const marked = (pieces: { text: string; differs: boolean }[]) => pieces.filter((p) => p.differs).map((p) => p.text);

describe('markDifferences', () => {
  it('marks words only one edition of a language uses', () => {
    const [kjv, bsb, lut] = markDifferences([
      { version: 'KJV', text: 'and the Word was God.' },
      { version: 'BSB', text: 'and the Word was God,' },
      { version: 'LUT1912', text: 'und Gott war das Wort.' },
    ]);
    expect(marked(kjv!)).toEqual([]);
    expect(marked(bsb!)).toEqual([]);
    // No other German edition to compare with: nothing is marked.
    expect(marked(lut!)).toEqual([]);
  });

  it('finds the different rendering', () => {
    const [a, b] = markDifferences([
      { version: 'LUT1912', text: 'Ehe denn Abraham ward, bin ich.' },
      { version: 'ELB1905', text: 'Ehe Abraham wurde, bin ich.' },
    ]);
    expect(marked(a!)).toEqual(['denn', 'ward,']);
    expect(marked(b!)).toEqual(['wurde,']);
    expect(a!.map((p) => p.text).join('')).toBe('Ehe denn Abraham ward, bin ich.');
  });

  it('has defaults per language', () => {
    expect(defaultEditions('de')[0]).toBe('LUT1912');
    expect(defaultEditions('pl')[0]).toBe('PLBG');
    expect(defaultEditions('ja')).toEqual(['KJV', 'BSB']);
  });
});
