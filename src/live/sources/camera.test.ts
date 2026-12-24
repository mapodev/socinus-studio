// @vitest-environment happy-dom
/**
 * Several cameras at once (1.0.0): which device each camera source opens, the choices of this
 * computer (with the single picker of before), and the runner: one capture per source, its own
 * track to its own source, unplugging per source, a new engine, sources leaving the show.
 */
import { describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import type { LiveEngine } from '../engine';
import type { CameraSource, LiveShow } from '../scene/model';
import { createLiveStore, type LiveStore } from '../store';
import { CameraCaptures, cameraCapturesOf, CAMERAS_KEY, LEGACY_CAMERA_KEY, loadChoices, planCameras, withMirror, mirrorModeOf, type CameraDeps, type CameraDevice } from './camera';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '26.0' },
  movedKeys: [],
};

const cam = (id: string, deviceId = ''): CameraSource => ({ id, kind: 'camera', name: '', deviceId, mirror: false });
const dev = (deviceId: string, label = deviceId.toUpperCase()): CameraDevice => ({ deviceId, label });

describe('planCameras', () => {
  it('gives automatic cameras the free devices in list order, after the chosen ones', () => {
    const plan = planCameras([cam('a'), cam('b'), cam('c', 'y')], {}, [dev('x'), dev('y'), dev('z')]);
    expect(Object.fromEntries(plan)).toEqual({ a: { open: 'x', why: 'auto' }, b: { open: 'z', why: 'auto' }, c: { open: 'y', why: 'chosen' } });
  });

  it("uses this computer's choice before the show's device, and off is off", () => {
    const plan = planCameras([cam('a', 'x'), cam('b')], { a: null, b: 'x' }, [dev('x'), dev('y')]);
    expect(Object.fromEntries(plan)).toEqual({ a: { open: null, why: 'off' }, b: { open: 'x', why: 'chosen' } });
  });

  it('leaves an automatic camera without a free device on its test picture', () => {
    const plan = planCameras([cam('a'), cam('b')], {}, [dev('x')]);
    expect(plan.get('b')).toEqual({ open: null, why: 'none' });
  });

  it('before the system lists ids, opens the default for the first automatic camera only', () => {
    const plan = planCameras([cam('a'), cam('b'), cam('c', 'q')], {}, [dev(''), dev('')]);
    expect(Object.fromEntries(plan)).toEqual({ a: { open: '', why: 'auto' }, b: { open: null, why: 'wait' }, c: { open: 'q', why: 'chosen' } });
  });

  it('never replaces a chosen device that is not connected', () => {
    const plan = planCameras([cam('a', 'gone'), cam('b')], {}, [dev('x')]);
    expect(Object.fromEntries(plan)).toEqual({ a: { open: null, why: 'missing' }, b: { open: 'x', why: 'auto' } });
  });

  it('keeps a running automatic camera on its device when the list changes', () => {
    // b runs on y; a new device w comes first in the list: b stays, a takes the first free one.
    const plan = planCameras([cam('a'), cam('b')], {}, [dev('w'), dev('x'), dev('y')], new Map([['b', 'y']]));
    expect(Object.fromEntries(plan)).toEqual({ a: { open: 'w', why: 'auto' }, b: { open: 'y', why: 'auto' } });
  });
});

/** In-memory `localStorage`. */
function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

describe('choices of this computer', () => {
  it('takes the single picker of before for the first camera and removes it', () => {
    expect(loadChoices(memory({ [LEGACY_CAMERA_KEY]: JSON.stringify({ camera: null, mirror: false }) }), 'cam-1')).toEqual({ 'cam-1': null });
    const s = memory({ [LEGACY_CAMERA_KEY]: JSON.stringify({ camera: 'usb', mirror: true }) });
    expect(loadChoices(s, 'cam-1')).toEqual({ 'cam-1': 'usb' });
    expect(s.m.has(LEGACY_CAMERA_KEY)).toBe(false);
    expect(JSON.parse(s.m.get(CAMERAS_KEY)!)).toEqual({ choices: { 'cam-1': 'usb' } });
  });

  it('ignores broken or odd entries', () => {
    expect(loadChoices(memory({ [CAMERAS_KEY]: '{"choices":' }), 'a')).toEqual({});
    expect(loadChoices(memory({ [CAMERAS_KEY]: JSON.stringify({ choices: { a: 42, b: 'x', c: null } }) }), 'a')).toEqual({ b: 'x', c: null });
  });
});

