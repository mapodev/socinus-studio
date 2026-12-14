// @vitest-environment happy-dom
/**
 * Word-study sections while their next result loads: the concordance and the works index keep their
 * last size (the report used to collapse and jump under the cursor), and the form chart asks once
 * per word, for the feature the new word has.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { WordStudy, WorksResult } from '../../ipc/api';

const wordConcordance = vi.fn();
const wordWorks = vi.fn();
const wordChart = vi.fn();
const never = () => new Promise(() => undefined);
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object }>();
  const known: Record<string, unknown> = {
    wordConcordance: (...a: unknown[]) => wordConcordance(...a),
    wordWorks: (...a: unknown[]) => wordWorks(...a),
    wordChart: (...a: unknown[]) => wordChart(...a),
  };
  return { ...real, inTauri: () => false, api: new Proxy(real.api, { get: (_, k: string) => known[k] ?? never }) };
});
vi.mock('../../app/workspaceApi', async (orig) => ({ ...(await orig<object>()), openPanel: () => undefined, openWork: () => undefined }));

const { Concordance } = await import('./Concordance');
const { WorksSection } = await import('./WordStudyPanel');
const { WordCharts } = await import('./WordCharts');

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const flush = () => act(async () => undefined);
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ canonId: 43_001_001 + i, book: 43, chapter: 1, verse: i + 1, text: 'a b c', before: '', keyword: 'b', after: '', morph: null, kind: null }));

beforeEach(() => {
  useSettings.getState().setUiLang('de');
  wordConcordance.mockReset();
  wordWorks.mockReset();
  wordChart.mockReset();
});
afterEach(cleanup);

describe('Concordance while the next query loads', () => {
  const query = (version: string) => ({ testament: 'NT' as const, strong: 26, version, book: null, kind: null });
  const props = { refLabel: () => 'Joh 1,1', onOpen: () => undefined, onTotal: () => undefined, rtl: false };
  const list = () => screen.getByRole('listbox') as HTMLElement;

  it('keeps the last height instead of collapsing to one row', async () => {
    wordConcordance.mockResolvedValueOnce({ total: 40, rows: rows(40) });
    const view = render(<Concordance query={query('SRC')} {...props} />);
    await flush();
    expect(list().style.height).toBe('422px');

    const next = deferred<unknown>();
    wordConcordance.mockReturnValueOnce(next.promise);
    view.rerender(<Concordance query={query('KJV')} {...props} />);
    await flush();
    expect(list().style.height).toBe('422px');
    expect(list().getAttribute('aria-busy')).toBe('true');
    // The last query's rows are not shown for the new one.
    expect(screen.queryAllByRole('option')).toHaveLength(0);

    await act(async () => next.resolve({ total: 3, rows: rows(3) }));
    expect(list().style.height).toBe('92px');
    expect(list().getAttribute('aria-busy')).toBeNull();
    expect(screen.getAllByRole('option')).toHaveLength(3);
  });

  it('does not keep the last height for a query that failed', async () => {
    wordConcordance.mockResolvedValueOnce({ total: 40, rows: rows(40) });
    const view = render(<Concordance query={query('SRC')} {...props} />);
    await flush();
    wordConcordance.mockRejectedValueOnce(new Error('boom'));
    view.rerender(<Concordance query={query('KJV')} {...props} />);
    await flush();
    expect(list().style.height).toBe('32px');
  });
});

describe('WorksSection while the other language loads', () => {
  const works = (title: string): WorksResult => ({
    lang: 'de',
    totalRefs: 2,
    moreWorks: 0,
    works: [{ workId: 1, title, author: null, year: null, refs: 2, sections: [], moreSections: 0 }],
  }) as unknown as WorksResult;

  it('keeps the last index, marked busy, until the next arrives', async () => {
    wordWorks.mockResolvedValueOnce(works('Katechismus'));
    render(<WorksSection testament="NT" strong={26} onPassage={() => undefined} />);
    await flush();
    const next = deferred<WorksResult>();
    wordWorks.mockReturnValueOnce(next.promise);
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    await flush();
    expect(wordWorks).toHaveBeenLastCalledWith('NT', 26, 'en');
    expect(screen.getByText('Katechismus')).toBeTruthy();
    expect(screen.getByRole('list').getAttribute('aria-busy')).toBe('true');

    await act(async () => next.resolve(works('Catechism')));
    expect(screen.queryByText('Katechismus')).toBeNull();
    expect(screen.getByText('Catechism')).toBeTruthy();
    expect(screen.getByRole('list').getAttribute('aria-busy')).toBeNull();
  });
});

describe('WordCharts form view on a new word', () => {
  const study = (n: number, dim: string): WordStudy =>
    ({ testament: 'NT', number: n, total: 2, verses: 2, books: [], renderings: [], forms: [], formCount: 0, morph: [{ dim, values: [{ key: 'a', n: 1 }, { key: 'b', n: 1 }] }] }) as unknown as WordStudy;
  const chart = { slices: [], moreN: 0, selectable: false };

  it('asks for one chart, with a feature the new word has', async () => {
    wordChart.mockResolvedValue(chart);
    const common = { testament: 'NT' as const, entry: null, filter: null, onFilter: () => undefined, initial: { dim: 'form' } };
    const view = render(<WordCharts strong={26} study={study(26, 'case')} {...common} />);
    await flush();
    expect(wordChart.mock.calls.map((c) => [c[1], (c[3] as { sub: string }).sub])).toEqual([[26, 'case']]);

    wordChart.mockClear();
    view.rerender(<WordCharts strong={3004} study={study(3004, 'tense')} {...common} />);
    await flush();
    expect(wordChart.mock.calls.map((c) => [c[1], (c[3] as { sub: string }).sub])).toEqual([[3004, 'tense']]);
  });
});
