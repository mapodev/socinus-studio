// @vitest-environment happy-dom
/**
 * Audio mixer panel (package H) on fake Web Audio: strips for the show's channels, fader, mute and
 * solo, the meter, adding a test tone, the settings sheet with filters and the echo warning; all
 * edits land in `show.audio` (saved with the show).
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import { CHANNEL_PROCESSOR } from '../audio/protocol';
import { FakeStream, FakeTrack, installFakeAudio, type FakeAudioContext } from '../audio/testAudio';

const { MixerPanel, dbLabel, meterPercent } = await import('./MixerPanel');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { videoAudioRouted } = await import('../sources/video');
const { audioOffersOf } = await import('../audio/inputs');
const { gainToDb, mixOf } = await import('../audio/model');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

let contexts: FakeAudioContext[];

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  contexts = installFakeAudio();
  // RNNoise bytes (the voice chain loads them); the fake worklet never compiles them.
  vi.stubGlobal('fetch', async () => new Response(new ArrayBuffer(8)));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async () => new FakeStream([new FakeTrack('Studio mic')]),
      enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'usb', label: 'USB interface', groupId: 'g' }],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 10; i++) await act(async () => undefined);
}

async function mount() {
  const store = createLiveStore(settings);
  render(
    <LiveStoreContext value={store}>
      <div className="live-dock">
        <MixerPanel />
      </div>
    </LiveStoreContext>,
  );
  await settle();
  return store;
}

const strips = () => within(screen.getByRole('list', { name: 'Audio mixer' }));

describe('MixerPanel', () => {
  it('says so when the web view has no AudioWorklet', async () => {
    vi.unstubAllGlobals();
    await mount();
    expect(screen.getByText(/needs Web Audio with AudioWorklet/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add audio input' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the default microphone and the master; fader and mute land in the show', async () => {
    const store = await mount();
    expect(contexts).toHaveLength(1);
    const fader = strips().getByRole('slider', { name: 'Volume of Studio mic' });
    // The master is pinned below the scrolling channel list, never one of its rows (QA 2026-12-19:
    // a sticky master row covered the second channel in a short dock).
    expect(strips().queryByRole('slider', { name: 'Volume of Master' })).toBeNull();
    const master = screen.getByRole('list', { name: 'Master' });
    expect(within(master).getByRole('slider', { name: 'Volume of Master' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Audio mixer' }).compareDocumentPosition(master) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(store.getState().show.audio).toBeUndefined();
    fireEvent.change(fader, { target: { value: '650' } });
    fireEvent.pointerUp(fader);
    expect(mixOf(store.getState().show).channels[0]!.volumeDb).toBeCloseTo(-10, 1);
    expect(store.getState().show.audio).toBeDefined();
    fireEvent.click(strips().getByRole('button', { name: 'Mute Studio mic' }));
    expect(mixOf(store.getState().show).channels[0]!.muted).toBe(true);
    expect(strips().getByRole('button', { name: 'Unmute Studio mic' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a refused microphone shows why and a "Try again" that opens the device again (QA 2026-12-19)', async () => {
    let calls = 0;
    (navigator.mediaDevices as { getUserMedia: () => Promise<unknown> }).getUserMedia = async () => {
      calls += 1;
      if (calls === 1) throw new DOMException('denied', 'NotAllowedError');
      return new FakeStream([new FakeTrack('Studio mic')]);
    };
    await mount();
    const retry = strips().getByRole('button', { name: 'Try again' });
    fireEvent.click(retry);
    await settle();
    expect(calls).toBe(2);
    expect(strips().queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(strips().getByRole('slider', { name: 'Volume of Studio mic' })).toBeTruthy();
  });

  it('an unplugged microphone is said in the message line and runs again once it is back (audit B1)', async () => {
    const tracks: FakeTrack[] = [];
    let listed: string[] = [];
    let changed: () => void = () => undefined;
    Object.assign(navigator.mediaDevices, {
      getUserMedia: async () => {
        tracks.push(new FakeTrack('Studio mic', 'usb'));
        return new FakeStream([tracks.at(-1)!]);
      },
      enumerateDevices: async () => listed.map((deviceId) => ({ kind: 'audioinput', deviceId, label: deviceId, groupId: 'g' })),
      addEventListener: (type: string, l: () => void) => void (type === 'devicechange' && (changed = l)),
    });
    const store = await mount();
    expect(tracks).toHaveLength(1);
    await act(async () => void tracks[0]!.dispatchEvent(new Event('ended')));
    expect(store.getState().message).toContain('The microphone was disconnected.');
    expect(strips().getByRole('button', { name: 'Try again' })).toBeTruthy();
    listed = ['usb'];
    await act(async () => changed());
    await settle();
    expect(tracks).toHaveLength(2);
    expect(strips().queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('solo puts a channel alone on the monitor (not saved) and warns about echo for a microphone', async () => {
    const store = await mount();
    const solo = strips().getByRole('button', { name: 'Hear Studio mic alone (solo)' });
    fireEvent.click(solo);
    expect(solo.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/causes echo/);
    const node = contexts[0]!.worklets(CHANNEL_PROCESSOR)[0]!;
    expect(node.port.last<{ params: { toMonitor: boolean } }>('params')!.params.toMonitor).toBe(true);
    expect(store.getState().show.audio).toBeUndefined();
  });

  it('takes over the sound of video sources while it runs (package F hook)', async () => {
    expect(videoAudioRouted()).toBe(false);
    const store = await mount();
    expect(videoAudioRouted()).toBe(true);
    expect(audioOffersOf(store).routesElements).toBe(true);
    cleanup();
    expect(videoAudioRouted()).toBe(false);
  });

  it('draws the meter from the worklet’s readings', async () => {
    await mount();
    const node = contexts[0]!.worklets(CHANNEL_PROCESSOR)[0]!;
    act(() => node.port.reply({ type: 'meter', reading: { peak: [0.125, 0.125], rms: [0.09, 0.09], clip: true }, activity: {} }));
    const meter = document.querySelector<HTMLElement>('[data-channel="mic-1"] .live-mixer-meter')!;
    expect(meter.dataset.peakDb).toBe('-18.1');
    expect(meter.querySelector<HTMLElement>('.live-mixer-clip')!.dataset.on).toBe('true');
    expect(meter.querySelector<HTMLElement>('.live-mixer-bar')!.style.getPropertyValue('--peak')).toBe(`${meterPercent(gainToDb(0.125))}%`);
  });

  it('adds a test tone, opens its settings and edits its filter chain', async () => {
    const store = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Add audio input' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Test tone (1 kHz, −18 dBFS)' }));
    await settle();
    const channels = mixOf(store.getState().show).channels;
    expect(channels.map((c) => c.kind)).toEqual(['device', 'tone']);
    const dialog = screen.getByRole('dialog', { name: 'Settings of Test tone 1000 Hz' });
    // Outside the dock, which would cut it (Sheet.tsx).
    expect(dialog.closest('.live-dock')).toBeNull();
    const sheet = within(dialog);
    fireEvent.change(sheet.getByRole('combobox', { name: 'Add filter …' }), { target: { value: 'voice' } });
    expect(mixOf(store.getState().show).channels[1]!.filters.map((f) => f.kind)).toEqual(['suppress', 'gate', 'compressor', 'limiter']);
    fireEvent.click(sheet.getByRole('checkbox', { name: 'Noise gate on' }));
    expect(mixOf(store.getState().show).channels[1]!.filters[1]!.on).toBe(false);
    fireEvent.click(sheet.getAllByRole('button', { name: 'Move up' })[2]!);
    expect(mixOf(store.getState().show).channels[1]!.filters.map((f) => f.kind)).toEqual(['suppress', 'compressor', 'gate', 'limiter']);
    fireEvent.click(sheet.getByRole('button', { name: 'Remove Limiter' }));
    expect(mixOf(store.getState().show).channels[1]!.filters).toHaveLength(3);
    // Monitoring a tone is no echo risk; a microphone is.
    fireEvent.click(sheet.getByRole('radio', { name: 'Monitor and output' }));
    expect(mixOf(store.getState().show).channels[1]!.monitor).toBe('both');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: 'Remove channel' }));
    await settle();
    expect(mixOf(store.getState().show).channels.map((c) => c.kind)).toEqual(['device']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('labels levels in dB', () => {
    const t = (k: string, v?: Record<string, unknown>) => (k === 'live.mixer.db' ? `${String(v!.db)} dB` : '−∞');
    expect(dbLabel(-100, t as never)).toBe('−∞');
    expect(dbLabel(-6, t as never)).toBe('−6.0 dB');
    expect(dbLabel(3, t as never)).toBe('+3.0 dB');
    expect(meterPercent(0)).toBe(100);
    expect(meterPercent(-30)).toBe(50);
    expect(meterPercent(-Infinity)).toBe(0);
  });
});
