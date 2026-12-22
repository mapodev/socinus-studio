/**
 * Teaching cards (package S6): quote, word and compare cards keep their text inside the safe area
 * of every slot in 16:9 and 9:16; the quote's attribution comes from the guard and is never cut; a
 * word's lemma is set in its script and direction with the licence line; a comparison sits side by
 * side in a wide box and stacked in a tall one, with the differences against the base marked.
 */
import { describe, expect, it, vi } from 'vitest';
import type { VerseRow, VersionInfo } from '../../../ipc/api';
import { MAX_SLIDE_CHARS } from '../../../panels/slides/deck';
import { CARD_PLACEMENTS, cleanRunItem, type CardPlacement, type RunItem } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { fakeCtx } from '../../sources/bibleFakes';
import { cardDefOf, type CardKind, type TakeContext } from '../cards';
import { clearOf } from '../cardPainter';
import { plainDefinition, sentenceCut, wordEntry, WORD_LICENCE } from '../from/word';
import { inside, safeRect, zonesFor } from '../safe';
import { slotLayout } from '../slots';
import type { CardDrawEnv } from './draw';

const EDITIONS: VersionInfo[] = [
  { code: 'LUT1912', lang: 'de', title: 'Lutherbibel 1912', license: 'PD', attribution: '', protected: false, testaments: ['OT', 'NT'], module: false, short: '' },
  { code: 'RNT1630', lang: 'de', title: 'Rakówer NT 1630', license: 'PD', attribution: '', protected: false, testaments: ['NT'], module: false, short: '' },
  { code: 'KJV', lang: 'en', title: 'King James Version', license: 'PD', attribution: '', protected: false, testaments: ['OT', 'NT'], module: false, short: '' },
  { code: 'U_NIV', lang: 'en', title: 'Imported', license: '?', attribution: '', protected: false, testaments: ['NT'], module: true, short: 'NIV' },
];
const VERSES: Record<string, string[]> = {
  LUT1912: ['Im Anfang war das Wort, und das Wort war bei Gott, und Gott war das Wort.', 'Dasselbe war im Anfang bei Gott.'],
  RNT1630: ['Im anfang war das wort, und das wort war bey Gott, und ein Gott war das wort.', 'Dasselbe war im anfang bey Gott.'],
  KJV: ['In the beginning was the Word, and the Word was with God, and the Word was God.', 'The same was in the beginning with God.'],
  U_NIV: ['In the beginning was the Word.', 'He was with God in the beginning.'],
};
const chapterOf = (code: string, book: number, chapter: number): VerseRow[] =>
  book === 43 && chapter === 1 ? (VERSES[code] ?? []).map((text, i) => ({ book, chapter, verse: i + 1, canonId: 43_001_001 + i, text, tokensJson: '' })) : [];

vi.mock('../../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../../ipc/api')>()),
  api: {
    listVersions: async () => EDITIONS,
    getChapter: async (code: string, book: number, chapter: number) => chapterOf(code, book, chapter),
  },
}));

await import('./quote');
await import('./word');
const { comparePages, sideBySide } = await import('./compare');
const { quotePages, quotePlacement } = await import('./quote');
const { wordPage } = await import('./word');

const FORMATS = [
  { id: 'landscape', base: { w: 1920, h: 1080 } },
  { id: 'portrait', base: { w: 1080, h: 1920 } },
];
const LONG = 'Denn es ist ein Gott und ein Mittler zwischen Gott und den Menschen, nämlich der Mensch Christus Jesus. '.repeat(11);
const QUOTE = { text: LONG.slice(0, 1180), workTitle: 'De Jesu Christo servatore, pars tertia, caput sextum, de satisfactione', author: 'Faustus Socinus Senensis', lang: 'la', truncated: true };
const ctx = (quote = QUOTE): TakeContext => ({
  quote: async () => quote,
  dossier: async () => {
    throw new Error('no dossier');
  },
  run: { list: [], position: null, aired: new Set() },
  t: (k, vars) => (vars ? `${k}:${JSON.stringify(vars)}` : k),
  uiLang: 'de',
  show: {} as never,
});

