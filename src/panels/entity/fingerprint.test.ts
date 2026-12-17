import { describe, expect, it } from 'vitest';
import { dictionaries, UI_LANGS } from '../../app/i18n';
import type { WorkInfo } from '../../ipc/api';
import { barPct, decadeColumns, otherAuthors, passageKey, similarityPct, testamentShare } from './fingerprint';
import './fingerprintTexts';

const work = (id: number, author: string | null): WorkInfo => ({ id, slug: `w${id}`, lang: 'de', title: `W${id}`, author, yearOrig: null, edition: null, status: 'fertig' });

describe('citation fingerprint model', () => {
  it('splits the references between the testaments in whole percent', () => {
    expect(testamentShare({ otRefs: 1, ntRefs: 2 })).toEqual({ ot: 33, nt: 67 });
    expect(testamentShare({ otRefs: 0, ntRefs: 5 })).toEqual({ ot: 0, nt: 100 });
    expect(testamentShare({ otRefs: 0, ntRefs: 0 })).toEqual({ ot: 0, nt: 0 });
  });

  it('bars are relative to the largest value, visible when non-zero, capped at 100', () => {
    expect(barPct(50, 100)).toBe(50);
    expect(barPct(1, 1000)).toBe(2);
    expect(barPct(0, 10)).toBe(0);
    expect(barPct(5, 0)).toBe(0);
    expect(barPct(200, 100)).toBe(100);
  });

  it('offers the other authors of the catalogue once, alphabetically', () => {
    const works = [work(1, 'Johann Crell'), work(2, 'Fausto Sozzini'), work(3, 'Andrzej Wiszowaty'), work(4, 'Johann Crell'), work(5, null)];
    expect(otherAuthors(works, 'Fausto Sozzini')).toEqual(['Andrzej Wiszowaty', 'Johann Crell']);
  });

  it('decade columns are scaled to the busiest decade', () => {
    const cols = decadeColumns([
      { decade: 1570, refs: 10, works: 1 },
      { decade: 1580, refs: 40, works: 3 },
    ]);
    expect(cols.map((c) => c.pct)).toEqual([25, 100]);
    expect(decadeColumns([])).toEqual([]);
  });

  it('similarity and passage keys', () => {
    expect(similarityPct(0.734)).toBe(73);
    expect(similarityPct(1.2)).toBe(100);
    expect(passageKey({ canonFrom: 43001001, canonTo: 43001003 })).toBe('43001001-43001003');
  });

  it('has every fingerprint text in DE, EN and PL', () => {
    const dicts = dictionaries();
    const keys = Object.keys(dicts.en).filter((k) => k.startsWith('entity.fp.'));
    expect(keys.length).toBeGreaterThan(20);
    for (const lang of UI_LANGS) for (const k of keys) expect(dicts[lang][k], `${lang} ${k}`).toBeTruthy();
  });
});
