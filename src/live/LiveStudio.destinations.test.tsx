// @vitest-environment happy-dom
/**
 * Destinations (package J): several go live at once, one is turned off while the others stay on
 * air (the last one cannot be), the health line shows each, new destinations come with their
 * platform's server and route, keys never reach the page, and a platform setting goes onto the
 * routed format.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveConfig, LiveDestination, LiveDestStatus, LiveSessionStatus, LiveSettings } from '../ipc/api';

const dest = (id: string, preset: LiveDestination['preset'], patch: Partial<LiveDestination> = {}): LiveDestination => ({
  id,
  name: id === 'yt' ? 'YouTube' : id === 'tw' ? 'Twitch' : id,
  preset,
  server: 'rtmps://host/app',
  output: 'landscape',
  enabled: true,
  ...patch,
});

const state = vi.hoisted(() => ({
  config: null as unknown as LiveConfig,
  keys: [] as string[],
  saved: [] as LiveConfig[],
  keySet: [] as [string, string][],
  starts: [] as string[][],
  outputs: [] as string[][],
  status: null as LiveSessionStatus | null,
  /** What reached Rust, in order. */
  calls: [] as string[],
  /** Rust answers a save / a start only once this resolves. */
  saving: null as Promise<void> | null,
  starting: null as Promise<void> | null,
}));

const settings = (): LiveSettings => ({
  config: structuredClone(state.config),
  keys: [...state.keys],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenHere: async () => () => undefined,
  api: { listVersions: async () => [], confirmDialog: async () => true },
  preachingApi: { save: async () => ({ id: 's1' }) },
  liveApi: {
    settings: async () => settings(),
    setSettings: async (config: LiveConfig) => {
      state.calls.push('settings');
      await state.saving;
      state.calls.push('settings saved');
      state.saved.push(structuredClone(config));
      state.config = structuredClone(config);
      return settings();
    },
    keySet: async (id: string, key: string) => {
      state.calls.push('key');
      state.keySet.push([id, key]);
      state.keys.push(id);
    },
    takeCue: async () => null,
    status: async () => state.status,
    showLoad: async () => null,
    showSave: async (id: string) => ({ id, name: '', updatedAt: 0, scenes: 1, readOnly: false }),
    showList: async () => [],
    mediaList: async () => ({ items: [], totalBytes: 0, maxBytes: 0, maxItems: 0 }),
    start: async (req: { destinations: string[]; outputs: { format: string }[] }) => {
      state.starts.push(req.destinations);
      state.outputs.push(req.outputs.map((o) => o.format));
      await state.starting;
    },
    stop: async () => undefined,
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
    backlog = 0;
    droppedBatches = 0;
    pushErrors = 0;
    setMicrophone = async () => undefined;
    setLowerThird = async () => undefined;
    requestKeyFrame = () => undefined;
    setComposition = () => undefined;
    startEncoding = async () => undefined;
    stopEncoding = async () => undefined;
    dispose = () => undefined;
  },
}));

const { LiveStudio } = await import('./LiveStudio');
const { useSettings } = await import('../app/store');
await import('./texts');

