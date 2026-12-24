// @vitest-environment happy-dom
/**
 * Closing the Live Studio and quitting the app while a session runs (QA 2026-12-19): the close
 * request is answered at once (else Rust takes the page for hung), and after the user confirmed
 * the encoders are flushed and their last batches handed to Rust before `live_close` stops the
 * session; quitting flushes the same way before it answers `live_quit_ready`.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';

const state = vi.hoisted(() => ({
  calls: [] as string[],
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  confirm: true,
  /** Resolves the confirm dialog when set (the dialog stays open until then). */
  answer: null as null | ((ok: boolean) => void),
}));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  listenHere: async (event: string, handler: (e: { payload: unknown }) => void) => {
    state.handlers.set(event, handler);
    return () => void state.handlers.delete(event);
  },
  liveApi: {
    close: async () => void state.calls.push('close'),
    closeAck: async () => void state.calls.push('closeAck'),
    quitReady: async () => void state.calls.push('quitReady'),
    stop: async () => void state.calls.push('stop'),
  },
  liveRecordApi: { stop: async () => ({ files: [], sessionEnded: true }) },
  preachingApi: { save: async () => void state.calls.push('saveSession') },
}));

vi.mock('../../app/confirm', () => ({
  confirmStep: () => {
    state.calls.push('confirm');
    return state.answer ? new Promise<boolean>((resolve) => (state.answer = resolve)) : Promise.resolve(state.confirm);
  },
}));

const { createLiveStore, LiveStoreContext } = await import('../store');
const { LIVE_CLOSE_REQUESTED, LIVE_QUIT_REQUESTED } = await import('../../ipc/api');
const { SessionPanel } = await import('./SessionPanel');

const settings = (): LiveSettings => ({
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});

/** An engine whose flush takes a moment: what Rust gets must wait for it. */
function engine() {
  return {
    closed: false,
    stopEncoding: vi.fn(async () => {
      state.calls.push('flush start');
      await new Promise((r) => setTimeout(r, 20));
      state.calls.push('flushed');
    }),
  };
}

async function setup(phase: 'live' | 'recording' | 'off' = 'live') {
  const store = createLiveStore(settings());
  const e = engine();
  store.setState({ phase, engine: e as never });
  render(
    <LiveStoreContext value={store}>
      <SessionPanel />
    </LiveStoreContext>,
  );
  await act(async () => undefined);
  return { store, engine: e };
}

async function fire(event: string, payload: unknown = null) {
  await act(async () => {
    state.handlers.get(event)!({ payload });
    await new Promise((r) => setTimeout(r, 60));
  });
}

beforeEach(() => {
  state.calls = [];
  state.handlers.clear();
  state.confirm = true;
  state.answer = null;
});
afterEach(cleanup);

describe('closing and quitting while a session runs', () => {
  it('answers the close request before asking, then flushes before Rust stops the session', async () => {
    await setup();
    await fire(LIVE_CLOSE_REQUESTED);
    expect(state.calls).toEqual(['closeAck', 'confirm', 'flush start', 'flushed', 'close']);
  });

  it('answers every request while the dialog is open, and does nothing more on cancel', async () => {
    const { engine: e } = await setup('recording');
    state.answer = () => undefined;
    await fire(LIVE_CLOSE_REQUESTED);
    await fire(LIVE_CLOSE_REQUESTED);
    expect(state.calls).toEqual(['closeAck', 'confirm', 'closeAck']);
    await act(async () => state.answer!(false));
    expect(e.stopEncoding).not.toHaveBeenCalled();
    expect(state.calls).not.toContain('close');
  });

  it('an update the user chose over the session closes the window without asking again, also while it asks (audit B)', async () => {
    await setup();
    await fire(LIVE_CLOSE_REQUESTED, true);
    expect(state.calls).toEqual(['closeAck', 'flush start', 'flushed', 'close']);
    cleanup();
    state.calls = [];
    await setup('recording');
    state.answer = () => undefined;
    await fire(LIVE_CLOSE_REQUESTED);
    await fire(LIVE_CLOSE_REQUESTED, true);
    expect(state.calls).toEqual(['closeAck', 'confirm', 'closeAck', 'flush start', 'flushed', 'close']);
  });

  it('quitting flushes the encoders before it lets the app go', async () => {
    await setup('recording');
    await fire(LIVE_QUIT_REQUESTED);
    expect(state.calls).toEqual(['flush start', 'flushed', 'quitReady']);
  });

  it('a flush that fails or nothing to flush still lets the app go', async () => {
    const { store, engine: e } = await setup();
    e.stopEncoding.mockRejectedValueOnce(new Error('[live] engine timeout: stop'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await fire(LIVE_QUIT_REQUESTED);
    expect(state.calls).toEqual(['quitReady']);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    state.calls = [];
    store.setState({ phase: 'off' });
    await fire(LIVE_QUIT_REQUESTED);
    expect(state.calls).toEqual(['quitReady']);
  });
});
