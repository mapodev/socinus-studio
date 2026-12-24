// @vitest-environment happy-dom
/**
 * The presenter dock (package S8): on air, next, the notes and the run clock of the group; Back,
 * Next and a Blank button that turns into Restore while blanked; the buttons name their keys.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  listenHere: async () => () => undefined,
}));
vi.mock('../sources/verse', async (original) => ({
  ...(await original<typeof import('../sources/verse')>()),
  browserLayerDeps: () => ({ canvas: () => null, fontsReady: () => Promise.resolve() }),
}));

const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { defaultShow } = await import('../scene/model');
const { videoSettings } = await import('../encode');
const { BibleLayers, withRunSheet } = await import('../sources/bible');
const { startContent } = await import('../content/run');
const { contentStateOf } = await import('../content/cards');
const { presenterClockOf } = await import('../content/presenter');
await import('../content/cards/point');
const { PresenterPanel } = await import('./PresenterPanel');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const group = { docId: 'sermon:1', cueId: 'c1', title: 'Predigt zu Röm 5', plannedS: 60 };

describe('presenter dock', () => {
  let content: ReturnType<typeof startContent>;
  let bible: InstanceType<typeof BibleLayers>;

  beforeEach(() => {
    useSettings.setState({ uiLang: 'en' });
  });

  afterEach(() => {
    cleanup();
    content.dispose();
    bible.dispose();
  });

  it('shows on air, next, notes and the overrun; blank turns into restore and back', async () => {
    const store = createLiveStore(settings);
    store.setState({
      show: withRunSheet(defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait')), [
        { id: 'p1', kind: 'point', number: 'I', title: 'Gottes Liebe', sub: '', group, notes: 'Slowly here' },
        { id: 'p2', kind: 'point', number: 'II', title: 'Glaube', sub: '', group },
      ]),
    });
    bible = new BibleLayers(store, { say: () => undefined, fail: () => undefined }, null);
    bible.register();
    content = startContent(store, { say: () => undefined, fail: () => undefined, t: (k) => k, uiLang: () => 'en' });
    render(
      <LiveStoreContext value={store}>
        <PresenterPanel />
      </LiveStoreContext>,
    );
    await act(async () => void (await content.take(store.getState().show.runSheet![0]!)));
    expect(screen.getByText('On air').nextElementSibling?.textContent).toContain('Gottes Liebe');
    expect(screen.getByText('Up next').nextElementSibling?.textContent).toContain('Glaube');
    expect(screen.getByRole('region', { name: 'Notes' }).textContent).toBe('Slowly here');
    // The clock ran past the cue's plan: shown in carmine.
    act(() => presenterClockOf(store).setState({ key: 'sermon:1\u001fc1', since: Date.now() - 90_000 }));
    await act(async () => void (await new Promise((r) => setTimeout(r, 600))));
    expect(document.querySelector('.live-presenter-clock.is-over')?.textContent).toMatch(/\+0:3\d over time/);
    // The buttons name their keys (the window's hotkey map).
    const blankButton = screen.getByRole('button', { name: /Blank/ });
    expect(blankButton.getAttribute('aria-keyshortcuts')).toBe('B Period');
    expect(screen.getByRole('button', { name: /Next/ }).getAttribute('aria-keyshortcuts')).toBe('PageDown');
    expect(blankButton.getAttribute('aria-pressed')).toBe('false');
    await act(async () => void fireEvent.click(blankButton));
    expect(contentStateOf(store).getState().card).toBeNull();
    const restore = screen.getByRole('button', { name: /Restore/ });
    expect(restore.getAttribute('aria-pressed')).toBe('true');
    // The notes stay while blanked.
    expect(screen.getByRole('region', { name: 'Notes' }).textContent).toBe('Slowly here');
    await act(async () => void fireEvent.click(restore));
    expect(contentStateOf(store).getState().card?.entryId).toBe('p1');
    expect(screen.getByRole('button', { name: /Blank/ }).getAttribute('aria-pressed')).toBe('false');
  });
});
