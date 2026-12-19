/**
 * Studio mode and program changes (package I, `studio.ts`): quick mode, preview and "Transition"
 * with the OBS swap, the panic scene, the scene going out kept running while its transition runs,
 * the "be right back" scene, and the scene edits that keep preview and panic scene valid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../ipc/api';
import { addScene, editedScene, removeScene, undoEdit } from './scene/edit';
import { checkShow, DEFAULT_TRANSITION, studioOf, type LiveShow } from './scene/model';
import { createLiveStore, type LiveStore } from './store';
import { addPanicScene, cuedSceneId, panic, patchStudio, runningSceneIds, selectScene, setStudioMode, takeScene, transitionToProgram } from './studio';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

/** A store whose show has three scenes, `a` on program. */
function storeWithScenes(): LiveStore {
  const store = createLiveStore(settings);
  let show = store.getState().show;
  show = { ...show, scenes: [{ ...show.scenes[0]!, id: 'a' }], programSceneId: 'a' };
  show = addScene(addScene(show, 'B', 'b'), 'C', 'c');
  store.setState({ show, editor: { ...store.getState().editor, selected: ['x'] as never } });
  return store;
}

const fade = { kind: 'fade', ms: 300, direction: 'left' } as const;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('quick mode', () => {
  it('a click puts the scene on program with the show transition (a cut by default) and leaves the edited scene', () => {
    const store = storeWithScenes();
    selectScene(store, 'b');
    const s = store.getState();
    expect(s.show.programSceneId).toBe('b');
    expect(s.take).toMatchObject({ sceneId: 'b', transition: DEFAULT_TRANSITION });
    expect(s.outgoing).toBeNull();
    expect(s.editor.selected).toBeNull();
    expect(s.show.studio).toBeUndefined();
    // The scene on program again: nothing happens.
    const take = s.take;
    selectScene(store, 'b');
    expect(store.getState().take).toBe(take);
    expect(takeScene(store, 'nope')).toBe(false);
  });

  it('with a fade the scene going out keeps running until the fade is over', () => {
    const store = storeWithScenes();
    patchStudio(store, { transition: fade });
    selectScene(store, 'c');
    const s = store.getState();
    expect(s.take).toMatchObject({ sceneId: 'c', transition: fade });
    expect(s.outgoing).toMatchObject({ sceneId: 'a' });
    expect(runningSceneIds(s.show, s.outgoing)).toEqual(['c', 'a']);
    vi.advanceTimersByTime(fade.ms + 60);
    expect(store.getState().outgoing).toBeNull();
    expect(runningSceneIds(store.getState().show, null)).toEqual(['c']);
  });

  it('every take has its own number', () => {
    const store = storeWithScenes();
    selectScene(store, 'b');
    const first = store.getState().take!.seq;
    selectScene(store, 'a');
    expect(store.getState().take!.seq).toBeGreaterThan(first);
  });
});

describe('studio mode', () => {
  it('starts with the program in the preview; a click cues a scene there, the program stays', () => {
    const store = storeWithScenes();
    setStudioMode(store, true);
    expect(studioOf(store.getState().show)).toMatchObject({ on: true, previewSceneId: 'a' });
    expect(cuedSceneId(store.getState().show)).toBe('a');
    selectScene(store, 'b');
    const s = store.getState();
    expect(s.show.programSceneId).toBe('a');
    expect(studioOf(s.show).previewSceneId).toBe('b');
    expect(editedScene(s.show).id).toBe('b');
    expect(s.take).toBeNull();
    expect(s.editor.selected).toBeNull();
  });

  it('"Transition" takes the preview to program with the transition and swaps the scenes (OBS)', () => {
    const store = storeWithScenes();
    setStudioMode(store, true);
    patchStudio(store, { transition: { kind: 'slide', ms: 500, direction: 'up' } });
    selectScene(store, 'c');
    expect(transitionToProgram(store)).toBe(true);
    const s = store.getState();
    expect(s.show.programSceneId).toBe('c');
    expect(studioOf(s.show).previewSceneId).toBe('a');
    expect(s.take).toMatchObject({ sceneId: 'c', transition: { kind: 'slide', ms: 500, direction: 'up' } });
    expect(s.outgoing).toMatchObject({ sceneId: 'a' });
  });

  it('"Transition" does nothing with the program in the preview or studio mode off', () => {
    const store = storeWithScenes();
    expect(transitionToProgram(store)).toBe(false);
    setStudioMode(store, true);
    expect(transitionToProgram(store)).toBe(false);
    expect(store.getState().take).toBeNull();
  });

  it('turned off, the editor edits the program again and the preview is kept for next time', () => {
    const store = storeWithScenes();
    setStudioMode(store, true);
    selectScene(store, 'b');
    setStudioMode(store, false);
    const show = store.getState().show;
    expect(editedScene(show).id).toBe('a');
    expect(cuedSceneId(show)).toBeNull();
    expect(studioOf(show).previewSceneId).toBe('b');
  });

  it('is saved with the show and survives `checkShow`', () => {
    const store = storeWithScenes();
    setStudioMode(store, true);
    selectScene(store, 'b');
    patchStudio(store, { transition: fade, panicSceneId: 'c' });
    const show = store.getState().show;
    const checked = checkShow(JSON.parse(JSON.stringify(show)));
    expect(checked.ok && checked.show.studio).toEqual({ on: true, previewSceneId: 'b', transition: fade, panicSceneId: 'c' });
    expect(checked.ok && checked.repairs).toEqual([]);
  });
});

