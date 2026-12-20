// @vitest-environment happy-dom
/**
 * Word-study panel wiring: a background tab loads nothing for clicked words, a visible one loads
 * the word the user stops at, and the report stays mounted while the next word loads.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks, useSettings } from '../../app/store';
import type { WordStudy } from '../../ipc/api';
import type { PanelProps } from '../registry';
import { FOLLOW_DELAY_MS } from '../useFollowWhileVisible';

const wordStudy = vi.fn();
const never = () => new Promise(() => undefined);
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object }>();
  const known: Record<string, unknown> = {
    listVersions: () => Promise.resolve([]),
    wordStudy: (t: string, n: number) => wordStudy(t, n),
    lexiconEntry: () => Promise.resolve(null),
  };
  return { ...real, inTauri: () => false, api: new Proxy(real.api, { get: (_, k: string) => known[k] ?? never }) };
});
vi.mock('../../app/workspaceApi', async (orig) => ({ ...(await orig<object>()), openPanel: () => undefined, openWork: () => undefined }));
vi.mock('../slides/PresentMenu', () => ({ PresentButton: () => null }));
vi.mock('../modules/DictEntries', async (orig) => ({ ...(await orig<object>()), ModuleStrongEntries: () => null }));
vi.mock('./RelatedWords', () => ({ RelatedWords: () => null, SeptuagintSection: () => null }));
vi.mock('./Concordance', () => ({ Concordance: () => null }));
vi.mock('./Report', () => ({ default: ({ strong, onBack }: { strong: number; onBack: () => void }) => <button data-testid="report" onClick={onBack}>{strong}</button> }));

/** Mounts of the charts section (a remount would load every chart again). */
const chartMounts = { n: 0 };
vi.mock('./WordCharts', () => ({
  WordCharts: ({ strong }: { strong: number }) => {
    useEffect(() => {
      chartMounts.n += 1;
    }, []);
    return <p data-testid="charts">{strong}</p>;
  },
}));

const { WordStudyPanel } = await import('./WordStudyPanel');

const study = (): WordStudy => ({ total: 3, verses: 3, books: [], renderings: [], morph: [] }) as unknown as WordStudy;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** A dock panel api whose visibility the test switches. */
function panelApi(visible: boolean) {
  let listener: ((e: { isVisible: boolean }) => void) | null = null;
  return {
    id: 'ws1',
    isVisible: visible,
    updateParameters: vi.fn(),
    onDidActiveChange: () => ({ dispose: () => undefined }),
    onDidVisibilityChange: (f: (e: { isVisible: boolean }) => void) => {
      listener = f;
      return { dispose: () => undefined };
    },
    show(v: boolean) {
      this.isVisible = v;
      listener?.({ isVisible: v });
    },
  };
}

const flush = () => act(async () => undefined);
const setWord = (strong: number) => act(() => useLinks.getState().setWord('A', { testament: 'NT', strong }));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  useSettings.getState().setUiLang('en');
  wordStudy.mockReset();
  chartMounts.n = 0;
  act(() => useLinks.getState().setWord('A', null));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('WordStudyPanel', () => {
  it('loads nothing while hidden and the last word once shown', async () => {
    wordStudy.mockImplementation(() => Promise.resolve(study()));
    const api = panelApi(false);
    render(<WordStudyPanel {...({ params: { group: 'A' }, api } as unknown as PanelProps)} />);
    for (const n of [26, 25, 5485]) setWord(n);
    await act(async () => vi.advanceTimersByTime(10 * FOLLOW_DELAY_MS));
    expect(wordStudy).not.toHaveBeenCalled();
    act(() => api.show(true));
    await flush();
    expect(wordStudy.mock.calls).toEqual([['NT', 5485]]);
  });

  it('loads the word clicking stops at while visible', async () => {
    wordStudy.mockImplementation(() => Promise.resolve(study()));
    render(<WordStudyPanel {...({ params: { group: 'A' }, api: panelApi(true) } as unknown as PanelProps)} />);
    for (const n of [1, 2, 3, 4]) setWord(n);
    await act(async () => vi.advanceTimersByTime(2 * FOLLOW_DELAY_MS));
    expect(wordStudy.mock.calls).toEqual([['NT', 4]]);
  });

  it('keeps the report mounted while the next word loads', async () => {
    const next = deferred<WordStudy>();
    wordStudy.mockImplementationOnce(() => Promise.resolve(study())).mockImplementationOnce(() => next.promise);
    render(<WordStudyPanel {...({ params: { group: 'A' }, api: panelApi(true) } as unknown as PanelProps)} />);
    setWord(26);
    await act(async () => vi.advanceTimersByTime(2 * FOLLOW_DELAY_MS));
    expect(screen.getByTestId('charts').textContent).toBe('26');
    setWord(25);
    await act(async () => vi.advanceTimersByTime(2 * FOLLOW_DELAY_MS));
    // The old report stays (marked busy) instead of a loading line.
    expect(screen.getByTestId('charts').textContent).toBe('26');
    expect(document.querySelector('.ws-body')?.getAttribute('aria-busy')).toBe('true');
    await act(async () => next.resolve(study()));
    expect(screen.getByTestId('charts').textContent).toBe('25');
    expect(document.querySelector('.ws-body')?.hasAttribute('aria-busy')).toBe(false);
    expect(chartMounts.n).toBe(1);
  });

  it('switches to the report and back by its header button', async () => {
    wordStudy.mockImplementation(() => Promise.resolve(study()));
    render(<WordStudyPanel {...({ params: { group: 'A' }, api: panelApi(true) } as unknown as PanelProps)} />);
    setWord(26);
    await act(async () => vi.advanceTimersByTime(2 * FOLLOW_DELAY_MS));
    const button = screen.getByRole('button', { name: /Report/ });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    await act(async () => fireEvent.click(button));
    expect((await screen.findByTestId('report')).textContent).toBe('26');
    expect(screen.queryByTestId('charts')).toBeNull();
    await act(async () => fireEvent.click(screen.getByTestId('report')));
    expect(screen.getByTestId('charts').textContent).toBe('26');
  });

  it('opens straight in the report for the palette command "report G26"', async () => {
    wordStudy.mockImplementation(() => Promise.resolve(study()));
    const dock = panelApi(true);
    render(<WordStudyPanel {...({ params: { group: 'A', report: Date.now() }, api: dock } as unknown as PanelProps)} />);
    setWord(26);
    await act(async () => vi.advanceTimersByTime(2 * FOLLOW_DELAY_MS));
    expect((await screen.findByTestId('report')).textContent).toBe('26');
    // The request is cleared once handled, so a saved layout does not carry it.
    expect(dock.updateParameters).toHaveBeenCalledWith({ group: 'A', report: null });
  });
});
