// @vitest-environment happy-dom
/**
 * History panel loading: undo changes in a burst refresh the list once, a background tab loads
 * nothing until shown, and an older, slower load never overwrites a newer list.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UndoEntry } from '../../ipc/undo';
import type { PanelProps } from '../registry';

const list = vi.fn();
let changed: (() => void) | null = null;
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<object>()), inTauri: () => true }));
vi.mock('../../ipc/undo', async (orig) => ({
  ...(await orig<object>()),
  undoApi: { list: (...a: unknown[]) => list(...a), clear: () => Promise.resolve() },
  listenUndoChanged: (cb: () => void) => {
    changed = cb;
    return Promise.resolve(() => (changed = null));
  },
}));

const { HistoryPanel } = await import('./HistoryPanel');

const T0 = new Date(2026, 11, 8, 12, 0).getTime();
const entry = (id: number, state: UndoEntry['state'] = 'done'): UndoEntry => ({
  id,
  scope: 'data',
  kind: 'db',
  labelKey: 'undo.layout.reset',
  labelArgs: {},
  state,
  changes: 1,
  createdAt: T0 + id * 1000,
  updatedAt: T0 + id * 1000,
});

function dockApi(visible: boolean) {
  let listener: ((e: { isVisible: boolean }) => void) | null = null;
  const api = {
    id: 'h1',
    isVisible: visible,
    onDidVisibilityChange: (fn: (e: { isVisible: boolean }) => void) => {
      listener = fn;
      return { dispose: () => (listener = null) };
    },
  };
  return { api, show: (v: boolean) => act(() => listener?.({ isVisible: v })) };
}

/** A promise the test resolves by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const flush = () => act(async () => undefined);
const fire = () => act(() => changed?.());

beforeEach(() => {
  vi.useFakeTimers();
  changed = null;
  list.mockReset().mockResolvedValue([entry(2), entry(1)]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('HistoryPanel', () => {
  it('refreshes once for a burst of undo changes', async () => {
    const { api } = dockApi(true);
    render(<HistoryPanel {...({ params: {}, api } as unknown as PanelProps)} />);
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i += 1) fire();
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(300));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('loads nothing as a background tab and catches up once when shown', async () => {
    const { api, show } = dockApi(true);
    render(<HistoryPanel {...({ params: {}, api } as unknown as PanelProps)} />);
    await flush();
    show(false);
    for (let i = 0; i < 4; i += 1) fire();
    await act(async () => vi.advanceTimersByTime(1000));
    expect(list).toHaveBeenCalledTimes(1);
    show(true);
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('never lets an older, slower load overwrite a newer list', async () => {
    const slow = deferred<UndoEntry[]>();
    list.mockReturnValueOnce(slow.promise).mockResolvedValue([entry(3, 'undone'), entry(2), entry(1)]);
    const { api } = dockApi(true);
    const { container } = render(<HistoryPanel {...({ params: {}, api } as unknown as PanelProps)} />);
    // A change arrives while the first load is still running: it loads again afterwards.
    fire();
    await act(async () => vi.advanceTimersByTime(300));
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => slow.resolve([entry(1)]));
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('[role="option"]').length).toBe(3);
  });
});
