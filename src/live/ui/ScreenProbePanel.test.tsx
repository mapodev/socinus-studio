// @vitest-environment happy-dom
/** Screen sources panel of the Live Studio (package G): add through the picker, states, unsupported webviews. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import type { LiveEngine } from '../engine';

await import('./CanvasEditor'); // registers the source kind names (`live.kind.*`)
const { ScreenProbePanel } = await import('./ScreenProbePanel');
const { LayersPanel } = await import('./LayersPanel');
const { SourcesPanel } = await import('./SourcesPanel');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '26.0' },
  movedKeys: [],
};

class FakeTrack extends EventTarget {
  readonly kind = 'video';
  readyState = 'live';
  muted = false;
  constructor(readonly label: string) {
    super();
  }
  getSettings() {
    return { width: 2560, height: 1440, frameRate: 30, displaySurface: 'window' };
  }
  stop() {
    this.readyState = 'ended';
  }
  applyConstraints() {
    return Promise.resolve();
  }
}

let answer: { resolve: (s: MediaStream) => void; reject: (e: unknown) => void } | null = null;
let calls = 0;

function setMediaDevices(withDisplay: boolean) {
  const md = withDisplay
    ? {
        getSupportedConstraints: () => ({}),
        getDisplayMedia: () => {
          calls += 1;
          return new Promise<MediaStream>((resolve, reject) => (answer = { resolve, reject }));
        },
      }
    : {};
  Object.defineProperty(navigator, 'mediaDevices', { value: md, configurable: true });
}

async function settle() {
  for (let i = 0; i < 10; i++) await act(async () => undefined);
}

function mount(withDock = false) {
  const store = createLiveStore(settings);
  const engine = { closed: false, sourceTrack: async () => true, sourcePump: () => undefined, sourceReset: () => undefined };
  store.setState({ engine: engine as unknown as LiveEngine, engineGen: 1 });
  render(
    <LiveStoreContext value={store}>
      {withDock && (
        <div className="live-dock">
          <LayersPanel />
          <SourcesPanel />
        </div>
      )}
      <ScreenProbePanel />
    </LiveStoreContext>,
  );
  return store;
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  answer = null;
  calls = 0;
});
afterEach(cleanup);

describe('Live Studio screen panel', () => {
  it('explains a webview without screen capture', async () => {
    setMediaDevices(false);
    mount();
    await settle();
    expect(screen.getByText(/cannot capture the screen/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add screen or window …' })).toBeNull();
  });

  it('adds a screen source once a window was picked and shows what it captures', async () => {
    setMediaDevices(true);
    const store = mount();
    await settle();
    expect(screen.getByText(/No screen source yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add screen or window …' }));
    // The picker opens inside the click; the button waits for it.
    expect(calls).toBe(1);
    await settle();
    expect(screen.getByText('Choose a screen or window in the system picker …')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add screen or window …' })).toHaveProperty('disabled', true);
    const track = new FakeTrack('Keynote – Sermon');
    await act(async () => answer!.resolve({ getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream));
    await settle();
    expect(store.getState().show.sources.filter((s) => s.kind === 'screen')).toHaveLength(1);
    expect(screen.getByText('Capturing')).toBeTruthy();
    expect(screen.getByText('Window: Keynote – Sermon · 2560×1440 · 30 fps')).toBeTruthy();
    // WebKit has no cursor constraint: the system decides, the checkbox says so.
    expect(screen.getByRole('checkbox', { name: 'Show mouse pointer' })).toHaveProperty('disabled', true);

    // The system ends the capture (window closed).
    await act(async () => void track.dispatchEvent(new Event('ended')));
    expect(screen.getByText('Ended')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/Sharing “Keynote – Sermon” ended/);
    expect(screen.getByRole('button', { name: 'Pick another …' })).toBeTruthy();
  });

  it('adds a screen layer from the "Add source" menu, opens the picker at once and shows its controls as properties', async () => {
    setMediaDevices(true);
    const store = mount(true);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add source' })).getByRole('menuitem', { name: 'Screen' }));
    expect(calls).toBe(1);
    await settle();
    const source = store.getState().show.sources.find((s) => s.kind === 'screen')!;
    expect(source).toBeTruthy();
    const top = store.getState().show.scenes[0]!.items.at(-1)!;
    expect(top.sourceId).toBe(source.id);
    expect(store.getState().editor.selected).toBe(top.id);
    const props = within(screen.getByRole('region', { name: /^Properties/ }));
    expect(props.getByText('Choose a screen or window in the system picker …')).toBeTruthy();
    const track = new FakeTrack('Keynote – Sermon');
    await act(async () => answer!.resolve({ getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream));
    await settle();
    expect(props.getByText('Capturing')).toBeTruthy();
    expect(props.getByRole('button', { name: 'Pick another …' })).toBeTruthy();
  });

  it('says that nothing was shared when the picker is cancelled', async () => {
    setMediaDevices(true);
    const store = mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Add screen or window …' }));
    await act(async () => answer!.reject(new DOMException('The request is not allowed', 'NotAllowedError')));
    await settle();
    expect(screen.getByRole('alert').textContent).toMatch(/^Nothing shared: cancelled in the picker or not allowed/);
    expect(store.getState().show.sources.some((s) => s.kind === 'screen')).toBe(false);
  });
});
