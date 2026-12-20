// @vitest-environment happy-dom
/**
 * Release check: Bible references and edition titles in every UI language (DE, EN, PL).
 *
 * One verse (John 17:3) and one range (Romans 8:28–30) go through every formatter that shows a
 * reference: reader and rail labels, document titles, the context menu, the palette, plans, the
 * preaching log, the quick lookup, slides and their generators, and the Live Studio's verse layers,
 * run sheet and history. Each runs for an edition in every UI language, an edition in another
 * language (Greek) and no edition.
 *
 * The expected forms are facts of the three book tables. German uses Luther's short forms with a
 * comma ("Joh 17,3", "Röm 8,28"). English uses a colon ("John 17:3", "Rom 8:28"). Polish uses the
 * Biblia Tysiąclecia forms with a comma ("J 17,3", "Rz 8,28").
 *
 * The rule for editions: a German, English or Polish edition takes its own forms; any other
 * edition, or none, takes those of the UI language. A Polish edition never gets German forms. That
 * was the fault on the 1.0.0 store screenshots: "Joh 17,3" in the Polish Live Studio and on slides
 * of the Biblia Gdańska.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerseRow, VersionInfo } from '../ipc/api';

const rows = vi.hoisted(() => ({ list: [] as VerseRow[] }));
vi.mock('../ipc/api', async (orig) => {
  const real = await orig<typeof import('../ipc/api')>();
  return {
    ...real,
    api: {
      ...real.api,
      getChapter: vi.fn(async (_v: string, book: number, chapter: number) => rows.list.filter((r) => r.book === book && r.chapter === chapter)),
      slidesHeadings: vi.fn(async () => []),
    },
  };
});

const { formatReference, referenceLang } = await import('../core/bibleref');
const { useLinks, useSettings } = await import('./store');
const { rangeLabel } = await import('./docTitle');
const { refText } = await import('./contextmenu/common');
const { currentPassageText } = await import('./actions');
const { refOf } = await import('./userData');
const { refLabel } = await import('../panels/work/refs');
const { readingLabel } = await import('../panels/plans/plans');
const { passageLabel: preachingLabel } = await import('../panels/preachinglog/chapters');
const { passageLabel: quickLabel } = await import('../quick/resolve');
const { passagesLabel } = await import('../panels/bookbuilder/model');
const { refLang, loadPassage } = await import('../panels/slides/build');
const { formatRange, verseSlides, parsePassages, parseOutline } = await import('../panels/slides/deck');
const { compareRows } = await import('../panels/slides/generators');
const { loadPages, passageLabel: livePassageLabel } = await import('../live/verses');
const { editionTitle, EDITION_TITLES } = await import('../core/originalText');

type Ui = 'de' | 'en' | 'pl';
const UI: readonly Ui[] = ['de', 'en', 'pl'];

const JOHN_17_3 = 43_017_003;
const ROM_8_28 = 45_008_028;
const ROM_8_30 = 45_008_030;

/** Independent expectations per reference language. */
const SHORT: Record<Ui, { verse: string; range: string }> = {
  de: { verse: 'Joh 17,3', range: 'Röm 8,28-30' },
  en: { verse: 'John 17:3', range: 'Rom 8:28-30' },
  pl: { verse: 'J 17,3', range: 'Rz 8,28-30' },
};
const LONG: Record<Ui, string> = { de: 'Johannes 17,3', en: 'John 17:3', pl: 'Ewangelia według św. Jana 17,3' };
const dash = (s: string) => s.replace('-', '–');

/** Editions by language: the UI languages, a Greek edition and none. */
const EDITIONS: { name: string; edition: Pick<VersionInfo, 'code' | 'lang' | 'title' | 'protected'> | undefined; lang: Ui | null }[] = [
  { name: 'German (LUT1912)', edition: { code: 'LUT1912', lang: 'de', title: 'Lutherbibel 1912', protected: false }, lang: 'de' },
  { name: 'English (KJV)', edition: { code: 'KJV', lang: 'en', title: 'King James Version (1769)', protected: false }, lang: 'en' },
  { name: 'Polish (PLBG)', edition: { code: 'PLBG', lang: 'pl', title: 'Biblia Gdańska (1632, wydanie z 1881 r.)', protected: false }, lang: 'pl' },
  { name: 'Greek (NES1904)', edition: { code: 'NES1904', lang: 'grc', title: 'Nestle 1904', protected: false }, lang: null },
  { name: 'none', edition: undefined, lang: null },
];

const version = (e: Pick<VersionInfo, 'code' | 'lang' | 'title' | 'protected'>): VersionInfo => ({ ...e, license: '', attribution: '', testaments: ['OT', 'NT'], module: false, short: '' });
const row = (canonId: number, text: string): VerseRow => ({ book: Math.floor(canonId / 1_000_000), chapter: Math.floor(canonId / 1000) % 1000, verse: canonId % 1000, canonId, text, tokensJson: '' });

beforeEach(() => {
  rows.list = [row(JOHN_17_3, 'verse text'), row(ROM_8_28, 'a'), row(45_008_029, 'b'), row(ROM_8_30, 'c')];
});
afterEach(() => useSettings.setState({ uiLang: 'en' }));

