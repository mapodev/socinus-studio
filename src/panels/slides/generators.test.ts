import { describe, expect, it } from 'vitest';
import { exportSources, resplitVerses, splitLongText, verseTextForPart, type QuoteSlide, type Slide, type VerseSlide } from './deck';
import { dossierById, dossierGroups, dossiers, dossiersAt, findDossiers } from './dossiers';
import {
  compareRows,
  deckFromComparison,
  deckFromDossier,
  deckFromGuide,
  deckFromRange,
  deckFromSearch,
  deckFromTopicPath,
  deckFromVerseList,
  deckFromWordStudy,
  fitToGuard,
  GUARD_MAX_FRAMES,
  GUARD_QUOTE_CHARS,
  GUARD_RNT_CHARS,
  GUARD_RNT_VERSES,
  GUARD_TOTAL_CHARS,
  MAX_DECK_QUOTES,
  planQuotes,
  QUOTE_WINDOW,
  verseSlidesOf,
  type QuoteInput,
} from './generators';
import { slideTheme, THEME_IDS } from './themes';
import { ctx, ESTHER8_9, JOHN3_KJV, JOHN3_LUT, JOHN3_ROWS } from './testing/samples';

const XREFS = [
  { sourceCanon: 43003016, targetFrom: 45005008, targetTo: 45005008 },
  { sourceCanon: 43003016, targetFrom: 62004009, targetTo: 62004010 },
  { sourceCanon: 43003019, targetFrom: 43001005, targetTo: 43001005 },
];

function quote(i: number, section = 7, work = 3, len = 300): QuoteInput {
  return { workId: work, blockId: 100 + i, sectionId: section, start: i * 1000, end: i * 1000 + len, author: 'Fausto Sozzini', workTitle: 'De Jesu Christo Servatore', sectionTitle: 'Pars I' };
}

describe('deckFromRange (John 3:16–21, Luther 1912)', () => {
  const slides = deckFromRange(JOHN3_LUT, XREFS, ctx());

  it('builds title, one quiet slide per verse, cross references and closing', () => {
    expect(slides.map((s) => s.kind)).toEqual(['title', 'verse', 'verse', 'verse', 'verse', 'verse', 'verse', 'outline', 'closing']);
    const head = slides[0]!;
    expect(head.kind === 'title' && head.title).toBe('Johannes 3,16–21');
    const verses = verseSlidesOf(slides);
    expect(verses.map((v) => v.verseLabel)).toEqual(['16', '17', '18', '19', '20', '21']);
    expect(verses.every((v) => v.quiet === true)).toBe(true);
    expect(verses[0]!.text).toBe(JOHN3_ROWS.LUT1912[0]!.text);
    const closing = slides.at(-1)!;
    expect(closing.kind === 'closing' && closing.url).toBe('https://socinianism.com/');
  });

  it('fills speaker notes with reference, edition and cross references', () => {
    const v16 = verseSlidesOf(slides)[0]!;
    expect(v16.notes).toContain('Joh 3,16');
    expect(v16.notes).toContain('Lutherbibel 1912');
    expect(v16.notes).toMatch(/Querverweise: Röm 5,8; 1Joh 4,9–10/);
    expect(verseSlidesOf(slides)[3]!.notes).toContain('Joh 1,5');
    const x = slides.find((s) => s.kind === 'outline');
    expect(x?.kind === 'outline' && x.items).toEqual(['Röm 5,8', '1Joh 4,9–10', 'Joh 1,5']);
  });

  it('uses verse+reference slides for one or two verses', () => {
    const one = deckFromRange({ ...JOHN3_LUT, verses: JOHN3_LUT.verses.slice(0, 1), range: { ...JOHN3_LUT.range, verseTo: 16 } }, [], ctx());
    expect(verseSlidesOf(one)[0]!.quiet).toBeUndefined();
  });
});

