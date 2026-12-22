// @vitest-environment happy-dom
/**
 * The stats dock (package P): CPU, frame time, frame rate and drops; a card per output with the
 * bitrate Rust measured, per destination, and for a recording; CPU polled only while shown.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveRecordStatus, LiveSessionStatus, LiveSettings } from '../../ipc/api';

const ipc = vi.hoisted(() => ({ cpu: 0, status: 0, percent: 42.4 as number | null }));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  liveStatsApi: {
    cpu: async () => {
      ipc.cpu++;
      return { percent: ipc.percent, cores: 8 };
    },
  },
  liveApi: {
    ...(await original<typeof import('../../ipc/api')>()).liveApi,
    status: async () => {
      ipc.status++;
      return null;
    },
  },
}));

const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { setDockShown } = await import('./dockState');
const { StatsPanel } = await import('./StatsPanel');
await import('../texts');

const settings: LiveSettings = {
  config: {
    destinations: [{ id: 'yt', name: 'YouTube', preset: 'youtube', server: 'rtmps://a.example/live2', output: 'landscape', enabled: true }],
    video: '720p30',
  },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
} as unknown as LiveSettings;

const liveStatus = {
  uptimeS: 65,
  videoFrames: 1950,
  audioFrames: 3000,
  inputKbps: 4700,
  destinations: [{ id: 'yt', state: 'live', error: null, kbps: 4620, bytesSent: 38_000_000, queueMs: 140, dropped: 2, reconnects: 1, uptimeS: 65 }],
  outputs: [{ format: 'landscape', kbps: 4380 }],
} as LiveSessionStatus;

function setup() {
  const store = createLiveStore(settings);
  const landscape = store.getState().show.formats.find((f) => f.active)!;
  store.setState({
    phase: 'live',
    status: liveStatus,
    stats: {
      fps: 30,
      encoding: true,
      encoded: 1990,
      dropped: 10,
      keyFrames: 33,
      encodeQueue: 1,
      levelDb: -60,
      trackInWorker: false,
      frameMs: 6.4,
      frameMsMax: 11.2,
      outputs: { [landscape.id]: { encoded: 1990, dropped: 10, keyFrames: 33, encodeQueue: 1, width: 1280, height: 720, state: 'ok' } },
    },
  });
  render(
    <LiveStoreContext value={store}>
      <StatsPanel />
    </LiveStoreContext>,
  );
  return store;
}

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => undefined);
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  ipc.cpu = 0;
  ipc.status = 0;
  ipc.percent = 42.4;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('stats dock', () => {
  it('shows the load, the frame time against its budget, the frame rate and the drops', async () => {
    setup();
    await settle();
    const tile = (label: string) => screen.getByText(label, { selector: '.live-stats-tile-head span' }).closest('.live-stats-tile') as HTMLElement;
    expect(within(tile('CPU')).getByText('42 %')).toBeTruthy();
    expect(within(tile('CPU')).getByText('Load of the whole computer (8 cores)')).toBeTruthy();
    expect(within(tile('Frame time')).getByText('6.4 ms')).toBeTruthy();
    expect(within(tile('Frame time')).getByText('budget 33.3 ms, max 11.2 ms')).toBeTruthy();
    expect(tile('Frame time').dataset.level).toBe('ok');
    expect(within(tile('Frame rate')).getByText('30')).toBeTruthy();
    expect(within(tile('Dropped')).getByText('0.50 %')).toBeTruthy();
    expect(tile('Dropped').dataset.level).toBe('warn');
    expect(within(tile('CPU')).getByRole('img', { name: 'good' })).toBeTruthy();
  });

  it('lists each output with its measured bitrate and each destination with its health', async () => {
    setup();
    await settle();
    const [output, dest] = screen.getAllByRole('listitem');
    expect(within(output!).getByText('4.4 Mbit/s')).toBeTruthy();
    expect(within(output!).getByText('Running')).toBeTruthy();
    expect(within(output!).getByText('1280×720 · 30')).toBeTruthy();
    expect(within(dest!).getByText('YouTube')).toBeTruthy();
    expect(within(dest!).getByText('4.6 Mbit/s')).toBeTruthy();
    expect(within(dest!).getByText('140.0 ms')).toBeTruthy();
    expect(within(dest!).getByText('01:05')).toBeTruthy();
    expect(dest!.dataset.level).toBe('ok');
  });

  it('shows a running recording with its average bitrate', async () => {
    const store = setup();
    const status: LiveRecordStatus = {
      state: 'recording',
      reason: null,
      error: null,
      elapsedMs: 10_000,
      bytes: 6_250_000,
      freeBytes: 50_000_000_000,
      remainingS: null,
      lowDisk: false,
      droppedFragments: 0,
      folder: '/rec',
      files: [],
    };
    await act(async () => store.setState({ recording: { step: 'on', status, formats: ['landscape'] } }));
    expect(screen.getByText('Average bitrate').nextSibling?.textContent).toBe('5.0 Mbit/s');
  });

  it('says what is missing off air and polls the CPU only while the dock is shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const store = createLiveStore(settings);
    ipc.percent = null;
    render(
      <LiveStoreContext value={store}>
        <StatsPanel />
      </LiveStoreContext>,
    );
    await settle();
    expect(screen.getByText('Not on air.')).toBeTruthy();
    expect(screen.getAllByText('–').length).toBeGreaterThan(0);
    const before = ipc.cpu;
    expect(before).toBeGreaterThan(0);
    await act(async () => void vi.advanceTimersByTime(3000));
    expect(ipc.cpu).toBeGreaterThan(before);
    await act(async () => setDockShown(store, 'stats', false));
    const hidden = ipc.cpu;
    await act(async () => void vi.advanceTimersByTime(5000));
    expect(ipc.cpu).toBe(hidden);
    expect(ipc.status).toBe(0);
  });
});
