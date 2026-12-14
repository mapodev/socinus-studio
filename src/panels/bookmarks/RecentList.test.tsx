// @vitest-environment happy-dom
/** Audit round 2: a Bookmarks panel in a hidden dock tab does not reload on every chapter read. */
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';

const changes = vi.hoisted(() => ({ emit: null as null | ((area: string, change: unknown) => void) }));
const history = vi.hoisted(() => vi.fn());
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    listenUserDataChanged: async (cb: (area: string, change: unknown) => void) => {
      changes.emit = cb;
      return () => undefined;
    },
  };
});
vi.mock('../../ipc/bookmarks', async (orig) => {
  const real = await orig<typeof import('../../ipc/bookmarks')>();
  return { ...real, bookmarksApi: { ...real.bookmarksApi, history } };
});

const { RecentList } = await import('./RecentList');

beforeEach(() => {
  useSettings.setState({ uiLang: 'de' });
  history.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RecentList', () => {
  it('only marks the list stale while hidden and reloads once when shown', async () => {
    const catalog = { books: [], works: [] } as never;
    const view = render(<RecentList group={null} catalog={catalog} visible={false} />);
    await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(changes.emit).not.toBeNull());
    for (let i = 0; i < 5; i++) changes.emit?.('history', { area: 'history' });
    await new Promise((r) => setTimeout(r, 20));
    expect(history).toHaveBeenCalledTimes(1);
    view.rerender(<RecentList group={null} catalog={catalog} visible />);
    await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
  });
});
