// @vitest-environment happy-dom
/** Screen and window capture sources (package G): lifecycle, re-pick, ended tracks, unsupported webviews. */
import { describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import type { LiveEngine } from '../engine';
import { checkShow, type ScreenSource } from '../scene/model';
import { audioOffersOf } from '../audio/inputs';
import { createLiveStore, type LiveStore } from '../store';
import { captureCaps, displayMediaOptions, IDLE, NEW_SOURCE, newScreenSource, PICK_TIMEOUT, ScreenCaptures, screenCapturesOf, SHOW_FULL, withoutSource, withScreenSource, type DisplayMediaOptions, type ScreenDeps } from './screen';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '26.0' },
  movedKeys: [],
};

class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  muted = false;
  stopped = false;
  applied: MediaTrackConstraints[] = [];
  applyFails: unknown = null;
  constructor(
    readonly label: string,
    public settings: Record<string, unknown> = { width: 1920, height: 1080, frameRate: 30, displaySurface: 'monitor' },
    readonly kind = 'video',
  ) {
    super();
  }
  getSettings() {
    return this.settings;
  }
  stop() {
    this.stopped = true;
    this.readyState = 'ended';
  }
  applyConstraints(c: MediaTrackConstraints) {
    this.applied.push(c);
    return this.applyFails === null ? Promise.resolve() : Promise.reject(this.applyFails);
  }
  /** The system ended the capture (window closed, sharing stopped): `ended` fires, unlike after `stop()`. */
  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

