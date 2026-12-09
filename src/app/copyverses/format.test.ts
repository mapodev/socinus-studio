import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, LAYOUTS, referenceText, renderCopyVerses, type CopyOptions, type EditionText, type FormatInput, type PassageText } from './format';

const LUT: Omit<EditionText, 'verses'> = { code: 'LUT1912', title: 'Luther 1912', lang: 'de' };
const KJV: Omit<EditionText, 'verses'> = { code: 'KJV', title: 'King James Version', lang: 'en' };
const PLBG: Omit<EditionText, 'verses'> = { code: 'PLBG', title: 'Biblia Gdańska', lang: 'pl' };

const v = (canonId: number, text: string, heading?: string) => ({ canonId, chapter: Math.floor(canonId / 1000) % 1000, verse: canonId % 1000, text, heading });

const ROM = { from: 45008028, to: 45008030 };
const JOHN = { from: 43003016, to: 43003016 };

const TEXT = {
  LUT1912: {
    rom: [v(45008028, 'Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen,', 'Die Gewißheit des Heils'), v(45008029, 'Denn welche er zuvor ersehen hat,'), v(45008030, 'Welche er aber verordnet hat, die hat er auch berufen;')],
    john: [v(43003016, 'Also hat Gott die Welt geliebt,')],
  },
  KJV: {
    rom: [v(45008028, 'And we know that all things work together for good'), v(45008029, 'For whom he did foreknow,'), v(45008030, 'Moreover whom he did predestinate,')],
    john: [v(43003016, 'For God so loved the world,')],
  },
  PLBG: {
    rom: [v(45008028, 'A wiemy, iż tym, którzy Boga miłują,'), v(45008029, 'Albowiem których przejrzał,'), v(45008030, 'A których przeznaczył,')],
    john: [v(43003016, 'Albowiem tak Bóg umiłował świat,')],
  },
} as const;

function passages(eds: Omit<EditionText, 'verses'>[]): PassageText[] {
  const of = (e: Omit<EditionText, 'verses'>, k: 'rom' | 'john') => ({ ...e, verses: [...TEXT[e.code as keyof typeof TEXT][k]] });
  return [
    { range: ROM, editions: eds.map((e) => of(e, 'rom')) },
    { range: JOHN, editions: eds.map((e) => of(e, 'john')) },
  ];
}

function input(eds: Omit<EditionText, 'verses'>[], o: Partial<CopyOptions> = {}, extra: Partial<FormatInput> = {}): FormatInput {
  return { passages: passages(eds), options: { ...DEFAULT_OPTIONS, ...o }, style: 'plain', citeLang: 'auto', ...extra };
}