const WORDS: RunItem[] = [
  wordEntry({ testament: 'NT', strong: 26, lemma: 'ἀγάπη', translit: 'agapē', gloss: 'Liebe', definition: 'Liebe, Zuneigung, Wohlwollen. Ein Liebesmahl der ersten Christen.', translatedNote: '' })!,
  wordEntry({ testament: 'OT', strong: 430, lemma: 'אֱלֹהִים', translit: 'ʼĕlôhîym', gloss: 'Gott, Götter', definition: `${LONG} ${LONG}`, translatedNote: 'deutsche Erklärung maschinell übersetzt' })!,
];
const entries: Record<string, RunItem[]> = {
  quote: [{ id: 'q1', kind: 'quote', workId: 1, blockId: 2, start: null, end: null, author: 'label', work: 'label' }],
  word: WORDS,
  compare: [
    { id: 'c1', kind: 'compare', ranges: [[43001001, 43001002]], editions: ['LUT1912', 'RNT1630', 'KJV'] },
    { id: 'c2', kind: 'compare', ranges: [[43001001, 43001001]], editions: ['KJV', 'U_NIV', 'LUT1912'] },
  ],
};

/** Text boxes of a drawn page in canvas pixels. */
function drawIn(kind: CardKind, page: Record<string, unknown>, placement: CardPlacement, format: (typeof FORMATS)[number]) {
  const layout = { ...slotLayout(placement, format), crop: { l: 0, t: 0, r: 0, b: 0 } };
  const slot = { x: layout.x * format.base.w, y: layout.y * format.base.h, w: layout.w * format.base.w, h: layout.h * format.base.h };
  const box = { w: Math.round(slot.w), h: Math.round(slot.h) };
  const env = { box, layout, format: { ...format, output: format.base }, unit: 1 } as never;
  const draw: CardDrawEnv = { box, unit: 1, style: 'ink', placement, clear: clearOf(env, zonesFor(format)) };
  const { ctx: c, calls } = fakeCtx();
  // Native letter spacing: every piece of text is one `fillText` (not one per character).
  c.letterSpacing = '0px';
  const boxes = (cardDefOf(kind)!.draw(c as never, page, draw) ?? []) as Rect[];
  const texts = calls.filter((x) => x.op === 'fillText').map((x) => String(x.args[0]));
  return { boxes: boxes.map((b) => ({ x: slot.x + (b.x * slot.w) / box.w, y: slot.y + (b.y * slot.h) / box.h, w: (b.w * slot.w) / box.w, h: (b.h * slot.h) / box.h })), slot, texts, calls };
}

describe('teaching cards in every slot', () => {
  for (const format of FORMATS) {
    for (const placement of CARD_PLACEMENTS) {
      it(`${format.id} ${placement}: every line of quote, word and compare cards stays inside the safe area`, async () => {
        const safe = safeRect(format.base, zonesFor(format));
        for (const [kind, list] of Object.entries(entries)) {
          for (const entry of list) {
            const pages = await cardDefOf(kind as CardKind)!.pages(entry as never, ctx());
            expect(pages.length).toBeGreaterThan(0);
            for (const page of pages) {
              const { boxes } = drawIn(kind as CardKind, page, placement, format);
              expect(boxes.length).toBeGreaterThan(0);
              for (const b of boxes) expect(inside(b, safe, 1), `${kind} ${entry.id} ${JSON.stringify(b)} in ${JSON.stringify(safe)}`).toBe(true);
            }
          }
        }
      });
    }
  }
});