describe('the UI language decides where nothing else does', () => {
  it.each(UI)('UI %s: labels of the reader, rail, documents, menus, palette, plans, log and quick lookup', (ui) => {
    useSettings.setState({ uiLang: ui });
    const want = SHORT[ui];
    expect(formatReference(JOHN_17_3, undefined, ui, 'short')).toBe(want.verse);
    expect(rangeLabel({ canonFrom: ROM_8_28, canonTo: ROM_8_30 }, ui)).toBe(want.range);
    expect(refLabel(JOHN_17_3, JOHN_17_3, ui)).toBe(want.verse);
    expect(refText(ROM_8_28, ROM_8_30)).toBe(dash(want.range));
    expect(refOf(JOHN_17_3, JOHN_17_3, ui)).toBe(want.verse);
    expect(readingLabel([ROM_8_28, ROM_8_30], ui)).toBe(want.range);
    expect(quickLabel(JOHN_17_3, JOHN_17_3, ui)).toBe(want.verse);
    expect(passagesLabel([{ from: JOHN_17_3, to: JOHN_17_3 }], ui)).toBe(want.verse);
    expect(preachingLabel([JOHN_17_3, JOHN_17_3], ui)).toBe(LONG[ui]);
    // The palette's "Share …" and "New slide deck" read this text back in the same UI language.
    useLinks.getState().setPassage('A', { book: 43, chapter: 17, verse: 3 });
    expect(currentPassageText()).toBe(want.verse);
    expect(parsePassages(currentPassageText(), refLang(undefined, ui), ui)).toEqual([{ book: 43, chapterFrom: 17, verseFrom: 3, chapterTo: 17, verseTo: 3 }]);
  });
});

describe('verses of an edition: its own forms for DE/EN/PL, the UI language for the rest', () => {
  for (const ui of UI) {
    for (const { name, edition, lang } of EDITIONS) {
      const want = SHORT[lang ?? ui];
      it(`UI ${ui}, edition ${name}: slides, compare rows and the Live Studio say ${want.verse}`, async () => {
        useSettings.setState({ uiLang: ui });
        expect(referenceLang(edition?.lang, ui)).toBe(lang ?? ui);
        expect(refLang(edition)).toBe(lang ?? ui);
        const range = { book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 8, verseTo: 30 };
        expect(formatRange(range, refLang(edition), 'short')).toBe(dash(want.range));
        // Run sheet, "Recently shown", the remote's labels.
        expect(livePassageLabel([range], edition)).toBe(dash(want.range));
        const cols = [{ version: 'X', edition: 'X', protected: false, verses: [{ ...row(JOHN_17_3, 't'), book: 43 }] }];
        expect(compareRows(cols, refLang(edition)).map((r) => r.reference)).toEqual([want.verse]);
        if (!edition) return;
        // Slides of a passage (loaded like every "presentation from …" entry point).
        const john = { book: 43, chapterFrom: 17, verseFrom: 3, chapterTo: 17, verseTo: 3 };
        const passage = await loadPassage(john, version(edition));
        expect(verseSlides(passage).map((s) => s.reference)).toEqual([want.verse]);
        // The Live Studio's verse layer (cue from the reader or typed in the verse box).
        const pages = await loadPages([john], version(edition));
        expect(pages.map((p) => p.reference)).toEqual([want.verse]);
      });
    }
  }
});

describe('outlines read back the forms they were written in', () => {
  it.each(UI)('UI %s: a Polish edition outline with "J 17,3" is a passage, not a point', (ui) => {
    const doc = parseOutline('## Modlitwa\nJ 17,3\nRz 8,28-30', 'pl');
    expect(doc.sections[0]?.entries).toEqual([
      { kind: 'passage', query: 'J 17,3' },
      { kind: 'passage', query: 'Rz 8,28-30' },
    ]);
    expect(parsePassages('J 17,3', 'pl', ui)).toEqual([{ book: 43, chapterFrom: 17, verseFrom: 3, chapterTo: 17, verseTo: 3 }]);
  });
});

describe('edition titles', () => {
  /** Words of the German package titles that must not show in an English or Polish UI. */
  const GERMAN = /Ausgabe|Übersetzung|unrevidiert|[Gg]riechisch|[Ee]nglisch|Das Neue Testament|Lutherbibel/;

  it('every listed edition has a title in DE, EN and PL, without German words in EN and PL', () => {
    expect(Object.keys(EDITION_TITLES)).toEqual(expect.arrayContaining(['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG', 'RNT1630', 'M_LXXG', 'M_LXXE']));
    for (const [code, t] of Object.entries(EDITION_TITLES)) {
      for (const ui of UI) expect(t[ui]?.trim(), `${code} ${ui}`).toBeTruthy();
      expect(t.en, code).not.toMatch(GERMAN);
      expect(t.pl, code).not.toMatch(GERMAN);
    }
  });

  it('replace the stored package title in the UI language', () => {
    const stored = 'Biblia Gdańska (1632, Ausgabe 1881)';
    expect(editionTitle('PLBG', stored, 'pl')).toBe('Biblia Gdańska (1632, wydanie z 1881 r.)');
    expect(editionTitle('PLBG', stored, 'en')).toBe('Biblia Gdańska (1632, 1881 edition)');
    expect(editionTitle('PLBG', stored, 'de')).toBe(stored);
    expect(editionTitle('LSG', 'Louis Segond 1910', 'pl')).toBe('Louis Segond 1910');
  });
});
