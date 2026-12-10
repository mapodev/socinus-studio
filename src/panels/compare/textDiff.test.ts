import { describe, expect, it } from 'vitest';
import { compareVerses, DEFAULT_OPTIONS, kindOf, lcsDiff, markedText, normalize, pieces, reportCsv, reportMarkdown, wordsOf, type DiffOptions, type ReportMeta, type ReportVerse } from './textDiff';
import { lemmaLookup } from './DiffReport';

const EXACT: DiffOptions = { ignoreCase: false, ignorePunct: false, ignoreAccents: false, byLemma: false };

function verse(canonId: number, text: string, lemmas?: (string | null)[]): ReportVerse {
  const words = wordsOf(text, '[]', canonId).map((w, i) => ({ ...w, lemma: lemmas?.[i] ?? null }));
  return { canonId, chapter: Math.floor(canonId / 1000) % 1000, verse: canonId % 1000, text, words };
}

const meta = (allowed: ReportMeta['allowed'] = () => true): ReportMeta => ({
  title: 'Textunterschiede',
  scope: 'Joh 1',
  a: { code: 'LUT1912', title: 'Luther 1912' },
  b: { code: 'ELB1905', title: 'Elberfelder 1905' },
  options: 'Satzzeichen ignorieren',
  ref: (id) => `Joh 1,${id % 1000}`,
  allowed,
  kind: (k) => k,
  withheld: '(geschützt)',
});

describe('normalising words', () => {
  it('ignores case, punctuation and accents only when asked', () => {
    expect(normalize('Wort,', EXACT)).toBe('Wort,');
    expect(normalize('Wort,', { ...EXACT, ignorePunct: true })).toBe('Wort');
    expect(normalize('Wort', { ...EXACT, ignoreCase: true })).toBe('wort');
    expect(normalize('λόγος', { ...EXACT, ignoreAccents: true })).toBe('λογος');
    expect(normalize('Ἐν', { ...EXACT, ignoreAccents: true, ignoreCase: true })).toBe('εν');
    expect(normalize('Zaczęło', { ...EXACT, ignoreAccents: true })).toBe('Zaczeło');
    expect(normalize('בְּרֵאשִׁית', { ...EXACT, ignoreAccents: true })).toBe('בראשית');
    expect(normalize('—', { ...EXACT, ignorePunct: true })).toBe('');
  });
});

describe('word diff', () => {
  it('finds the unmatched words with a longest common subsequence', () => {
    expect(lcsDiff(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e'])).toEqual({ a: [false, true, false, false], b: [false, true, false, false, true] });
    expect(lcsDiff([], ['a'])).toEqual({ a: [], b: [true] });
  });

  it('lists only differing verses, by canon id, with verses only one edition has', () => {
    const a = [verse(43_001_001, 'Im Anfang war das Wort,'), verse(43_001_002, 'Dasselbe war im Anfang bei Gott.'), verse(43_001_003, 'Alle Dinge sind durch dasselbe gemacht')];
    const b = [verse(43_001_001, 'Im Anfang war das Wort'), verse(43_001_002, 'Dieses war im Anfang bei Gott.'), verse(43_001_004, 'In ihm war Leben')];
    const exact = compareVerses(a, b, EXACT);
    expect(exact.map((d) => [d.canonId, kindOf(d)])).toEqual([
      [43_001_001, 'changed'],
      [43_001_002, 'changed'],
      [43_001_003, 'onlyA'],
      [43_001_004, 'onlyB'],
    ]);
    const loose = compareVerses(a, b, DEFAULT_OPTIONS);
    expect(loose.map((d) => d.canonId)).toEqual([43_001_002, 43_001_003, 43_001_004]);
    expect([...loose[0]!.marksA]).toEqual([0]);
    expect([...loose[0]!.marksB]).toEqual([0]);
  });

  it('treats words of the same lemma as equal in lemma mode, and falls back to the form without one', () => {
    const a = [verse(43_001_001, 'Im Anfang war das Wort', ['G1722', 'G746', 'G1510', null, 'G3056'])];
    const b = [verse(43_001_001, 'Im Ursprung war die Rede', ['G1722', 'G746', 'G1510', null, 'G3056'])];
    expect(compareVerses(a, b, { ...DEFAULT_OPTIONS, byLemma: true }).map((d) => [...d.marksA])).toEqual([[3]]);
    expect([...compareVerses(a, b, DEFAULT_OPTIONS)[0]!.marksA]).toEqual([1, 3, 4]);
  });

  it('renders marked runs with the space between neighbours and writes Markdown markers', () => {
    const v = verse(43_001_002, 'Dasselbe war im Anfang bei Gott.');
    expect(pieces(v, new Set([2, 3]))).toEqual([
      { text: 'Dasselbe war ', mark: false },
      { text: 'im Anfang', mark: true },
      { text: ' bei Gott.', mark: false },
    ]);
    expect(markedText(v, new Set([0]), '**')).toBe('**Dasselbe** war im Anfang bei Gott.');
  });
});

describe('report export', () => {
  const rows = compareVerses([verse(43_001_002, 'Dasselbe war im Anfang bei Gott.')], [verse(43_001_002, 'Dieses war im Anfang bei Gott.')], DEFAULT_OPTIONS);

  it('writes Markdown with strikethrough for A and bold for B', () => {
    const md = reportMarkdown(rows, meta());
    expect(md).toContain('## Joh 1,2 — changed');
    expect(md).toContain('- **LUT1912:** ~~Dasselbe~~ war im Anfang bei Gott.');
    expect(md).toContain('- **ELB1905:** **Dieses** war im Anfang bei Gott.');
  });

  it('writes no text of an edition the guard did not grant', () => {
    const held = meta((code) => code !== 'ELB1905');
    const md = reportMarkdown(rows, held);
    expect(md).toContain('- **ELB1905:** (geschützt)');
    expect(md).not.toContain('Dieses');
    const csv = reportCsv(rows, held);
    expect(csv).not.toContain('Dieses');
    expect(csv.split('\r\n')[0]).toBe('﻿reference,canon_id,kind,only_LUT1912,only_ELB1905,text_LUT1912,text_ELB1905');
    expect(csv).toContain('"Joh 1,2",43001002,"changed","Dasselbe","(geschützt)","Dasselbe war im Anfang bei Gott.","(geschützt)"');
  });
});

describe('lemma lookup', () => {
  it('prefers the linked original word, else the edition’s own Strong number', () => {
    const lk = lemmaLookup({
      words: [{ id: 7, testament: 'NT', canonId: 1, ordinal: 1, surface: 'λόγος', strong: 3056, morph: null, glossEn: null, gloss: null, morphLabel: null }],
      tokenStrongs: [{ canonId: 43_001_001, tokenIndex: 2, testament: 'NT', strong: 2316 }],
    })!;
    expect(lk(43_001_001, { index: 0, srcWordIds: [7] })).toBe('NT3056');
    expect(lk(43_001_001, { index: 2, srcWordIds: [] })).toBe('NT2316');
    expect(lk(43_001_001, { index: 3, srcWordIds: [99] })).toBeNull();
    expect(lemmaLookup({ words: [], tokenStrongs: [] })).toBeNull();
  });
});
