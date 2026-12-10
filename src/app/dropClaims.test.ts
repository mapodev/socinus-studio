import { describe, expect, it } from 'vitest';
import { claimDrops, unclaimed } from './dropClaims';

describe('drop claims', () => {
  it('a claimed file is handled by its claimant only, the rest goes on', () => {
    const seen: string[] = [];
    const off = claimDrops((paths) => {
      const p = paths.find((x) => x.endsWith('.docx'));
      if (p) seen.push(p);
      return p ? [p] : [];
    });
    expect(unclaimed(['/a/Predigt.docx', '/a/Bibel.zip', '/a/Kurs.sstudy'])).toEqual(['/a/Bibel.zip', '/a/Kurs.sstudy']);
    expect(seen).toEqual(['/a/Predigt.docx']);
    off();
    expect(unclaimed(['/a/Predigt.docx'])).toEqual(['/a/Predigt.docx']);
  });
});
