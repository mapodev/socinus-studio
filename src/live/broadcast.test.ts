/**
 * An output stopped while live (package I, `broadcast.ts`): its destinations are turned off the
 * destination panel's way (saved settings; Rust stops them while live), "Resume" encodes it again
 * and turns them on, and the end of the broadcast turns them on for the next one. While recording
 * off air (package K) it is only remembered; going live meanwhile leaves its destinations off.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveConfig, LiveDestination, LiveSettings } from '../ipc/api';
import { timingScale } from '../testing/budget';

// The node environment has no Web Storage: a small one in memory (`broadcast.ts` marks destinations it turned off there).
const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});

const state = vi.hoisted(() => ({ saved: [] as LiveConfig[], failSave: false, started: [] as string[][], failRecordStart: false, stops: 0, starting: null as Promise<void> | null, stopping: null as Promise<void> | null, saving: null as Promise<void> | null }));

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  liveApi: {
    setSettings: async (config: LiveConfig) => {
      await state.saving;
      if (state.failSave) throw new Error('[live] settings: disk full');
      state.saved.push(structuredClone(config));
      return { ...settings(), config: structuredClone(config) };
    },
    stop: async () => {
      state.stops += 1;
      await state.stopping;
    },
    start: async (req: { destinations: string[] }) => {
      state.started.push(req.destinations);
      await state.starting;
    },
  },
  liveRecordApi: {
    start: async () => {
      if (state.failRecordStart) throw new Error('[live] record: low disk space: 1000');
      return { state: 'waiting' };
    },
    stop: vi.fn(async () => ({ files: [], sessionEnded: true })),
  },
  preachingApi: { save: async () => ({ id: 's1' }) },
}));

const { ENGINE_RESTARTS, REBUILD_GAP_MS, TURNED_OFF_KEY, applyStatus, endBroadcast, engineFailed, flushForExit, goLive, outputHalted, restoreTurnedOff, resumeOutput } = await import('./broadcast');
const { startRecording } = await import('./record');
const { changeConfig } = await import('./settingsQueue');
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
  state.started = [];
  state.failRecordStart = false;
  state.stops = 0;
  state.starting = null;
  state.stopping = null;
  state.saving = null;
  localStorage.removeItem(TURNED_OFF_KEY);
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

  it('keeps a change of the destinations that is still being saved (audit B9)', async () => {
    const { store } = live();
    let open: () => void = () => undefined;
    state.saving = new Promise<void>((r) => (open = r));
    const renamed = changeConfig(store, (c) => ({ ...c, destinations: c.destinations.map((d) => (d.id === 'yt' ? { ...d, name: 'New name' } : d)) }));
    const halted = outputHalted(store, sp, 'portrait', 'lag');
    open();
    await Promise.all([renamed, halted]);
    const last = state.saved.at(-1)!;
    expect(last.destinations[0]!.name).toBe('New name');
    expect(enabled(last)).toEqual(['yt']);
    // A save that fails does not hold back the next one.
    state.failSave = true;
    await expect(changeConfig(store, (c) => ({ ...c }))).rejects.toThrow('disk full');
    state.failSave = false;
    expect(await resumeOutput(store, sp, 'portrait')).toBe(true);
    expect(enabled(state.saved.at(-1)!)).toEqual(['yt', 'tiktok', 'ig']);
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

describe('an output stopped while recording off air (package K)', () => {
  /** Recording both formats without a stream; every destination has its key. */
  function recording() {
    const { store, engine } = live();
    store.setState((s) => ({
      phase: 'recording',
      recording: { step: 'on', status: null, formats: ['landscape', 'portrait'] },
      settings: { ...s.settings, keys: ['yt', 'tiktok', 'ig'] },
      show: { ...s.show, formats: s.show.formats.map((f) => ({ ...f, active: true })) },
    }));
    return { store, engine };
  }

  it('is remembered without turning destinations off; "Resume" encodes it again', async () => {
    const { store, engine } = recording();
    await outputHalted(store, sp, 'portrait', 'lag');
    expect(state.saved).toEqual([]);
    expect(store.getState().halted).toEqual([{ format: 'portrait', reason: 'lag', destinations: [] }]);
    expect(await resumeOutput(store, sp, 'portrait')).toBe(true);
    expect(engine.resumeOutput).toHaveBeenCalledWith('portrait');
    expect(store.getState().halted).toEqual([]);
    expect(state.saved).toEqual([]);
  });

  it('going live leaves its destinations off; ending the stream turns them on, the output stays stopped', async () => {
    const { store } = recording();
    await outputHalted(store, sp, 'portrait', 'lag');
    await goLive(store, sp);
    expect(state.started).toEqual([['yt']]);
    expect(state.saved.map(enabled)).toEqual([['yt']]);
    expect(store.getState().phase).toBe('live');
    expect(store.getState().halted).toEqual([{ format: 'portrait', reason: 'lag', destinations: ['tiktok', 'ig'] }]);
    await endBroadcast(store, sp, null);
    expect(store.getState().phase).toBe('recording');
    expect(enabled(state.saved.at(-1)!)).toEqual(['yt', 'tiktok', 'ig']);
    expect(store.getState().halted).toEqual([{ format: 'portrait', reason: 'lag', destinations: [] }]);
  });

  it('with every format stopped nothing goes live and the window says why', async () => {
    const { store } = recording();
    await outputHalted(store, sp, 'landscape', 'lag');
    await outputHalted(store, sp, 'portrait', 'failed');
    await goLive(store, sp);
    expect(state.started).toEqual([]);
    expect(state.saved).toEqual([]);
    expect(store.getState().phase).toBe('recording');
    expect(store.getState().message).toBe('live.record.haltedOnly');
  });
});

