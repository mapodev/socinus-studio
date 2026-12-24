// @vitest-environment happy-dom
/**
 * The inert path of ADR 0012 (plan 1.0.0 §3.4 point 9): a reader with one pane runs no split code.
 * The split view is never rendered and no coupler is created; renders of the reader with one pane
 * leave both counters at zero. The positive control opens a second pane and sees both.
 */
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VersionInfo } from '../../../ipc/api';
import type { SplitHostInput } from './useSplitHost';

const counts = { couplers: 0, views: 0 };
vi.mock('../../../core/split/coupler', async (orig) => {
  const m = await orig<typeof import('../../../core/split/coupler')>();
  class Counted extends m.Coupler {
    constructor(...args: ConstructorParameters<typeof m.Coupler>) {
      super(...args);
      counts.couplers += 1;
    }
  }
  return { ...m, Coupler: Counted };
});
vi.mock('./SplitView', async (orig) => {
  const m = await orig<typeof import('./SplitView')>();
  return {
    ...m,
    SplitView: (p: Parameters<typeof m.SplitView>[0]) => {
      counts.views += 1;
      return createElement(m.SplitView, p);
    },
  };
});
vi.mock('./CompanionPane', () => ({ CompanionPane: () => null }));
vi.mock('../../../ipc/reader', async (orig) => ({ ...(await orig<object>()), readerApi: { parallel: () => Promise.resolve([]) } }));

const { useSplitHost } = await import('./useSplitHost');

const versions = [{ code: 'KJV', title: 'KJV', lang: 'en' }, { code: 'LUT1912', title: 'LUT1912', lang: 'de' }] as unknown as VersionInfo[];
const go = vi.fn();
const setParams = vi.fn();
const ctxHost = () => ({ group: null, mode: 'read' as const, setMode: vi.fn(), select: vi.fn(), showRail: vi.fn(), openTool: vi.fn(), message: vi.fn(), highlights: [], go: vi.fn(), pick: vi.fn() });

function Reader({ raw, chapter }: { raw: unknown; chapter: number }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const input: SplitHostInput = {
    raw,
    panelId: 'r1',
    group: null,
    scrollRef,
    version: 'KJV',
    mode: 'read',
    passage: { book: 43, chapter },
    versions,
    books: [],
    go,
    setParams,
    isActive: () => true,
    grammarFilters: undefined,
    ctxHost,
    title: `John ${chapter}`,
    diff: null,
  };
  const split = useSplitHost(input);
  return (
    <div ref={split.bodyRef}>
      {split.button}
      <div ref={scrollRef} aria-label={split.ariaLabel ?? input.title} />
      {split.view}
    </div>
  );
}

afterEach(() => {
  cleanup();
  counts.couplers = 0;
  counts.views = 0;
});

describe('split view inert path', () => {
  it('one pane: no split view render and no coupler, however often the reader renders', () => {
    const view = render(<Reader raw={undefined} chapter={1} />);
    for (let c = 2; c <= 21; c++) view.rerender(<Reader raw={undefined} chapter={c} />);
    expect(counts.views).toBe(0);
    expect(counts.couplers).toBe(0);
    // The main pane keeps its plain label.
    expect(document.querySelector('[aria-label="John 21"]')).not.toBeNull();
  });

  it('a second pane runs the split view (positive control) and labels the main pane', async () => {
    const raw = {
      v: 1,
      tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }], sizes: [0.5, 0.5] },
      panes: { p2: { source: 'LUT1912', mode: 'read', coupled: true } },
    };
    render(<Reader raw={raw} chapter={3} />);
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(counts.views).toBeGreaterThan(0);
    expect(counts.couplers).toBe(1);
    expect(document.querySelector('[aria-label^="Main pane, Pane 1 of 2"]')?.getAttribute('aria-label')).toMatch(/John 3$/);
  });

  it('“Split right” from the menu opens the split view in the active reader only', () => {
    render(<Reader raw={undefined} chapter={3} />);
    setParams.mockClear();
    act(() => {
      window.dispatchEvent(new CustomEvent('sozzini:action', { detail: 'split-right' }));
    });
    expect(setParams).toHaveBeenCalledTimes(1);
    const next = setParams.mock.calls[0]![0] as { split: { panes: Record<string, { source: string }> } };
    expect(Object.values(next.split.panes)[0]!.source).toBe('LUT1912');
    // Actions that need an open split view do nothing with one pane.
    act(() => {
      window.dispatchEvent(new CustomEvent('sozzini:action', { detail: 'split-sync-all' }));
    });
    expect(setParams).toHaveBeenCalledTimes(1);
  });
});
