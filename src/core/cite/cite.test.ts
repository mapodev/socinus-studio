import { describe, expect, it } from 'vitest';
import { cite, plainOf, verseReference, authorParts, bibKey, editionYear, sentence, rich, type CiteSource, type CiteStyleId, type CiteLang } from './styles';
import { renderCopy, escapeLatex, escapeRtf, escapeMarkdown, tidy, type CopyFormat } from './formats';
import { bibEntry } from './bib';
import { plBookAbbr, PL_BOOK_COUNT } from './plBooks';
import {
  contextLength,
  DEFAULT_ERRATA_ADDRESS,
  ERRATA_COMMENT_MAX,
  ERRATA_CONTEXT_MAX,
  errataFileName,
  errataJson,
  errataMailto,
  errataReport,
  errataSubject,
  errataText,
  MAILTO_MAX,
  validAddress,
  type ErrataInput,
} from './errata';

const kjv: CiteSource = { type: 'verse', canonFrom: 43003016, canonTo: 43003016, edition: { code: 'KJV', title: 'King James Version', lang: 'en' } };
const lut: CiteSource = { type: 'verse', canonFrom: 43003016, canonTo: 43003018, edition: { code: 'LUT1912', title: 'Luther 1912', lang: 'de' } };
const workDe: CiteSource = {
  type: 'work',
  slug: 'ueber-die-obrigkeit',
  lang: 'de',
  title: 'Über die Obrigkeit',
  author: 'Fausto Sozzini',
  section: 'Kapitel 1',
  yearOrig: null,
  revision: '8ad3cac7fbca55d03073c81556b23754085dfd78',
};
const workEn: CiteSource = { ...workDe, lang: 'en', title: 'On the Civil Magistrate', author: 'Faustus Socinus', section: 'Chapter 1' };
const lex: CiteSource = { type: 'lexicon', testament: 'NT', number: 26, lemma: 'ἀγάπη', translit: 'agapē' };

/** Note and in-text form of a source, as plain strings. */
function both(source: CiteSource, style: CiteStyleId, lang: CiteLang): [string, string] {
  const c = cite(source, style, lang);
  return [plainOf(c.note), plainOf(c.inText)];
}

describe('Bible references', () => {
  it('formats per language', () => {
    expect(verseReference(43003016, 43003016, 'en')).toBe('John 3:16');
    expect(verseReference(43003016, 43003018, 'de')).toBe('Joh 3,16–18');
    expect(verseReference(43003016, 43003018, 'de', true)).toBe('Johannes 3,16–18');
    expect(verseReference(43003016, 43003016, 'pl')).toBe('J 3,16');
    expect(verseReference(46013004, 46013007, 'pl')).toBe('1 Kor 13,4–7');
    expect(verseReference(1001001, 1001001, 'pl')).toBe('Rdz 1,1');
    expect(PL_BOOK_COUNT).toBe(66);
    expect(plBookAbbr(66)).toBe('Ap');
    expect(plBookAbbr(67)).toBeNull();
  });
});

