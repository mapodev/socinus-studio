/**
 * The user's own templates (1.0.0 package N): a scene or a whole show saved as a template in this
 * window's storage, and added or opened again as an editable copy. Checked with `checkShow` when
 * read, like a show from disk. A show template leaves out the run sheet (it belongs to one service).
 */
import {
  checkShow,
  newId,
  orientationOf,
  SHOW_SCHEMA,
  type CameraSource,
  type CanvasFormat,
  type ItemLayout,
  type LiveShow,
  type Scene,
  type ScreenSource,
  type Source,
  type VerseSource,
} from '../scene/model';
import { MAX_SCENES, MAX_SOURCES } from '../scene/model';
import { screenRole } from './scenes';

export const OWN_KEY = 'sozzini.live.templates';
/** Own templates of each kind. */
export const MAX_OWN = 24;
/** Their saved size at most (characters of JSON). */
export const MAX_OWN_CHARS = 2_000_000;

export interface OwnScene {
  id: string;
  name: string;
  savedAt: number;
  /** The formats its layouts were made for. */
  formats: CanvasFormat[];
  /** The sources its items show. */
  sources: Source[];
  scene: Scene;
}

export interface OwnShow {
  id: string;
  name: string;
  savedAt: number;
  show: LiveShow;
}

export interface OwnTemplates {
  scenes: OwnScene[];
  shows: OwnShow[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const name = (v: unknown) => (typeof v === 'string' ? Array.from(v).slice(0, 80).join('') : '');
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function cleanOwnScene(v: unknown): OwnScene | null {
  if (!isObj(v) || typeof v.id !== 'string' || !isObj(v.scene)) return null;
  const sceneId = (v.scene as Obj).id;
  const checked = checkShow({ schema: SHOW_SCHEMA, formats: v.formats, sources: v.sources, scenes: [v.scene], programSceneId: sceneId });
  if (!checked.ok || checked.show.scenes.length !== 1) return null;
  const { formats, sources, scenes } = checked.show;
  return { id: v.id.slice(0, 64), name: name(v.name), savedAt: time(v.savedAt), formats, sources, scene: scenes[0]! };
}

function cleanOwnShow(v: unknown): OwnShow | null {
  if (!isObj(v) || typeof v.id !== 'string') return null;
  const checked = checkShow(v.show);
  if (!checked.ok) return null;
  const { runSheet: _run, ...show } = checked.show;
  return { id: v.id.slice(0, 64), name: name(v.name), savedAt: time(v.savedAt), show };
}

/** The own templates in `storage` (broken entries are left out). */
export function loadOwn(storage: Pick<Storage, 'getItem'> | null): OwnTemplates {
  let raw: unknown = null;
  try {
    raw = JSON.parse(storage?.getItem(OWN_KEY) ?? 'null');
  } catch {
    raw = null;
  }
  if (!isObj(raw)) return { scenes: [], shows: [] };
  const list = <V>(v: unknown, clean: (x: unknown) => V | null) => (Array.isArray(v) ? v.slice(0, MAX_OWN).map(clean).filter((x): x is V => x !== null) : []);
  return { scenes: list(raw.scenes, cleanOwnScene), shows: list(raw.shows, cleanOwnShow) };
}

/** Writes the own templates; false when they are too large or the storage is full. */
export function saveOwn(storage: Pick<Storage, 'setItem'> | null, own: OwnTemplates): boolean {
  const json = JSON.stringify({ scenes: own.scenes.slice(0, MAX_OWN), shows: own.shows.slice(0, MAX_OWN) });
  if (!storage || json.length > MAX_OWN_CHARS) return false;
  try {
    storage.setItem(OWN_KEY, json);
    return true;
  } catch {
    return false;
  }
}

/** Scene `sceneId` of `show` as an own template named `name` (with the sources it shows). */
export function ownSceneOf(show: LiveShow, sceneId: string, label: string, now = Date.now(), makeId: () => string = newId): OwnScene | null {
  const scene = show.scenes.find((s) => s.id === sceneId);
  if (!scene) return null;
  const used = new Set(scene.items.map((i) => i.sourceId));
  return { id: makeId(), name: name(label), savedAt: now, formats: show.formats, sources: show.sources.filter((s) => used.has(s.id)), scene };
}

/** `show` as an own template named `name` (without its run sheet). */
export function ownShowOf(show: LiveShow, label: string, now = Date.now(), makeId: () => string = newId): OwnShow {
  const { runSheet: _run, ...rest } = show;
  return { id: makeId(), name: name(label), savedAt: now, show: rest };
}

/** Adds (newest first) or replaces an own template of the same name; at most `MAX_OWN` of each kind. */
export function withOwn<K extends keyof OwnTemplates>(own: OwnTemplates, kind: K, entry: OwnTemplates[K][number]): OwnTemplates {
  const rest = (own[kind] as OwnTemplates[K][number][]).filter((e) => e.name !== entry.name);
  return { ...own, [kind]: [entry, ...rest].slice(0, MAX_OWN) };
}

export function withoutOwn(own: OwnTemplates, kind: keyof OwnTemplates, id: string): OwnTemplates {
  return { ...own, [kind]: (own[kind] as { id: string }[]).filter((e) => e.id !== id) };
}

/** The layout an own scene had for a format like `format`: the same id, else the same orientation. */
function layoutLike(layouts: Record<string, ItemLayout>, formats: readonly CanvasFormat[], format: CanvasFormat): ItemLayout | null {
  const same = formats.find((f) => f.id === format.id && orientationOf(f.base) === orientationOf(format.base));
  if (same && layouts[same.id]) return layouts[same.id]!;
  const like = formats.find((f) => orientationOf(f.base) === orientationOf(format.base) && layouts[f.id]);
  return like ? layouts[like.id]! : null;
}

/**
 * `show` with a copy of an own scene added as its last scene: cameras, verse layers and window
 * captures are shared with the show (the n-th camera of the template is the show's n-th), every
 * other source is copied. Layouts go to the show's formats by id, else by orientation (others
 * derive theirs). Null when the show has no room.
 */
export function addOwnScene(show: LiveShow, own: OwnScene, makeId: () => string = newId): { show: LiveShow; sceneId: string } | null {
  const sources = show.sources.slice();
  const map = new Map<string, string>();
  const ownCameras = own.sources.filter((s) => s.kind === 'camera');
  for (const s of own.sources) {
    let id: string | null = null;
    if (s.kind === 'camera') {
      const n = ownCameras.indexOf(s);
      const cams = sources.filter((x): x is CameraSource => x.kind === 'camera');
      id = cams[n]?.id ?? null;
    } else if (s.kind === 'verse') id = sources.find((x): x is VerseSource => x.kind === 'verse' && x.layout === s.layout)?.id ?? null;
    else if (s.kind === 'screen') id = sources.find((x): x is ScreenSource => x.kind === 'screen' && screenRole(x.id) === screenRole(s.id))?.id ?? null;
    if (!id) {
      id = s.kind === 'screen' && screenRole(s.id) !== 'screen' ? `${screenRole(s.id)}-${makeId()}`.slice(0, 64) : makeId();
      sources.push({ ...s, id });
    }
    map.set(s.id, id);
  }
  if (show.scenes.length >= MAX_SCENES || sources.length > MAX_SOURCES) return null;
  const items = own.scene.items.map((item) => {
    const layouts: Record<string, ItemLayout> = {};
    for (const f of show.formats) {
      const l = layoutLike(item.layouts, own.formats, f);
      if (l) layouts[f.id] = l;
    }
    return { ...item, id: makeId(), sourceId: map.get(item.sourceId) ?? item.sourceId, layouts };
  });
  const scene: Scene = { id: makeId(), name: own.name || own.scene.name, items };
  return { show: { ...show, sources, scenes: [...show.scenes, scene] }, sceneId: scene.id };
}