describe('splitting long verses', () => {
  it('splits by the theme limit at sentence or word boundaries and restores each part', () => {
    for (const id of THEME_IDS) {
      const max = slideTheme(id).maxVerseChars;
      const slides = verseSlidesOf(deckFromRange(ESTHER8_9, [], ctx(max)));
      const full = ESTHER8_9.verses[0]!.text;
      expect(slides.length, id).toBe(splitLongText(full, max).length);
      expect(slides.length, id).toBeGreaterThan(1);
      for (const s of slides) {
        expect(s.text.length, id).toBeLessThanOrEqual(max + 1);
        expect(s.part?.count).toBe(slides.length);
        expect(verseTextForPart(full, s.part, s.splitAt), id).toBe(s.text);
      }
      expect(slides.map((s) => s.text).join(' ')).toBe(full.replace(/\s+/g, ' '));
    }
  });

  it('re-splits a deck when the theme changes and keeps other slides', () => {
    const minimal = deckFromRange(ESTHER8_9, [], ctx(slideTheme('minimal').maxVerseChars));
    const kontrast = slideTheme('kontrast').maxVerseChars;
    let n = 0;
    const re = resplitVerses(minimal, kontrast, () => `r${++n}`);
    const verses = verseSlidesOf(re);
    expect(verses.length).toBe(splitLongText(ESTHER8_9.verses[0]!.text, kontrast).length);
    expect(verses.every((v) => v.text.length <= kontrast + 1)).toBe(true);
    expect(re[0]).toEqual(minimal[0]);
    expect(re.at(-1)).toEqual(minimal.at(-1));
    // Back to the wider limit merges the parts again.
    const back = verseSlidesOf(resplitVerses(re, slideTheme('minimal').maxVerseChars, () => `b${++n}`));
    expect(back.map((v) => v.text)).toEqual(verseSlidesOf(minimal).map((v) => v.text));
  });
});

describe('other generators', () => {
  it('verse list and search', () => {
    const list = deckFromVerseList('', [JOHN3_LUT, JOHN3_KJV], [], ctx());
    expect(list[0]!.kind === 'title' && list[0]!.subtitle).toBe('Lutherbibel 1912 · King James Version (1769)');
    expect(verseSlidesOf(list)).toHaveLength(12);
    expect(verseSlidesOf(list).every((v) => !v.quiet)).toBe(true);
    const search = deckFromSearch('Licht', 73, [JOHN3_LUT], [], ctx());
    expect(search[0]!.kind === 'title' && search[0]!.title).toBe('Suche: Licht');
    expect(search[0]!.kind === 'title' && search[0]!.subtitle).toBe('73 Treffer, die ersten 1');
  });

  it('comparison aligns editions by canon ID', () => {
    const rows = compareRows(
      [
        { version: 'LUT1912', edition: 'Lutherbibel 1912', protected: false, verses: JOHN3_ROWS.LUT1912 },
        { version: 'KJV', edition: 'King James Version (1769)', protected: false, verses: JOHN3_ROWS.KJV.slice(1) },
      ],
      'de',
    );
    expect(rows).toHaveLength(6);
    expect(rows[0]!.columns).toHaveLength(1);
    expect(rows[1]!.columns.map((c) => c.text)).toEqual([JOHN3_ROWS.LUT1912[1]!.text, JOHN3_ROWS.KJV[1]!.text]);
    const deck = deckFromComparison('Joh 3,16–21', rows, ctx());
    // Rows with a single edition are no comparison.
    expect(deck.filter((s) => s.kind === 'compare')).toHaveLength(5);
    expect(deck[0]!.kind === 'title' && deck[0]!.subtitle).toBe('Vergleich · Lutherbibel 1912 · King James Version (1769)');
  });

  it('dossier (real dispute data) with question, passage, comparison and bounded quotes', () => {
    const d = dossierById('john-3-16', 'de') ?? dossiersAt(43003016, 43003016, 'de')[0] ?? dossiers('de')[0]!;
    const rows = compareRows(
      [
        { version: 'LUT1912', edition: 'Lutherbibel 1912', protected: false, verses: JOHN3_ROWS.LUT1912 },
        { version: 'KJV', edition: 'King James Version (1769)', protected: false, verses: JOHN3_ROWS.KJV },
      ],
      'de',
    );
    const quotes = [quote(1), quote(2), quote(3), quote(4), quote(5, 8)];
    const slides = deckFromDossier({ title: d.title, label: d.label, groupTitle: 'G', question: d.question, passage: JOHN3_LUT, compare: rows, quotes, xrefs: XREFS }, ctx());
    expect(slides[0]!.kind === 'title' && slides[0]!.title).toBe(d.title);
    expect(slides[1]!.kind === 'section' && slides[1]!.subtitle).toBe(d.question);
    expect(slides.filter((s) => s.kind === 'compare')).toHaveLength(3);
    const q = slides.filter((s): s is QuoteSlide => s.kind === 'quote');
    // All five quotes (four from one section, one from another) fit the guard's per-section limit.
    expect(q).toHaveLength(5);
    expect(q.every((s) => s.text === '')).toBe(true);
    expect(q[0]!.notes).toBe('Fausto Sozzini · De Jesu Christo Servatore · Pars I');
  });

  it('topic path, word study and passage guide', () => {
    const group = dossierGroups('de')[0]!;
    const path = deckFromTopicPath(group.title, group.dossiers.slice(0, 3).map((d) => ({ title: d.title, label: d.label, question: d.question, passage: JOHN3_LUT })), ctx());
    expect(path.filter((s) => s.kind === 'section').map((s) => s.kind === 'section' && s.number)).toEqual(['1', '2', '3']);
    expect(verseSlidesOf(path)).toHaveLength(9);

    const word = { testament: 'NT' as const, number: 26, lemma: 'ἀγάπη', translit: 'agápē', gloss: 'love', definition: '<b>love, goodwill</b>', reference: '' };
    const study = deckFromWordStudy({ word, total: 116, verseCount: 106, renderings: [{ key: 'Liebe', n: 110 }, { key: 'Liebesmahl', n: 1 }], renderingEdition: 'LUT1912', verses: [JOHN3_LUT] }, ctx());
    expect(study.map((s) => s.kind).slice(0, 4)).toEqual(['title', 'word', 'outline', 'section']);
    expect(study[1]!.notes).toContain('116× in 106 Versen');

    const guide = deckFromGuide({ passage: JOHN3_LUT, keywords: [word], xrefs: XREFS, quotes: [quote(1)] }, ctx());
    expect(guide.map((s) => s.kind)).toContain('word');
    expect(guide.filter((s) => s.kind === 'quote')).toHaveLength(1);
    expect(guide.at(-1)!.kind).toBe('closing');
  });
});

