// @vitest-environment happy-dom
/**
 * Cameras panel: one block per camera source of the show, each with its own device (kept on this
 * computer, "off" included) and its mirror (saved with the show); every camera opens at once.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import { useSettings } from '../../app/store';
import type { LiveEngine } from '../engine';
import type { CameraSource } from '../scene/model';
import { CAMERAS_KEY, LEGACY_CAMERA_KEY } from '../sources/camera';
import { createLiveStore, LiveStoreContext, type LiveStore } from '../store';
import { DevicesPanel } from './DevicesPanel';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

let opened: (string | undefined)[];

class Track extends EventTarget {
  readonly kind = 'video';
  readyState = 'live';
  constructor(
    readonly label: string,
    readonly deviceId: string,
  ) {
    super();
  }
  getSettings() {
    return { deviceId: this.deviceId };
  }
  stop() {
    this.readyState = 'ended';
  }
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  localStorage.clear();
  opened = [];
  const devices = [
    { kind: 'videoinput', deviceId: 'front', label: 'Front', groupId: 'g' },
    { kind: 'videoinput', deviceId: 'usb', label: 'USB', groupId: 'h' },
  ];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: async () => devices,
      getUserMedia: async (c: MediaStreamConstraints) => {
        const id = ((c.video as MediaTrackConstraints).deviceId as { exact?: string } | undefined)?.exact;
        opened.push(id);
        const d = devices.find((x) => x.deviceId === (id ?? 'front'))!;
        const t = new Track(d.label, d.deviceId);
        return { getVideoTracks: () => [t], getTracks: () => [t] };
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
});
afterEach(cleanup);

/** The device pickers and the mirror pickers (their ids end in "-mirror"). */
const devicePickers = () => (screen.getAllByRole('combobox') as HTMLSelectElement[]).filter((s) => !s.id.endsWith('-mirror'));
const mirrorPickers = () => (screen.getAllByRole('combobox') as HTMLSelectElement[]).filter((s) => s.id.endsWith('-mirror'));

const two: CameraSource[] = [
  { id: 'camera-1', kind: 'camera', name: '', deviceId: '', mirror: true },
  { id: 'camera-2', kind: 'camera', name: 'Guest', deviceId: '', mirror: false },
];

async function mount(cameras: CameraSource[] = two): Promise<LiveStore> {
  const store = createLiveStore(settings);
  const engine = { closed: false, sourceTrack: vi.fn(async () => true), sourcePump: vi.fn(), sourceReset: vi.fn() };
  store.setState((s) => ({ show: { ...s.show, sources: [...s.show.sources.filter((x) => x.kind !== 'camera'), ...cameras] }, engine: engine as unknown as LiveEngine, engineGen: 1 }));
  render(
    <LiveStoreContext value={store}>
      <DevicesPanel />
    </LiveStoreContext>,
  );
  for (let i = 0; i < 10; i++) await act(async () => undefined);
  return store;
}

describe('DevicesPanel', () => {
  it('opens every camera source at once, each on its own device', async () => {
    await mount();
    expect(opened).toEqual(['front', 'usb']);
    expect(devicePickers().map((s) => s.value)).toEqual(['auto', 'auto']);
    expect(mirrorPickers().map((s) => s.value)).toEqual(['preview', 'off']);
    expect(screen.getByText('Guest')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Automatic (USB)' })).toBeTruthy();
  });

  it('keeps "off" and a device on this computer, and the mirror in the show', async () => {
    const store = await mount();
    const [first, second] = devicePickers();
    fireEvent.change(first!, { target: { value: 'off' } });
    fireEvent.change(second!, { target: { value: 'front' } });
    fireEvent.change(mirrorPickers()[1]!, { target: { value: 'preview' } });
    for (let i = 0; i < 5; i++) await act(async () => undefined);
    expect(JSON.parse(localStorage.getItem(CAMERAS_KEY)!)).toEqual({ choices: { 'camera-1': null, 'camera-2': 'front' } });
    expect(store.getState().show.sources.find((s) => s.id === 'camera-2')).toEqual(expect.objectContaining({ mirror: true }));
    expect(store.getState().show.sources.find((s) => s.id === 'camera-2')).not.toHaveProperty('mirrorOutput');
    expect(screen.queryByText(/Viewers then see the picture reversed/)).toBeNull();
    // On air too: an explicit choice, with a note.
    fireEvent.change(mirrorPickers()[0]!, { target: { value: 'all' } });
    for (let i = 0; i < 5; i++) await act(async () => undefined);
    expect(store.getState().show.sources.find((s) => s.id === 'camera-1')).toMatchObject({ mirror: true, mirrorOutput: true });
    expect(screen.getByText(/Viewers then see the picture reversed/)).toBeTruthy();
    fireEvent.change(mirrorPickers()[0]!, { target: { value: 'off' } });
    for (let i = 0; i < 5; i++) await act(async () => undefined);
    expect(store.getState().show.sources.find((s) => s.id === 'camera-1')).toEqual(expect.objectContaining({ mirror: false }));
    expect(store.getState().show.sources.find((s) => s.id === 'camera-1')).not.toHaveProperty('mirrorOutput');
    expect(opened.at(-1)).toBe('front');
    cleanup();
    opened = [];
    await mount();
    expect(opened).toEqual(['front']);
    expect(devicePickers().map((s) => s.value)).toEqual(['off', 'front']);
  });

  it('takes "no camera" of the single picker before', async () => {
    localStorage.setItem(LEGACY_CAMERA_KEY, JSON.stringify({ camera: null, mirror: true }));
    await mount();
    expect(opened).toEqual(['front']);
    expect(devicePickers()[0]!.value).toBe('off');
    expect(localStorage.getItem(LEGACY_CAMERA_KEY)).toBeNull();
  });

  it('a camera that failed to open has a "Try again" (audit B4)', async () => {
    const md = navigator.mediaDevices as unknown as { getUserMedia: (c: MediaStreamConstraints) => Promise<unknown> };
    const open = md.getUserMedia;
    md.getUserMedia = async () => {
      throw new DOMException('in use', 'NotReadableError');
    };
    await mount([two[0]!]);
    expect(screen.getByText(/The camera is in use by another app/)).toBeTruthy();
    md.getUserMedia = open;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    for (let i = 0; i < 5; i++) await act(async () => undefined);
    expect(opened).toEqual(['front']);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('says when the show has no camera', async () => {
    await mount([]);
    expect(screen.getByText(/This show has no camera source/)).toBeTruthy();
    expect(opened).toEqual([]);
  });
});
