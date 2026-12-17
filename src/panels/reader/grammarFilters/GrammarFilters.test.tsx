// @vitest-environment happy-dom
/**
 * Grammar filters in the reader: the hook (hits per filter and chapter, words of the original text
 * and of an aligned translation, counts, persistence through the panel parameter), the legend
 * (DE/EN/PL, counts, toggle, previous/next hit) and the header dialog (presets, text form, saved
 * search, the limit of four).
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../../app/store';
import type { ChapterHits, GrammarFacets, GrammarQueryDto } from '../../../ipc/grammar';
import type { ChapterData, ReaderVerse } from '../../../ipc/reader';
import { decodeTokens } from '../../../core/tokens';
import { buildLookups } from '../words';

const chapterHits = vi.fn<(q: GrammarQueryDto, book: number, chapter: number) => Promise<ChapterHits>>();
const facets = vi.fn<(t: string) => Promise<GrammarFacets>>();
const listSaved = vi.fn();
const sourceWords = vi.fn();
vi.mock('../../../ipc/api', async (orig) => ({ ...(await orig<object>()), inTauri: () => true }));
vi.mock('../../../ipc/grammar', async (orig) => {
  const real = await orig<{ grammarApi: object }>();
  return { ...real, grammarApi: { ...real.grammarApi, chapterHits: (...a: Parameters<typeof chapterHits>) => chapterHits(...a), facets: (t: string) => facets(t) } };
});
vi.mock('../../../ipc/searches', async (orig) => ({ ...(await orig<object>()), searchesApi: { list: () => listSaved() } }));
vi.mock('../../../ipc/visualFilters', () => ({ vfApi: { sourceWords: (a: number, b: number) => sourceWords(a, b) } }));

const { useGrammarFilters } = await import('./useGrammarFilters');
const { GrammarFilterLegend } = await import('./Legend');
const { GrammarFilterMenu } = await import('./GrammarFilterMenu');
const { addFilter, presetFilter } = await import('./model');
type GrammarFilter = import('./model').GrammarFilter;

// John 1:1 in a tagged text: tokens carry their source words (ids 11–15); verse 2 is a translation
// whose words reach the source only through the alignment (ids 21, 22).
const v1: ReaderVerse = { book: 43, chapter: 1, verse: 1, canonId: 43001001, canonIds: [43001001], text: 'Ἐν ἀρχῇ ἦν ὁ λόγος', tokensJson: '[[0,2,12],[1,4,2],[1,2,2],[1,1,2],[1,5,2]]' };
const v2: ReaderVerse = { book: 43, chapter: 1, verse: 2, canonId: 43001002, canonIds: [43001002], text: 'He was there', tokensJson: '[[0,2],[1,3],[1,5]]' };
const data = {
  version: 'X',
  protected: false,
  verses: [v1, v2],
  headings: [],
  layout: [],
  redLetters: [],
  notes: [],
  styles: [],
  xrefs: [],
  tokenStrongs: [],
  words: [],
  strongs: [],
} as unknown as ChapterData;
// Verse 2: "was" aligned reliably to 21, "there" only as an unlikely candidate to 22.
const lookups = buildLookups([], [], [], [
  [2, 1, 21, 0, 1000],
  [2, 2, 22, 1, 200],
]);

const hitsOf = (verses: [number, number[]][]): ChapterHits => ({ book: 43, chapter: 1, matches: verses.reduce((n, [, ids]) => n + ids.length, 0), verses: verses.map(([canonId, wordIds]) => ({ canonId, wordIds, matches: wordIds.length })), truncated: false });

function filters(...ps: Parameters<typeof presetFilter>[0][]): GrammarFilter[] {
  let list: GrammarFilter[] = [];
  for (const p of ps) list = addFilter(list, presetFilter(p)).list!;
  return list;
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  chapterHits.mockReset().mockResolvedValue({ book: 43, chapter: 1, matches: 0, verses: [], truncated: false });
  facets.mockReset().mockResolvedValue({ byPos: { '*': { tense: [['aorist', 10], ['present', 5]], mood: [['participle', 4], ['subjunctive', 2]] } }, words: 15 });
  listSaved.mockReset().mockResolvedValue([]);
  sourceWords.mockReset();
});
afterEach(cleanup);

describe('useGrammarFilters', () => {
  const input = (raw: unknown, save = vi.fn()) => ({ raw, save, data, vfData: data, mode: 'read', version: 'X', lang: 'en', book: 43, chapter: 1, lookups });

  it('marks the hit words of each filter in the original text and the aligned translation, and counts them', async () => {
    chapterHits.mockImplementation(async (q) =>
      q.slots[0]!.morph.tense ? hitsOf([[43001001, [13]], [43001002, [21, 22]]]) : hitsOf([[43001001, [13, 15]]]),
    );
    const list = filters('aoristParticiple', 'subjunctive');
    const { result } = renderHook(() => useGrammarFilters(input(list)));
    await waitFor(() => expect(result.current.items.every((i) => i.status === 'ready')).toBe(true));
    // One bounded call per filter for the canon chapter of the rows, without ranges.
    expect(chapterHits).toHaveBeenCalledTimes(2);
    expect(chapterHits.mock.calls.map((c) => [c[1], c[2], c[0].ranges])).toEqual([[43, 1, []], [43, 1, []]]);
    expect(result.current.items.map((i) => [i.slot, i.matches])).toEqual([[1, 3], [2, 2]]);
    expect(result.current.hits).toEqual([43001001, 43001002]);
    const tok = (row: ReaderVerse) => decodeTokens(row.tokensJson);
    const gf = (row: ReaderVerse) => tok(row).map((t) => result.current.wordGf?.(row, t));
    expect(gf(v1)).toEqual([undefined, undefined, '1 2', undefined, '2']);
    // The likely alignment carries the hit, the unlikely candidate does not.
    expect(gf(v2)).toEqual([undefined, '1', undefined]);
    expect(result.current.srcGf?.(15)).toBe('2');
    expect(result.current.srcGf?.(null)).toBeUndefined();
  });

  it('asks nothing for hidden filters or those of the other testament, and none in parallel mode', async () => {
    const list = filters('aoristParticiple', 'wayyiqtol');
    list[0] = { ...list[0]!, on: false };
    const { result, rerender } = renderHook((p: { mode: string }) => useGrammarFilters({ ...input(list), mode: p.mode }), { initialProps: { mode: 'read' } });
    expect(result.current.items.map((i) => i.status)).toEqual(['off', 'other']);
    expect(result.current.wordGf).toBeUndefined();
    rerender({ mode: 'parallel' });
    expect(result.current.testament).toBeNull();
    expect(chapterHits).not.toHaveBeenCalled();
  });

  it('shows the backend error of a query', async () => {
    chapterHits.mockRejectedValue('[grammar:unknownStrong]');
    const { result } = renderHook(() => useGrammarFilters(input(filters('aoristParticiple'))));
    await waitFor(() => expect(result.current.items[0]!.status).toBe('error'));
    expect(result.current.items[0]!.error).toBe('unknownStrong');
  });

  it('reads the filters from the panel parameter and saves through it', () => {
    const save = vi.fn();
    const raw = JSON.parse(JSON.stringify(filters('imperative')));
    const { result } = renderHook(() => useGrammarFilters(input(raw, save)));
    expect(result.current.filters.map((f) => f.preset)).toEqual(['imperative']);
    result.current.save([]);
    expect(save).toHaveBeenCalledWith([]);
    // Garbage in the parameter is no filter.
    const { result: bad } = renderHook(() => useGrammarFilters(input('nonsense')));
    expect(bad.current.filters).toEqual([]);
  });

  it('pairs an original-language edition without tokens with the tagged words', async () => {
    const greek = { ...v1, tokensJson: '[]' };
    const rows = { ...data, verses: [greek] } as ChapterData;
    sourceWords.mockResolvedValue({
      words: ['Ἐν', 'ἀρχῇ', 'ἦν', 'ὁ', 'λόγος'].map((surface, i) => ({ id: 11 + i, testament: 'NT', canonId: 43001001, ordinal: i, surface, morph: null, strong: null, witness: '' })),
      truncated: false,
    });
    chapterHits.mockResolvedValue(hitsOf([[43001001, [15]]]));
    const { result } = renderHook(() => useGrammarFilters({ ...input(filters('imperative')), data: rows, vfData: rows, lang: 'grc', version: 'RP2018' }));
    await waitFor(() => expect(result.current.data?.verses[0]!.tokensJson).not.toBe('[]'));
    expect(sourceWords).toHaveBeenCalledWith(43001001, 43001001);
    await waitFor(() => expect(result.current.wordGf).toBeDefined());
    const row = result.current.data!.verses[0]!;
    expect(decodeTokens(row.tokensJson).map((t) => result.current.wordGf!(row, t))).toEqual([undefined, undefined, undefined, undefined, '1']);
  });
});

describe('GrammarFilterLegend', () => {
  const items = (list: GrammarFilter[]) => [
    { filter: list[0]!, slot: 1, status: 'ready' as const, matches: 7, truncated: false, error: null },
    { filter: list[1]!, slot: 2, status: 'loading' as const, matches: null, truncated: false, error: null },
  ];

  it.each([
    ['de', 'Grammatikfilter', 'Partizipien im Aorist', 'Treffer 2 von 3'],
    ['en', 'Grammar filters', 'Aorist participles', 'Hit 2 of 3'],
    ['pl', 'Filtry gramatyczne', 'Imiesłowy aorystu', 'Trafienie 2 z 3'],
  ])('shows names, counts and the hit position (%s)', (lang, title, name, pos) => {
    useSettings.setState({ uiLang: lang as 'de' });
    const list = filters('aoristParticiple', 'subjunctive');
    render(<GrammarFilterLegend gf={{ testament: 'NT', filters: list, items: items(list), hits: [43001003, 43001014, 43001029], save: vi.fn() }} current={43001014} onStep={vi.fn()} />);
    expect(screen.getByRole('group', { name: title })).toBeTruthy();
    const first = screen.getAllByRole('button', { pressed: true })[0]!;
    expect(first.textContent).toContain(name);
    expect(first.textContent).toContain('7');
    expect(first.querySelector('[data-gf="1"]')).toBeTruthy();
    expect(screen.getByText(pos)).toBeTruthy();
  });

  it('toggles a filter and steps through the hits', () => {
    const list = filters('aoristParticiple', 'subjunctive');
    const save = vi.fn();
    const onStep = vi.fn();
    render(<GrammarFilterLegend gf={{ testament: 'NT', filters: list, items: items(list), hits: [43001003], save }} current={null} onStep={onStep} />);
    fireEvent.click(screen.getAllByRole('button', { pressed: true })[1]!);
    expect(save.mock.calls[0]![0].map((f: GrammarFilter) => f.on)).toEqual([true, false]);
    fireEvent.click(screen.getByRole('button', { name: 'Next hit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous hit' }));
    expect(onStep.mock.calls).toEqual([[1], [-1]]);
    expect(screen.getByText('– / 1')).toBeTruthy();
  });

  it('disables the navigation without hits and is absent without filters', () => {
    const list = filters('aoristParticiple');
    const { container, rerender } = render(<GrammarFilterLegend gf={{ testament: 'NT', filters: list, items: [{ ...items(list)[0]!, matches: 0 }], hits: [], save: vi.fn() }} current={null} onStep={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Next hit' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('No hits in this chapter')).toBeTruthy();
    rerender(<GrammarFilterLegend gf={{ testament: 'NT', filters: [], items: [], hits: [], save: vi.fn() }} current={null} onStep={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});

describe('GrammarFilterMenu', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Grammar filters' }));

  it('adds a preset of the testament', async () => {
    const save = vi.fn();
    render(<GrammarFilterMenu testament="NT" filters={[]} save={save} />);
    open();
    const dialog = await screen.findByRole('dialog', { name: 'Grammar filters' });
    expect(dialog.textContent).toContain('No filter yet');
    // OT presets are not offered in the NT.
    expect(screen.queryByRole('button', { name: 'Narrative form (wayyiqtol)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Aorist participles' }));
    expect(save.mock.calls[0]![0]).toMatchObject([{ preset: 'aoristParticiple', on: true }]);
    expect(screen.getByRole('status').textContent).toBe('“Aorist participles” added.');
  });

  it('adds an own query in the text form and reports a wrong one', async () => {
    const save = vi.fn();
    render(<GrammarFilterMenu testament="NT" filters={[]} save={save} />);
    open();
    const input = await screen.findByLabelText('Own query (text form of the grammar search)');
    fireEvent.change(input, { target: { value: '[colour]' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/colour/));
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '[aor ptc]' } });
    // The vocabulary may still be loading: wait until the parse succeeds.
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(save).toHaveBeenCalled();
    });
    expect(save.mock.calls[0]![0][0]).toMatchObject({ name: '[aor ptc]', basis: 'all', grammar: { testament: 'NT', slots: [{ morph: { tense: ['aorist'], mood: ['participle'] } }] } });
  });

  it('reuses a saved grammar search with its text basis', async () => {
    listSaved.mockResolvedValue([
      { id: 4, name: 'θεῷ', kind: 'grammar', query: '[G2316 dat]', filters: { grammar: { testament: 'NT', slots: [{ strongs: [2316], morph: { case: ['dative'] } }], links: [] }, basis: 'tr' }, createdAt: 0, updatedAt: 0 },
      { id: 5, name: 'love', kind: 'bible', query: 'love', filters: {}, createdAt: 0, updatedAt: 0 },
    ]);
    const save = vi.fn();
    render(<GrammarFilterMenu testament="NT" filters={[]} save={save} />);
    open();
    const select = await screen.findByRole('combobox', { name: 'Saved grammar search' });
    await waitFor(() => expect(select.querySelectorAll('option')).toHaveLength(2));
    fireEvent.change(select, { target: { value: '4' } });
    expect(save.mock.calls[0]![0][0]).toMatchObject({ name: 'θεῷ', basis: 'tr', grammar: { slots: [{ strongs: [2316] }] } });
  });

  it('lists, toggles and removes filters, and refuses a fifth', async () => {
    const list = filters('aoristParticiple', 'subjunctive', 'imperative', 'infinitive');
    const save = vi.fn();
    render(<GrammarFilterMenu testament="NT" filters={list} save={save} />);
    open();
    await screen.findByRole('dialog');
    expect(screen.getByText('At most four filters at once. Please remove one first.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Article + θεός' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show or hide “Imperatives”' }));
    expect(save.mock.calls[0]![0].map((f: GrammarFilter) => f.on)).toEqual([true, true, false, true]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove “Infinitives”' }));
    expect(save.mock.calls[1]![0]).toHaveLength(3);
    // Escape closes the dialog.
    act(() => {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
