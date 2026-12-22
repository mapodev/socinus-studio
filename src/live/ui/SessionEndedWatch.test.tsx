// @vitest-environment happy-dom
/**
 * The session ended without the Live Studio (QA1 #1, `live::watchdog`): the reloaded Live Studio
 * shows the reason that waited in Rust; a page still on air or recording ends its broadcast with
 * it; workspace windows show a notice.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSessionEnded, LiveSettings } from '../../ipc/api';

const ipc = vi.hoisted(() => ({
  take: vi.fn<() => Promise<LiveSessionEnded | null>>(),
  listener: null as ((e: LiveSessionEnded) => void) | null,
}));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    takeLiveSessionEnded: ipc.take,
    onLiveSessionEnded: (cb: (e: LiveSessionEnded) => void) => {
      ipc.listener = cb;
      return Promise.resolve(() => {
        ipc.listener = null;
      });
    },
  };
});
const broadcast = vi.hoisted(() => ({ endBroadcast: vi.fn(), endRecordingOnly: vi.fn() }));
vi.mock('../broadcast', () => broadcast);

const { SessionEndedWatch } = await import('./SessionEndedWatch');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { startLiveEndedNotice } = await import('../../app/liveEnded');
const { useUi } = await import('../../app/ui');
const { useSettings } = await import('../../app/store');

const settings = (): LiveSettings => ({
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

function mount(phase: 'off' | 'live' | 'recording') {
  const store = createLiveStore(settings());
  store.setState({ phase });
  render(
    <LiveStoreContext value={store}>
      <SessionEndedWatch />
    </LiveStoreContext>,
  );
  return store;
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  ipc.take.mockReset().mockResolvedValue(null);
  ipc.listener = null;
  broadcast.endBroadcast.mockReset();
  broadcast.endRecordingOnly.mockReset();
  useUi.getState().showNotice(null);
});
afterEach(cleanup);

describe('Live Studio', () => {
  it('shows the reason that waited while its page reloaded', async () => {
    ipc.take.mockResolvedValueOnce({ reason: 'reload' });
    const store = mount('off');
    await flush();
    expect(store.getState().message).toBe('Broadcast ended: the Live Studio was reloaded. A running recording was closed.');
    expect(broadcast.endBroadcast).not.toHaveBeenCalled();
  });

  it('ends a broadcast still on air when Rust reports missing frames, and takes the reason', async () => {
    const store = mount('live');
    await flush();
    expect(store.getState().message).toBeNull();
    act(() => ipc.listener?.({ reason: 'no-frames' }));
    const text = 'Broadcast ended: the Live Studio stopped delivering frames. A running recording was closed.';
    expect(broadcast.endBroadcast).toHaveBeenCalledWith(store, expect.anything(), text, true);
    expect(ipc.take).toHaveBeenCalledTimes(2);
  });

  it('ends a recording alone the recording way', async () => {
    const store = mount('recording');
    await flush();
    act(() => ipc.listener?.({ reason: 'no-frames' }));
    expect(broadcast.endRecordingOnly).toHaveBeenCalledWith(store, expect.anything(), expect.stringContaining('stopped delivering frames'));
    expect(broadcast.endBroadcast).not.toHaveBeenCalled();
  });

  it('stops listening when it unmounts', async () => {
    mount('off');
    await flush();
    expect(ipc.listener).not.toBeNull();
    cleanup();
    expect(ipc.listener).toBeNull();
  });
});

describe('workspace windows', () => {
  it('show a notice in the UI language for every reported end', async () => {
    useSettings.setState({ uiLang: 'de' });
    const stop = startLiveEndedNotice();
    await flush();
    act(() => ipc.listener?.({ reason: 'no-frames' }));
    expect(useUi.getState().notice).toEqual({ text: 'Sendung beendet: Das Live-Studio hat keine Bilder mehr geliefert. Eine laufende Aufnahme wurde abgeschlossen.', error: true });
    act(() => ipc.listener?.({ reason: 'reload' }));
    expect(useUi.getState().notice?.text).toContain('neu geladen');
    stop();
    expect(ipc.listener).toBeNull();
  });
});