describe('dispute dossiers', () => {
  it('reads all 63 dossiers in 8 groups in three languages', () => {
    expect(dossiers('de')).toHaveLength(63);
    expect(dossierGroups('pl')).toHaveLength(8);
    expect(dossierGroups('en').reduce((n, g) => n + g.dossiers.length, 0)).toBe(63);
    for (const d of dossiers('en')) {
      expect(d.title).not.toBe('');
      expect(d.canonFrom).toBeLessThanOrEqual(d.canonTo);
    }
    expect(dossiersAt(43001001, 43001018, 'de').length).toBeGreaterThan(0);
    expect(findDossiers('Logos', 'de').length + findDossiers('Wort', 'de').length).toBeGreaterThan(0);
  });
});

describe('guard limits of generated decks', () => {
  it('plans quotes from several sections, bounded per quote, per section and in total', () => {
    const long = [quote(1, 7, 3, 2000), quote(2, 7, 3, 2000), quote(3, 7, 3, 2000), quote(4, 9, 3, 100), quote(5, 7, 4, 100)];
    const plan = planQuotes(long);
    expect(plan.map((q) => q.blockId)).toEqual([101, 102, 104, 105]);
    expect(plan.every((q) => q.end - q.start <= QUOTE_WINDOW)).toBe(true);
    const section7 = plan.filter((q) => q.workId === 3 && q.sectionId === 7);
    expect(section7.reduce((n, q) => n + q.end - q.start, 0)).toBeLessThanOrEqual(GUARD_QUOTE_CHARS);
    expect(plan.length).toBeLessThanOrEqual(MAX_DECK_QUOTES);
    // Many candidates from many works: capped at MAX_DECK_QUOTES (or the caller's maximum).
    const many = Array.from({ length: 20 }, (_, i) => quote(i, i, 100 + i));
    expect(planQuotes(many)).toHaveLength(MAX_DECK_QUOTES);
    expect(planQuotes(many, 50)).toHaveLength(20);
  });

  it('keeps only what the export guard allows in one action', () => {
    let n = 0;
    const id = () => `g${++n}`;
    const rnt = (chapter: number, count: number, len = 80): VerseSlide[] =>
      Array.from({ length: count }, (_, i) => ({
        id: id(),
        kind: 'verse',
        notes: '',
        text: 'x'.repeat(len),
        reference: `Röm ${chapter},${i + 1}`,
        edition: 'Rakower NT',
        verseLabel: String(i + 1),
        source: { version: 'RNT1630', canonIds: [45000000 + chapter * 1000 + i + 1], book: 45, chapter, verse: i + 1 },
        part: null,
        protected: true,
      }));
    const quoteSlide = (q: QuoteInput): Slide => ({ id: id(), kind: 'quote', notes: '', text: '', author: '', work: '', quote: { workId: q.workId, blockId: q.blockId, start: q.start, end: q.end } });
    const free = deckFromRange(JOHN3_LUT, [], ctx());
    const deck: Slide[] = [...free, ...rnt(8, 15), ...rnt(9, 2), quoteSlide(quote(1))];
    const fitted = fitToGuard(deck, () => 7);
    const kept = verseSlidesOf(fitted).filter((v) => v.protected);
    // Romans 8 hits the chapter limit; Romans 9 and the quote are further frames and stay.
    const rom8 = kept.filter((v) => v.source.chapter === 8);
    expect(rom8).toHaveLength(GUARD_RNT_VERSES);
    expect(rom8.reduce((c, v) => c + v.text.length, 0)).toBeLessThanOrEqual(GUARD_RNT_CHARS);
    expect(kept.filter((v) => v.source.chapter === 9)).toHaveLength(2);
    expect(fitted.filter((s) => s.kind === 'quote')).toHaveLength(1);
    // Free slides all stay.
    expect(fitted.filter((s) => !(s.kind === 'verse' && s.protected) && s.kind !== 'quote')).toEqual(free);
    // The export sources the guard sees stay inside the limits.
    const rntIds = exportSources(fitted).flatMap((s) => (s.type === 'bible' && s.version === 'RNT1630' ? s.canon_ids : []));
    expect(rntIds).toHaveLength(GUARD_RNT_VERSES + 2);

    // Per section at most GUARD_QUOTE_CHARS: four 300-character quotes fill section 7, a fifth from
    // it is dropped, one from section 8 passes.
    const quotesOnly = fitToGuard(
      [quoteSlide(quote(1)), quoteSlide(quote(2)), quoteSlide(quote(3)), quoteSlide(quote(4)), quoteSlide(quote(6)), quoteSlide(quote(5, 8))],
      (_w, b) => (b === 105 ? 8 : 7),
    );
    expect(quotesOnly.map((s) => (s.kind === 'quote' ? s.quote.blockId : 0))).toEqual([101, 102, 103, 104, 105]);
  });

  it('allows quotes from up to 40 sections and 30,000 characters per export', () => {
    let n = 0;
    const id = () => `f${++n}`;
    const quoteSlide = (q: QuoteInput): Slide => ({ id: id(), kind: 'quote', notes: '', text: '', author: 'A', work: 'W', quote: { workId: q.workId, blockId: q.blockId, start: q.start, end: q.end } });
    // One quote from each of 41 works: the 41st frame is dropped.
    const frames = Array.from({ length: GUARD_MAX_FRAMES + 1 }, (_, i) => quoteSlide(quote(i, 1, 500 + i)));
    const fitted = fitToGuard(frames, () => 1);
    expect(fitted).toHaveLength(GUARD_MAX_FRAMES);
    const last = fitted.at(-1)!;
    expect(last.kind === 'quote' && last.quote.workId).toBe(500 + GUARD_MAX_FRAMES - 1);
    // 40 sections × 1,000 characters = 40,000 asked: the total cap keeps 30.
    const big = Array.from({ length: GUARD_MAX_FRAMES }, (_, i) => quoteSlide(quote(i, i, 3, 1000)));
    expect(fitToGuard(big, (_w, b) => b)).toHaveLength(GUARD_TOTAL_CHARS / 1000);
  });
});