describe('quote card', () => {
  it('pages a long quote at sentences, at most MAX_SLIDE_CHARS each, and ends a cut quote with "…"', () => {
    const pages = quotePages(QUOTE);
    expect(pages.length).toBeGreaterThan(3);
    expect(pages.every((p) => p.text.replace(/ …$/, '').length <= MAX_SLIDE_CHARS)).toBe(true);
    expect(pages.map((p) => p.part)).toEqual(pages.map((_, i) => `${i + 1}/${pages.length}`));
    expect(pages.at(-1)!.text.endsWith(' …')).toBe(true);
    expect(pages.slice(0, -1).some((p) => p.text.endsWith('…'))).toBe(false);
    expect(pages.map((p) => p.text.replace(/ …$/, '')).join(' ')).toBe(QUOTE.text.trim());
    expect(quotePages({ ...QUOTE, text: 'Kurz.', truncated: false })).toEqual([{ author: QUOTE.author, work: QUOTE.workTitle, text: 'Kurz.', part: '' }]);
  });

  it("takes author and work from the guard's answer, not from the entry, and is protected", async () => {
    const def = cardDefOf('quote')!;
    const pages = await def.pages({ id: 'q', kind: 'quote', workId: 1, blockId: 2, start: 0, end: 50, author: 'Wrong label', work: 'Wrong label' }, ctx());
    expect(pages[0]).toMatchObject({ author: QUOTE.author, work: QUOTE.workTitle });
    expect(def.protected).toBe(true);
    // The session-log mark uses the labels only, never the text.
    expect(def.mark!({ id: 'q', kind: 'quote', workId: 1, blockId: 2, start: null, end: null, author: 'A', work: 'W' }, null)).toBe('A, W');
  });

  it('refuses with the guard\'s reason and builds nothing', async () => {
    const refusing: TakeContext = { ...ctx(), quote: async () => Promise.reject(new Error('Export limit reached for this hour')) };
    await expect(cardDefOf('quote')!.pages(entries.quote![0] as never, refusing)).rejects.toThrow('Export limit reached for this hour');
  });

  it('chooses a side panel for long or whole-block quotes and a lower third for short ones', () => {
    expect(quotePlacement({ start: null, end: null })).toBe('side');
    expect(quotePlacement({ start: 10, end: 600 })).toBe('side');
    expect(quotePlacement({ start: 10, end: 120 })).toBe('lowerThird');
  });

  it('paints every word of the attribution in every slot and format, also when the quote has to shrink', async () => {
    const pages = await cardDefOf('quote')!.pages(entries.quote![0] as never, ctx({ ...QUOTE, text: LONG.slice(0, 280), truncated: false }));
    for (const format of FORMATS) {
      for (const placement of CARD_PLACEMENTS) {
        const { texts } = drawIn('quote', pages[0]!, placement, format);
        const painted = texts.join(' ');
        for (const word of `${QUOTE.author} ${QUOTE.workTitle}`.split(' ')) expect(painted, `${format.id} ${placement}`).toContain(word.replace(/,$/, ''));
      }
    }
  });

  it('never carries text in the entry: the cleaner drops a text field on a quote', () => {
    const cleaned = cleanRunItem({ id: 'q', kind: 'quote', workId: 1, blockId: 2, start: null, end: null, author: 'A', work: 'W', text: 'PROTECTED' } as never);
    expect(JSON.stringify(cleaned)).not.toContain('PROTECTED');
  });
});

describe('word card', () => {
  it('cuts the meaning at a sentence boundary', () => {
    expect(sentenceCut('Eins. Zwei drei. Vier fünf sechs sieben.', 20)).toBe('Eins. Zwei drei.');
    expect(sentenceCut('Kurz.', 20)).toBe('Kurz.');
    // One long first sentence: cut at a word with "…".
    expect(sentenceCut('Ein sehr langer erster Satz ohne Ende in Sicht', 20)).toBe('Ein sehr langer …');
    const page = wordPage(WORDS[1] as never, 'Wortstudie');
    expect(page.meaning.length).toBeLessThanOrEqual(260);
    expect(page.meaning.endsWith('.')).toBe(true);
  });

  it('builds G26 and H430 with Strong number, script flag and the licence line', () => {
    expect(WORDS[0]).toMatchObject({ kind: 'word', lemma: 'ἀγάπη', hebrew: false, strong: 'G26', translit: 'agapē', gloss: 'Liebe' });
    expect(WORDS[0]).toMatchObject({ licence: `Strong's Dictionary; ${WORD_LICENCE}` });
    expect(WORDS[1]).toMatchObject({ lemma: 'אֱלֹהִים', hebrew: true, strong: 'H430', licence: `Strong's Dictionary (deutsche Erklärung maschinell übersetzt); ${WORD_LICENCE}` });
    expect(wordEntry({ testament: 'NT', strong: 1, lemma: '', translit: null, gloss: null, definition: null, translatedNote: '' })).toBeNull();
    expect(wordPage(WORDS[0] as never, 'Wortstudie').kicker).toBe('Wortstudie · G26');
  });

  it('gives the meaning as plain text: the lexicon markup never reaches the card', () => {
    const html = '<b>ἀγάπη</b>, -ης, ἡ [in LXX for אַהֲבָה;] <b>love, goodwill</b>.<br>Outside of <i>bibl.</i> books rare.<p>Second part.</p>';
    expect(plainDefinition(html)).toBe('ἀγάπη, -ης, ἡ [in LXX for אַהֲבָה;] love, goodwill. Outside of bibl. books rare. Second part.');
    const e = wordEntry({ testament: 'NT', strong: 26, lemma: 'ἀγάπη', translit: 'agapē', gloss: 'love', definition: html, translatedNote: '' })!;
    expect(e.meaning).not.toMatch(/[<>]/);
  });

  it('sets a Hebrew lemma right to left in the Hebrew face and a Greek one left to right, with the licence in every slot', async () => {
    for (const [i, entry] of WORDS.entries()) {
      const [page] = await cardDefOf('word')!.pages(entry as never, ctx());
      for (const format of FORMATS) {
        for (const placement of CARD_PLACEMENTS) {
          const { texts, calls } = drawIn('word', page!, placement, format);
          const painted = texts.join(' ');
          for (const word of (entry as { licence: string }).licence.split(' ')) expect(painted, `${format.id} ${placement}`).toContain(word);
          if (placement === 'lowerThird') continue;
          const lemma = calls.find((x) => x.op === 'fillText' && String(x.args[0]).includes((entry as { lemma: string }).lemma));
          expect(lemma, `${format.id} ${placement}`).toBeDefined();
          // Right to left: the Hebrew lemma ends at the column's right edge, the Greek one starts at its left.
          const kicker = calls.find((x) => x.op === 'fillText' && String(x.args[0]).startsWith('live.content.kind.word'))!;
          if (i === 1) {
            expect(lemma!.font).toContain('Noto Sans Hebrew');
            expect(lemma!.args[1] as number).toBeGreaterThan(kicker.args[1] as number);
          } else {
            expect(lemma!.font).not.toContain('Noto Sans Hebrew');
            expect(lemma!.args[1]).toBe(kicker.args[1]);
          }
        }
      }
    }
  });
});