describe('citation styles – verses (golden EN/DE)', () => {
  const golden: Record<CiteStyleId, { en: [string, string]; de: [string, string] }> = {
    plain: { en: ['John 3:16, King James Version', '(John 3:16, King James Version)'], de: ['Johannes 3,16–18, Lutherbibel 1912', '(Johannes 3,16–18, Lutherbibel 1912)'] },
    chicago: { en: ['John 3:16 (KJV)', '(John 3:16 KJV)'], de: ['Joh 3,16–18 (LUT)', '(Joh 3,16–18 LUT)'] },
    sbl: { en: ['John 3:16 KJV', '(John 3:16 KJV)'], de: ['Joh 3,16–18 LUT', '(Joh 3,16–18 LUT)'] },
    apa: { en: ['King James Version, 1769, John 3:16', '(King James Version, 1769, John 3:16)'], de: ['Lutherbibel 1912, 1912, Joh 3,16–18', '(Lutherbibel 1912, 1912, Joh 3,16–18)'] },
    mla: { en: ['King James Version, John 3.16', '(King James Version, John 3.16)'], de: ['Lutherbibel 1912, Joh 3,16–18', '(Lutherbibel 1912, Joh 3,16–18)'] },
    din: { en: ['King James Version, John 3:16', '(King James Version, John 3:16)'], de: ['Lutherbibel 1912, Joh 3,16–18', '(Lutherbibel 1912, Joh 3,16–18)'] },
  };
  for (const [style, g] of Object.entries(golden) as [CiteStyleId, (typeof golden)['plain']][]) {
    it(style, () => {
      expect(both(kjv, style, 'en')).toEqual(g.en);
      expect(both(lut, style, 'de')).toEqual(g.de);
      expect(cite(kjv, style, 'en').placement).toBe('inline');
    });
  }
  it('Polish reference part, keys and locators', () => {
    expect(both(kjv, 'chicago', 'pl')).toEqual(['J 3,16 (KJV)', '(J 3,16 KJV)']);
    expect(cite(lut, 'sbl', 'de')).toMatchObject({ key: 'lut1912', locator: 'Joh 3,16–18' });
  });
  it('BSB without its abbreviation in parentheses; years', () => {
    const bsb: CiteSource = { ...kjv, edition: { code: 'BSB', title: 'Berean Standard Bible' } } as CiteSource;
    expect(both(bsb, 'plain', 'en')[0]).toBe('John 3:16, Berean Standard Bible');
    expect(both(bsb, 'apa', 'en')[1]).toBe('(Berean Standard Bible, 2016, John 3:16)');
    expect(editionYear({ code: 'X_SV1917', title: 'Svenska 1917' })).toBe(1917);
    expect(editionYear({ code: 'X', title: 'Unknown' })).toBeNull();
    const unknown: CiteSource = { ...kjv, edition: { code: 'X', title: 'Unknown Bible' } } as CiteSource;
    expect(both(unknown, 'apa', 'de')[0]).toBe('Unknown Bible, o. J., Joh 3,16');
  });
});

