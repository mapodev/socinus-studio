import { describe, expect, it } from 'vitest';
import { diffAgainstBase, diffGreek, greekKey, greekWords, hebrewDisplay, markedPieces, sameGreekWord } from './originalText';

const GEN_1_1 = 'בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃';

describe('hebrewDisplay', () => {
  it('keeps everything by default', () => {
    expect(hebrewDisplay(GEN_1_1, { accents: true, vowels: true })).toBe(GEN_1_1);
  });
  it('hides the cantillation marks but keeps the vowels', () => {
    const s = hebrewDisplay(GEN_1_1, { accents: false, vowels: true });
    expect(s).toBe('בְּרֵאשִׁית בָּרָא אֱלֹהִים אֵת הַשָּׁמַיִם וְאֵת הָאָרֶץ׃');
  });
  it('hides vowels and accents, keeps maqqef and sof pasuq', () => {
    expect(hebrewDisplay(GEN_1_1, { accents: true, vowels: false })).toBe('בראשית ברא אלהים את השמים ואת הארץ׃');
    expect(hebrewDisplay('עַל־פְּנֵ֣י', { accents: false, vowels: false })).toBe('על־פני');
  });
});

describe('Greek comparison keys', () => {
  it('ignores accents, breathings, case, final sigma and punctuation', () => {
    expect(greekKey('Ἰησοῦς,')).toBe(greekKey('ιησους'));
    expect(greekKey('λόγος·')).toBe('λογοσ');
  });
  it('treats movable nu and οὕτω(ς) as the same word', () => {
    expect(sameGreekWord(greekKey('ἐστίν'), greekKey('ἐστι'))).toBe(true);
    expect(sameGreekWord(greekKey('εἶπεν'), greekKey('εἶπε'))).toBe(true);
    expect(sameGreekWord(greekKey('οὕτως'), greekKey('οὕτω'))).toBe(true);
    expect(sameGreekWord(greekKey('τόν'), greekKey('τό'))).toBe(false);
  });
  it('keeps elided words whole', () => {
    expect(greekWords('k', 'ἀλλ᾽ ἐν τῷ ὕδατι').map((w) => w.key)).toEqual(['αλλ', 'εν', 'τω', 'υδατι']);
  });
});

describe('diffGreek', () => {
  const w = (text: string, key = 'v') => greekWords(key, text);
  it('finds nothing between equal texts with other accents and punctuation', () => {
    const d = diffGreek(w('Ἐν ἀρχῇ ἦν ὁ λόγος,'), w('ἐν ἀρχη ην ο λογοσ'));
    expect(d.a.size + d.b.size).toBe(0);
  });
  it('marks the Johannine Comma as an addition of the TR', () => {
    const tr = 'ὅτι τρεῖς εἰσιν οἱ μαρτυροῦντες ἐν τῷ οὐρανῷ, ὁ πατήρ, ὁ λόγος, καὶ τὸ ἅγιον πνεῦμα';
    const na = 'ὅτι τρεῖς εἰσιν οἱ μαρτυροῦντες';
    const d = diffGreek(w(tr, 'tr'), w(na, 'na'));
    expect(d.b.size).toBe(0);
    expect(d.a.size).toBe(11);
  });
  it('marks substitutions on both sides', () => {
    const d = diffGreek(w('ὁ θεὸς ἐφανερώθη', 'a'), w('ὃς ἐφανερώθη', 'b'));
    expect([...d.a]).toEqual(['a:0', 'a:1']);
    expect([...d.b]).toEqual(['b:0']);
  });
});

describe('diffAgainstBase', () => {
  const columns = [
    { version: 'TR', verses: [{ chapter: 5, verse: 7, text: 'ὅτι τρεῖς εἰσιν οἱ μαρτυροῦντες ἐν τῷ οὐρανῷ' }] },
    { version: 'NA', verses: [{ chapter: 5, verse: 7, text: 'ὅτι τρεῖς εἰσιν οἱ μαρτυροῦντες,' }] },
    { version: 'RP', verses: [{ chapter: 5, verse: 7, text: 'Ὅτι τρεῖς εἰσιν οἱ μαρτυροῦντες' }] },
  ];
  it('marks in the base what another edition lacks, and counts per edition', () => {
    const d = diffAgainstBase(columns, 'TR');
    expect(d.marks.get('TR')!.size).toBe(3);
    expect(d.counts.get('NA')).toBe(3);
    expect(d.marks.get('NA')!.size).toBe(0);
    const pieces = markedPieces('TR', columns[0]!.verses[0]!, d.marks.get('TR'));
    expect(pieces.filter((p) => p.mark).map((p) => p.text)).toEqual(['ἐν', 'τῷ', 'οὐρανῷ']);
    expect(pieces.map((p) => p.text).join('')).toBe(columns[0]!.verses[0]!.text);
  });
  it('is empty without the base column', () => {
    expect(diffAgainstBase(columns, 'XX').marks.size).toBe(0);
  });
});