describe('races found in the QA night (2026-12-19)', () => {
  const fakeEngine = () => ({ closed: false, sampleRate: 48_000, startEncoding: vi.fn(async () => undefined), stopEncoding: vi.fn(async () => undefined) });

  it('going live with another first format starts the encoders of the preview’s new engine', async () => {
    // Only the 9:16 destination has a key: 9:16 becomes the first format, the frame size changes.
    const store = createLiveStore({ ...settings(), keys: ['tiktok'] });
    const old = fakeEngine();
    const next = fakeEngine();
    store.setState({ engine: old as never });
    // What the preview does (`PreviewPanel`): a new frame size disposes the engine and makes a new one.
    store.subscribe((s, prev) => {
      if (s.show !== prev.show && (s.engine as unknown) === old) {
        old.closed = true;
        setTimeout(() => store.setState({ engine: next as never }), 30);
      }
    });
    await goLive(store, sp);
    expect(old.startEncoding).not.toHaveBeenCalled();
    expect(next.startEncoding).toHaveBeenCalledTimes(1);
    expect(state.started).toEqual([['tiktok']]);
    expect(store.getState().phase).toBe('live');
  });

  it('an engine failing off air is replaced (once within the gap) and the message names no broadcast', () => {
    const store = createLiveStore(settings());
    engineFailed(store, sp, '[live] compositor: the graphics context was lost (GPU restarted)');
    expect(store.getState().engineKey).toBe(1);
    expect(store.getState().message).toContain('live.error');
    expect(store.getState().message).not.toContain('live.broadcastEnded');
    engineFailed(store, sp, '[live] compositor: worker stopped');
    expect(store.getState().engineKey).toBe(1);
  });

  it('a second failure off air within the gap gets its new engine when the gap is over', () => {
    vi.useFakeTimers();
    try {
      const store = createLiveStore(settings());
      engineFailed(store, sp, '[live] compositor: the graphics context was lost (GPU restarted)');
      // The new engine dies too (the GPU switched twice): nothing within the gap ...
      store.setState({ engine: { closed: true } as never });
      vi.advanceTimersByTime(2_000);
      engineFailed(store, sp, '[live] compositor: the graphics context was lost (GPU restarted)');
      engineFailed(store, sp, '[live] compositor: worker stopped');
      expect(store.getState().engineKey).toBe(1);
      // ... one more engine when it is over, not a dead preview for good.
      vi.advanceTimersByTime(REBUILD_GAP_MS);
      expect(store.getState().engineKey).toBe(2);
      vi.advanceTimersByTime(REBUILD_GAP_MS * 3);
      expect(store.getState().engineKey).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a health poll answering after the end does not bring back the destinations', () => {
    const store = createLiveStore(settings());
    applyStatus(store, sp, { uptimeS: 3, videoFrames: 90, audioFrames: 140, inputKbps: 4000, destinations: [{ id: 'yt', state: 'live', error: null, kbps: 4000, bytesSent: 1, queueMs: 0, dropped: 0, reconnects: 0, uptimeS: 3 }] });
    expect(store.getState().status).toBeNull();
  });

  it('a recording whose start fails after the stream ended stops the encoders', async () => {
    const { store, engine } = live();
    store.setState({ engine: { ...engine, sampleRate: 48_000 } as never });
    state.failRecordStart = true;
    const starting = startRecording(store, sp);
    // The stream ends while the recording starts (`endStreamOnly` leaves phase `recording`).
    store.setState({ phase: 'recording' });
    await starting;
    expect(store.getState().recording).toBeNull();
    expect(store.getState().phase).toBe('off');
  });
});

/** A studio on air whose preview makes a new engine for every `engineKey` (as `PreviewPanel` does). */
function onAir(phase: 'live' | 'recording' = 'live', failingStarts = 0, onStart: (store: ReturnType<typeof createLiveStore>) => void = () => undefined) {
  const store = createLiveStore(settings());
  interface FakeEngine {
    closed: boolean;
    startEncoding: ReturnType<typeof vi.fn>;
    resumeOutput: ReturnType<typeof vi.fn>;
    stopEncoding: ReturnType<typeof vi.fn>;
  }
  const engines: FakeEngine[] = [];
  let starts = failingStarts;
  function make(): FakeEngine {
    const e = {
      closed: false,
      sampleRate: 48_000,
      encodingOrigin: 777_000,
      encodingSampleRate: 44_100,
      startEncoding: vi.fn(async (_outputs: unknown, _resume?: unknown) => {
        onStart(store);
        if (starts-- > 0) throw new Error('[live] video unsupported: avc1 1280×720');
      }),
      stopEncoding: vi.fn(async () => undefined),
      resumeOutput: vi.fn(async () => ({ ok: true, error: null })),
    };
    engines.push(e);
    return e;
  }
  store.setState({ phase, engine: make() as never, ...(phase === 'recording' ? { recording: { step: 'on' as const, status: null, formats: ['landscape'] } } : {}) });
  store.subscribe((s, prev) => {
    if (s.engineKey === prev.engineKey) return;
    (s.engine as unknown as { closed: boolean } | null)!.closed = true;
    setTimeout(() => store.setState({ engine: make() as never }), 10);
  });
  return { store, engines };
}

/** Waits until `check` passes, however busy the machine is (a new engine comes after 10 ms, the restart looks every 20 ms). */
const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000 * timingScale(), interval: 5 });
/** Time enough for one more engine: nothing further may happen in it. */
const quiet = () => new Promise((r) => setTimeout(r, 80 * timingScale()));
/** The restart is over and the session goes on with the new engine. */
const restarted = (store: ReturnType<typeof createLiveStore>) => until(() => expect(store.getState().message).toBe('live.engineRestarted'));