describe('citation styles – work quotes (golden DE/EN)', () => {
  const golden: Record<CiteStyleId, { de: [string, string]; en: [string, string] }> = {
    plain: {
      de: ['Fausto Sozzini, Über die Obrigkeit, Kapitel 1; Übersetzung Marcin Poholski', '(Fausto Sozzini, Über die Obrigkeit, Kapitel 1; Übersetzung Marcin Poholski)'],
      en: ['Faustus Socinus, On the Civil Magistrate, Chapter 1; Translation Marcin Poholski', '(Faustus Socinus, On the Civil Magistrate, Chapter 1; Translation Marcin Poholski)'],
    },
    chicago: {
      de: [
        'Fausto Sozzini, Über die Obrigkeit, übers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1',
        'Fausto Sozzini, Über die Obrigkeit, übers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1.',
      ],
      en: [
        'Faustus Socinus, On the Civil Magistrate, trans. Marcin Poholski (Socinus Studio, rev. 8ad3cac), Chapter 1',
        'Faustus Socinus, On the Civil Magistrate, trans. Marcin Poholski (Socinus Studio, rev. 8ad3cac), Chapter 1.',
      ],
    },
    sbl: {
      de: [
        'Fausto Sozzini, Über die Obrigkeit (übers. v. Marcin Poholski; Socinus Studio, Rev. 8ad3cac), Kapitel 1',
        'Fausto Sozzini, Über die Obrigkeit (übers. v. Marcin Poholski; Socinus Studio, Rev. 8ad3cac), Kapitel 1.',
      ],
      en: [
        'Faustus Socinus, On the Civil Magistrate (trans. Marcin Poholski; Socinus Studio, rev. 8ad3cac), Chapter 1',
        'Faustus Socinus, On the Civil Magistrate (trans. Marcin Poholski; Socinus Studio, rev. 8ad3cac), Chapter 1.',
      ],
    },
    apa: { de: ['Sozzini, o. J., Kapitel 1', '(Sozzini, o. J., Kapitel 1)'], en: ['Socinus, n.d., Chapter 1', '(Socinus, n.d., Chapter 1)'] },
    mla: { de: ['Sozzini, Kapitel 1', '(Sozzini, Kapitel 1)'], en: ['Socinus, Chapter 1', '(Socinus, Chapter 1)'] },
    din: {
      de: [
        'Sozzini, Fausto: Über die Obrigkeit. Übers. von Marcin Poholski. Socinus Studio, Rev. 8ad3cac. Kapitel 1',
        'Sozzini, Fausto: Über die Obrigkeit. Übers. von Marcin Poholski. Socinus Studio, Rev. 8ad3cac. Kapitel 1.',
      ],
      en: [
        'Socinus, Faustus: On the Civil Magistrate. Transl. by Marcin Poholski. Socinus Studio, rev. 8ad3cac. Chapter 1',
        'Socinus, Faustus: On the Civil Magistrate. Transl. by Marcin Poholski. Socinus Studio, rev. 8ad3cac. Chapter 1.',
      ],
    },
  };
  for (const [style, g] of Object.entries(golden) as [CiteStyleId, (typeof golden)['plain']][]) {
    it(style, () => {
      expect(both(workDe, style, 'de')).toEqual(g.de);
      expect(both(workEn, style, 'en')).toEqual(g.en);
    });
  }
  it('titles are italic in rich output', () => {
    expect(cite(workDe, 'chicago', 'de').note).toEqual([
      { text: 'Fausto Sozzini, ' },
      { text: 'Über die Obrigkeit', italic: true },
      { text: ', übers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1' },
    ]);
  });
  it('Polish, no author, no revision, original year, section equal to title', () => {
    const pl: CiteSource = { ...workDe, lang: 'pl', title: 'O urzędzie', author: 'Faust Socyn', section: 'Rozdział 1' };
    expect(both(pl, 'din', 'pl')[0]).toBe('Socyn, Faust: O urzędzie. Tłum. Marcin Poholski. Socinus Studio, wer. 8ad3cac. Rozdział 1');
    expect(both(pl, 'apa', 'pl')[1]).toBe('(Socyn, b.d., Rozdział 1)');
    const anon: CiteSource = { ...workEn, author: null, revision: null, yearOrig: 1609, section: 'On the Civil Magistrate' };
    expect(both(anon, 'chicago', 'en')[0]).toBe('On the Civil Magistrate, trans. Marcin Poholski (Socinus Studio)');
    expect(both(anon, 'apa', 'en')[1]).toBe('(On the Civil Magistrate, 1609)');
    expect(cite(anon, 'apa', 'en').note[0]).toEqual({ text: 'On the Civil Magistrate', italic: true });
    expect(cite(anon, 'mla', 'en').locator).toBe('');
  });
});

describe('citation styles – lexicon entries (golden EN/DE)', () => {
  const golden: Record<CiteStyleId, { en: string; de: string }> = {
    plain: { en: 'ἀγάπη (agapē), G26 – STEPBible.org, TBESG, CC BY 4.0', de: 'ἀγάπη (agapē), G26 – STEPBible.org, TBESG, CC BY 4.0' },
    chicago: {
      en: 'Translators Brief lexicon of Extended Strongs for Greek (STEPBible.org, CC BY 4.0), s.v. “ἀγάπη” (G26)',
      de: 'Translators Brief lexicon of Extended Strongs for Greek (STEPBible.org, CC BY 4.0), s. v. „ἀγάπη“ (G26)',
    },
    sbl: { en: 'TBESG, s.v. “ἀγάπη,” G26', de: 'TBESG, s. v. „ἀγάπη“, G26' },
    apa: { en: 'STEPBible.org, n.d., “ἀγάπη”', de: 'STEPBible.org, o. J., „ἀγάπη“' },
    mla: { en: '“ἀγάπη”, G26', de: '„ἀγάπη“, G26' },
    din: {
      en: 'STEPBible.org: Translators Brief lexicon of Extended Strongs for Greek, s.v. “ἀγάπη” (G26)',
      de: 'STEPBible.org: Translators Brief lexicon of Extended Strongs for Greek, s. v. „ἀγάπη“ (G26)',
    },
  };
  for (const [style, g] of Object.entries(golden) as [CiteStyleId, { en: string; de: string }][]) {
    it(style, () => {
      expect(both(lex, style, 'en')[0]).toBe(g.en);
      expect(both(lex, style, 'de')[0]).toBe(g.de);
    });
  }
  it('Hebrew lexicon and missing lemma', () => {
    const h: CiteSource = { type: 'lexicon', testament: 'OT', number: 430, lemma: null, translit: null };
    expect(both(h, 'sbl', 'en')[0]).toBe('TBESH, s.v. “H430,” H430');
    expect(cite(h, 'sbl', 'en')).toMatchObject({ key: 'tbesh', locator: 'H430' });
  });
});

