// @vitest-environment happy-dom
/** Camera panel: the camera choice ("no camera" included) and the mirror survive a reload. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import { useSettings } from '../../app/store';
import { createLiveStore, LiveStoreContext } from '../store';
import { CAMERA_KEY, DevicesPanel } from './DevicesPanel';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

let cameraCalls: (string | null)[];
let mirrorCalls: boolean[];

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  localStorage.clear();
  cameraCalls = [];
  mirrorCalls = [];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam', label: 'Cam', groupId: 'g' }],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
});
afterEach(cleanup);

async function mount() {
  const store = createLiveStore(settings);
  const engine = {
    setCamera: async (c: string | null) => void cameraCalls.push(c),
    setMirror: (m: boolean) => void mirrorCalls.push(m),
  };
  store.setState({ engine: engine as never, engineGen: 1 });
  render(
    <LiveStoreContext value={store}>
      <DevicesPanel />
    </LiveStoreContext>,
  );
  for (let i = 0; i < 5; i++) await act(async () => undefined);
}

describe('DevicesPanel', () => {
  it('starts with the default camera, mirrored', async () => {
    await mount();
    expect(cameraCalls).toEqual(['']);
    expect(mirrorCalls).toEqual([true]);
  });

  it('keeps "no camera" and the mirror across a reload', async () => {
    await mount();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'off' } });
    fireEvent.click(screen.getByRole('checkbox'));
    for (let i = 0; i < 3; i++) await act(async () => undefined);
    expect(JSON.parse(localStorage.getItem(CAMERA_KEY)!)).toEqual({ camera: null, mirror: false });
    cleanup();
    cameraCalls = [];
    mirrorCalls = [];
    await mount();
    expect(cameraCalls).toEqual([null]);
    expect(mirrorCalls).toEqual([false]);
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('off');
  });

  it('ignores a broken saved choice', async () => {
    localStorage.setItem(CAMERA_KEY, '{"camera":42');
    await mount();
    expect(cameraCalls).toEqual(['']);
  });
});