describe('QA round 1: the engine fails on air (#3)', () => {

  it('a new engine continues the session: same clock and rate, the stream and the session go on', async () => {
    const { store, engines } = onAir();
    engineFailed(store, sp, '[live] compositor: the graphics context was lost (GPU restarted)', 'worker');
    await restarted(store);
    await quiet();
    expect(engines).toHaveLength(2);
    expect(engines[1]!.startEncoding).toHaveBeenCalledWith(expect.any(Array), { originMs: 777_000, sampleRate: 44_100 });
    expect(store.getState().phase).toBe('live');
    expect(state.stops).toBe(0);
    expect(store.getState().message).toBe('live.engineRestarted');
  });

  it('a stopped output runs again in the new engine and its destinations come back', async () => {
    const { store, engines } = onAir();
    await outputHalted(store, sp, 'portrait', 'failed');
    engineFailed(store, sp, '[live] video encoder: for good', 'encoder');
    await until(() => expect(store.getState().halted).toEqual([]));
    expect(engines[1]!.resumeOutput).toHaveBeenCalledWith('portrait');
    expect(enabled(state.saved.at(-1)!)).toEqual(['yt', 'tiktok', 'ig']);
  });

  it('a new engine that fails while it resumes a stopped output is made again (QA2 Live #2)', async () => {
    const { store, engines } = onAir();
    await outputHalted(store, sp, 'portrait', 'failed');
    let failedOnce = false;
    // The second engine's encoders die while its stopped output is being resumed.
    const unsubscribe = store.subscribe(() => {
      const second = engines[1];
      if (!second || failedOnce) return;
      failedOnce = true;
      second.resumeOutput.mockImplementation(async () => {
        engineFailed(store, sp, '[live] video encoder: died again', 'encoder');
        return { ok: true, error: null };
      });
    });
    engineFailed(store, sp, '[live] video encoder: for good', 'encoder');
    await until(() => expect(engines).toHaveLength(3));
    await restarted(store);
    await quiet();
    unsubscribe();
    expect(engines[1]!.resumeOutput).toHaveBeenCalledWith('portrait');
    expect(engines).toHaveLength(3);
    expect(engines[2]!.startEncoding).toHaveBeenCalledWith(expect.any(Array), { originMs: 777_000, sampleRate: 44_100 });
    expect(store.getState().phase).toBe('live');
    expect(store.getState().message).toBe('live.engineRestarted');
  });

  it('recording off air continues the same way', async () => {
    const { store, engines } = onAir('recording');
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    await restarted(store);
    expect(engines[1]!.startEncoding).toHaveBeenCalledTimes(1);
    expect(store.getState().phase).toBe('recording');
    expect(store.getState().recording?.step).toBe('on');
  });

  it(`ends the broadcast only after ${ENGINE_RESTARTS} restarts within the window`, async () => {
    const { store, engines } = onAir();
    for (let i = 0; i < ENGINE_RESTARTS; i++) {
      engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
      await restarted(store);
      expect(store.getState().phase).toBe('live');
    }
    expect(engines).toHaveLength(ENGINE_RESTARTS + 1);
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    await until(() => expect(store.getState().message).toContain('live.broadcastEnded'));
    await quiet();
    expect(store.getState().phase).toBe('off');
    expect(state.stops).toBe(1);
    expect(store.getState().message).toContain('live.broadcastEnded');
  });

  it('a new engine that cannot start is tried again within the budget, then the broadcast ends', async () => {
    const { store, engines } = onAir('live', 99);
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    await until(() => expect(store.getState().message).toContain('live.broadcastEnded'));
    await quiet();
    expect(engines).toHaveLength(ENGINE_RESTARTS + 1);
    expect(store.getState().phase).toBe('off');
    expect(store.getState().message).toContain('live.broadcastEnded');
  });

  it('the broadcast ended while the new engine started: no further engine is made', async () => {
    // Ending the broadcast stops the new engine's start under way (it rejects as cancelled).
    const { store, engines } = onAir('live', 1, (s) => s.setState({ phase: 'off' }));
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    await until(() => expect(engines[1]!.startEncoding).toHaveBeenCalled());
    await quiet();
    expect(engines).toHaveLength(2);
    expect(store.getState().message).not.toBe('live.engineRestarted');
  });

  it('refused pushes end the broadcast at once: the Rust session is gone', async () => {
    const { store, engines } = onAir();
    engineFailed(store, sp, '[live] push: not live', 'push');
    await until(() => expect(store.getState().phase).toBe('off'));
    await quiet();
    expect(engines).toHaveLength(1);
    expect(store.getState().phase).toBe('off');
  });
});

