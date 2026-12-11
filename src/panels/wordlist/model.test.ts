import { describe, expect, it } from 'vitest';
import type { WordListEntry } from '../../ipc/wordlist';
import { csvTable, DECK_MAX, deckAnchors, filterNumber, labelBounds, deckVersion, markdownTable, scopeRange, sortEntries, strongLabel, type ExportLabels } from './model';

function entry(strong: number, count: number, total: number, first: number, lemma: string, testament: 'NT' | 'OT' = 'NT'): WordListEntry {
  return { testament, strong, lemma, translit: null, gloss: { text: `g${strong}`, lang: 'de', fallback: false }, count, total, first };
}

const logos = entry(3056, 7, 330, 43_001_001, 'λόγος');
const arche = entry(746, 2, 55, 43_001_001, 'ἀρχή');
const theos = entry(2316, 8, 1317, 43_001_001, 'θεός');
const skene = entry(4637, 1, 5, 43_001_014, 'σκηνόω');

describe('word list scopes', () => {
  const p = { book: 43, chapter: 1, verse: 14, verseTo: 18 };
  it('turns the linked passage into canon ranges', () => {
    expect(scopeRange('passage', p, null)).toEqual({ canonFrom: 43_001_014, canonTo: 43_001_018 });
    expect(scopeRange('passage', { book: 43, chapter: 3, verse: 16 }, null)).toEqual({ canonFrom: 43_003_016, canonTo: 43_003_016 });
    expect(scopeRange('chapter', p, null)).toEqual({ canonFrom: 43_001_001, canonTo: 43_001_999 });
    expect(scopeRange('book', p, null)).toEqual({ canonFrom: 43_001_000, canonTo: 43_999_999 });
    expect(scopeRange('custom', p, null)).toBeNull();
    expect(scopeRange('custom', p, { canonFrom: 45_008_001, canonTo: 45_008_017 })).toEqual({ canonFrom: 45_008_001, canonTo: 45_008_017 });
  });
});

describe('sorting', () => {
  const all = [logos, arche, theos, skene];
  it('sorts by count, total, lemma (without accents), first occurrence and Strong number', () => {
    expect(sortEntries(all, 'count').map((e) => e.strong)).toEqual([2316, 3056, 746, 4637]);
    expect(sortEntries(all, 'total').map((e) => e.strong)).toEqual([2316, 3056, 746, 4637]);
    expect(sortEntries(all, 'lemma').map((e) => e.lemma)).toEqual(['ἀρχή', 'θεός', 'λόγος', 'σκηνόω']);
    expect(sortEntries(all, 'first').map((e) => e.strong)).toEqual([746, 2316, 3056, 4637]);
    expect(sortEntries(all, 'strong').map((e) => e.strong)).toEqual([746, 2316, 3056, 4637]);
    expect(all[0]).toBe(logos); // a copy, the input stays as it is
  });
  it('labels Strong numbers by testament', () => {
    expect(strongLabel(logos)).toBe('G3056');
    expect(strongLabel(entry(430, 1, 2600, 1_001_001, 'אֱלֹהִים', 'OT'))).toBe('H430');
  });
});

describe('export', () => {
  const labels: ExportLabels = {
    title: 'Wortliste Johannes 1',
    subtitle: '4 Lemmata',
    ref: (id) => `Joh 1,${id % 1000}`,
    head: { lemma: 'Lemma', translit: 'Umschrift', gloss: 'Bedeutung', strong: 'Strong', count: 'Hier', total: 'Im NT', first: 'Erstes' },
  };
  it('writes a Markdown table with counts and first occurrence, no verse text', () => {
    const md = markdownTable([logos, { ...skene, gloss: { text: 'zelten | wohnen', lang: 'de', fallback: false } }], labels);
    expect(md).toContain('# Wortliste Johannes 1');
    expect(md).toContain('| Lemma | Umschrift | Bedeutung | Strong | Hier | Im NT | Erstes |');
    expect(md).toContain('| λόγος |  | g3056 | G3056 | 7 | 330 | Joh 1,1 |');
    expect(md).toContain('zelten \\| wohnen');
  });
  it('writes CSV with a header and quoted fields', () => {
    const csv = csvTable([{ ...logos, gloss: { text: 'Wort, Rede', lang: 'de', fallback: false } }], labels);
    const [head, row] = csv.split('\r\n');
    expect(head).toBe('﻿lemma,translit,gloss,strong,count,total,first,first_canon_id');
    expect(row).toBe('"λόγος",,"Wort, Rede","G3056",7,330,"Joh 1,1",43001001');
  });
  it('defuses formulas from imported glosses in CSV', () => {
    const csv = csvTable([{ ...logos, gloss: { text: '  =HYPERLINK("http://e")', lang: 'de', fallback: false } }], labels);
    expect(csv.split('\r\n')[1]).toContain(',"\'  =HYPERLINK(""http://e"")",');
  });
});

describe('memory deck', () => {
  it('takes each first-occurrence verse once, in canon order, at most DECK_MAX', () => {
    expect(deckAnchors([skene, logos, arche])).toEqual([
      { type: 'bible', canonFrom: 43_001_001, canonTo: 43_001_001 },
      { type: 'bible', canonFrom: 43_001_014, canonTo: 43_001_014 },
    ]);
    const many = Array.from({ length: 80 }, (_, i) => entry(i + 1, 1, 1, 40_001_001 + i, `w${i}`));
    expect(deckAnchors(many)).toHaveLength(DECK_MAX);
  });
  it('uses the original text of the testament when installed, else the fallback', () => {
    expect(deckVersion([logos], ['LUT1912', 'SCR1894', 'WLC'], 'LUT1912')).toBe('SCR1894');
    expect(deckVersion([entry(430, 1, 2600, 1_001_001, 'אֱלֹהִים', 'OT')], ['LUT1912', 'WLC'], 'LUT1912')).toBe('WLC');
    expect(deckVersion([logos], ['LUT1912'], 'LUT1912')).toBe('LUT1912');
  });
});

describe('range label', () => {
  it('writes a whole chapter as the chapter, not as verse 1 to 999', async () => {
    const { refLabel } = await import('../work/refs');
    expect(refLabel(...labelBounds({ canonFrom: 43_001_001, canonTo: 43_001_999 }), 'de')).toBe('Joh 1');
    expect(refLabel(...labelBounds({ canonFrom: 45_008_001, canonTo: 45_008_017 }), 'de')).toBe('Röm 8,1-17');
  });
});

describe('filter fields', () => {
  it('reports 0, negative and broken numbers instead of ignoring them', () => {
    expect(filterNumber('')).toEqual({ value: null, invalid: false });
    expect(filterNumber(' 12 ')).toEqual({ value: 12, invalid: false });
    for (const bad of ['0', '-3', '1.5', 'x', '00']) expect(filterNumber(bad)).toEqual({ value: null, invalid: true });
  });
});