describe('helpers', () => {
  it('authors, keys, sentences', () => {
    expect(authorParts('Fausto Sozzini')).toEqual({ family: 'Sozzini', inverted: 'Sozzini, Fausto' });
    expect(authorParts('Socinus')).toEqual({ family: 'Socinus', inverted: 'Socinus' });
    expect(bibKey('Über die Obrigkeit – Łódź')).toBe('uber-die-obrigkeit-lodz');
    expect(plainOf(sentence(rich('A.')))).toBe('A.');
    expect(plainOf(sentence(rich('A (B)')))).toBe('A (B).');
    expect(tidy(' a \n b  c ')).toBe('a b c');
  });
  it('escapes', () => {
    expect(escapeLatex('50% & $x_1$ #2 {a} ~ ^ \\')).toBe('50\\% \\& \\$x\\_1\\$ \\#2 \\{a\\} \\~{} \\^{} \\textbackslash{}');
    expect(escapeRtf('Ü{}\\\n𝔊')).toBe('\\u220?\\{\\}\\\\\\line \\u-10187?\\u-8950?');
    expect(escapeMarkdown('*a* _b_ [c]')).toBe('\\*a\\* \\_b\\_ \\[c\\]');
  });
});

describe('copy formats (golden)', () => {
  const de = (format: CopyFormat, n?: number) => renderCopy(format, { text: 'Gott ist\neiner.', quoted: true, citation: cite(workDe, 'chicago', 'de'), source: workDe, n });
  const en = (format: CopyFormat, source: CiteSource = kjv, style: CiteStyleId = 'sbl') =>
    renderCopy(format, { text: 'For God so loved the world', quoted: true, citation: cite(source, style, 'en'), source, n: 2 });

  it('cited: inline or own line', () => {
    expect(en('cited').plain).toBe('“For God so loved the world” (John 3:16 KJV)');
    expect(en('cited').html).toBe('<p>“For God so loved the world” (John 3:16 KJV)</p>');
    expect(de('cited').plain).toBe('„Gott ist einer.“\nFausto Sozzini, Über die Obrigkeit, übers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1.');
    expect(de('cited').html).toBe(
      '<p>„Gott ist einer.“<br>Fausto Sozzini, <i>Über die Obrigkeit</i>, übers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1.</p>',
    );
    expect(de('cited').rtf).toBe(
      '{\\rtf1\\ansi\\uc1\\ftnbj \\pard\\plain \\u8222?Gott ist einer.\\u8220?\\line Fausto Sozzini, {\\i \\u220?ber die Obrigkeit}, \\u252?bers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1.\\par}',
    );
  });

  it('Word footnote: RTF, HTML and plain fallback', () => {
    const w = en('word');
    expect(w.plain).toBe('“For God so loved the world”²\n\n² John 3:16 KJV.');
    expect(w.rtf).toBe('{\\rtf1\\ansi\\uc1\\ftnbj \\pard\\plain \\u8220?For God so loved the world\\u8221?{\\super\\chftn}{\\footnote\\pard\\plain{\\super\\chftn} John 3:16 KJV.}\\par}');
    expect(w.html).toContain('mso-special-character:footnote');
    expect(w.html).toContain('<div style="mso-element:footnote" id="ftn1"><p class="MsoFootnoteText">');
    expect(w.html).toContain('</a> John 3:16 KJV.</p></div></div>');
    expect(de('word').html).toContain('<i>Über die Obrigkeit</i>');
  });

  it('LaTeX, biblatex, Markdown', () => {
    expect(de('latex').plain).toBe('„Gott ist einer.“\\footnote{Fausto Sozzini, \\emph{Über die Obrigkeit}, übers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1.}');
    expect(en('latex').plain).toBe('“For God so loved the world”\\footnote{John 3:16 KJV.}');
    expect(de('biblatex').plain).toBe('„Gott ist einer.“\\cite[][Kapitel 1]{ueber-die-obrigkeit-de}');
    expect(en('biblatex').plain).toBe('“For God so loved the world”\\cite[][John 3:16]{kjv}');
    expect(de('markdown', 4).plain).toBe('„Gott ist einer.“[^4]\n\n[^4]: Fausto Sozzini, *Über die Obrigkeit*, übers. v. Marcin Poholski (Socinus Studio, Rev. 8ad3cac), Kapitel 1.');
    expect(en('markdown').plain).toBe('“For God so loved the world”[^2]\n\n[^2]: John 3:16 KJV.');
    // Without a locator biblatex cites the key alone; a lexicon entry is not quoted.
    const anon: CiteSource = { ...workEn, section: null };
    expect(renderCopy('biblatex', { text: 'x', quoted: true, citation: cite(anon, 'chicago', 'en'), source: anon }).plain).toBe('“x”\\cite{ueber-die-obrigkeit-en}');
    expect(renderCopy('cited', { text: 'love', quoted: false, citation: cite(lex, 'apa', 'en'), source: lex }).plain).toBe('love (STEPBible.org, n.d., “ἀγάπη”)');
    expect(renderCopy('latex', { text: '100% & more', quoted: false, citation: cite(lex, 'mla', 'en'), source: lex }).plain).toBe('100\\% \\& more\\footnote{“ἀγάπη”, G26.}');
  });

  it('.bib entries for works, editions and the lexicon', () => {
    expect(de('bibtex').plain).toBe(
      '@book{ueber-die-obrigkeit-de,\n  author = {Sozzini, Fausto},\n  title = {Über die Obrigkeit},\n  translator = {Poholski, Marcin},\n  publisher = {Socinus Studio},\n  version = {8ad3cac},\n  langid = {german},\n}\n',
    );
    expect(bibEntry(kjv, 'en')).toBe('@book{kjv,\n  title = {King James Version},\n  shorttitle = {KJV},\n  date = {1769},\n  langid = {english},\n}\n');
    expect(bibEntry(lut, 'de')).toBe('@book{lut1912,\n  title = {Lutherbibel 1912},\n  shorttitle = {LUT},\n  date = {1912},\n  langid = {german},\n}\n');
    expect(bibEntry(lex, 'en')).toBe(
      '@online{tbesg,\n  title = {Translators Brief lexicon of Extended Strongs for Greek},\n  shorttitle = {TBESG},\n  organization = {STEPBible.org},\n  url = {https://www.stepbible.org},\n  note = {CC BY 4.0},\n}\n',
    );
    const anon: CiteSource = { ...workEn, author: null, revision: null, yearOrig: 1609, title: 'A & B' };
    expect(bibEntry(anon, 'en')).toBe(
      '@book{ueber-die-obrigkeit-en,\n  title = {A \\& B},\n  translator = {Poholski, Marcin},\n  origdate = {1609},\n  publisher = {Socinus Studio},\n  langid = {english},\n}\n',
    );
  });
});