describe('the engine fails while a stream joins or leaves a running recording (audit B7, B8)', () => {
  /** A promise the test resolves (Rust starting or stopping the stream). */
  function gate(): { wait: Promise<void>; open: () => void } {
    let open: () => void = () => undefined;
    const wait = new Promise<void>((r) => (open = r));
    return { wait, open };
  }
  const recording = { step: 'on' as const, status: null, formats: ['landscape'] };

  it('the stream is ended during the restart: the recording gets the new engine (audit B7)', async () => {
    const { store, engines } = onAir('live');
    store.setState({ recording });
    const stopping = gate();
    state.stopping = stopping.wait;
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    const ending = endBroadcast(store, sp, null);
    expect(store.getState().phase).toBe('stopping');
    // The new engine arrives while Rust is still stopping the stream.
    await restarted(store);
    expect(store.getState().phase).toBe('stopping');
    stopping.open();
    await ending;
    expect(store.getState().phase).toBe('recording');
    expect(engines).toHaveLength(2);
    expect(engines[1]!.startEncoding).toHaveBeenCalledTimes(1);
    expect(engines[1]!.stopEncoding).not.toHaveBeenCalled();
    expect(store.getState().recording?.step).toBe('on');
  });

  it('an engine that fails while the stream ends or joins is made again and the recording goes on (audit B8)', async () => {
    const { store, engines } = onAir('recording');
    store.setState((s) => ({ settings: { ...s.settings, keys: ['yt'] } }));
    const starting = gate();
    state.starting = starting.wait;
    const joining = goLive(store, sp);
    expect(store.getState().phase).toBe('starting');
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    await restarted(store);
    starting.open();
    await joining;
    expect(store.getState().phase).toBe('live');
    expect(engines).toHaveLength(2);
    expect(engines[1]!.startEncoding).toHaveBeenCalledTimes(1);
    expect(state.stops).toBe(0);

    const stopping = gate();
    state.stopping = stopping.wait;
    const ending = endBroadcast(store, sp, null);
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    await restarted(store);
    stopping.open();
    await ending;
    expect(store.getState().phase).toBe('recording');
    expect(engines).toHaveLength(3);
    expect(engines[2]!.startEncoding).toHaveBeenCalledTimes(1);
    expect(store.getState().recording?.step).toBe('on');
  });

  it('refused pushes while the stream ends: the recording ends too, once the stream has', async () => {
    const { store, engines } = onAir('live');
    store.setState({ recording });
    const stopping = gate();
    state.stopping = stopping.wait;
    const ending = endBroadcast(store, sp, null);
    engineFailed(store, sp, '[live] push: not live', 'push');
    await quiet();
    expect(store.getState().phase).toBe('stopping');
    stopping.open();
    await ending;
    await until(() => expect(store.getState().phase).toBe('off'));
    expect(store.getState().recording).toBeNull();
    expect(engines).toHaveLength(1);
  });

  it('a broadcast ending together with its recording gets no new engine meanwhile', async () => {
    const { store, engines } = onAir('live');
    store.setState({ recording });
    const stopping = gate();
    state.stopping = stopping.wait;
    engineFailed(store, sp, '[live] push: not live', 'push');
    expect(store.getState().phase).toBe('stopping');
    engineFailed(store, sp, '[live] compositor: worker stopped', 'worker');
    await quiet();
    expect(engines).toHaveLength(1);
    stopping.open();
    await until(() => expect(store.getState().phase).toBe('off'));
  });

  it('closing the window in that moment still hands over the last seconds of the recording', async () => {
    const { store, engines } = onAir('live');
    store.setState({ recording, phase: 'stopping' });
    await flushForExit(store);
    expect(engines[0]!.stopEncoding).toHaveBeenCalledTimes(1);
    // Without a recording the end of the stream stops the encoders itself.
    store.setState({ recording: null });
    await flushForExit(store);
    expect(engines[0]!.stopEncoding).toHaveBeenCalledTimes(1);
  });
});

