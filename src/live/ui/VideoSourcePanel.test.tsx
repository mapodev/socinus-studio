// @vitest-environment happy-dom
/** Video sources (package F) in the "Add source" menu and their properties, with the players on fakes. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaImport, LiveMediaItem, LiveSettings } from '../../ipc/api';
import type { VideoSource } from '../scene/model';
import type { MediaDriver } from '../sources/video';

const state = vi.hoisted(() => ({
  items: [] as LiveMediaItem[],
  importResult: null as LiveMediaImport | null,
  importKinds: [] as (string | null)[],
  drivers: [] as (MediaDriver & { emitLoaded: () => void })[],
}));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  liveMediaUrl: (id: string, thumb = false) => `livemedia://localhost/${id}${thumb ? '.thumb' : ''}`,
  liveApi: {
    mediaList: async () => ({ items: state.items, totalBytes: 0, maxBytes: 1, maxItems: 1 }),
    mediaImport: async (kind: string | null) => {
      state.importKinds.push(kind);
      const r = state.importResult!;
      state.items = [...r.added, ...state.items];
      return r;
    },
  },
}));

// The players run on a fake driver (no media decoding in happy-dom).
vi.mock('../sources/video', async (original) => {
  const real = await original<typeof import('../sources/video')>();
  const fakes = await import('../sources/testFakes');
  const open = (): MediaDriver => {
    const on = new Map<string, (() => void)[]>();
    const d = {
      width: 1280,
      height: 720,
      duration: 8,
      currentTime: 0,
      paused: true,
      ready: true,
      element: null,
      play: () => {
        d.paused = false;
        return Promise.resolve();
      },
      pause: () => void (d.paused = true),
      seek: (s: number) => void (d.currentTime = s),
      setLoop: () => undefined,
      draw: () => undefined,
      onFrame: () => () => undefined,
      on: (e: string, cb: () => void) => void on.set(e, [...(on.get(e) ?? []), cb]),
      dispose: () => undefined,
      emitLoaded: () => on.get('loaded')?.forEach((cb) => cb()),
    };
    state.drivers.push(d);
    return d;
  };
  return {
    ...real,
    gifSupported: () => true,
    startVideoSources: (store: Parameters<typeof real.startVideoSources>[0], onError: Parameters<typeof real.startVideoSources>[1]) =>
      real.startVideoSources(store, onError, { open, canvas: fakes.fakeCanvases().make as never, now: () => 0, every: () => () => undefined, gif: true }),
  };
});

const { SourcesPanel } = await import('./SourcesPanel');
const { LayersPanel } = await import('./LayersPanel');
const { VideoSources, clock } = await import('./VideoSourcePanel');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { editedScene } = await import('../scene/edit');
const { provideVideoAudio } = await import('../sources/video');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const media = (id: string, name: string, patch: Partial<LiveMediaItem> = {}): LiveMediaItem => ({
  id: id.repeat(64).slice(0, 64),
  kind: 'video',
  format: 'mp4',
  name,
  bytes: 1,
  width: 1280,
  height: 720,
  durationMs: 8000,
  addedAt: 1,
  thumb: null,
  ...patch,
});

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.items = [media('a', 'Intro.mp4'), media('b', 'Loop.webm', { format: 'webm', durationMs: 65_500 }), media('c', 'Spin.gif', { kind: 'image', format: 'gif', durationMs: null }), media('d', 'Cross.png', { kind: 'image', format: 'png', durationMs: null })];
  state.importResult = null;
  state.importKinds = [];
  state.drivers = [];
});
afterEach(() => {
  cleanup();
  provideVideoAudio(null);
});

async function settle() {
  for (let i = 0; i < 10; i++) await act(async () => undefined);
}

function mount() {
  const store = createLiveStore(settings);
  store.setState({ media: { items: state.items, totalBytes: 0, maxBytes: 1, maxItems: 1 } });
  render(
    <LiveStoreContext value={store}>
      <div className="live-dock">
        <LayersPanel />
        <SourcesPanel />
        <VideoSources />
      </div>
    </LiveStoreContext>,
  );
  return store;
}

async function addVideo() {
  fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Add source' })).getByRole('menuitem', { name: 'Video' }));
  await settle();
}

const video = (store: ReturnType<typeof createLiveStore>) => store.getState().show.sources.find((s) => s.kind === 'video') as VideoSource;

describe('video source', () => {
  it('is added from the "Add source" menu with its defaults, on top and selected', async () => {
    const store = mount();
    await addVideo();
    const v = video(store);
    expect(v).toMatchObject({ mediaId: null, loop: true, restart: true, inS: 0, outS: null, end: 'hold', muted: false, volume: 1 });
    const scene = editedScene(store.getState().show);
    expect(scene.items.at(-1)!.sourceId).toBe(v.id);
    expect(store.getState().editor.selected).toBe(scene.items.at(-1)!.id);
    expect(screen.getByText('No file chosen.')).toBeTruthy();
    // Without the audio mixer the sound stays off air, and the panel says so.
    expect(screen.getByRole('note').textContent).toContain('sound of videos does not go on air yet');
  });

  it('lists videos and GIFs (not pictures) and plays the one picked', async () => {
    const store = mount();
    await addVideo();
    const list = within(screen.getByRole('list', { name: 'Videos and GIFs of the media library' }));
    expect(list.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Choose Intro.mp4', 'Choose Loop.webm', 'Choose Spin.gif']);
    expect(list.getByRole('button', { name: 'Choose Loop.webm' }).textContent).toContain('1:05.5');
    fireEvent.click(list.getByRole('button', { name: 'Choose Intro.mp4' }));
    await settle();
    expect(video(store).mediaId).toBe(state.items[0]!.id);
    expect(screen.getByRole('button', { name: 'Choose Intro.mp4' }).getAttribute('aria-pressed')).toBe('true');
    // On air: the player opened the file and plays it.
    expect(state.drivers).toHaveLength(1);
    act(() => state.drivers[0]!.emitLoaded());
    await settle();
    expect(screen.getAllByRole('status').some((s) => s.textContent === 'Playing')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await settle();
    expect(state.drivers[0]!.paused).toBe(true);
    expect(screen.getAllByRole('status').some((s) => s.textContent === 'Paused')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(state.drivers[0]!.paused).toBe(false);
  });

  it('edits loop, restart, in and out points, the end and the sound', async () => {
    const store = mount();
    await addVideo();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Intro.mp4' }));
    await settle();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Loop' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Restart when its scene goes on air' }));
    const start = screen.getByRole('spinbutton', { name: 'Start (s)' });
    fireEvent.change(start, { target: { value: '1,5' } });
    fireEvent.blur(start);
    const end = screen.getByRole('spinbutton', { name: 'End (s)' });
    fireEvent.change(end, { target: { value: '99' } });
    fireEvent.blur(end);
    expect(video(store)).toMatchObject({ loop: false, restart: false, inS: 1.5, outS: 8 });
    // An end before the start plays to the end; a start after the end drops the end.
    fireEvent.change(end, { target: { value: '1' } });
    fireEvent.blur(end);
    expect(video(store).outS).toBeNull();
    fireEvent.change(end, { target: { value: '6' } });
    fireEvent.blur(end);
    fireEvent.change(start, { target: { value: '7' } });
    fireEvent.blur(start);
    expect(video(store)).toMatchObject({ inS: 7, outS: null });
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mute' }));
    expect(video(store)).toMatchObject({ end: 'hide', muted: true });
    expect((screen.getByRole('slider', { name: 'Volume (%)' }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mute' }));
    fireEvent.change(screen.getByRole('slider', { name: 'Volume (%)' }), { target: { value: '40' } });
    expect(video(store)).toMatchObject({ muted: false, volume: 0.4 });
    // The fit is a layer edit (undoable), like for pictures.
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }));
    const item = editedScene(store.getState().show).items.at(-1)!;
    expect(item.layouts.landscape!.fit).toBe('fill');
  });

  it('marks in and out points at the current position', async () => {
    const store = mount();
    await addVideo();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Intro.mp4' }));
    await settle();
    act(() => state.drivers[0]!.emitLoaded());
    state.drivers[0]!.seek(2.25);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Set the start to the current position' }));
    state.drivers[0]!.seek(5.5);
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await settle();
    state.drivers[0]!.seek(5.5);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Set the end to the current position' }));
    expect(video(store)).toMatchObject({ inS: 2.25, outS: 5.5 });
    fireEvent.click(screen.getByRole('button', { name: 'Play to the end' }));
    expect(video(store).outS).toBeNull();
  });

  it('hides in and out points and sound for a GIF', async () => {
    mount();
    await addVideo();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Spin.gif' }));
    await settle();
    expect(screen.queryByRole('spinbutton', { name: 'Start (s)' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Mute' })).toBeNull();
    expect(screen.getByText('GIFs play whole; start and end apply to videos.')).toBeTruthy();
  });

  it('imports videos and picks the first one', async () => {
    const store = mount();
    await addVideo();
    const fresh = media('e', 'Sermon.mov', { format: 'mov' });
    state.importResult = { added: [fresh], existing: [], failed: [{ name: 'notes.txt', reason: 'unsupported', limit: null }] };
    fireEvent.click(screen.getByRole('button', { name: 'Import videos …' }));
    await settle();
    expect(state.importKinds).toEqual(['video']);
    expect(video(store).mediaId).toBe(fresh.id);
    expect(screen.getByText('Not added: notes.txt (format or size, see Media).')).toBeTruthy();
  });

  it('drops the mixer hint once the audio mixer takes video sound', async () => {
    mount();
    await addVideo();
    expect(screen.queryByRole('note')).toBeTruthy();
    act(() => provideVideoAudio({ attach: () => true, level: () => undefined, detach: () => undefined }));
    await settle();
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('clock', () => {
  it('shows minutes, seconds and tenths', () => {
    expect(clock(0)).toBe('0:00.0');
    expect(clock(65.55)).toBe('1:05.5');
    expect(clock(3725.2)).toBe('1:02:05.2');
    expect(clock(NaN)).toBe('–');
  });
});
