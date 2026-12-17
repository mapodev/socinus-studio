// @vitest-environment happy-dom
/** Author citation fingerprint: chart pieces, passages to the reader, counts to the works, compare. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorCompare, AuthorFingerprint as Fingerprint, PassageWorks } from '../../ipc/entity';
import type { WorkInfo } from '../../ipc/api';
import type { PanelProps } from '../registry';

const h = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: unknown[] }[],
  openedEntity: [] as [string, unknown][],
  opened: [] as [string, unknown][],
}));

const FP: Fingerprint = {
  name: 'Fausto Sozzini',
  works: 12,
  totalRefs: 400,
  otRefs: 100,
  ntRefs: 300,
  books: [{ book: 43, n: 200 }],
  chapters: [{ book: 43, chapter: 1, refs: 80, works: 9 }],
  passages: Array.from({ length: 20 }, (_, i) => ({ canonFrom: 43001001 + i, canonTo: 43001001 + i, refs: 40 - i, works: 5 })),
  distinctPassages: 900,
  decades: [
    { decade: 1570, refs: 100, works: 2 },
    { decade: 1580, refs: 300, works: 10 },
  ],
  undatedRefs: 7,
};

const CMP: AuthorCompare = {
  a: { name: 'Fausto Sozzini', works: 12, totalRefs: 400, distinctPassages: 900 },
  b: { name: 'Johann Crell', works: 8, totalRefs: 300, distinctPassages: 700 },
  sharedCount: 120,
  onlyACount: 780,
  onlyBCount: 580,
  bookSimilarity: 0.82,
  books: [{ book: 43, a: 200, b: 100 }],
  shared: [{ canonFrom: 43001001, canonTo: 43001001, aRefs: 40, aWorks: 5, bRefs: 12, bWorks: 3 }],
  onlyA: [{ canonFrom: 45009005, canonTo: 45009005, refs: 9, works: 2 }],
  onlyB: [{ canonFrom: 50002006, canonTo: 50002006, refs: 6, works: 2 }],
};

const WORKS: PassageWorks = { total: 3, works: [{ workId: 7, title: 'De Jesu Christo servatore', lang: 'en', year: 1594, refs: 4 }] };
const work = (id: number, author: string): WorkInfo => ({ id, slug: `w${id}`, lang: 'de', title: `W${id}`, author, yearOrig: null, edition: null, status: 'fertig' });

vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  const rec = <T,>(cmd: string, v: T) => (...args: unknown[]) => {
    h.calls.push({ cmd, args });
    return Promise.resolve(v);
  };
  return {
    ...real,
    api: { ...real.api, listWorks: rec('list_works', [work(1, 'Fausto Sozzini'), work(2, 'Johann Crell'), work(3, 'Andrzej Wiszowaty')]) },
    entityApi: { ...real.entityApi, fingerprint: rec('fingerprint', FP), compareAuthors: rec('compare', CMP), passageWorks: rec('passageWorks', WORKS) },
  };
});
vi.mock('../../app/workspaceApi', () => ({
  openEntity: (kind: string, id: unknown) => h.openedEntity.push([kind, id]),
  openPanel: (kind: string, params: unknown) => h.opened.push([kind, params]),
  getDockApi: () => ({ panels: [] }),
}));

const { AuthorFingerprint } = await import('./AuthorFingerprint');
const { useLinks, useSettings } = await import('../../app/store');
const props = { params: { group: 'B' }, api: { id: 'p', title: 'p', updateParameters: vi.fn() } } as unknown as PanelProps;

beforeEach(() => {
  h.calls = [];
  h.openedEntity = [];
  h.opened = [];
  useSettings.setState({ uiLang: 'en' });
});
afterEach(() => cleanup());

describe('AuthorFingerprint', () => {
  it('shows the testament split, chapters, top passages, decades (EN)', async () => {
    const { container } = render(<AuthorFingerprint name="Fausto Sozzini" props={props} />);
    await screen.findByText('Most-cited passages (top 15)');
    expect(screen.getByRole('img', { name: 'Old Testament 25 %, New Testament 75 %' })).toBeTruthy();
    expect(screen.getByText(/Distinct passages: 900 · works: 12/)).toBeTruthy();
    expect(container.querySelectorAll('.fp-passages > li')).toHaveLength(15);
    fireEvent.click(screen.getByText('Show all 20'));
    expect(container.querySelectorAll('.fp-passages > li')).toHaveLength(20);
    expect(screen.getByRole('listitem', { name: '1580–1589: 300 references in 10 works' })).toBeTruthy();
    expect(screen.getByText('References in works without a known year (not shown): 7')).toBeTruthy();
    // A chapter opens its book page.
    fireEvent.click(container.querySelector('.fp-chapter')!);
    expect(h.openedEntity).toEqual([['book', 43]]);
    // Only counts and references are shown: no verse or work text arrives at all.
    expect(container.querySelector('.en-verse-text')).toBeNull();
  });

  it('a passage moves the link group and opens a reader; a count lists the citing works', async () => {
    const { container } = render(<AuthorFingerprint name="Fausto Sozzini" props={props} />);
    await screen.findByText('Most-cited passages (top 15)');
    fireEvent.click(container.querySelector('.fp-ref')!);
    expect(useLinks.getState().passage.B).toEqual({ book: 43, chapter: 1, verse: 1 });
    expect(h.opened).toEqual([['reader', { group: 'B' }]]);
    const count = container.querySelector('.fp-count')! as HTMLButtonElement;
    expect(count.textContent).toBe('40× in 5 works');
    fireEvent.click(count);
    const title = await screen.findByText('De Jesu Christo servatore');
    expect(h.calls.find((c) => c.cmd === 'passageWorks')?.args).toEqual(['Fausto Sozzini', 43001001, 43001001, 'en']);
    expect(screen.getByText('… and more works: 2')).toBeTruthy();
    fireEvent.click(title);
    expect(h.openedEntity).toContainEqual(['work', 7]);
    fireEvent.click(count);
    expect(screen.queryByText('De Jesu Christo servatore')).toBeNull();
  });

  it('compares with a second author: shared and distinct passages, counts per author', async () => {
    const { container } = render(<AuthorFingerprint name="Fausto Sozzini" props={props} />);
    const select = (await screen.findByLabelText('Compare with…')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    expect([...select.options].map((o) => o.value)).toEqual(['', 'Andrzej Wiszowaty', 'Johann Crell']);
    fireEvent.change(select, { target: { value: 'Johann Crell' } });
    await screen.findByText('Cited by both');
    expect(h.calls.find((c) => c.cmd === 'compare')?.args).toEqual(['Fausto Sozzini', 'Johann Crell']);
    expect(container.querySelector('.fp-cmp-summary')?.textContent).toBe('Cited by both: 120 · only by Fausto Sozzini: 780 · only by Johann Crell: 580 · book profile 82 % alike');
    expect(screen.getByText('Only Johann Crell (580)')).toBeTruthy();
    // Crell's count of the shared passage lists Crell's works.
    fireEvent.click(screen.getByText('12× in 3 works'));
    await screen.findByText('De Jesu Christo servatore');
    expect(h.calls.filter((c) => c.cmd === 'passageWorks').at(-1)?.args).toEqual(['Johann Crell', 43001001, 43001001, 'en']);
    fireEvent.click(screen.getByLabelText('End the comparison'));
    expect(screen.queryByText('Cited by both')).toBeNull();
  });

  it.each([
    ['de', 'Meistangeführte Stellen (die ersten 15)', 'Altes Testament 25 %, Neues Testament 75 %', '40× in 5 Werken', 'Vergleichen mit …'],
    ['pl', 'Najczęściej przytaczane fragmenty (pierwsze 15)', 'Stary Testament 25 %, Nowy Testament 75 %', '40× w 5 dziełach', 'Porównaj z…'],
  ] as const)('speaks %s', async (lang, heading, split, count, compare) => {
    useSettings.setState({ uiLang: lang });
    const { container } = render(<AuthorFingerprint name="Fausto Sozzini" props={props} />);
    await screen.findByText(heading);
    expect(screen.getByRole('img', { name: split })).toBeTruthy();
    expect(container.querySelector('.fp-count')?.textContent).toBe(count);
    expect(screen.getByLabelText(compare)).toBeTruthy();
  });

  it('says so when the author has no references', async () => {
    const real = await import('../../ipc/api');
    const spy = vi.spyOn(real.entityApi, 'fingerprint').mockResolvedValueOnce({ ...FP, totalRefs: 0, otRefs: 0, ntRefs: 0, passages: [], chapters: [], decades: [] });
    render(<AuthorFingerprint name="Nobody Cites" props={props} />);
    expect(await screen.findByText('No Bible references are recorded for this author.')).toBeTruthy();
    spy.mockRestore();
  });
});
