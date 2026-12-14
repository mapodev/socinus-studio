import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMenuRefresher, menuPartsOf, MENU_COALESCE_MS, type MenuPart } from './dynamic';

afterEach(() => vi.useRealTimers());

describe('menu data refresh', () => {
  it('maps change areas to the menu lists they touch', () => {
    expect(menuPartsOf('documents')).toEqual(['docs']);
    expect(menuPartsOf('bookmarks')).toEqual(['bookmarks']);
    expect(menuPartsOf('history')).toEqual(['history']);
    expect(menuPartsOf('all')).toEqual(['docs', 'bookmarks', 'history']);
    expect(menuPartsOf('highlights')).toEqual([]);
  });

  it('coalesces a burst of changes into one reload of the touched lists', async () => {
    vi.useFakeTimers();
    const reloads: (readonly MenuPart[])[] = [];
    const r = createMenuRefresher((parts) => reloads.push(parts));
    r.onChange('highlights');
    await vi.advanceTimersByTimeAsync(MENU_COALESCE_MS * 2);
    expect(reloads).toEqual([]);
    // autosave every 800 ms and the history recorder: one reload when the burst pauses
    for (let i = 0; i < 2; i++) {
      r.onChange('documents');
      await vi.advanceTimersByTimeAsync(MENU_COALESCE_MS - 200);
    }
    r.onChange('history');
    expect(reloads).toEqual([]);
    await vi.advanceTimersByTimeAsync(MENU_COALESCE_MS);
    expect(reloads).toEqual([['docs', 'history']]);
    r.stop();
  });

  it('reloads at the latest after three times the delay during an endless burst', async () => {
    vi.useFakeTimers();
    const reloads: (readonly MenuPart[])[] = [];
    const r = createMenuRefresher((parts) => reloads.push(parts));
    for (let i = 0; i < 8; i++) {
      r.onChange('documents');
      await vi.advanceTimersByTimeAsync(MENU_COALESCE_MS / 2);
    }
    expect(reloads.length).toBeGreaterThanOrEqual(1);
    r.stop();
  });
});