const st = (id: string, s: LiveDestStatus['state'], kbps = 0): LiveDestStatus => ({ id, state: s, error: null, kbps, bytesSent: 0, queueMs: 0, dropped: 0, reconnects: 0, uptimeS: 0 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  useSettings.setState({ uiLang: 'en' });
  state.config = {
    destinations: [dest('yt', 'youtube'), dest('tw', 'twitch'), dest('tiktok', 'tiktok', { output: 'portrait', name: 'TikTok' })],
    video: '720p30',
  };
  state.keys = ['yt', 'tw', 'tiktok'];
  state.saved = [];
  state.keySet = [];
  state.starts = [];
  state.outputs = [];
  state.status = null;
  state.calls = [];
  state.saving = null;
  state.starting = null;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [], addEventListener: () => undefined, removeEventListener: () => undefined },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function settle() {
  for (let i = 0; i < 20; i++) await act(async () => undefined);
}

async function click(el: HTMLElement) {
  await act(async () => void fireEvent.click(el));
  await settle();
}

/** One health poll (every second while live). */
async function poll(status: LiveSessionStatus['destinations']) {
  state.status = { uptimeS: 5, videoFrames: 150, audioFrames: 230, inputKbps: 4600, destinations: status };
  await act(async () => void vi.advanceTimersByTime(1000));
  await settle();
}

const checkbox = (name: string) => screen.getByRole('checkbox', { name: `Stream to ${name}` }) as HTMLInputElement;

describe('Live Studio destinations', () => {
  it('goes live to every ready destination, each format they are routed to, and turns one off while the others stay on air', async () => {
    render(<LiveStudio />);
    await settle();
    // The formats panel says where each format goes.
    expect(screen.getByText('Goes live to TikTok')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Go live' }));
    // TikTok is routed to 9:16: that format goes on air too (dual output).
    expect(state.starts).toEqual([['yt', 'tw', 'tiktok']]);
    expect(state.outputs).toEqual([['landscape', 'portrait']]);

    // The health of YouTube and Twitch is followed here; TikTok's is left out.
    await poll([st('yt', 'live', 4500), st('tw', 'live', 4400)]);
    expect(screen.getByText('2 of 2 destinations live · 8900 kbit/s')).toBeTruthy();
    const alerts = screen.getAllByRole('status').find((e) => e.classList.contains('live-health-alerts'))!;
    expect(within(alerts).getByText('YouTube: live')).toBeTruthy();
    expect(within(alerts).getByText('Twitch: live')).toBeTruthy();

    await click(checkbox('Twitch'));
    expect(state.saved.at(-1)!.destinations.map((d) => [d.id, d.enabled])).toEqual([
      ['yt', true],
      ['tw', false],
      ['tiktok', true],
    ]);
    await poll([st('yt', 'live', 4500), st('tw', 'off')]);
    expect(within(alerts).getByText('Twitch: off')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'End stream' })).toBeTruthy();
    // YouTube is the only one on air now: "End stream" ends it, not its checkbox.
    expect(checkbox('YouTube').disabled).toBe(true);
    expect(checkbox('Twitch').disabled).toBe(false);

    await click(checkbox('Twitch'));
    expect(state.saved.at(-1)!.destinations.find((d) => d.id === 'tw')!.enabled).toBe(true);

    // TikTok off: 9:16 still runs (the outputs stay until the end), with no destination on it.
    await click(checkbox('TikTok'));
    expect(screen.getByText('Running, but no destination takes this format right now')).toBeTruthy();
  });

  it('ends the broadcast when the remaining destination gives up', async () => {
    render(<LiveStudio />);
    await settle();
    await click(screen.getByRole('button', { name: 'Go live' }));
    await poll([st('yt', 'stopped'), st('tw', 'off')]);
    expect(screen.getByRole('button', { name: 'Go live' })).toBeTruthy();
  });

  it('adds a destination with its platform server and route, and keeps the key out of the page', async () => {
    render(<LiveStudio />);
    await settle();
    await act(async () => void fireEvent.change(screen.getByRole('combobox', { name: 'Platform for a new destination' }), { target: { value: 'twitch' } }));
    await click(screen.getByRole('button', { name: 'Add' }));
    const added = state.saved.at(-1)!.destinations.at(-1)!;
    expect(added).toEqual({ id: 'twitch', name: 'Twitch', preset: 'twitch', server: 'rtmps://ingest.global-contribute.live-video.net/app', output: 'landscape', enabled: true });
    // Its editor opens with the platform's hints.
    expect(screen.getByText(/Twitch Creator Dashboard/)).toBeTruthy();

    const secret = 'live_123456789_AbCdEfGhIjKlMnOp';
    await act(async () => void fireEvent.change(screen.getByPlaceholderText('Paste key'), { target: { value: secret } }));
    await click(screen.getByRole('button', { name: 'Save key' }));
    expect(state.keySet).toEqual([['twitch', secret]]);
    expect(document.body.innerHTML).not.toContain(secret);
    expect(JSON.stringify(state.saved)).not.toContain(secret);
    expect(screen.getByText('The key is in the keychain.')).toBeTruthy();
  });

  /** A promise the test resolves. */
  function gate(): { wait: Promise<void>; open: () => void } {
    let open: () => void = () => undefined;
    const wait = new Promise<void>((r) => (open = r));
    return { wait, open };
  }
  const rowOf = (name: string) => screen.getByText(name, { selector: '.live-dest-name' }).closest('li')!;

  it('keeps every one of several quick changes, the key bound after the server typed before it (audit B9)', async () => {
    render(<LiveStudio />);
    await settle();
    const row = rowOf('Twitch');
    await click(within(row).getByRole('button', { name: 'Edit' }));
    const saving = gate();
    state.saving = saving.wait;
    // The server is typed; the clicks that leave the field come before its save is answered.
    const server = within(row).getByRole('textbox', { name: 'Server URL' });
    await act(async () => void fireEvent.change(server, { target: { value: 'rtmps://new/app' } }));
    await act(async () => void fireEvent.blur(server));
    await act(async () => void fireEvent.click(checkbox('YouTube')));
    await act(async () => void fireEvent.change(within(row).getByPlaceholderText('Paste key'), { target: { value: 'abcd-1234' } }));
    await click(within(row).getByRole('button', { name: 'Save key' }));
    expect(state.calls).toEqual(['settings']);
    saving.open();
    await settle();
    expect(state.calls).toEqual(['settings', 'settings saved', 'settings', 'settings saved', 'key']);
    expect(state.config.destinations.map((d) => [d.id, d.server, d.enabled])).toEqual([
      ['yt', 'rtmps://host/app', false],
      ['tw', 'rtmps://new/app', true],
      ['tiktok', 'rtmps://host/app', true],
    ]);
    expect(checkbox('YouTube').checked).toBe(false);
  });

  it('locks the destinations while a start is under way (audit B11)', async () => {
    render(<LiveStudio />);
    await settle();
    const row = rowOf('Twitch');
    await click(within(row).getByRole('button', { name: 'Edit' }));
    const server = within(row).getByRole<HTMLInputElement>('textbox', { name: 'Server URL' });
    const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add' });
    expect([server.disabled, add.disabled]).toEqual([false, false]);
    const starting = gate();
    state.starting = starting.wait;
    await click(screen.getByRole('button', { name: 'Go live' }));
    // The keychain dialog may be open now: a change would be saved without reaching the session.
    expect([server.disabled, add.disabled]).toEqual([true, true]);
    expect(within(row).getByText('The broadcast is starting: destinations cannot be changed meanwhile.')).toBeTruthy();
    starting.open();
    await settle();
    expect(add.disabled).toBe(false);
  });

  it("puts a platform's setting on the routed format", async () => {
    render(<LiveStudio />);
    await settle();
    const row = screen.getByText('Twitch', { selector: '.live-dest-name' }).closest('li')!;
    await click(within(row).getByRole('button', { name: 'Edit' }));
    expect(within(row).getByText('16:9: 720p · 30 fps · 4.5 Mbit/s')).toBeTruthy();
    await click(within(row).getByRole('button', { name: 'Apply' }));
    expect(within(row).getByText('16:9: 1080p · 60 fps · 6 Mbit/s')).toBeTruthy();
    // YouTube shares the format and accepts it: no warning there.
    expect(within(row).queryByText(/takes at most/)).toBeNull();
  });
});