const streamOf = (...tracks: FakeTrack[]) =>
  ({ getVideoTracks: () => tracks.filter((t) => t.kind === 'video'), getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'), getTracks: () => tracks }) as unknown as MediaStream;

function fakeEngine(trackOk = true) {
  const engine = {
    closed: false,
    sourceTrack: vi.fn(async (_id: string, _track: MediaStreamTrack) => trackOk),
    sourcePump: vi.fn(),
    sourceReset: vi.fn(),
  };
  return engine;
}

/** A picker the test answers: `next` resolves or rejects the pending `getDisplayMedia`. */
function fakePicker() {
  const calls: DisplayMediaOptions[] = [];
  let answer: { resolve: (s: MediaStream) => void; reject: (e: unknown) => void } | null = null;
  const deps: ScreenDeps = {
    cursorConstraint: false,
    getDisplayMedia: (o) => {
      calls.push(o);
      return new Promise((resolve, reject) => (answer = { resolve, reject }));
    },
  };
  return {
    deps,
    calls,
    pick: (track: FakeTrack) => answer!.resolve(streamOf(track)),
    cancel: () => answer!.reject(new DOMException('cancelled', 'NotAllowedError')),
  };
}

function setup(opts: { trackOk?: boolean; deps?: ScreenDeps } = {}) {
  const store: LiveStore = createLiveStore(settings);
  const engine = fakeEngine(opts.trackOk ?? true);
  store.setState({ engine: engine as unknown as LiveEngine, engineGen: 1 });
  const picker = fakePicker();
  const captures = new ScreenCaptures(store, opts.deps ?? picker.deps);
  return { store, engine, picker, captures };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function addSource(store: LiveStore, source: ScreenSource = newScreenSource('', 'screen-1')): ScreenSource {
  store.setState((s) => ({ show: withScreenSource(s.show, source, s.show.programSceneId, 'landscape', 'item-screen') }));
  return source;
}

describe('getDisplayMedia options', () => {
  it('asks for capped frame rate and size, the picker hint and the cursor only where known', () => {
    const s = { ...newScreenSource('', 's'), fps: 15, maxHeight: 720, surface: 'window' as const, cursor: false };
    expect(displayMediaOptions(s, false)).toEqual({ video: { frameRate: { ideal: 15, max: 15 }, height: { max: 720 }, displaySurface: 'window' }, audio: false, selfBrowserSurface: 'exclude' });
    expect(displayMediaOptions(s, true).video.cursor).toBe('never');
    expect(displayMediaOptions({ ...s, cursor: true }, true).video.cursor).toBe('always');
    // Native size and any surface: no height cap, no hint.
    const native = displayMediaOptions({ ...s, maxHeight: 0, surface: 'any' }, false).video;
    expect(native).toEqual({ frameRate: { ideal: 15, max: 15 } });
    expect(captureCaps({ ...s, maxHeight: 1080 })).toEqual({ frameRate: { ideal: 15, max: 15 }, height: { max: 1080 } });
  });

  it('never asks with min or exact values (getDisplayMedia rejects them)', () => {
    const json = JSON.stringify(displayMediaOptions(newScreenSource('', 's'), true));
    expect(json).not.toMatch(/"min"|"exact"/);
  });
});

describe('show helpers', () => {
  it('adds a source with a full-canvas item on top and removes it with its items everywhere', () => {
    const store = createLiveStore(settings);
    const show = store.getState().show;
    const added = withScreenSource(show, newScreenSource('Slides', 'scr'), 'scene-1', 'landscape', 'it');
    const scene = added.scenes[0]!;
    expect(scene.items.at(-1)).toMatchObject({ id: 'it', sourceId: 'scr', layouts: { landscape: { x: 0, y: 0, w: 1, h: 1, fit: 'fit', hidden: false } } });
    // What the panel adds survives the show check unchanged.
    const checked = checkShow(added);
    expect(checked.ok && checked.show).toEqual(added);
    const removed = withoutSource(added, 'scr');
    expect(removed.sources.some((s) => s.id === 'scr')).toBe(false);
    expect(removed.scenes[0]!.items.some((i) => i.sourceId === 'scr')).toBe(false);
  });
});

describe('ScreenCaptures', () => {
  it('reports webviews without getDisplayMedia as unsupported and picks nothing there', async () => {
    const { captures, store } = setup({ deps: { getDisplayMedia: null, cursorConstraint: false } });
    expect(captures.supported).toBe(false);
    const { id } = addSource(store);
    expect(await captures.pick(id)).toBe(false);
    expect(captures.statusOf(id).error).toMatchObject({ name: 'NotSupportedError' });
  });

  it('feeds a picked surface to the engine as a track and shows what is captured', async () => {
    const { captures, store, engine, picker } = setup();
    const { id } = addSource(store);
    const done = captures.pick(id);
    // Called synchronously, inside the click.
    expect(picker.calls).toHaveLength(1);
    expect(captures.statusOf(id).picking).toBe(true);
    expect(captures.busy).toBe(true);
    const track = new FakeTrack('Display 1');
    picker.pick(track);
    expect(await done).toBe(true);
    await flush();
    expect(engine.sourceTrack).toHaveBeenCalledWith(id, track);
    expect(engine.sourcePump).not.toHaveBeenCalled();
    expect(captures.statusOf(id)).toMatchObject({ picking: false, ended: false, error: null, capture: { label: 'Display 1', width: 1920, height: 1080, fps: 30, surface: 'monitor', via: 'track', cursor: 'system' } });
    expect(captures.busy).toBe(false);
  });

  it('offers the system sound of a capture to the audio mixer where the webview has it (WebView2)', async () => {
    const picker = fakePicker();
    let answer: (s: MediaStream) => void = () => undefined;
    const deps: ScreenDeps = { ...picker.deps, systemAudio: true, getDisplayMedia: (o) => (picker.calls.push(o), new Promise((r) => (answer = r))) };
    const { captures, store } = setup({ deps });
    const { id } = addSource(store);
    const done = captures.pick(id);
    expect(picker.calls[0]).toMatchObject({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include' });
    const video = new FakeTrack('Display 1');
    const sound = new FakeTrack('System audio', {}, 'audio');
    answer(streamOf(video, sound));
    expect(await done).toBe(true);
    const offers = audioOffersOf(store);
    expect(offers.get(id)?.track).toBe(sound);
    expect(sound.stopped).toBe(false);
    // Picking again replaces the sound; stopping withdraws it.
    const again = captures.pick(id);
    const sound2 = new FakeTrack('System audio', {}, 'audio');
    answer(streamOf(new FakeTrack('Display 2'), sound2));
    expect(await again).toBe(true);
    expect(sound.stopped).toBe(true);
    expect(offers.get(id)?.track).toBe(sound2);
    captures.stop(id);
    expect(sound2.stopped).toBe(true);
    expect(offers.get(id)).toBeUndefined();
  });

  it('asks for no sound and drops a stray audio track without system audio (WebKit)', async () => {
    const picker = fakePicker();
    let answer: (s: MediaStream) => void = () => undefined;
    const { captures, store } = setup({ deps: { ...picker.deps, getDisplayMedia: (o) => (picker.calls.push(o), new Promise((r) => (answer = r))) } });
    const { id } = addSource(store);
    const done = captures.pick(id);
    expect(picker.calls[0]!.audio).toBe(false);
    expect(picker.calls[0]!.systemAudio).toBeUndefined();
    const sound = new FakeTrack('Stray', {}, 'audio');
    answer(streamOf(new FakeTrack('Display 1'), sound));
    expect(await done).toBe(true);
    expect(sound.stopped).toBe(true);
    expect(audioOffersOf(store).ids()).toEqual([]);
  });

  it('falls back to frames from the window when the worker cannot take the track', async () => {
    const { captures, store, engine, picker } = setup({ trackOk: false });
    const { id } = addSource(store);
    const done = captures.pick(id);
    const track = new FakeTrack('Keynote');
    picker.pick(track);
    await done;
    await flush();
    expect(engine.sourcePump).toHaveBeenCalledWith(id, track);
    expect(captures.statusOf(id).capture?.via).toBe('frames');
  });

  it('picks another surface while capturing without stopping the old one before the new one is there', async () => {
    const { captures, store, engine, picker } = setup();
    const { id } = addSource(store);
    let done = captures.pick(id);
    const first = new FakeTrack('Window A', { width: 800, height: 600, displaySurface: 'window' });
    picker.pick(first);
    await done;
    done = captures.pick(id);
    // The picker is open again: the first capture keeps running (and stays on air).
    expect(first.stopped).toBe(false);
    expect(captures.statusOf(id)).toMatchObject({ picking: true, capture: { label: 'Window A' } });
    const second = new FakeTrack('Window B', { width: 1280, height: 720, displaySurface: 'window' });
    picker.pick(second);
    expect(await done).toBe(true);
    await flush();
    expect(first.stopped).toBe(true);
    expect(engine.sourceTrack).toHaveBeenLastCalledWith(id, second);
    expect(engine.sourceReset).not.toHaveBeenCalled();
    expect(captures.statusOf(id).capture).toMatchObject({ label: 'Window B', width: 1280, surface: 'window' });
    // The old track's events no longer count.
    first.end();
    expect(captures.statusOf(id).ended).toBe(false);
  });

  it('keeps the running capture when picking another is cancelled', async () => {
    const { captures, store, picker } = setup();
    const { id } = addSource(store);
    let done = captures.pick(id);
    const track = new FakeTrack('Screen');
    picker.pick(track);
    await done;
    done = captures.pick(id);
    picker.cancel();
    expect(await done).toBe(false);
    expect(track.stopped).toBe(false);
    expect(captures.statusOf(id)).toMatchObject({ picking: false, capture: { label: 'Screen' }, error: { name: 'NotAllowedError' } });
  });

  it('says so when the system ends the capture, keeps the last picture of a track, and can pick again', async () => {
    const { captures, store, engine, picker } = setup();
    const { id } = addSource(store);
    const done = captures.pick(id);
    const track = new FakeTrack('Notes');
    picker.pick(track);
    await done;
    await flush();
    track.end();
    expect(captures.statusOf(id)).toMatchObject({ capture: null, ended: true, endedLabel: 'Notes' });
    // The worker keeps the last frame of a track that ended: no reset to the test picture.
    expect(engine.sourceReset).not.toHaveBeenCalled();
    const again = captures.pick(id);
    picker.pick(new FakeTrack('Notes'));
    expect(await again).toBe(true);
    expect(captures.statusOf(id)).toMatchObject({ ended: false, capture: { label: 'Notes' } });
  });

  it('stops the frame pump of an ended capture (frames of a dead track would fail every tick)', async () => {
    const { captures, store, engine, picker } = setup({ trackOk: false });
    const { id } = addSource(store);
    const done = captures.pick(id);
    const track = new FakeTrack('Notes');
    picker.pick(track);
    await done;
    await flush();
    track.end();
    expect(engine.sourceReset).toHaveBeenCalledWith(id);
  });

  it('follows mute and unmute (window minimised, screen locked)', async () => {
    const { captures, store, picker } = setup();
    const { id } = addSource(store);
    const done = captures.pick(id);
    const track = new FakeTrack('Window');
    picker.pick(track);
    await done;
    track.muted = true;
    track.dispatchEvent(new Event('mute'));
    expect(captures.statusOf(id).capture?.muted).toBe(true);
    track.muted = false;
    track.dispatchEvent(new Event('unmute'));
    expect(captures.statusOf(id).capture?.muted).toBe(false);
  });

  it('stop ends the capture and empties the source; removing the source stops its capture', async () => {
    const { captures, store, engine, picker } = setup();
    const a = addSource(store, newScreenSource('', 'screen-a'));
    let done = captures.pick(a.id);
    const ta = new FakeTrack('A');
    picker.pick(ta);
    await done;
    captures.stop(a.id);
    expect(ta.stopped).toBe(true);
    expect(engine.sourceReset).toHaveBeenCalledWith(a.id);
    expect(captures.statusOf(a.id)).toEqual(IDLE);

    done = captures.pick(a.id);
    const tb = new FakeTrack('B');
    picker.pick(tb);
    await done;
    captures.remove(a.id);
    expect(store.getState().show.sources.some((s) => s.id === a.id)).toBe(false);
    expect(store.getState().show.scenes.every((s) => s.items.every((i) => i.sourceId !== a.id))).toBe(true);
    expect(tb.stopped).toBe(true);
    expect(captures.statusOf(a.id)).toEqual(IDLE);
  });

  it('stops a surface picked after its source was removed or the panel closed', async () => {
    const { captures, store, picker } = setup();
    const { id } = addSource(store);
    const done = captures.pick(id);
    captures.remove(id);
    const late = new FakeTrack('Late');
    picker.pick(late);
    expect(await done).toBe(false);
    expect(late.stopped).toBe(true);

    const s2 = setup();
    const src = addSource(s2.store);
    const p2 = s2.captures.pick(src.id);
    s2.captures.dispose();
    const late2 = new FakeTrack('Late 2');
    s2.picker.pick(late2);
    expect(await p2).toBe(false);
    expect(late2.stopped).toBe(true);
  });

  it('tells a picker that ran out of time (WebKit gives up after 60 s) from a cancelled one', async () => {
    const { captures, store, picker } = setup();
    const { id } = addSource(store);
    let now = 1_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      let done = captures.pick(id);
      now += 2_000;
      picker.cancel();
      await done;
      expect(captures.statusOf(id).error).toMatchObject({ name: 'NotAllowedError' });
      done = captures.pick(id);
      now += 60_000;
      picker.cancel();
      await done;
      expect(captures.statusOf(id).error).toBe(PICK_TIMEOUT);
    } finally {
      clock.mockRestore();
    }
  });

  it('opens one picker at a time', async () => {
    const { captures, store, picker } = setup();
    const a = addSource(store, newScreenSource('', 'screen-a'));
    const b = addSource(store, newScreenSource('', 'screen-b'));
    const first = captures.pick(a.id);
    expect(await captures.pick(b.id)).toBe(false);
    expect(picker.calls).toHaveLength(1);
    picker.cancel();
    await first;
    expect(captures.busy).toBe(false);
  });

  it('hands running captures to a new engine', async () => {
    const { captures, store, picker } = setup();
    const { id } = addSource(store);
    const done = captures.pick(id);
    const track = new FakeTrack('Screen');
    picker.pick(track);
    await done;
    const next = fakeEngine();
    store.setState({ engine: next as unknown as LiveEngine, engineGen: 2 });
    await flush();
    expect(next.sourceTrack).toHaveBeenCalledWith(id, track);
  });

  it('applies frame rate and size caps to a running capture at once', async () => {
    const { captures, store, picker } = setup();
    const { id } = addSource(store);
    const done = captures.pick(id);
    const track = new FakeTrack('Screen');
    picker.pick(track);
    await done;
    captures.setOptions(id, { fps: 15, maxHeight: 720 });
    expect(track.applied.at(-1)).toEqual({ frameRate: { ideal: 15, max: 15 }, height: { max: 720 } });
    // Cursor and picker hint wait for the next pick.
    const before = track.applied.length;
    captures.setOptions(id, { cursor: false, surface: 'window' });
    expect(track.applied).toHaveLength(before);
    expect(store.getState().show.sources.find((s) => s.id === id)).toMatchObject({ fps: 15, maxHeight: 720, cursor: false, surface: 'window' });
    track.applyFails = new DOMException('no', 'OverconstrainedError');
    captures.setOptions(id, { fps: 60 });
    await flush();
    expect(captures.statusOf(id).error).toMatchObject({ name: 'OverconstrainedError' });
  });

  it('adds a new source on top of the edited scene, selected, only once a surface was picked', async () => {
    const { captures, store, picker, engine } = setup();
    const sources = store.getState().show.sources.length;
    let done = captures.pickNew('');
    expect(captures.statusOf(NEW_SOURCE).picking).toBe(true);
    picker.cancel();
    expect(await done).toBeNull();
    expect(store.getState().show.sources).toHaveLength(sources);
    expect(captures.statusOf(NEW_SOURCE).error).toMatchObject({ name: 'NotAllowedError' });

    done = captures.pickNew('Screen 2');
    const track = new FakeTrack('Display');
    picker.pick(track);
    const id = await done;
    expect(id).not.toBeNull();
    const s = store.getState();
    expect(s.show.sources.at(-1)).toMatchObject({ id, kind: 'screen', name: 'Screen 2', fps: 30, maxHeight: 1080 });
    const top = s.show.scenes.find((x) => x.id === s.show.programSceneId)!.items.at(-1)!;
    expect(top.sourceId).toBe(id);
    expect(s.editor.selected).toBe(top.id);
    // One undo step for the editor.
    expect(s.editor.history.past.length).toBeGreaterThan(0);
    expect(captures.statusOf(NEW_SOURCE)).toEqual(IDLE);
    await flush();
    expect(engine.sourceTrack).toHaveBeenCalledWith(id, track);
  });

  it('picks for a source the "Add source" menu adds right after the call, and not once it is gone', async () => {
    const { captures, store, picker, engine } = setup();
    const source = newScreenSource('', 'screen-menu');
    let done = captures.pickSource(source);
    addSource(store, source);
    expect(captures.statusOf(source.id).picking).toBe(true);
    const track = new FakeTrack('Display');
    picker.pick(track);
    expect(await done).toBe(true);
    await flush();
    expect(engine.sourceTrack).toHaveBeenCalledWith(source.id, track);

    // Removed (undo) while the picker was open: the picked surface is stopped, no status is left.
    const gone = newScreenSource('', 'screen-gone');
    done = captures.pickSource(gone);
    const late = new FakeTrack('Late');
    picker.pick(late);
    expect(await done).toBe(false);
    expect(late.stopped).toBe(true);
    expect(captures.statusOf(gone.id)).toEqual(IDLE);
  });

  it('adds nothing when the scene is full and stops the picked surface', async () => {
    const { captures, store, picker } = setup();
    store.setState((s) => {
      let show = s.show;
      for (let i = 0; show.scenes[0]!.items.length < 64; i++) show = withScreenSource(show, newScreenSource('', `fill-${i}`), show.programSceneId, 'landscape', `fill-item-${i}`);
      return { show };
    });
    const done = captures.pickNew('');
    const track = new FakeTrack('Display');
    picker.pick(track);
    expect(await done).toBeNull();
    expect(track.stopped).toBe(true);
    expect(captures.statusOf(NEW_SOURCE).error).toBe(SHOW_FULL);
  });

  it('stops every capture on dispose', async () => {
    const { captures, store, picker } = setup();
    expect(screenCapturesOf(store)).toBe(captures);
    const { id } = addSource(store);
    const done = captures.pick(id);
    const track = new FakeTrack('Screen');
    picker.pick(track);
    await done;
    captures.dispose();
    expect(track.stopped).toBe(true);
    expect(screenCapturesOf(store)).toBeNull();
  });
});