class FakeTrack extends EventTarget {
  readonly kind = 'video';
  readyState: 'live' | 'ended' = 'live';
  stopped = false;
  applied: MediaTrackConstraints[] = [];
  constructor(
    readonly label: string,
    readonly deviceId: string,
  ) {
    super();
  }
  getSettings() {
    return { deviceId: this.deviceId };
  }
  stop() {
    this.stopped = true;
    this.readyState = 'ended';
  }
  applyConstraints(c: MediaTrackConstraints) {
    this.applied.push(c);
    return Promise.resolve();
  }
  /** Unplugged: `ended` fires (never after our own `stop()`). */
  unplug() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

function fakeEngine(trackOk = true) {
  return {
    closed: false,
    sourceTrack: vi.fn(async (_id: string, _track: MediaStreamTrack) => trackOk),
    sourcePump: vi.fn(),
    sourceReset: vi.fn(),
  };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/** A studio whose show has the given camera sources (each in the first scene) and fake devices. */
function setup(cameras: CameraSource[], list: CameraDevice[], opts: { granted?: boolean; storage?: ReturnType<typeof memory>; busy?: Set<string> } = {}) {
  const store: LiveStore = createLiveStore(settings);
  const s = store.getState();
  const show: LiveShow = {
    ...s.show,
    sources: [...s.show.sources.filter((x) => x.kind !== 'camera'), ...cameras],
    scenes: s.show.scenes.map((sc, i) => (i === 0 ? { ...sc, items: [...sc.items.filter((it) => !it.sourceId.startsWith('camera')), ...cameras.map((c) => ({ id: `i-${c.id}`, sourceId: c.id, name: '', visible: true, locked: false, opacity: 1, layouts: {} }))] } : sc)),
  };
  const engine = fakeEngine();
  store.setState({ show, engine: engine as unknown as LiveEngine });
  let granted = opts.granted ?? true;
  let devices = list;
  const tracks: FakeTrack[] = [];
  const asked: MediaStreamConstraints[] = [];
  let change: (() => void) | null = null;
  const deps: CameraDeps = {
    getUserMedia: vi.fn(async (c: MediaStreamConstraints) => {
      asked.push(c);
      const want = ((c.video as MediaTrackConstraints).deviceId as { exact?: string } | undefined)?.exact;
      const d = want === undefined ? devices[0] : devices.find((x) => x.deviceId === want);
      if (!d) throw new DOMException('no such camera', 'OverconstrainedError');
      if (opts.busy?.has(d.deviceId)) throw new DOMException('in use', 'NotReadableError');
      granted = true;
      const t = new FakeTrack(d.label || 'Default', d.deviceId || 'dflt');
      tracks.push(t);
      return { getVideoTracks: () => [t], getTracks: () => [t] } as unknown as MediaStream;
    }),
    devices: async () => (granted ? devices : devices.map(() => ({ deviceId: '', label: '' }))),
    onDeviceChange: (l) => {
      change = l;
      return () => (change = null);
    },
    storage: opts.storage ?? memory(),
  };
  const errors: unknown[] = [];
  const runner = new CameraCaptures(store, (e) => errors.push(e), deps);
  return {
    store,
    engine,
    runner,
    tracks,
    asked,
    errors,
    deps,
    /** The system's camera list changes (`devicechange`). */
    setDevices: async (next: CameraDevice[]) => {
      devices = next;
      change?.();
      await flush();
    },
  };
}

describe('CameraCaptures', () => {
  it('captures every camera source at once, each device to its own source, at the primary size', async () => {
    const { runner, engine, asked, store } = setup([cam('c1'), cam('c2')], [dev('front'), dev('usb')]);
    await flush();
    expect(asked.map((c) => ((c.video as MediaTrackConstraints).deviceId as { exact: string }).exact)).toEqual(['front', 'usb']);
    const v = asked[0]!.video as MediaTrackConstraints;
    expect([v.width, v.height, asked[0]!.audio]).toEqual([{ ideal: store.getState().show.formats[0]!.output.w }, { ideal: store.getState().show.formats[0]!.output.h }, false]);
    expect(engine.sourceTrack.mock.calls.map(([id, t]) => [id, (t as unknown as FakeTrack).deviceId])).toEqual([
      ['c1', 'front'],
      ['c2', 'usb'],
    ]);
    expect(runner.statusOf('c2')).toMatchObject({ state: 'live', label: 'USB', via: 'track' });
    expect(cameraCapturesOf(store)).toBe(runner);
    runner.dispose();
    expect(cameraCapturesOf(store)).toBeNull();
  });

  it('feeds frames from the window where the worker cannot take a track', async () => {
    const { engine, store } = setup([cam('c1')], [dev('front')]);
    const e = fakeEngine(false);
    store.setState({ engine: e as unknown as LiveEngine });
    await flush();
    expect(e.sourcePump).toHaveBeenCalledWith('c1', expect.anything());
    expect(engine.sourcePump).not.toHaveBeenCalled();
  });

  it('opens the default camera first and the next one once the system lists ids (no permission yet)', async () => {
    const { asked, engine } = setup([cam('c1'), cam('c2')], [dev('front'), dev('usb')], { granted: false });
    await flush();
    expect(asked.map((c) => (c.video as MediaTrackConstraints).deviceId)).toEqual([undefined, { exact: 'usb' }]);
    // The first keeps its capture (the default is the front camera): it is not opened again.
    expect(engine.sourceTrack.mock.calls.map(([id]) => id)).toEqual(['c1', 'c2']);
  });

  it('an unplugged camera shows its test picture, says so, and opens again when it is back; the other runs on', async () => {
    const { runner, engine, tracks, errors, setDevices, asked } = setup([cam('c1'), cam('c2', 'usb')], [dev('front'), dev('usb')]);
    await flush();
    const [front, usb] = tracks;
    usb!.unplug();
    expect(engine.sourceReset).toHaveBeenCalledWith('c2');
    expect(String(errors[0])).toContain('[live] camera: the camera was disconnected');
    expect(runner.statusOf('c2')).toMatchObject({ lost: true });
    await setDevices([dev('front')]);
    expect(runner.statusOf('c2')).toMatchObject({ state: 'missing', lost: true });
    expect(front!.stopped).toBe(false);
    expect(asked).toHaveLength(2);
    await setDevices([dev('front'), dev('usb')]);
    expect(asked).toHaveLength(3);
    expect(runner.statusOf('c2')).toMatchObject({ state: 'live', lost: false });
    expect(engine.sourceTrack.mock.calls.map(([id]) => id)).toEqual(['c1', 'c2', 'c2']);
  });

  it('a choice switches or stops a camera and is kept on this computer', async () => {
    const storage = memory();
    const { runner, engine, tracks, store, deps } = setup([cam('c1'), cam('c2')], [dev('front'), dev('usb')], { storage });
    await flush();
    runner.choose('c1', null);
    await flush();
    expect(tracks[0]!.stopped).toBe(true);
    expect(engine.sourceReset).toHaveBeenCalledWith('c1');
    expect(runner.statusOf('c1').state).toBe('off');
    // c2 keeps the device it runs on (no reshuffle).
    expect(tracks[1]!.stopped).toBe(false);
    runner.choose('c2', 'front');
    await flush();
    expect(tracks[1]!.stopped).toBe(true);
    expect(tracks[2]!.deviceId).toBe('front');
    expect(JSON.parse(storage.m.get(CAMERAS_KEY)!)).toEqual({ choices: { c1: null, c2: 'front' } });
    runner.dispose();
    const again = new CameraCaptures(store, () => undefined, { ...deps, storage });
    expect(again.choiceOf(cam('c1'))).toBeNull();
    expect(again.choiceOf(cam('c2'))).toBe('front');
    again.dispose();
  });

  it('a new engine gets the running tracks; a source leaving the show stops its camera', async () => {
    const { store, tracks } = setup([cam('c1'), cam('c2')], [dev('front'), dev('usb')]);
    await flush();
    const next = fakeEngine();
    store.setState({ engine: next as unknown as LiveEngine });
    await flush();
    expect(next.sourceTrack.mock.calls.map(([id]) => id).sort()).toEqual(['c1', 'c2']);
    store.setState((s) => ({ show: { ...s.show, sources: s.show.sources.filter((x) => x.id !== 'c2') } }));
    await flush();
    expect(tracks[1]!.stopped).toBe(true);
    expect(tracks[0]!.stopped).toBe(false);
  });

  it('a camera that cannot be opened says why once and is not retried before the list changes', async () => {
    const busy = new Set(['usb']);
    const { runner, errors, asked, store, setDevices } = setup([cam('c1', 'usb')], [dev('usb')], { busy });
    await flush();
    expect(asked).toHaveLength(1);
    expect(runner.statusOf('c1').state).toBe('error');
    expect((errors[0] as DOMException).name).toBe('NotReadableError');
    // Other edits of the show do not try it again (no message line flooding).
    store.setState((s) => ({ show: { ...s.show, sources: [...s.show.sources] } }));
    await flush();
    expect(asked).toHaveLength(1);
    busy.clear();
    await setDevices([dev('usb')]);
    expect(asked).toHaveLength(2);
    expect(runner.statusOf('c1').state).toBe('live');
    expect(errors).toHaveLength(1);
  });

  it('tries a camera that failed again when asked, with the same choice (audit B4)', async () => {
    const busy = new Set(['usb']);
    const { runner, asked } = setup([cam('c1', 'usb')], [dev('usb')], { busy });
    await flush();
    // Still held by the other app: it fails again and can be tried once more.
    runner.retry('c1');
    await flush();
    expect(asked).toHaveLength(2);
    expect(runner.statusOf('c1').state).toBe('error');
    busy.clear();
    runner.retry('c1');
    await flush();
    expect(asked).toHaveLength(3);
    expect(runner.statusOf('c1').state).toBe('live');
    // A running camera is not opened again.
    runner.retry('c1');
    await flush();
    expect(asked).toHaveLength(3);
  });

  it('a chosen device that is not connected is not replaced by another camera', async () => {
    const { runner, asked } = setup([cam('c1', 'gone')], [dev('front')]);
    await flush();
    expect(asked).toHaveLength(0);
    expect(runner.statusOf('c1').state).toBe('missing');
  });

  it('follows a new primary size on running cameras', async () => {
    const { store, tracks } = setup([cam('c1')], [dev('front')]);
    await flush();
    store.setState((s) => ({ show: { ...s.show, formats: s.show.formats.map((f, i) => (i === 0 ? { ...f, output: { w: 1920, h: 1080 } } : f)) } }));
    await flush();
    expect(tracks[0]!.applied.at(-1)).toMatchObject({ width: { ideal: 1920 }, height: { ideal: 1080 } });
  });

  it('withMirror changes the camera source only', () => {
    const show = { sources: [cam('c1')] } as unknown as LiveShow;
    expect(withMirror(show, 'c1', 'off')).toBe(show);
    const preview = withMirror(show, 'c1', 'preview');
    expect(preview.sources[0]).toEqual({ ...cam('c1'), mirror: true });
    expect(mirrorModeOf(preview.sources[0] as CameraSource)).toBe('preview');
    const all = withMirror(preview, 'c1', 'all');
    expect(all.sources[0]).toEqual({ ...cam('c1'), mirror: true, mirrorOutput: true });
    expect(mirrorModeOf(all.sources[0] as CameraSource)).toBe('all');
    // Back to the operator's views only: the on-air flag goes, not just turns false.
    expect(withMirror(all, 'c1', 'preview').sources[0]).toEqual({ ...cam('c1'), mirror: true });
    expect(withMirror(all, 'c1', 'off').sources[0]).toEqual(cam('c1'));
  });
});
