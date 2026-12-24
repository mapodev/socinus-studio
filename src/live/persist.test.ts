/** Show persistence of the Live Studio (package C): load, autosave timing, quality, errors. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings, LiveShowLoaded, LiveShowMeta } from '../ipc/api';
import { videoSettings } from './encode';
import type { LiveEngine } from './engine';
import { defaultShow, type LiveShow } from './scene/model';

interface Saved {
  name: string;
  show: unknown;
  updatedAt: number;
  readOnly?: boolean;
}

const disk = vi.hoisted(() => ({
  shows: new Map<string, Saved>(),
  last: null as string | null,
  saves: [] as { id: string; name: string | null }[],
  failSaves: 0,
  failLoad: false,
  clock: 0,
}));

const meta = (id: string, s: Saved): LiveShowMeta => ({ id, name: s.name, updatedAt: s.updatedAt, scenes: 1, readOnly: s.readOnly ?? false });

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  liveApi: {
    showLoad: async (id: string | null): Promise<LiveShowLoaded | null> => {
      if (disk.failLoad) throw new Error('[live] show: damaged file: x');
      const key = id ?? disk.last;
      const s = key ? disk.shows.get(key) : undefined;
      if (!key || !s) return null;
      return { ...meta(key, s), show: s.readOnly ? null : structuredClone(s.show), repairs: [] };
    },
    showSave: async (id: string, show: unknown, name: string | null = null) => {
      disk.saves.push({ id, name });
      if (disk.failSaves > 0) {
        disk.failSaves--;
        throw new Error('[live] disk full');
      }
      const s: Saved = { name: name ?? disk.shows.get(id)?.name ?? '', show: structuredClone(show), updatedAt: ++disk.clock };
      disk.shows.set(id, s);
      disk.last = id;
      return meta(id, s);
    },
    showRename: async (id: string, name: string) => {
      const s = disk.shows.get(id)!;
      s.name = name.trim();
      return meta(id, s);
    },
    showDelete: async (id: string) => void disk.shows.delete(id),
    showList: async () => [...disk.shows].map(([id, s]) => meta(id, s)).sort((a, b) => b.updatedAt - a.updatedAt),
  },
}));

const { startShowPersistence, AUTOSAVE_DELAY_MS, AUTOSAVE_MAX_WAIT_MS } = await import('./persist');
const { canStartRecording } = await import('./record');
const { createLiveStore } = await import('./store');

const settings = (video: '720p30' | '1080p30' = '720p30'): LiveSettings => ({
  config: { destinations: [], video },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});

const show720 = (): LiveShow => defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
const show1080 = (): LiveShow => defaultShow(videoSettings('1080p30'), videoSettings('1080p30', 'portrait'));
const renamed = (show: LiveShow, name: string): LiveShow => ({ ...show, scenes: show.scenes.map((s, i) => (i === 0 ? { ...s, name } : s)) });

async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  disk.shows.clear();
  disk.last = null;
  disk.saves = [];
  disk.failSaves = 0;
  disk.failLoad = false;
  disk.clock = 0;
});
afterEach(() => vi.useRealTimers());

describe('show persistence', () => {
  it('saves the first show of a fresh install from the window (migration of the preset)', async () => {
    const store = createLiveStore(settings('1080p30'));
    const p = startShowPersistence(store, { failed: vi.fn() });
    await p.ready;
    const file = store.getState().showFile!;
    expect(file.id).toMatch(/^[a-z0-9-]{1,64}$/);
    expect(disk.shows.get(file.id)!.show).toEqual(store.getState().show);
    expect(store.getState().show.formats.map((f) => f.output)).toEqual([
      { w: 1920, h: 1080 },
      { w: 1080, h: 1920 },
    ]);
    p.dispose();
  });

  it('reopens the last show and does not save it again', async () => {
    disk.shows.set('sunday', { name: 'Sunday', show: renamed(show1080(), 'Welcome'), updatedAt: 1 });
    disk.last = 'sunday';
    const store = createLiveStore(settings('720p30'));
    const p = startShowPersistence(store, { failed: vi.fn() });
    await p.ready;
    expect(store.getState().showFile).toEqual({ id: 'sunday', name: 'Sunday' });
    expect(store.getState().show.scenes[0]!.name).toBe('Welcome');
    expect(store.getState().show.formats[0]!.output).toEqual({ w: 1920, h: 1080 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MAX_WAIT_MS * 2);
    expect(disk.saves).toEqual([]);
    p.dispose();
  });

  it('saves once after a burst of changes, and at the latest after the maximum wait', async () => {
    disk.shows.set('s', { name: '', show: show720(), updatedAt: 1 });
    disk.last = 's';
    const store = createLiveStore(settings());
    const p = startShowPersistence(store, { failed: vi.fn() });
    await p.ready;
    for (let i = 0; i < 5; i++) {
      store.setState((s) => ({ show: renamed(s.show, `n${i}`) }));
      await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS / 2);
    }
    expect(disk.saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(disk.saves).toEqual([{ id: 's', name: null }]);
    expect((disk.shows.get('s')!.show as LiveShow).scenes[0]!.name).toBe('n4');
    // Continuous editing (a drag on the canvas) is still written every AUTOSAVE_MAX_WAIT_MS.
    disk.saves = [];
    for (let t = 0; t < AUTOSAVE_MAX_WAIT_MS + AUTOSAVE_DELAY_MS; t += AUTOSAVE_DELAY_MS / 4) {
      store.setState((s) => ({ show: renamed(s.show, `drag ${t}`) }));
      await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS / 4);
    }
    expect(disk.saves.length).toBeGreaterThanOrEqual(1);
    p.dispose();
  });

  it('leaves the show alone when the quality preset changes (it only seeds new shows)', async () => {
    const store = createLiveStore(settings('720p30'));
    const p = startShowPersistence(store, { failed: vi.fn() });
    await p.ready;
    const before = store.getState().show;
    disk.saves = [];
    store.setState((s) => ({ settings: { ...s.settings, config: { ...s.settings.config, video: '1080p30' } } }));
    expect(store.getState().show).toBe(before);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(disk.saves).toEqual([]);
    p.dispose();
  });

  it('reports a failing save once per run of failures and keeps trying', async () => {
    const failed = vi.fn();
    const store = createLiveStore(settings());
    const p = startShowPersistence(store, { failed });
    await p.ready;
    disk.failSaves = 2;
    store.setState((s) => ({ show: renamed(s.show, 'a') }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    store.setState((s) => ({ show: renamed(s.show, 'b') }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(failed).toHaveBeenCalledTimes(1);
    store.setState((s) => ({ show: renamed(s.show, 'c') }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect((disk.shows.get(store.getState().showFile!.id)!.show as LiveShow).scenes[0]!.name).toBe('c');
    disk.failSaves = 1;
    store.setState((s) => ({ show: renamed(s.show, 'd') }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(failed).toHaveBeenCalledTimes(2);
    p.dispose();
  });

  it('a show whose changes cannot be saved is not replaced without asking (audit B10)', async () => {
    disk.shows.set('a', { name: 'A', show: show720(), updatedAt: 1 });
    disk.shows.set('b', { name: 'B', show: renamed(show720(), 'in b'), updatedAt: 2 });
    disk.last = 'a';
    const store = createLiveStore(settings());
    const loseChanges = vi.fn(async () => false);
    const failed = vi.fn();
    const p = startShowPersistence(store, { failed, loseChanges });
    await p.ready;
    const name = () => store.getState().show.scenes[0]!.name;
    // The disk is full: the autosave failed a while ago and was reported.
    disk.failSaves = 99;
    store.setState((s) => ({ show: renamed(s.show, 'edited a') }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(failed).toHaveBeenCalledTimes(1);
    await p.open('b');
    await p.create('Fresh');
    expect(loseChanges).toHaveBeenCalledTimes(2);
    expect([store.getState().showFile!.id, name()]).toEqual(['a', 'edited a']);
    // The user gives them up: B opens, and nothing of A is written over it.
    loseChanges.mockResolvedValue(true);
    await p.open('b');
    expect([store.getState().showFile!.id, name()]).toEqual(['b', 'in b']);
    disk.failSaves = 0;
    disk.saves = [];
    p.dispose();
    expect(disk.saves).toEqual([]);
  });

  it('changes a full disk refused are written before switching once there is room again (audit B10)', async () => {
    disk.shows.set('a', { name: 'A', show: show720(), updatedAt: 1 });
    disk.shows.set('b', { name: 'B', show: show720(), updatedAt: 2 });
    disk.last = 'a';
    const store = createLiveStore(settings());
    const loseChanges = vi.fn(async () => false);
    const p = startShowPersistence(store, { failed: vi.fn(), loseChanges });
    await p.ready;
    disk.failSaves = 1;
    store.setState((s) => ({ show: renamed(s.show, 'edited a') }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    await p.open('b');
    expect(loseChanges).not.toHaveBeenCalled();
    expect((disk.shows.get('a')!.show as LiveShow).scenes[0]!.name).toBe('edited a');
    expect(store.getState().showFile!.id).toBe('b');
    p.dispose();
  });

  it('never touches a show of a newer app and starts a new one', async () => {
    disk.shows.set('future', { name: 'Future', show: null, updatedAt: 9, readOnly: true });
    disk.last = 'future';
    const newerShow = vi.fn();
    const store = createLiveStore(settings());
    const p = startShowPersistence(store, { failed: vi.fn(), newerShow });
    await p.ready;
    expect(newerShow).toHaveBeenCalledWith(expect.objectContaining({ id: 'future', readOnly: true }));
    expect(store.getState().showFile!.id).not.toBe('future');
    expect(disk.saves.every((s) => s.id !== 'future')).toBe(true);
    p.dispose();
  });

  it('starts a new show when the last one cannot be read', async () => {
    disk.failLoad = true;
    const failed = vi.fn();
    const store = createLiveStore(settings());
    const p = startShowPersistence(store, { failed });
    await p.ready;
    expect(failed).toHaveBeenCalledTimes(1);
    expect(store.getState().showFile).not.toBeNull();
    p.dispose();
  });

  it('nothing records or goes live while a show is being read (its formats may differ)', async () => {
    disk.shows.set('a', { name: 'A', show: show1080(), updatedAt: 1 });
    disk.shows.set('b', { name: 'B', show: show720(), updatedAt: 2 });
    disk.last = 'a';
    const store = createLiveStore(settings());
    store.setState({ engine: {} as LiveEngine });
    expect(canStartRecording(store.getState())).toBe(true);
    const p = startShowPersistence(store, { failed: vi.fn() });
    expect(canStartRecording(store.getState())).toBe(false);
    await p.ready;
    expect(canStartRecording(store.getState())).toBe(true);
    const opening = p.open('b');
    expect(canStartRecording(store.getState())).toBe(false);
    await opening;
    expect(canStartRecording(store.getState())).toBe(true);
    // Nothing can be read or written (a full disk): the studio still records.
    disk.failLoad = true;
    disk.failSaves = 9;
    const full = createLiveStore(settings());
    full.setState({ engine: {} as LiveEngine });
    const q = startShowPersistence(full, { failed: vi.fn() });
    await q.ready;
    expect(full.getState().showFile).toBeNull();
    expect(canStartRecording(full.getState())).toBe(true);
    p.dispose();
    q.dispose();
  });

  it('writes pending changes when disposed and nothing after', async () => {
    const store = createLiveStore(settings());
    const p = startShowPersistence(store, { failed: vi.fn() });
    await p.ready;
    disk.saves = [];
    store.setState((s) => ({ show: renamed(s.show, 'last words') }));
    p.dispose();
    await settle();
    expect(disk.saves).toHaveLength(1);
    store.setState((s) => ({ show: renamed(s.show, 'too late') }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MAX_WAIT_MS);
    expect(disk.saves).toHaveLength(1);
  });

  it('switches, creates, duplicates, renames and deletes shows', async () => {
    disk.shows.set('a', { name: 'A', show: renamed(show720(), 'in a'), updatedAt: 1 });
    disk.shows.set('b', { name: 'B', show: renamed(show720(), 'in b'), updatedAt: 2 });
    disk.last = 'a';
    disk.clock = 2;
    const store = createLiveStore(settings());
    const p = startShowPersistence(store, { failed: vi.fn() });
    await p.ready;
    // Pending changes of A are written before B opens.
    store.setState((s) => ({ show: renamed(s.show, 'edited a') }));
    await p.open('b');
    expect((disk.shows.get('a')!.show as LiveShow).scenes[0]!.name).toBe('edited a');
    expect(store.getState().showFile).toEqual({ id: 'b', name: 'B' });
    expect(store.getState().show.scenes[0]!.name).toBe('in b');
    await p.duplicate('B copy');
    const copy = store.getState().showFile!;
    expect(copy.name).toBe('B copy');
    expect((disk.shows.get(copy.id)!.show as LiveShow).scenes[0]!.name).toBe('in b');
    await p.rename(' Final ');
    expect(store.getState().showFile!.name).toBe('Final');
    await p.create('Fresh');
    expect(store.getState().show.scenes[0]!.name).toBe('');
    const fresh = store.getState().showFile!.id;
    // Deleting the current show opens the newest other one.
    await p.remove(fresh);
    expect(disk.shows.has(fresh)).toBe(false);
    expect(store.getState().showFile!.id).toBe(copy.id);
    // Deleting another show keeps the current one.
    await p.remove('a');
    expect(store.getState().showFile!.id).toBe(copy.id);
    p.dispose();
  });
});