describe('errata reports', () => {
  const input = (over: Partial<ErrataInput> = {}): ErrataInput => ({
    anchor: {
      work: { slug: 'ueber-die-obrigkeit', lang: 'de', title: 'Über die Obrigkeit', author: 'Fausto Sozzini', sourceCommit: '8ad3cac7fbca55d03073c81556b23754085dfd78' },
      section: { id: 12, slug: 'kapitel-1', title: 'Kapitel 1' },
      blockId: 345,
      blockOrdinal: 6,
    },
    context: 'und der Vater ist dieser eine Gott',
    cutBefore: true,
    cutAfter: false,
    start: 20,
    end: 25,
    quoted: ' Vater ',
    fix: 'Vater,',
    comment: 'Komma fehlt.',
    appVersion: '0.1.0',
    createdAt: '2026-12-07T12:00:00.000Z',
    ...over,
  });

  it('report and JSON', () => {
    const r = errataReport(input());
    expect(r).toEqual({
      format: 'socinus-studio-errata',
      version: 1,
      app: 'Socinus Studio 0.1.0',
      createdAt: '2026-12-07T12:00:00.000Z',
      work: { slug: 'ueber-die-obrigkeit', lang: 'de', title: 'Über die Obrigkeit', author: 'Fausto Sozzini', revision: '8ad3cac7fbca55d03073c81556b23754085dfd78' },
      section: { id: 12, slug: 'kapitel-1', title: 'Kapitel 1' },
      block: { id: 345, ordinal: 6 },
      range: { start: 20, end: 25 },
      quoted: 'Vater',
      context: '…und der Vater ist dieser eine Gott',
      proposedFix: 'Vater,',
      comment: 'Komma fehlt.',
    });
    expect(JSON.parse(errataJson(r))).toEqual(r);
    expect(errataFileName(r)).toBe('errata-ueber-die-obrigkeit-de-345');
    expect(errataSubject(r, 'en')).toBe('[Errata] Error report: Über die Obrigkeit (ueber-die-obrigkeit/de, #345)');
  });

  it('context is capped at 200 characters, free fields at their limits', () => {
    const r = errataReport(input({ context: 'x'.repeat(500), cutAfter: true, comment: 'c'.repeat(5000), start: null, end: null }));
    expect(contextLength(r)).toBe(ERRATA_CONTEXT_MAX);
    expect(r.context.startsWith('…') && r.context.endsWith('…')).toBe(true);
    expect(r.comment.length).toBe(ERRATA_COMMENT_MAX);
    expect(r.range).toBeNull();
    // Characters, not UTF-16 units.
    expect(contextLength(errataReport(input({ context: '𝔊'.repeat(300), cutBefore: false })))).toBe(ERRATA_CONTEXT_MAX);
  });

  it('text report (golden DE)', () => {
    expect(errataText(errataReport(input()), 'de')).toBe(
      [
        'Werk: Fausto Sozzini, Über die Obrigkeit (ueber-die-obrigkeit, de)',
        'Abschnitt: Kapitel 1 (kapitel-1)',
        'Absatz: #345 (6, 20–25)',
        'Stand: 8ad3cac7fbca55d03073c81556b23754085dfd78',
        '',
        'Fehlerhafte Stelle: Vater',
        'Kontext: …und der Vater ist dieser eine Gott'.replace('Kontext', 'Zusammenhang'),
        '',
        'Vorschlag: Vater,',
        '',
        'Anmerkung:',
        'Komma fehlt.',
        '',
        'Gesendet aus Socinus Studio 0.1.0, 2026-12-07T12:00:00.000Z',
        '',
      ].join('\n'),
    );
  });

  it('mailto links', () => {
    const r = errataReport(input());
    const url = errataMailto('lektorat@example.org', r, 'en');
    expect(url.startsWith('mailto:lektorat@example.org?subject=%5BErrata%5D%20Error%20report')).toBe(true);
    const body = decodeURIComponent(url.split('&body=')[1] ?? '');
    expect(body).toContain('Wrong text: Vater');
    expect(body).toContain('"format":"socinus-studio-errata"');
    expect(/\s/.test(url)).toBe(false);
    // Invalid address → default; very long comment → JSON dropped, comment shortened, within the limit.
    expect(errataMailto('not an address', r, 'en').startsWith(`mailto:${DEFAULT_ERRATA_ADDRESS}?`)).toBe(true);
    const long = errataMailto(DEFAULT_ERRATA_ADDRESS, errataReport(input({ comment: 'ü '.repeat(1000) })), 'de');
    expect(long.length).toBeLessThanOrEqual(MAILTO_MAX);
    expect(decodeURIComponent(long)).not.toContain('"format"');
    expect(validAddress('errata@socinianism.com')).toBe(true);
    expect(validAddress('a@b.c,d@e.f')).toBe(false);
    expect(validAddress('a@b.c?cc=x@y.z')).toBe(false);
  });
});
