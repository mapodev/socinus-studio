/**
 * An output stopped while live (package I, `broadcast.ts`): its destinations are turned off the
 * destination panel's way (saved settings; Rust stops them while live), "Resume" encodes it again
 * and turns them on, and the end of the broadcast turns them on for the next one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveConfig, LiveDestination, LiveSettings } from '../ipc/api';

const state = vi.hoisted(() => ({ saved: [] as LiveConfig[], failSave: false }));

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  liveApi: {
    setSettings: async (config: LiveConfig) => {
      if (state.failSave) throw new Error('[live] settings: disk full');
      state.saved.push(structuredClone(config));
      return { ...settings(), config: structuredClone(config) };
    },
    stop: async () => undefined,
  },
  preachingApi: { save: async () => ({ id: 's1' }) },
}));

const { endBroadcast, outputHalted, resumeOutput } = await import('./broadcast');
const { createLiveStore } = await import('./store');

const dest = (id: string, output: string, enabled = true): LiveDestination => ({ id, name: id, preset: 'custom', server: 'rtmp://127.0.0.1/live', output, enabled });

function settings(): LiveSettings {
  return {
    config: { destinations: [dest('yt', 'landscape'), dest('tiktok', 'portrait'), dest('ig', 'portrait'), dest('off', 'portrait', false)], video: '720p30' },
    keys: [],
    presets: [],
    platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
    movedKeys: [],
  };
}

const sp = { t: (key: string, vars?: Record<string, string | number>) => (vars ? `${key} ${JSON.stringify(vars)}` : key), uiLang: 'en' as const };

function live(resume: { ok: boolean; error: string | null } = { ok: true, error: null }) {
  const store = createLiveStore(settings());
  const engine = { closed: false, resumeOutput: vi.fn(async () => resume), stopEncoding: async () => undefined };
  store.setState({ phase: 'live', engine: engine as never });
  return { store, engine };
}

const enabled = (config: LiveConfig) => config.destinations.filter((d) => d.enabled).map((d) => d.id);

beforeEach(() => {
  state.saved = [];
  state.failSave = false;
});

describe('an output stopped while live', () => {
  it("turns its destinations off once and remembers them; the other output's stay on", async () => {
    const { store } = live();
    await outputHalted(store, sp, 'portrait', 'failed');
    expect(state.saved.map(enabled)).toEqual([['yt']]);
    expect(store.getState().halted).toEqual([{ format: 'portrait', reason: 'failed', destinations: ['tiktok', 'ig'] }]);
    // Reported again (lag after failure): nothing more.
    await outputHalted(store, sp, 'portrait', 'lag');
    expect(state.saved).toHaveLength(1);
  });

  it('is ignored when not live', async () => {
    const { store } = live();
    store.setState({ phase: 'stopping' });
    await outputHalted(store, sp, 'portrait', 'lag');
    expect(state.saved).toEqual([]);
    expect(store.getState().halted).toEqual([]);
  });

  it('"Resume" encodes it again and turns its destinations on again', async () => {
    const { store, engine } = live();
    await outputHalted(store, sp, 'portrait', 'lag');
    expect(await resumeOutput(store, sp, 'portrait')).toBe(true);
    expect(engine.resumeOutput).toHaveBeenCalledWith('portrait');
    expect(enabled(state.saved.at(-1)!)).toEqual(['yt', 'tiktok', 'ig']);
    expect(store.getState().halted).toEqual([]);
    // Not stopped: nothing to resume.
    expect(await resumeOutput(store, sp, 'portrait')).toBe(false);
    expect(engine.resumeOutput).toHaveBeenCalledTimes(1);
  });

  it('an encoder that cannot start again keeps the output stopped and says why', async () => {
    const { store } = live({ ok: false, error: '[live] video encoder: no' });
    await outputHalted(store, sp, 'portrait', 'failed');
    expect(await resumeOutput(store, sp, 'portrait')).toBe(false);
    expect(store.getState().halted.map((h) => h.format)).toEqual(['portrait']);
    expect(store.getState().message).toContain('live.encoderFailed');
    expect(state.saved).toHaveLength(1);
  });

  it('the end of the broadcast turns its destinations on again for the next one', async () => {
    const { store } = live();
    await outputHalted(store, sp, 'portrait', 'lag');
    await endBroadcast(store, sp, null);
    expect(store.getState().phase).toBe('off');
    expect(store.getState().halted).toEqual([]);
    expect(enabled(state.saved.at(-1)!)).toEqual(['yt', 'tiktok', 'ig']);
  });

  it('a destination removed meanwhile is skipped; a failed save is reported', async () => {
    const { store } = live();
    await outputHalted(store, sp, 'portrait', 'lag');
    store.setState((s) => ({ settings: { ...s.settings, config: { ...s.settings.config, destinations: s.settings.config.destinations.filter((d) => d.id !== 'ig') } } }));
    state.failSave = true;
    expect(await resumeOutput(store, sp, 'portrait')).toBe(true);
    expect(store.getState().message).toBe('live.err.settings (disk full)');
    state.failSave = false;
    await outputHalted(store, sp, 'portrait', 'lag');
    expect(store.getState().halted).toEqual([{ format: 'portrait', reason: 'lag', destinations: [] }]);
  });
});