describe('compare card', () => {
  it('reads the verses of the free editions only, one page per verse, and refuses with fewer than two', async () => {
    const pages = await comparePages(entries.compare![0] as never, ctx().t, 'de', EDITIONS);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.reference).toBe('Joh 1,1');
    expect(pages[0]!.part).toBe('1/2');
    expect(pages[0]!.columns.map((c) => c.code)).toEqual(['LUT1912', 'RNT1630', 'KJV']);
    expect(pages[0]!.columns[2]!.text).toBe(VERSES.KJV![0]);
    // The imported module is left out; two editions are enough.
    const two = await comparePages(entries.compare![1] as never, ctx().t, 'de', EDITIONS);
    expect(two[0]!.columns.map((c) => c.code)).toEqual(['KJV', 'LUT1912']);
    await expect(comparePages({ id: 'c', kind: 'compare', ranges: [[43001001, 43001001]], editions: ['KJV', 'U_NIV'] }, ctx().t, 'de', EDITIONS)).rejects.toThrow('live.content.compareNone');
  });

  it('marks the words that differ from the base in editions of its language', async () => {
    const [page] = await comparePages(entries.compare![0] as never, ctx().t, 'de', EDITIONS);
    const [base, rnt, kjv] = page!.columns;
    expect(base!.marks).toEqual([]);
    const marked = rnt!.marks.map(([s, e]) => rnt!.text.slice(s, e));
    expect(marked).toContain('bey');
    expect(marked).toContain('ein');
    expect(marked).not.toContain('Anfang');
    // Another language without Strong links: no marks; the legend names the base.
    expect(kjv!.marks).toEqual([]);
    expect(page!.legend).toContain('Lutherbibel 1912');
  });

  it('sets the editions side by side in a wide box and stacked in a tall one', async () => {
    const [page] = await comparePages(entries.compare![0] as never, ctx().t, 'de', EDITIONS);
    expect(sideBySide(1600, 700, 3)).toBe(true);
    expect(sideBySide(700, 1400, 3)).toBe(false);
    const labelsAt = (format: (typeof FORMATS)[number]) => {
      const { calls } = drawIn('compare', page!, 'full', format);
      // fillText(text, x, y) of the first word of each edition's label.
      return ['Lutherbibel', 'Rakówer', 'King'].map((l) => {
        const c = calls.find((x) => x.op === 'fillText' && String(x.args[0]) === l)!;
        return { x: c.args[1] as number, y: c.args[2] as number };
      });
    };
    const wide = labelsAt(FORMATS[0]!);
    expect(wide[1]!.y).toBeCloseTo(wide[0]!.y, 0);
    expect(wide[2]!.y).toBeCloseTo(wide[0]!.y, 0);
    expect(wide[1]!.x).toBeGreaterThan(wide[0]!.x);
    expect(wide[2]!.x).toBeGreaterThan(wide[1]!.x);
    const tall = labelsAt(FORMATS[1]!);
    expect(tall[1]!.x).toBeCloseTo(tall[0]!.x, 0);
    expect(tall[1]!.y).toBeGreaterThan(tall[0]!.y);
    expect(tall[2]!.y).toBeGreaterThan(tall[1]!.y);
  });

  it('paints the marked words in the rubric colour', async () => {
    const [page] = await comparePages(entries.compare![0] as never, ctx().t, 'de', EDITIONS);
    const { calls } = drawIn('compare', page!, 'full', FORMATS[0]!);
    const bey = calls.find((x) => x.op === 'fillText' && String(x.args[0]).includes('bey'));
    const war = calls.find((x) => x.op === 'fillText' && String(x.args[0]).startsWith('war'));
    expect(bey!.fillStyle).not.toBe(war!.fillStyle);
  });
});