describe('QA round 1: destinations turned off for a stopped output survive a crash (#12)', () => {
  const marked = () => JSON.parse(localStorage.getItem(TURNED_OFF_KEY) ?? '[]') as string[];

  it('are marked while off and unmarked when turned on again', async () => {
    const { store } = live();
    await outputHalted(store, sp, 'portrait', 'lag');
    expect(marked()).toEqual(['tiktok', 'ig']);
    await resumeOutput(store, sp, 'portrait');
    expect(localStorage.getItem(TURNED_OFF_KEY)).toBeNull();
    await outputHalted(store, sp, 'portrait', 'lag');
    await endBroadcast(store, sp, null);
    expect(localStorage.getItem(TURNED_OFF_KEY)).toBeNull();
  });

  it('the studio opening after a crash turns them on again', async () => {
    const { store } = live();
    await outputHalted(store, sp, 'portrait', 'lag');
    // The app goes down here; the saved settings have them off.
    const crashed = { ...settings(), config: state.saved.at(-1)! };
    const restored = await restoreTurnedOff(crashed);
    expect(enabled(restored.config)).toEqual(['yt', 'tiktok', 'ig']);
    expect(localStorage.getItem(TURNED_OFF_KEY)).toBeNull();
    // Nothing marked: nothing saved.
    const before = state.saved.length;
    expect(await restoreTurnedOff(restored)).toBe(restored);
    expect(state.saved).toHaveLength(before);
  });
});

