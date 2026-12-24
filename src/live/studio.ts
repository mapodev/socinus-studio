/**
 * Studio mode and program changes of the Live Studio (1.0.0 package I, docs/livestream/STUDIO.md),
 * on the studio store:
 *
 * - **Quick mode** (studio mode off, the default): a click on a scene puts it on program at once,
 *   with the show's transition (a cut unless the user chose a fade or a slide).
 * - **Studio mode** (OBS): the canvas editor edits the preview scene while the program stays on
 *   air; "Transition" takes the preview to program with the transition, and the scene that was on
 *   air comes into the preview (OBS swaps them).
 * - **Panic**: one key or button cuts to the chosen safe scene ("be right back") at once.
 *
 * A take sets `store.take` (the engine plays its transition once, `engine/composition.ts`) and,
 * while the transition runs, `store.outgoing`: the scene going out keeps its videos and slideshows
 * running until it is gone (`runningSceneIds`). Sources of the preview scene are cued: videos stand
 * paused on their first frame, slideshows and tickers run (`cuedSceneId`).
 */
import { commitEdit, setPreviewScene, setProgramScene, setStudio } from './scene/edit';
import { MAX_SCENES, MAX_SOURCES, newId, studioOf, type ColourSource, type LiveShow, type SceneItem, type Source, type StudioMode, type Transition } from './scene/model';
import { firstLayout, newPictureSource } from './sources/add';
import type { LiveState, LiveStore } from './store';

let takes = 0;

/** Scenes whose sources run as on air: the program scene and, while a transition runs, the one going out. */
export function runningSceneIds(show: LiveShow, outgoing: LiveState['outgoing']): string[] {
  const out = [show.programSceneId];
  if (outgoing && outgoing.sceneId !== show.programSceneId && show.scenes.some((s) => s.id === outgoing.sceneId)) out.push(outgoing.sceneId);
  return out;
}

/** The preview scene of studio mode (its sources are cued); null when studio mode is off. */
export function cuedSceneId(show: LiveShow): string | null {
  const s = studioOf(show);
  return s.on ? s.previewSceneId : null;
}

/** The editor leaves the scene it edited: no selection, no rename. */
function leftScene(s: LiveState): Pick<LiveState, 'editor'> {
  return { editor: { ...s.editor, selected: null, renaming: null } };
}

/**
 * Puts `next` (with a new program scene) into the store as a take with `transition`; the scene
 * that was on air keeps running until the transition is over.
 */
function commitTake(store: LiveStore, next: LiveShow, transition: Transition, extra: Partial<LiveState> = {}): void {
  const s = store.getState();
  const from = s.show.programSceneId;
  const timed = transition.kind !== 'cut' && transition.ms > 0;
  const outgoing = timed ? { sceneId: from, until: performance.now() + transition.ms } : null;
  store.setState({ ...extra, show: next, take: { sceneId: next.programSceneId, transition, seq: ++takes }, outgoing });
  if (outgoing) {
    setTimeout(() => {
      if (store.getState().outgoing === outgoing) store.setState({ outgoing: null });
    }, transition.ms + 50);
  }
}

/**
 * Puts a scene on program with `transition` (default: the show's). False when it is on program
 * already or unknown.
 */
export function takeScene(store: LiveStore, sceneId: string, transition?: Transition): boolean {
  const s = store.getState();
  const next = setProgramScene(s.show, sceneId);
  if (next === s.show) return false;
  const edited = !studioOf(s.show).on;
  commitTake(store, next, transition ?? studioOf(s.show).transition, edited ? leftScene(s) : {});
  return true;
}

/**
 * Studio mode: takes the preview to program with the show's transition (or `transition`, e.g. a
 * cut by hotkey); the scene that was on air comes into the preview.
 */
export function transitionToProgram(store: LiveStore, transition?: Transition): boolean {
  const s = store.getState();
  const studio = studioOf(s.show);
  if (!studio.on || studio.previewSceneId === s.show.programSceneId) return false;
  const next = setStudio(setProgramScene(s.show, studio.previewSceneId), { previewSceneId: s.show.programSceneId });
  commitTake(store, next, transition ?? studio.transition, leftScene(s));
  return true;
}

/** Cuts to the panic scene at once (the preview stays as it is). False without one, or when it is on program. */
export function panic(store: LiveStore): boolean {
  const s = store.getState();
  const id = studioOf(s.show).panicSceneId;
  if (id === null) return false;
  return takeScene(store, id, { ...studioOf(s.show).transition, kind: 'cut' });
}

/** A click on a scene: into the preview in studio mode, else on program (quick mode). */
export function selectScene(store: LiveStore, sceneId: string): void {
  const s = store.getState();
  if (!studioOf(s.show).on) {
    takeScene(store, sceneId);
    return;
  }
  const show = setPreviewScene(s.show, sceneId);
  if (show !== s.show) store.setState({ show, ...leftScene(s) });
}

/** Studio mode on (the preview starts with the scene on air) or off (the editor edits the program again). */
export function setStudioMode(store: LiveStore, on: boolean): void {
  const s = store.getState();
  if (studioOf(s.show).on === on) return;
  const show = setStudio(s.show, on ? { on, previewSceneId: s.show.programSceneId } : { on });
  store.setState({ show, ...leftScene(s) });
}

/** Changes the show's transition or panic scene (saved with the show; not an undo step). */
export function patchStudio(store: LiveStore, patch: Partial<Pick<StudioMode, 'transition' | 'panicSceneId'>>): void {
  const s = store.getState();
  const show = setStudio(s.show, patch);
  if (show !== s.show) store.setState({ show });
}

/**
 * Adds a "be right back" scene (a dark gradient and a centred line of text, laid out in every
 * format) as an undo step and makes it the panic scene. False at the scene or source limits.
 */
export function addPanicScene(store: LiveStore, name: string, text: string): boolean {
  const s = store.getState();
  if (s.show.scenes.length >= MAX_SCENES || s.show.sources.length + 2 > MAX_SOURCES) return false;
  const id = newId();
  const bg: Source = { ...(newPictureSource('colour', newId(), name, '') as ColourSource), colour: '#1c1c1e', colour2: '#000000', angle: 180 };
  const label = newPictureSource('text', newId(), name, text);
  const item = (source: Source): SceneItem => ({
    id: newId(),
    sourceId: source.id,
    name: '',
    visible: true,
    locked: false,
    opacity: 1,
    layouts: Object.fromEntries(s.show.formats.map((f) => [f.id, firstLayout(source, f)])),
  });
  const next: LiveShow = { ...s.show, sources: [...s.show.sources, bg, label], scenes: [...s.show.scenes, { id, name, items: [item(bg), item(label)] }] };
  const edited = commitEdit(s, next, null, Date.now());
  if (!edited) return false;
  store.setState({ show: setStudio(edited.show, { panicSceneId: id }), editor: edited.editor });
  return true;
}