describe('panic', () => {
  it('cuts to the panic scene at once, whatever the transition; the preview stays', () => {
    const store = storeWithScenes();
    setStudioMode(store, true);
    patchStudio(store, { transition: fade, panicSceneId: 'c' });
    selectScene(store, 'b');
    expect(panic(store)).toBe(true);
    const s = store.getState();
    expect(s.show.programSceneId).toBe('c');
    expect(s.take?.transition.kind).toBe('cut');
    expect(s.outgoing).toBeNull();
    expect(studioOf(s.show).previewSceneId).toBe('b');
    // On program already, or none chosen: nothing.
    expect(panic(store)).toBe(false);
    patchStudio(store, { panicSceneId: null });
    expect(panic(store)).toBe(false);
  });

  it('works in quick mode too', () => {
    const store = storeWithScenes();
    patchStudio(store, { panicSceneId: 'b' });
    expect(panic(store)).toBe(true);
    expect(store.getState().show.programSceneId).toBe('b');
  });

  it('creates a "be right back" scene laid out in every format as an undo step, and chooses it', () => {
    const store = storeWithScenes();
    const before = store.getState().show;
    expect(addPanicScene(store, 'Be right back', 'Back soon')).toBe(true);
    const s = store.getState();
    const id = studioOf(s.show).panicSceneId!;
    const scene = s.show.scenes.find((x) => x.id === id)!;
    expect(scene.name).toBe('Be right back');
    expect(s.show.scenes).toHaveLength(before.scenes.length + 1);
    expect(s.show.programSceneId).toBe('a');
    const sources = scene.items.map((i) => s.show.sources.find((x) => x.id === i.sourceId)!);
    expect(sources.map((x) => x.kind)).toEqual(['colour', 'text']);
    expect(sources[1]).toMatchObject({ text: 'Back soon' });
    for (const item of scene.items) expect(Object.keys(item.layouts).sort()).toEqual(s.show.formats.map((f) => f.id).sort());
    const checked = checkShow(JSON.parse(JSON.stringify(s.show)));
    expect(checked.ok && checked.repairs).toEqual([]);
    // Undone: the scene goes and the panic scene with it.
    const back = undoEdit(s.show, s.editor.history, Date.now())!;
    expect(back.show.scenes.some((x) => x.id === id)).toBe(false);
    expect(studioOf(back.show).panicSceneId).toBeNull();
  });
});

describe('scene edits keep the studio settings valid', () => {
  const studioShow = (): LiveShow => {
    const store = storeWithScenes();
    setStudioMode(store, true);
    selectScene(store, 'b');
    patchStudio(store, { panicSceneId: 'c' });
    return store.getState().show;
  };

  it('removing the preview scene cues its neighbour; removing the panic scene clears it', () => {
    const show = studioShow();
    const noPreview = removeScene(show, 'b');
    expect(studioOf(noPreview)).toMatchObject({ previewSceneId: 'c', panicSceneId: 'c' });
    const noPanic = removeScene(show, 'c');
    expect(studioOf(noPanic)).toMatchObject({ previewSceneId: 'b', panicSceneId: null });
  });

  it('undoing the step that added the preview scene cues the program', () => {
    const store = storeWithScenes();
    const s = store.getState();
    const added = addScene(s.show, 'D', 'd');
    const history = { ...s.editor.history, past: [{ scenes: s.show.scenes, programSceneId: 'a', key: null, at: 0 }], future: [], scenes: added.scenes };
    const cued = { ...added, studio: { ...studioOf(added), on: true, previewSceneId: 'd', panicSceneId: 'd' } };
    const back = undoEdit(cued, history, 1)!;
    expect(studioOf(back.show)).toMatchObject({ previewSceneId: 'a', panicSceneId: null });
  });
});
