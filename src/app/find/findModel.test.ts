import { describe, expect, it } from 'vitest';
import { findMatches, firstFrom, foldChar, foldText, stepIndex, type FindSegment } from './findModel';

const segs = (...t: (string | [string, true])[]): FindSegment[] => t.map((x) => (typeof x === 'string' ? { text: x } : { text: x[0], breakBefore: true }));
const slice = (s: FindSegment[], m: { startSeg: number; startOff: number; endSeg: number; endOff: number }) =>
  m.startSeg === m.endSeg ? s[m.startSeg]!.text.slice(m.startOff, m.endOff) : `${s[m.startSeg]!.text.slice(m.startOff)}|${s[m.endSeg]!.text.slice(0, m.endOff)}`;

describe('find on page model', () => {
  it('folds case, accents, final sigma, ł and space', () => {
    expect(foldText('  Λόγος  ΘΕΟΣ ')).toBe('λογοσ θεοσ');
    expect(foldText('Łódź')).toBe('lodz');
    expect(foldText('Gött')).toBe('gott');
    expect(foldChar('́')).toBe('');
    expect(foldText('Λόγος', { matchAccents: true, matchCase: true })).toBe('Λόγος');
  });

  it('finds case- and accent-insensitive across text nodes and maps back exactly', () => {
    const s = segs('Ἐν ἀρχῇ ἦν ὁ ', 'λόγος', ', καὶ ὁ λόγος ἦν πρὸς τὸν θεόν');
    const m = findMatches(s, 'logos'.replace(/./g, (c) => ({ l: 'λ', o: 'ο', g: 'γ', s: 'ς' })[c]!));
    expect(m).toHaveLength(2);
    expect(slice(s, m[0]!)).toBe('λόγος');
    expect(slice(s, m[1]!)).toBe('λόγος');
    expect(findMatches(s, 'εν αρχη')).toHaveLength(1);
    // The whole accented word is covered, marks included.
    expect(slice(s, findMatches(s, 'αρχη')[0]!)).toBe('ἀρχῇ');
    expect(slice(s, findMatches(s, 'ο λογος')[0]!)).toBe('ὁ |λόγος');
  });

  it('finds Hebrew without points and cantillation', () => {
    const s = segs('בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים');
    // בראשית contains ברא too.
    expect(findMatches(s, 'ברא')).toHaveLength(2);
    const m = findMatches(s, 'ברא', { wholeWord: true });
    expect(m).toHaveLength(1);
    expect(slice(s, m[0]!)).toBe('בָּרָ֣א');
  });

  it('honours match case, accents and whole words', () => {
    const s = segs('Gott und gott, Götter');
    expect(findMatches(s, 'gott')).toHaveLength(3);
    expect(findMatches(s, 'gott', { matchCase: true })).toHaveLength(1);
    expect(findMatches(s, 'gött', { matchAccents: true })).toHaveLength(1);
    expect(findMatches(s, 'gott', { wholeWord: true })).toHaveLength(2);
  });

  it('puts a space between blocks and collapses white space', () => {
    const s = segs('am Anfang', ['war das Wort', true]);
    expect(findMatches(s, 'anfang war')).toHaveLength(1);
    expect(findMatches(s, 'anfangwar')).toHaveLength(0);
    expect(findMatches(segs('a  \n b'), 'a b')).toHaveLength(1);
    expect(findMatches(s, '   ')).toEqual([]);
  });

  it('keeps marks in the next text node, ignores invisible characters and İ', () => {
    const s = segs('ἀρχη', '\u0342 ἦν');
    const m = findMatches(s, 'αρχη');
    expect(m[0]).toEqual({ startSeg: 0, startOff: 0, endSeg: 1, endOff: 1 });
    expect(findMatches(segs('Gottes\u00ADdienst und \u200Fבָּרָא'), 'gottesdienst')).toHaveLength(1);
    expect(findMatches(segs('\u200Fבָּרָא'), 'ברא')).toHaveLength(1);
    expect(foldText('İstanbul')).toBe('istanbul');
  });

  it('steps and wraps', () => {
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(-1);
    const m = findMatches(segs('x a x', 'a x'), 'x');
    expect(firstFrom(m, 1, 0)).toBe(2);
    expect(firstFrom(m, 9, 0)).toBe(0);
  });
});

describe('find on page model: every text panel (feature 08)', () => {
  it('folds Polish diacritics both ways', () => {
    const s = segs('Zażółć gęślą jaźń. ŁÓDŹ i Łódź.');
    expect(findMatches(s, 'zazolc gesla jazn')).toHaveLength(1);
    expect(findMatches(s, 'łódź')).toHaveLength(2);
    expect(findMatches(s, 'lodz')).toHaveLength(2);
    expect(findMatches(s, 'Łódź', { matchCase: true, matchAccents: true })).toHaveLength(1);
    expect(foldText('ĄĆĘŁŃÓŚŹŻ')).toBe('acelnoszz');
  });

  it('folds Greek accents, breathings, iota subscript, diaeresis and final sigma', () => {
    const s = segs('Ἐν ἀρχῇ ἦν ὁ Λόγος· Ἠσαΐας ', 'λέγει.');
    expect(findMatches(s, 'ΛΟΓΟΣ')).toHaveLength(1);
    expect(findMatches(s, 'ησαιας')).toHaveLength(1);
    expect(slice(s, findMatches(s, 'αρχη')[0]!)).toBe('ἀρχῇ');
    // Across text nodes, the space included.
    expect(slice(s, findMatches(s, 'ησαιας λεγει')[0]!)).toBe('Ἠσαΐας |λέγει');
    expect(findMatches(s, 'αρχη', { matchAccents: true })).toHaveLength(0);
  });

  it('folds Hebrew points, cantillation and maqaf-joined words', () => {
    const s = segs('וַיֹּ֣אמֶר אֱלֹהִ֑ים יְהִ֣י א֑וֹר וַֽיְהִי־אֽוֹר׃');
    expect(findMatches(s, 'אור')).toHaveLength(2);
    expect(findMatches(s, 'אלהים')).toHaveLength(1);
    expect(findMatches(s, 'אור', { matchAccents: true })).toHaveLength(0);
  });

  it('counts across many blocks and wraps both ways', () => {
    const s = Array.from({ length: 30 }, (_, i): FindSegment => ({ text: `Vers ${i} Gott`, breakBefore: i > 0 }));
    const m = findMatches(s, 'gott');
    expect(m).toHaveLength(30);
    let i = -1;
    for (let k = 0; k < 30; k += 1) i = stepIndex(i, m.length, 1);
    expect(i).toBe(29);
    expect(stepIndex(i, m.length, 1)).toBe(0);
    expect(stepIndex(0, m.length, -1)).toBe(29);
    // Blocks are separated: "Gott Vers" spans two blocks with the assumed space.
    expect(findMatches(s, 'gott vers')).toHaveLength(29);
  });
});
