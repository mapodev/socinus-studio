import { describe, expect, it } from 'vitest';
import { brandFor, CARD_STYLES, cardColors, cardGeometry, columnWidth, contentHeight, SHARE_FORMATS } from './cardTheme';
import { citationFor, invertAuthor, shareText, CITE_STYLES } from './citeStyles';
import { quoteDirection, quoteRuns } from './hebrew';
import { IMAGE_TEMPLATES, imageGeometry } from './imageTheme';
import { cardFits, estimateStepIndex, fitStep, imageFits, initialStepIndex, quoteStepAt, hasSmallerQuoteStep } from './layout';
import { imageDenial } from './load';
import { nonEmpty, passageReference, superscriptNumber, verseSegments, versesText, type BookNames, type PassageVerse } from './passage';
import { bibleQuote, cardTextOf, composeParts, editionInfo, shorten, wordQuote, workQuote, type PassageSource } from './quote';

const JOHN: BookNames = { nameDe: 'Johannes', nameEn: 'John', abbrDe: 'Joh', abbrEn: 'John', nameLocal: null };
const v = (verse: number, text = `Text ${verse}`, chapter = 3): PassageVerse => ({ book: 43, chapter, verse, text });

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('passage', () => {
  it('formats superscript numbers', () => {
    expect(superscriptNumber(16)).toBe('¹⁶');
    expect(superscriptNumber(0)).toBe('⁰');
  });

  it('a single verse has no number, several have superscripts and gaps are marked', () => {
    expect(versesText([v(16, 'Denn so hat Gott')])).toBe('Denn so hat Gott');
    expect(versesText([v(16, 'A'), v(17, 'B'), v(19, 'C')])).toBe('¹⁶A ¹⁷B … ¹⁹C');
  });

  it('drops empty verses without a dangling number', () => {
    expect(nonEmpty([v(1, 'A'), v(2, '  '), v(3, 'B')])).toHaveLength(2);
    expect(versesText([v(1, 'A'), v(2, ' '), v(3, 'B')])).toBe('¹A … ³B');
  });

  it('references: German and English', () => {
    expect(passageReference(JOHN, [v(16)], 'de')).toBe('Johannes 3,16');
    expect(passageReference(JOHN, [v(16), v(17), v(18)], 'de')).toBe('Johannes 3,16–18');
    expect(passageReference(JOHN, [v(16), v(18)], 'de')).toBe('Johannes 3,16.18');
    expect(passageReference(JOHN, [v(16), v(18), v(19), v(20)], 'en')).toBe('John 3:16, 18–20');
    expect(passageReference(JOHN, [v(16), v(17)], 'en', 'short')).toBe('John 3:16–17');
    expect(passageReference(JOHN, [v(36), v(1, 'x', 4), v(2, 'y', 4)], 'de', 'long', new Map([[3, 36]]))).toBe('Johannes 3,36–4,2');
  });

  it('builds image segments with gaps', () => {
    const s = verseSegments([v(1, 'A'), v(2, 'B'), v(5, 'C')]);
    expect(s.map((x) => [x.verse, x.gap])).toEqual([[1, false], [2, false], [5, true]]);
  });
});

describe('hebrew', () => {
  it('detects direction and strips teamim', () => {
    expect(quoteDirection('בְּרֵאשִׁית')).toBe('rtl');
    expect(quoteDirection('Im Anfang')).toBe('ltr');
    const runs = quoteRuns('Wort באשִׁית֑ Ende');
    expect(runs.map((r) => r.hebrew)).toEqual([false, true, false]);
    expect(runs[1]?.text).not.toContain('֑');
  });
});

