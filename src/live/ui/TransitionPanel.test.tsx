// @vitest-environment happy-dom
/**
 * The transitions dock (package I): studio mode on and off, the transition with its length and
 * direction, the panic scene with its button and key, and the line of stopped outputs with
 * "Resume".
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveConfig, LiveSettings } from '../../ipc/api';

const state = vi.hoisted(() => ({ saved: [] as LiveConfig[] }));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  liveApi: {
    setSettings: async (config: LiveConfig) => {
      state.saved.push(structuredClone(config));
      return { ...settings(), config: structuredClone(config) };
    },
  },
}));

const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { addScene } = await import('../scene/edit');
const { studioOf } = await import('../scene/model');
const { HaltedOutputs, isPanicKey, transitionLabel, TransitionPanel } = await import('./TransitionPanel');

function settings(): LiveSettings {
  return {
    config: { destinations: [{ id: 'tiktok', name: 'TikTok', preset: 'tiktok', server: 'rtmp://127.0.0.1/live', output: 'portrait', enabled: false }], video: '720p30' },
    keys: [],
    presets: [],
    platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
    movedKeys: [],
  };
}

function setup() {
  const store = createLiveStore(settings());
  const show = store.getState().show;
  store.setState({ show: addScene(addScene(show, 'Talk', 'talk'), 'Pause', 'pause') });
  render(
    <LiveStoreContext value={store}>
      <TransitionPanel />
      <HaltedOutputs />
    </LiveStoreContext>,
  );
  return store;
}

async function click(el: HTMLElement) {
  await act(async () => void fireEvent.click(el));
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.saved = [];
});
afterEach(cleanup);

describe('transition helpers', () => {
  it('knows the panic key on the Mac and elsewhere', () => {
    const key = (patch: Partial<KeyboardEvent>) => ({ key: 'P', code: 'KeyP', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false, ...patch });
    expect(isPanicKey(key({ metaKey: true }), true)).toBe(true);
    expect(isPanicKey(key({ ctrlKey: true }), true)).toBe(false);
    expect(isPanicKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(isPanicKey(key({ ctrlKey: true, shiftKey: false }), false)).toBe(false);
    expect(isPanicKey(key({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(isPanicKey(key({ metaKey: true, key: 'b', code: 'KeyB' }), true)).toBe(false);
  });

  it('labels a transition with its kind, direction and length', () => {
    const t = (k: string) => ({ 'live.studio.kind.cut': 'Cut', 'live.studio.kind.fade': 'Fade', 'live.studio.kind.slide': 'Slide' })[k] ?? k;
    expect(transitionLabel({ kind: 'cut', ms: 300, direction: 'left' }, t)).toBe('Cut');
    expect(transitionLabel({ kind: 'fade', ms: 300, direction: 'left' }, t)).toBe('Fade · 300 ms');
    expect(transitionLabel({ kind: 'slide', ms: 500, direction: 'up' }, t)).toBe('Slide ↑ · 500 ms');
  });
});

describe('transitions dock', () => {
  it('turns studio mode on and chooses a fade with its length, or a slide with its direction', async () => {
    const store = setup();
    await click(screen.getByLabelText('Studio mode (preview and program)'));
    expect(studioOf(store.getState().show).on).toBe(true);
    await click(screen.getByRole('button', { name: 'Fade' }));
    const ms = screen.getByLabelText('Duration (ms)');
    await act(async () => void fireEvent.change(ms, { target: { value: '9999' } }));
    await act(async () => void fireEvent.blur(ms));
    expect(studioOf(store.getState().show).transition).toEqual({ kind: 'fade', ms: 5000, direction: 'left' });
    await click(screen.getByRole('button', { name: 'Slide' }));
    await click(screen.getByRole('button', { name: 'Upwards' }));
    expect(studioOf(store.getState().show).transition).toMatchObject({ kind: 'slide', direction: 'up' });
    await click(screen.getByRole('button', { name: 'Cut' }));
    expect(screen.queryByLabelText('Duration (ms)')).toBeNull();
  });

  it('creates a "be right back" scene; the panic button and key cut to it', async () => {
    const store = setup();
    const panicButton = () => screen.getByRole('button', { name: /^Panic:/ });
    expect((panicButton() as HTMLButtonElement).disabled).toBe(true);
    await click(screen.getByRole('button', { name: 'Create a “Be right back” scene' }));
    const id = studioOf(store.getState().show).panicSceneId!;
    expect(store.getState().show.scenes.find((s) => s.id === id)?.name).toBe('Be right back');
    expect(screen.queryByRole('button', { name: 'Create a “Be right back” scene' })).toBeNull();
    await click(panicButton());
    expect(store.getState().show.programSceneId).toBe(id);
    expect((panicButton() as HTMLButtonElement).disabled).toBe(true);
    // Another scene on air; the key cuts back.
    store.setState((s) => ({ show: { ...s.show, programSceneId: 'talk' } }));
    const mac = /Mac/i.test(navigator.platform || navigator.userAgent);
    await act(async () => void fireEvent.keyDown(window, { key: 'p', code: 'KeyP', metaKey: mac, ctrlKey: !mac, shiftKey: true }));
    expect(store.getState().show.programSceneId).toBe(id);
  });

  it('the panic scene can be chosen from the scenes', async () => {
    const store = setup();
    await act(async () => void fireEvent.change(screen.getByLabelText('Safe scene (panic)'), { target: { value: 'pause' } }));
    expect(studioOf(store.getState().show).panicSceneId).toBe('pause');
    expect(screen.getByRole('button', { name: /^Panic: Pause/ })).toBeTruthy();
  });
});

describe('stopped outputs', () => {
  it('lists a stopped output with the destinations turned off; "Resume" brings it back', async () => {
    const store = setup();
    const resumeOutput = vi.fn(async () => ({ ok: true, error: null }));
    await act(async () => store.setState({ phase: 'live', engine: { closed: false, resumeOutput } as never, halted: [{ format: 'portrait', reason: 'failed', destinations: ['tiktok'] }] }));
    expect(screen.getByRole('status').textContent).toContain('Turned off: TikTok.');
    expect(screen.getByRole('status').textContent).toContain('its encoder failed again');
    await click(screen.getByRole('button', { name: 'Resume' }));
    await act(async () => undefined);
    expect(resumeOutput).toHaveBeenCalledWith('portrait');
    expect(store.getState().halted).toEqual([]);
    expect(state.saved.at(-1)!.destinations[0]!.enabled).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('turning one of its destinations on in the destination panel resumes the output', async () => {
    const store = setup();
    const resumeOutput = vi.fn(async () => ({ ok: true, error: null }));
    await act(async () => store.setState({ phase: 'live', engine: { closed: false, resumeOutput } as never, halted: [{ format: 'portrait', reason: 'lag', destinations: ['tiktok'] }] }));
    await act(async () => store.setState((s) => ({ settings: { ...s.settings, config: { ...s.settings.config, destinations: s.settings.config.destinations.map((d) => ({ ...d, enabled: true })) } } })));
    await act(async () => undefined);
    expect(resumeOutput).toHaveBeenCalledWith('portrait');
    expect(store.getState().halted).toEqual([]);
  });
});
