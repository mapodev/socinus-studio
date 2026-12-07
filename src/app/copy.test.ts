import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyWithCitation, formatCitedText } from './copy';
import { sortEditions } from '../ipc/api';

describe('copy with citation', () => {
  it('quotes per language', () => {
    expect(formatCitedText({ text: 'Im Anfang war das Wort', citation: 'Joh 1,1 (Luther 1912)', lang: 'de' })).toBe('„Im Anfang war das Wort“ (Joh 1,1 (Luther 1912))');
    expect(formatCitedText({ text: 'In the beginning', citation: 'John 1:1 (KJV)', lang: 'en' })).toBe('“In the beginning” (John 1:1 (KJV))');
    expect(formatCitedText({ text: 'Na początku', citation: 'J 1,1 (BG)', lang: 'pl' })).toBe('„Na początku” (J 1,1 (BG))');
  });
  it('joins verses into one line', () => {
    expect(formatCitedText({ text: 'a\n  b\n\nc', citation: 'X', lang: 'en' })).toBe('“a b c” (X)');
  });
  it('supports the other styles and an empty citation', () => {
    expect(formatCitedText({ text: 't', citation: 'Joh 3,16', lang: 'de', style: 'before' })).toBe('Joh 3,16: „t“');
    expect(formatCitedText({ text: 't', citation: 'Joh 3,16', lang: 'de', style: 'plain' })).toBe('t\nJoh 3,16');
    expect(formatCitedText({ text: ' t ', citation: ' ', lang: 'de' })).toBe('t');
  });
  describe('clipboard', () => {
    afterEach(() => vi.unstubAllGlobals());
    it('writes the cited text and refuses protected sources', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      await expect(copyWithCitation({ text: 't', citation: 'c', lang: 'en' })).resolves.toBe('“t” (c)');
      expect(writeText).toHaveBeenCalledWith('“t” (c)');
      await expect(copyWithCitation({ text: 'secret', citation: 'c', lang: 'en', protected: true })).rejects.toThrow(/guard/);
      expect(writeText).toHaveBeenCalledTimes(1);
    });
  });
});

describe('edition order', () => {
  const v = (code: string) => ({ code });
  it('puts listed editions first, the rest keep their order', () => {
    const list = ['KJV', 'LUT1912', 'BSB', 'ELB1905', 'PLBG'].map(v);
    expect(sortEditions(list, ['ELB1905', 'LUT1912']).map((x) => x.code)).toEqual(['ELB1905', 'LUT1912', 'KJV', 'BSB', 'PLBG']);
  });
  it('ignores unknown codes and leaves an empty order alone', () => {
    const list = ['KJV', 'BSB'].map(v);
    expect(sortEditions(list, ['NOPE', 'BSB']).map((x) => x.code)).toEqual(['BSB', 'KJV']);
    expect(sortEditions(list, []).map((x) => x.code)).toEqual(['KJV', 'BSB']);
  });
});