describe('quotes and citation styles', () => {
  const source = (code: string, title: string, lang: 'de' | 'en', verses: PassageVerse[]): PassageSource => ({
    names: JOHN,
    verses,
    edition: editionInfo(code, title, lang),
    lang,
  });

  it('standard citation like the app', () => {
    const q = bibleQuote(source('LUT1912', 'Luther', 'de', [v(16, 'Denn so hat Gott die Welt geliebt')]));
    expect(q.citation).toBe('Johannes 3,16 (Lutherbibel 1912)');
    const b = bibleQuote(source('BSB', 'BSB', 'en', [v(16)]));
    expect(b.citation).toBe('John 3:16, Berean Standard Bible (BSB)');
  });

  it('four styles for a Bible passage', () => {
    const q = bibleQuote(source('LUT1912', 'Luther', 'de', [v(16), v(17)]));
    expect(citationFor(q.cite, 'standard')).toBe('Johannes 3,16–17 (Lutherbibel 1912)');
    expect(citationFor(q.cite, 'scholarlyDe')).toBe('Joh 3,16–17 (LUT)');
    expect(citationFor(q.cite, 'sbl')).toBe('John 3:16–17 LUT');
    expect(citationFor(q.cite, 'chicago')).toBe('John 3:16–17 (Lutherbibel 1912)');
  });

  it('protected editions always carry the full source', () => {
    const q = bibleQuote(source('RNT1630', 'RNT', 'de', [v(1)]));
    expect(citationFor(q.cite, 'scholarlyDe')).toContain('Rakower Neues Testament 1630');
    expect(citationFor(q.cite, 'sbl')).toContain('Rakower Neues Testament 1630');
  });

  it('work quotations: styles and quotation marks', () => {
    const q = workQuote({ author: 'Fausto Sozzini', title: 'Über die Obrigkeit', section: 'Kapitel 1', lang: 'de' }, 'Der Text', false);
    expect(shareText(q, 'standard', 'Sozzini Studio')).toBe(
      '„Der Text“\nFausto Sozzini, Über die Obrigkeit, Kapitel 1. Übersetzung Marcin Poholski\n\nGeteilt aus Sozzini Studio',
    );
    expect(citationFor(q.cite, 'scholarlyDe')).toBe('Sozzini, Fausto: Über die Obrigkeit, Kapitel 1, übers. v. Marcin Poholski.');
    expect(citationFor(q.cite, 'sbl')).toContain('trans. Marcin Poholski');
    expect(CITE_STYLES).toHaveLength(4);
    expect(invertAuthor('Fausto Sozzini')).toBe('Sozzini, Fausto');
  });

  it('joins work parts with […] unless adjacent', () => {
    expect(composeParts([{ text: 'A', adjacent: false }, { text: 'B', adjacent: true }, { text: 'C', adjacent: false }])).toBe('A\nB […] C');
  });

  it('word cards carry the STEP license', () => {
    const q = wordQuote({ lang: 'de', testament: 'NT', strong: 26, lemma: 'ἀγάπη', translit: 'agapē', gloss: 'Liebe', definition: 'Liebe, Zuneigung', sources: ["Strong's Dictionary"] });
    expect(q.lemma).toBe(true);
    expect(q.license).toBe('STEPBible.org, CC BY 4.0');
    expect(q.subtitle[0]).toBe('agapē, G26');
    expect(shareText(q, 'standard', 'Socinus Studio')).toContain('Geteilt aus Socinus Studio');
  });

  it('brand follows the UI language', () => {
    expect(brandFor('de')).toBe('Sozzini Studio');
    expect(brandFor('en')).toBe('Socinus Studio');
    expect(brandFor('pl')).toBe('Socinus Studio');
  });

  it('shorten cuts at a word boundary', () => {
    expect(shorten('eins zwei drei vier', 10).endsWith(' …')).toBe(true);
    expect(shorten('kurz', 10)).toBe('kurz');
  });
});

