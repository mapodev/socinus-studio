import { describe, expect, it } from 'vitest';
import { csvCell } from './csv';

describe('csv cells', () => {
  it('quotes every text and doubles quotes; numbers and empty cells stay bare', () => {
    expect(csvCell('plain')).toBe('"plain"');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('a\tb')).toBe('"a\tb"');
    expect(csvCell('er sprach "Licht"')).toBe('"er sprach ""Licht"""');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell('')).toBe('');
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(12)).toBe('12');
  });

  it('defuses formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe(`"'+1"`);
    expect(csvCell('-1')).toBe(`"'-1"`);
    expect(csvCell('@sum')).toBe(`"'@sum"`);
    expect(csvCell('\tx')).toBe(`"'\tx"`);
    expect(csvCell('\rx')).toBe(`"'\rx"`);
    // Leading spaces do not hide a formula.
    expect(csvCell('   =1+1')).toBe(`"'   =1+1"`);
    expect(csvCell('\n@x')).toBe(`"'\n@x"`);
    // A `;` (the separator of German and Polish spreadsheets) cannot open a new formula cell.
    expect(csvCell('x;=HYPERLINK("http://e")')).toBe(`"x;=HYPERLINK(""http://e"")"`);
    // A formula sign later in the text is harmless.
    expect(csvCell('a = b')).toBe('"a = b"');
  });
});
