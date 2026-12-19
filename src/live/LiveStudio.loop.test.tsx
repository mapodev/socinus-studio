// @vitest-environment happy-dom
/**
 * The Live Studio sets the camera, the microphone and the edition list once per engine. Re-renders
 * (new edition arrays, device lists, stats every second) must not restart the camera or refetch
 * the editions; an unstable `t`/`fail` once did exactly that in an endless loop.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../ipc/api';

const calls = vi.hoisted(() => ({ setCamera: 0, setMicrophone: 0, setLowerThird: 0, listVersions: 0, enumerate: 0 }));

const settings: LiveSettings = {
  config: {
    destinations: [{ id: 'd1', name: 'YouTube', preset: 'youtube', server: 'rtmps://a.rtmp.youtube.com/live2', output: 'landscape', enabled: true }],
    video: '720p30',
  },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenHere: async () => () => undefined,
  api: {
    // A new array on every call, as over IPC.
    listVersions: async () => {
      calls.listVersions++;
      return [{ code: 'LUT1912', name: 'Luther 1912', lang: 'de' }];
    },
  },
  liveApi: {
    settings: async () => settings,
    takeCue: async () => null,
    status: async () => null,
    // Scene collection and media library (LibraryPanel): nothing saved yet.
    showLoad: async () => null,
    showSave: async (id: string) => ({ id, name: '', updatedAt: 0, scenes: 1, readOnly: false }),
    showList: async () => [],
    mediaList: async () => ({ items: [], totalBytes: 0, maxBytes: 0, maxItems: 0 }),
  },
}));

vi.mock('./support', () => ({
  probeEnvironment: async () => ({}),
  supportOf: () => ({ ok: true }),
}));

vi.mock('./engine', () => ({
  PUSH_BACKLOG_WARN: 100,
  LiveEngine: class {
    setCamera = async () => void calls.setCamera++;
    setMicrophone = async () => void calls.setMicrophone++;
    setLowerThird = async () => void calls.setLowerThird++;
    setMirror = () => undefined;
    requestKeyFrame = () => undefined;
    dispose = () => undefined;
  },
}));

const { LiveStudio } = await import('./LiveStudio');

afterEach(cleanup);

describe('Live Studio devices and editions', () => {
  it('starts camera, microphone and the edition list once, however often it re-renders', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        // New device arrays on every call: each refresh re-renders the studio.
        enumerateDevices: async () => {
          calls.enumerate++;
          return [{ kind: 'videoinput', deviceId: 'c', label: 'Cam', groupId: 'g' }];
        },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
    render(<LiveStudio />);
    for (let i = 0; i < 50; i++) await act(async () => undefined);
    expect(calls.setCamera).toBe(1);
    expect(calls.setMicrophone).toBe(1);
    expect(calls.listVersions).toBe(1);
    // The verse box paints its layers through `sourceBitmap` (package E), never the engine's own lower third.
    expect(calls.setLowerThird).toBe(0);
    expect(calls.enumerate).toBeLessThanOrEqual(3);
  });
});