describe('layout', () => {
  const longVerse = 'Denn so hat Gott die Welt geliebt, dass er seinen eingeborenen Sohn gab, damit alle, die an ihn glauben, nicht verloren werden. ';
  const card = (text: string) => ({ text, lemma: false, subtitle: [], body: null, reference: 'Johannes 3,16–18', details: ['Lutherbibel 1912'], license: null });

  it('geometry: steps run from large to small and the column has room', () => {
    for (const f of SHARE_FORMATS) {
      const g = cardGeometry[f];
      const sizes = g.quoteSteps.map((s) => s.fontSize);
      expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
      expect(columnWidth(g)).toBeGreaterThan(600);
      expect(contentHeight(g)).toBeGreaterThan(400);
      const i = imageGeometry[f];
      expect(i.steps.length).toBeGreaterThan(8);
    }
  });

  it('a short text gets a larger step than a long one', () => {
    const short = estimateStepIndex('square', card('Gott ist Liebe.'));
    const long = estimateStepIndex('square', card(longVerse.repeat(3)));
    expect(short).toBeLessThan(long);
    expect(initialStepIndex('square', card('Gott ist Liebe.'))).toBe(Math.max(0, short - 1));
  });

  it('600 characters fit every format; twelve verses do not fit a card', () => {
    for (const f of SHARE_FORMATS) {
      expect(cardFits(f, card(longVerse.repeat(5).slice(0, 600)))).toBe(true);
    }
    expect(cardFits('banner', card(longVerse.repeat(40)))).toBe(false);
  });

  it('a verse image holds 1,000 characters with a long citation in every format', () => {
    const text = longVerse.repeat(9).slice(0, 1000);
    for (const f of SHARE_FORMATS) {
      expect(imageFits(f, { text, citation: 'Johannes 3,16.18–20 · Berean Standard Bible (BSB)', hint: true })).toBe(true);
    }
  });

  it('steps below the table shrink by ten percent and stop at 16', () => {
    const g = cardGeometry.square;
    const last = g.quoteSteps.length - 1;
    expect(quoteStepAt(g, last + 1).fontSize).toBeLessThan(g.quoteSteps[last]?.fontSize ?? 0);
    expect(quoteStepAt(g, last + 30).fontSize).toBe(16);
    expect(hasSmallerQuoteStep(g, last + 30)).toBe(false);
  });

  it('fitStep goes smaller until it fits', () => {
    const r = fitStep(0, 100, (i) => 200 - i * 30, () => true);
    expect(r).toEqual({ index: 4, fitted: true });
    expect(fitStep(0, 10, () => 99, (i) => i < 3)).toEqual({ index: 3, fitted: false });
  });

  it('card text carries the meaning only when asked', () => {
    const q = wordQuote({ lang: 'en', testament: 'OT', strong: 430, lemma: 'אֱלֹהִים', translit: "'elohim", gloss: 'God', definition: null, sources: [] });
    expect(cardTextOf(q, true).body).toBe('God');
    expect(cardTextOf(q, false).body).toBeNull();
  });
});

describe('image rules', () => {
  it('only free verses, at most six, at most 1,000 characters', () => {
    expect(imageDenial([v(1)], true)).toBe('protected');
    expect(imageDenial([v(1, '')], false)).toBe('empty');
    expect(imageDenial([1, 2, 3, 4, 5, 6, 7].map((n) => v(n)), false)).toBe('tooManyVerses');
    expect(imageDenial([v(1, 'x'.repeat(1001))], false)).toBe('tooLong');
    expect(imageDenial([v(1), v(2)], false)).toBeNull();
  });
});

describe('contrast (DESIGN §7)', () => {
  it('card styles: text 7:1, rubric and secondary 4.5:1', () => {
    for (const s of CARD_STYLES) {
      const c = cardColors[s];
      expect(contrast(c.quote, c.ground), `${s} quote`).toBeGreaterThanOrEqual(7);
      expect(contrast(c.rubric, c.ground), `${s} rubric`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.secondary, c.ground), `${s} secondary`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.onBand, c.band), `${s} wordmark`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('verse image templates: text 7:1 against both ends, rubric and secondary 4.5:1', () => {
    for (const t of IMAGE_TEMPLATES) {
      for (const end of [t.from, t.to]) {
        expect(contrast(t.text, end), `${t.id} text`).toBeGreaterThanOrEqual(7);
        expect(contrast(t.rubric, end), `${t.id} rubric`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.secondary, end), `${t.id} secondary`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