describe('renderCopyVerses', () => {
  it('lays out every template in German, English and Polish', () => {
    for (const ed of [LUT, KJV, PLBG]) {
      for (const layout of LAYOUTS) {
        const out = renderCopyVerses(input([ed], { layout, headings: true }));
        expect({ plain: out.plain, html: out.html, rtf: out.rtf }).toMatchSnapshot(`${ed.code} ${layout}`);
      }
    }
  });

  it('running text with verse numbers and the reference after it (quotes open after the first number)', () => {
    const out = renderCopyVerses(input([LUT]));
    expect(out.plain).toBe(
      '28 „Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen, 29 Denn welche er zuvor ersehen hat, 30 Welche er aber verordnet hat, die hat er auch berufen;“ (Röm 8,28–30 LUT)' +
        '\n\n16 „Also hat Gott die Welt geliebt,“ (Joh 3,16 LUT)',
    );
  });

  it('one verse per line in two editions with an SBL citation before (acceptance case)', () => {
    const out = renderCopyVerses(input([LUT, KJV], { layout: 'superscript', refPos: 'before', refForm: 'style', quotes: false }, { style: 'sbl' }));
    // Superscript numbers: Unicode in plain text, <sup> in HTML, \super in RTF.
    expect(out.plain.split('\n\n')[0]).toBe(
      'Röm 8,28–30 LUT\n²⁸Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen, ²⁹Denn welche er zuvor ersehen hat, ³⁰Welche er aber verordnet hat, die hat er auch berufen;',
    );
    expect(out.plain.split('\n\n')[1]).toBe('Romans 8:28–30 KJV\n²⁸And we know that all things work together for good ²⁹For whom he did foreknow, ³⁰Moreover whom he did predestinate,');
    expect(out.html).toContain('<sup>28</sup>Wir wissen');
    expect(out.rtf).toContain('{\\super 28}Wir wissen');
    expect(out.rtf!.startsWith('{\\rtf1')).toBe(true);
  });

  it('one verse per line, interleaved editions', () => {
    const out = renderCopyVerses(input([LUT, KJV], { layout: 'lines', arrange: 'interleaved', quotes: false }));
    expect(out.plain.split('\n\n')[0]).toBe(
      [
        '28 LUT: Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen,',
        'KJV: And we know that all things work together for good',
        '29 LUT: Denn welche er zuvor ersehen hat,',
        'KJV: For whom he did foreknow,',
        '30 LUT: Welche er aber verordnet hat, die hat er auch berufen;',
        'KJV: Moreover whom he did predestinate,',
        'Röm 8,28–30 (LUT, KJV)',
      ].join('\n'),
    );
  });

  it('long references, no numbers, quotation marks per language', () => {
    expect(renderCopyVerses(input([PLBG], { layout: 'plain', refForm: 'long' })).plain.split('\n\n')[1]).toBe('„Albowiem tak Bóg umiłował świat,” (J 3,16, Biblia Gdańska 1632)');
    expect(renderCopyVerses(input([KJV], { layout: 'plain', refForm: 'long' })).plain.split('\n\n')[1]).toBe('“For God so loved the world,” (John 3:16, King James Version)');
    expect(renderCopyVerses(input([KJV], { layout: 'plain', refPos: 'none', quotes: false })).plain).toBe(
      'And we know that all things work together for good For whom he did foreknow, Moreover whom he did predestinate,\n\nFor God so loved the world,',
    );
  });

  it('the reference language can be fixed in the citation settings', () => {
    expect(renderCopyVerses(input([KJV], { refPos: 'before' }, { citeLang: 'de' })).plain.split('\n')[0]).toBe('Röm 8,28–30 (KJV)');
  });

  it('slide paragraphs: one block per verse', () => {
    const out = renderCopyVerses(input([LUT], { layout: 'slides', refPos: 'before', quotes: false }));
    expect(out.plain.split('\n\n').slice(0, 3)).toEqual(['Röm 8,28–30 (LUT)', 'Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen,', 'Denn welche er zuvor ersehen hat,']);
  });

  it('section headings only when asked for', () => {
    expect(renderCopyVerses(input([LUT], { headings: true })).plain.startsWith('Die Gewißheit des Heils\n28 „Wir')).toBe(true);
    expect(renderCopyVerses(input([LUT])).plain).not.toContain('Gewißheit');
  });

  it('numbers a new chapter inside a passage with chapter and verse', () => {
    const p: PassageText = { range: { from: 43003036, to: 43004001 }, editions: [{ ...KJV, verses: [v(43003036, 'He that believeth'), v(43004001, 'When therefore')] }] };
    const out = renderCopyVerses({ passages: [p], options: { ...DEFAULT_OPTIONS, quotes: false, refPos: 'none' }, style: 'plain', citeLang: 'auto' });
    expect(out.plain).toBe('36 He that believeth 4:1 When therefore');
  });

  it('escapes HTML and RTF', () => {
    const p: PassageText = { range: JOHN, editions: [{ ...KJV, verses: [v(43003016, 'a <b> & "c" {d} \\e ł')] }] };
    const out = renderCopyVerses({ passages: [p], options: { ...DEFAULT_OPTIONS, quotes: false, refPos: 'none' }, style: 'plain', citeLang: 'auto' });
    expect(out.html).toBe('<p><b>16 </b>a &lt;b&gt; &amp; &quot;c&quot; {d} \\e ł</p>');
    expect(out.rtf).toContain('{\\b 16 }a <b> & "c" \\{d\\} \\\\e \\u322?\\par');
  });

  it('shows the placeholder of a protected edition not loaded yet', () => {
    const p: PassageText = { range: JOHN, editions: [{ code: 'RNT1630', title: 'Rakower NT', lang: 'de', verses: [], placeholder: '[later]' }] };
    const out = renderCopyVerses({ passages: [p], options: DEFAULT_OPTIONS, style: 'plain', citeLang: 'auto' });
    expect(out.plain).toBe('[later] (Joh 3,16 RNT)');
  });

  it('formats whole chapters without verses', () => {
    expect(referenceText({ from: 43003001, to: 43003036 }, 'de', false)).toBe('Joh 3');
    expect(referenceText({ from: 43003016, to: 43003018 }, 'en', false)).toBe('John 3:16–18');
  });

  it('counts characters and leaves out flavours that are too large', () => {
    const long = 'x'.repeat(200_000);
    const p: PassageText = { range: JOHN, editions: [{ ...KJV, verses: [v(43003016, long)] }] };
    const out = renderCopyVerses({ passages: [p], options: { ...DEFAULT_OPTIONS, refPos: 'none', quotes: false }, style: 'plain', citeLang: 'auto' });
    expect(out.chars).toBe(200_003);
    expect(out.html).toBeUndefined();
    expect(out.rtf).toBeDefined();
  });
});
