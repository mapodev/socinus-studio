// @vitest-environment happy-dom
/**
 * Word-study report (CW2): the pure model (books of the testament, stacked renderings, bounded
 * works index, excerpt anchors, Markdown) and the report view for G26 and H430 in DE/EN/PL with
 * every section; the Markdown file carries at most 3 excerpts of at most 300 characters, and only
 * what the export guard returned.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { UiLang } from '../../app/i18n';
import type { Anchor, ExportedQuote, KwicRow, WordStudy, WorksResult } from '../../ipc/api';

const wordConcordance = vi.fn();
const wordWorks = vi.fn();
const listWorks = vi.fn();
const pickSaveTarget = vi.fn();
const saveTextFile = vi.fn();
const pdfOpen = vi.fn();
const pdfSave = vi.fn();
const exportQuotes = vi.fn();
const never = () => new Promise(() => undefined);
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object; userApi: object }>();
  const known: Record<string, unknown> = {
    wordConcordance: (...a: unknown[]) => wordConcordance(...a),
    wordWorks: (...a: unknown[]) => wordWorks(...a),
    listWorks: (...a: unknown[]) => listWorks(...a),
    pickSaveTarget: (...a: unknown[]) => pickSaveTarget(...a),
    saveTextFile: (...a: unknown[]) => saveTextFile(...a),
    pdfOpen: (...a: unknown[]) => pdfOpen(...a),
    pdfSave: (...a: unknown[]) => pdfSave(...a),
  };
  const user: Record<string, unknown> = { exportQuotes: (...a: unknown[]) => exportQuotes(...a) };
  return {
    ...real,
    inTauri: () => false,
    api: new Proxy(real.api, { get: (_, k: string) => known[k] ?? never }),
    userApi: new Proxy(real.userApi, { get: (_, k: string) => user[k] ?? never }),
  };
});
vi.mock('../../app/workspaceApi', async (orig) => ({ ...(await orig<object>()), openPanel: () => undefined, openWork: () => undefined }));

const model = await import('./reportModel');
const { default: Report } = await import('./Report');

const study = (testament: 'OT' | 'NT', number: number): WordStudy => ({
  testament,
  number,
  total: 116,
  verses: 106,
  books: testament === 'NT' ? [{ book: 43, n: 7 }, { book: 62, n: 21 }] : [{ book: 1, n: 219 }, { book: 19, n: 365 }],
  renderings: [
    { version: 'LUT1912', wordListOnly: false, total: 116, forms: 4, untranslated: 2, items: [{ key: 'Liebe', n: 100 }, { key: 'Lieb', n: 8 }, { key: 'Liebesmahl', n: 2 }, { key: 'lieb', n: 2 }, { key: 'Liebe,', n: 1 }, { key: 'Gunst', n: 1 }], align: { sicher: 100, kandidat: 10, praefix: 0 } },
    { version: 'KJV', wordListOnly: false, total: 116, forms: 3, untranslated: 0, items: [{ key: 'love', n: 86 }, { key: 'charity', n: 27 }, { key: 'dear', n: 1 }], align: null },
    { version: 'RNT1630', wordListOnly: true, total: 0, forms: 0, untranslated: 0, items: [], align: null },
  ],
  morph: [
    { dim: 'pos', values: [{ key: 'N', n: 116 }] },
    { dim: 'case', values: [{ key: 'N', n: 40 }, { key: 'G', n: 30 }, { key: 'A', n: 46 }] },
  ],
  forms: [{ key: 'N-NSF', n: 40 }],
  formCount: 9,
});
const kwicRows = (n: number): KwicRow[] =>
  Array.from({ length: n }, (_, i) => ({ canonId: 43_013_035 + i, srcWordId: i, morph: null, book: 43, chapter: 13, verse: 35 + i, text: 'daran wird jedermann erkennen, so ihr Liebe untereinander habt', highlight: [39, 44], kind: null }));
const works: WorksResult = {
  lang: 'de',
  totalRefs: 90,
  moreWorks: 2,
  works: Array.from({ length: 12 }, (_, i) => ({
    workId: 100 + i,
    title: `Werk ${i + 1}`,
    author: 'Crell',
    year: 1630,
    refs: 20 - i,
    moreSections: i === 0 ? 4 : 0,
    sections: Array.from({ length: 5 }, (_, k) => ({ sectionId: 1000 * i + k, title: `Kapitel ${k + 1}`, blockId: 5000 + 10 * i + k, refs: 2, canonIds: [62_004_008], verseCount: 1 })),
  })),
};

beforeEach(() => {
  for (const f of [wordConcordance, wordWorks, listWorks, pickSaveTarget, saveTextFile, pdfOpen, pdfSave, exportQuotes]) f.mockReset();
  wordConcordance.mockImplementation(async (_t: string, _n: number, _v: string, opts: { limit: number }) => ({ total: 106, offset: 0, rows: kwicRows(opts.limit) }));
  wordWorks.mockResolvedValue(works);
  listWorks.mockResolvedValue(works.works.map((w) => ({ id: w.workId, slug: `werk-${w.workId}`, lang: 'de', title: w.title, author: w.author, yearOrig: w.year, edition: null, status: 'ok' })));
});
afterEach(cleanup);

describe('report model', () => {
  it('lists every book of the testament, books without the word as 0', () => {
    const nt = model.testamentBooks('NT', [{ book: 43, n: 7 }]);
    expect(nt).toHaveLength(27);
    expect(nt[0]).toEqual({ book: 40, n: 0 });
    expect(nt.find((b) => b.book === 43)?.n).toBe(7);
    expect(model.testamentBooks('OT', [])).toHaveLength(39);
  });

  it('stacks the five most frequent renderings and folds the rest', () => {
    const segs = model.renderingStack(study('NT', 26).renderings[0]!);
    expect(segs.map((s) => s.slot)).toEqual([1, 2, 3, 4, 5, null]);
    expect(segs.at(-1)).toMatchObject({ key: null, n: 3 });
    expect(segs.reduce((a, s) => a + s.share, 0)).toBeCloseTo(1, 6);
    // A word list without counts has nothing to stack.
    expect(model.stackedEditions(study('NT', 26)).map((r) => r.version)).toEqual(['LUT1912', 'KJV']);
    expect(model.renderingStack({ items: [], total: 0 })).toEqual([]);
  });

  it('cuts the works index to 10 works with 3 sections each', () => {
    const r = model.reportWorks(works);
    expect(r.works).toHaveLength(10);
    expect(r.works.every((w) => w.sections.length <= 3)).toBe(true);
    expect(r.works[0]!.hiddenSections).toBe(2 + 4);
    expect(r.moreWorks).toBe(2 + 2);
  });

  it('asks for at most 3 excerpts of at most 300 characters, by slug', () => {
    const r = model.reportWorks(works);
    const anchors = model.excerptAnchors(r, (id) => (id === 101 ? undefined : `werk-${id}`));
    expect(anchors.map((a) => a.workId)).toEqual([100, 102, 103]);
    for (const { anchor } of anchors) {
      expect(anchor.type).toBe('work');
      if (anchor.type === 'work') expect(anchor.charEnd - anchor.charStart).toBeLessThanOrEqual(300);
    }
  });

  it('clips an excerpt to 300 characters', () => {
    expect(model.clipExcerpt('kurz')).toBe('kurz');
    const long = model.clipExcerpt('wort '.repeat(200));
    expect(long.length).toBeLessThanOrEqual(300);
    expect(long.endsWith('…')).toBe(true);
    // A text of exactly 300 characters was cut by the anchor: it ends at a word with an ellipsis.
    const cut = model.clipExcerpt('abcdefghi '.repeat(30).slice(0, 300));
    expect(cut.length).toBeLessThanOrEqual(300);
    expect(cut).toMatch(/abcdefghi…$/);
  });
});

const LABELS: Record<UiLang, { report: string; books: string; works: string; md: string }> = {
  de: { report: 'Bericht', books: 'Verteilung im', works: 'Bei den Sozinianern', md: 'Als Markdown sichern …' },
  en: { report: 'Report', books: 'Distribution in the', works: 'Among the Socinians', md: 'Save as Markdown…' },
  pl: { report: 'Raport', books: 'Rozkład w', works: 'U socynian', md: 'Zapisz jako Markdown…' },
};

async function show(testament: 'OT' | 'NT', strong: number, lang: UiLang) {
  useSettings.getState().setUiLang(lang);
  const view = render(
    <Report testament={testament} strong={strong} study={study(testament, strong)} entry={null} versions={[{ code: 'LUT1912', title: 'Luther 1912' } as never, { code: 'KJV', title: 'King James' } as never]} onBack={() => undefined} onPassage={() => undefined} />,
  );
  await act(async () => undefined);
  await act(async () => undefined);
  return view;
}

describe('report view', () => {
  it('says a failed section with "Try again", which loads it again without the old error', async () => {
    wordWorks.mockRejectedValueOnce(new Error('works index busy'));
    let release!: (v: unknown) => void;
    wordWorks.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const { container } = await show('NT', 26, 'en');
    const section = container.querySelector<HTMLElement>('[data-section="works"]')!;
    expect(section.querySelector('.error')?.textContent).toContain('works index busy');
    await act(async () => fireEvent.click(within(section).getByRole('button', { name: 'Try again' })));
    // Loading again: the old error is gone while the new try runs.
    expect(section.querySelector('.error')).toBeNull();
    expect(section.textContent).toContain('Putting the report together');
    await act(async () => release(works));
    expect(section.querySelectorAll('.wsr-works > li')).toHaveLength(10);
    expect(wordWorks).toHaveBeenCalledTimes(2);
  });

  for (const [testament, strong] of [
    ['NT', 26],
    ['OT', 430],
  ] as const) {
    for (const lang of ['de', 'en', 'pl'] as const) {
      it(`${testament === 'NT' ? 'G' : 'H'}${strong} renders every section in ${lang}`, async () => {
        const { container } = await show(testament, strong, lang);
        const sections = [...container.querySelectorAll('[data-section]')].map((s) => s.getAttribute('data-section'));
        expect(sections).toEqual(['summary', 'books', 'renderings', 'morph', 'kwic', 'works']);
        const headings = [...container.querySelectorAll('.wsr-section > h3')].map((h) => h.textContent ?? '');
        expect(headings.some((h) => h.startsWith(LABELS[lang].books))).toBe(true);
        expect(headings).toContain(LABELS[lang].works);
        // All books of the testament, 50 concordance lines, stacked bars with legend, 10 works.
        expect(container.querySelectorAll('.wsr-col')).toHaveLength(testament === 'NT' ? 27 : 39);
        expect(container.querySelectorAll('.wsr-kwic tr')).toHaveLength(50);
        expect(container.querySelectorAll('.wsr-stack-row')).toHaveLength(2);
        expect(container.querySelectorAll('.wsr-works > li')).toHaveLength(10);
        expect(wordConcordance).toHaveBeenCalledWith(testament, strong, lang === 'de' ? 'LUT1912' : lang === 'en' ? 'KJV' : 'PLBG', { offset: 0, limit: 50 });
        expect(wordWorks).toHaveBeenCalledWith(testament, strong, lang === 'en' ? 'en' : 'de');
        // On screen: references only, no work text.
        expect(container.querySelector('.wsr blockquote')).toBeNull();
      });
    }
  }

  it('saves Markdown with at most 3 guarded excerpts of at most 300 characters', async () => {
    pickSaveTarget.mockResolvedValue({ ticket: 't1' });
    saveTextFile.mockResolvedValue('/x/report.md');
    exportQuotes.mockImplementation(async (anchors: Anchor[]) =>
      anchors.map((_, i): ExportedQuote => (i === 1 ? { text: null, citation: 'Werk 3', protected: true, truncated: false } : { text: 'Lang '.repeat(400), citation: `Werk ${i + 1}`, protected: true, truncated: true })),
    );
    await show('NT', 26, 'de');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: LABELS.de.md })));
    await act(async () => undefined);
    expect(exportQuotes).toHaveBeenCalledTimes(1);
    const anchors = exportQuotes.mock.calls[0]![0] as Anchor[];
    expect(anchors.length).toBeLessThanOrEqual(3);
    const md = saveTextFile.mock.calls[0]![2] as string;
    expect(saveTextFile.mock.calls[0]![1]).toBe('md');
    for (const h of ['## Übersicht', '## Verteilung im Neuen Testament', '## Übersetzungen je Ausgabe', '## Formen', '## Konkordanz: 50 von 106', '## Bei den Sozinianern']) expect(md).toContain(h);
    const quotes = md.split('\n').filter((l) => l.startsWith('> ') && !l.startsWith('> —'));
    // The refused excerpt stays a reference.
    expect(quotes).toHaveLength(2);
    for (const q of quotes) expect(q.length - 2).toBeLessThanOrEqual(300);
    expect(md.match(/^### /gm)).toHaveLength(10);
    expect(screen.getByRole('status').textContent).toContain('/x/report.md');
    expect(screen.getByRole('status').textContent).toContain('(1)');
  });

  it('writes the file with references only when the guard pauses exports', async () => {
    pickSaveTarget.mockResolvedValue({ ticket: 't1' });
    saveTextFile.mockResolvedValue('/x/report.md');
    exportQuotes.mockRejectedValue(new Error('[export-pause] 10 min'));
    await show('NT', 26, 'de');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: LABELS.de.md })));
    await act(async () => undefined);
    const md = saveTextFile.mock.calls[0]![2] as string;
    expect(md.split('\n').filter((l) => l.startsWith('> ') && !l.startsWith('> —'))).toEqual([]);
    expect(md.match(/^### /gm)).toHaveLength(10);
    expect(screen.getByRole('status').textContent).toContain('(3)');
  });

  it('shows a failed section in place and saves Markdown without it', async () => {
    wordWorks.mockReset().mockRejectedValue(new Error('works index unavailable'));
    pickSaveTarget.mockResolvedValue({ ticket: 't1' });
    saveTextFile.mockResolvedValue('/x/report.md');
    const { container } = await show('NT', 26, 'en');
    expect(container.querySelector('[data-section="works"] .error')?.textContent).toContain('works index unavailable');
    const md = screen.getByRole('button', { name: LABELS.en.md });
    expect(md).toHaveProperty('disabled', false);
    await act(async () => fireEvent.click(md));
    await act(async () => undefined);
    const text = saveTextFile.mock.calls[0]![2] as string;
    expect(text).toContain('## Concordance');
    expect(text).not.toContain('## Among the Socinians');
    expect(exportQuotes).not.toHaveBeenCalled();
  });

  it('prints and saves the PDF with the word and the concordance edition', async () => {
    pdfOpen.mockResolvedValue({ path: '/c/x.pdf', pageCount: 3 });
    pickSaveTarget.mockResolvedValue({ ticket: 't2' });
    pdfSave.mockResolvedValue({ path: '/x/report.pdf', pageCount: 3 });
    await show('OT', 430, 'en');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Print…' })));
    expect(pdfOpen).toHaveBeenCalledWith('wordStudy', expect.objectContaining({ strong: { testament: 'OT', number: 430 }, versions: ['KJV'], workQuotes: true }), expect.objectContaining({ lang: 'en' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save as PDF…' })));
    expect(pdfSave.mock.calls[0]![3]).toBe('t2');
    expect(screen.getByRole('status').textContent).toContain('/x/report.pdf');
  });
});
