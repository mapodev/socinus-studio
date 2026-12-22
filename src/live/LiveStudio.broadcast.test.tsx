// @vitest-environment happy-dom
/**
 * Go live / Stop through the studio store (P0 split of LiveStudio.tsx): the session starts in Rust
 * before the encoders, Stop ends both, and encoders that give up while live end the broadcast with
 * the reason in the message line.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../ipc/api';

const state = vi.hoisted(() => ({
  calls: [] as string[],
  events: null as null | { failed: (m: string, cause?: string) => void },
  engines: 0,
  devices: 0,
}));

const settings = (): LiveSettings => ({
  config: {
    destinations: [{ id: 'd1', name: 'YouTube', preset: 'youtube', server: 'rtmps://a.rtmp.youtube.com/live2', output: 'landscape', enabled: true }],
    video: '720p30',
  },
  keys: ['d1'],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenHere: async () => () => undefined,
  api: { listVersions: async () => [] },
  preachingApi: { save: async () => ({ id: 's1' }) },
  liveApi: {
    settings: async () => settings(),
    takeCue: async () => null,
    status: async () => null,
    // Scene collection and media library (LibraryPanel): nothing saved yet.
    showLoad: async () => null,
    showSave: async (id: string) => ({ id, name: '', updatedAt: 0, scenes: 1, readOnly: false }),
    showList: async () => [],
    mediaList: async () => ({ items: [], totalBytes: 0, maxBytes: 0, maxItems: 0 }),
    start: async (req: { outputs: { width: number }[]; destinations: string[] }) => void state.calls.push(`start ${req.outputs[0]!.width} ${req.destinations.join(',')}`),
    stop: async () => void state.calls.push('stop'),
  },
}));

vi.mock('./support', () => ({
  probeEnvironment: async () => ({}),
  supportOf: () => ({ ok: true }),
}));

vi.mock('./engine', () => ({
  PUSH_BACKLOG_WARN: 100,
  LiveEngine: class {
    sampleRate = 48_000;
    closed = false;
    constructor(_canvas: unknown, _video: unknown, _label: unknown, events: { failed: (m: string, cause?: string) => void }) {
      state.events = events;
      state.engines++;
    }
    setMicrophone = async () => void state.devices++;
    setLowerThird = async () => void state.devices++;
    requestKeyFrame = () => undefined;
    startEncoding = async (outputs: { width: number }[]) => void state.calls.push(`encode ${outputs[0]!.width}`);
    stopEncoding = async () => void state.calls.push('stopEncoding');
    dispose = () => undefined;
  },
}));

const { LiveStudio } = await import('./LiveStudio');
async function goLive() {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Go live' })));
  await settle();
}
const { useSettings } = await import('../app/store');
await import('./texts');

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.calls = [];
  state.events = null;
  state.engines = 0;
  state.devices = 0;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [], addEventListener: () => undefined, removeEventListener: () => undefined },
  });
});
afterEach(cleanup);

/** The studio's message line (dockview's announcements are a second, empty alert region). */
const messageLine = () => screen.getAllByRole('alert').find((e) => e.classList.contains('live-message'))!;

async function settle() {
  for (let i = 0; i < 20; i++) await act(async () => undefined);
}

describe('Live Studio broadcast', () => {
  it('goes live (Rust session first, then the encoders) and stops again', async () => {
    render(<LiveStudio />);
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Go live' })));
    await settle();
    expect(state.calls).toEqual(['start 1280 d1', 'encode 1280']);
    expect(screen.getAllByRole('status')[0]!.textContent).toBe('On air');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'End stream' })));
    await settle();
    expect(state.calls).toEqual(['start 1280 d1', 'encode 1280', 'stopEncoding', 'stop']);
    expect(screen.getByRole('button', { name: 'Go live' })).toBeTruthy();
  });

  // A failed engine on air is made again (broadcast.test.ts, QA1 #3); refused batches mean the Rust session is gone.
  it('ends the broadcast when Rust refuses its batches and says why', async () => {
    render(<LiveStudio />);
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Go live' })));
    await settle();
    await act(async () => state.events!.failed('[live] push: not live', 'push'));
    await settle();
    expect(state.calls.slice(-2)).toEqual(['stopEncoding', 'stop']);
    expect(messageLine().textContent).toMatch(/stream data no longer reaches the app.*not live/);
    expect(screen.getByRole('button', { name: 'Go live' })).toBeTruthy();
  });

  it('ends the stream in Rust when the studio goes away on air', async () => {
    const view = render(<LiveStudio />);
    await settle();
    await goLive();
    view.unmount();
    await settle();
    expect(state.calls).toEqual(['start 1280 d1', 'encode 1280', 'stop']);
  });

  it('restarts nothing on air when the language changes', async () => {
    render(<LiveStudio />);
    await settle();
    await goLive();
    const before = { engines: state.engines, devices: state.devices, calls: [...state.calls] };
    await act(async () => useSettings.setState({ uiLang: 'de' }));
    await settle();
    expect({ engines: state.engines, devices: state.devices, calls: state.calls }).toEqual(before);
    expect(screen.getByRole('button', { name: 'Sendung beenden' })).toBeTruthy();
  });
});
