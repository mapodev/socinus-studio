/**
 * Edits of the Live Studio canvas editor (docs/livestream/PLAN.md §2.2, 1.0.0 package B), pure and
 * unit-tested:
 *
 * - **Drag geometry** on one item layout, in canvas pixels of the edited format: move, resize
 *   (rotated boxes keep the opposite handle in place), crop (Alt-drag like OBS: the box edge moves,
 *   the picture keeps its scale), rotate; each with snapping (`snap.ts`) and the guides it hit.
 * - **Transform actions**: fit/fill/stretch to the canvas, centre, reset, 90° steps, reset crop.
 * - **List edits** on a show: item visibility, lock, name, order, removal, per-format layout and
 *   hiding; scenes added, duplicated, renamed, removed, reordered, put on air.
 * - The editor's **own undo history**: snapshots of `show.scenes`, never the app timeline of
 *   ADR 0003. Only scenes are restored, so sources, formats and the scene on air stay as they are.
 *
 * Every function returns a new value, or the same one when nothing changed (callers skip empty undo
 * steps that way). No DOM, no store, no IPC.
 */
import type { Handle } from './hit';
import { hasOwnLayout, isDrawn, layoutFor, MAX_NAME, MAX_SCENES, newId, studioOf, withLayout, withoutLayout, type CanvasFormat, type ItemLayout, type LiveShow, type Scene, type SceneItem, type Source, type StudioMode } from './model';
import { snapRect, snapTargets, snapValue, PLATFORM_ZONES, type Guide, type PlatformZone, type SnapTargets } from './snap';
import { boundsOf, boxOf, centreOf, MIN_VISIBLE, NO_CROP, normaliseRotation, rotatePoint, withBox, type Point, type Rect, type Size } from './transform';

export type ResizeHandle = Exclude<Handle, 'rotate'>;

/** Smallest box side a resize leaves, in canvas pixels. */
export const MIN_BOX = 8;
/** Free rotation snaps to a multiple of 90° within this many degrees while snapping is on. */
export const ROTATE_SNAP = 3;
/** Rotation step with Shift (OBS-like 15°). */
export const ROTATE_STEP = 15;

export interface Snapping {
  targets: SnapTargets;
  /** Canvas pixels (the editor divides its screen distance by the preview scale). */
  threshold: number;
}

export interface DragResult {
  layout: ItemLayout;
  /** Lines the box snapped to, for drawing. */
  guides: Guide[];
}

/** Direction of each handle from the box centre (x, y), in the box's own frame. */
export const HANDLE_DIRS: Readonly<Record<ResizeHandle, readonly [number, number]>> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `layout` with its box set from canvas pixels. */
function placed(layout: ItemLayout, box: Rect, canvas: Size): ItemLayout {
  return { ...withBox(layout, box, canvas), hidden: layout.hidden };
}

/** Edges of a box in its own unrotated frame, relative to the old centre. */
interface Edges {
  l: number;
  t: number;
  r: number;
  b: number;
}

/** `p` in the unrotated frame of a box turned by `rotation` around `c`, relative to `c`. */
function local(p: Point, c: Point, rotation: number): Point {
  const q = rotatePoint(p, c, -rotation);
  return { x: q.x - c.x, y: q.y - c.y };
}

/**
 * The canvas box with local `edges` (relative to the old centre `c`, unrotated) once turned by
 * `rotation` around `c`: edges that did not move stay at the same canvas position.
 */
function boxFromEdges(c: Point, e: Edges, rotation: number): Rect {
  const w = e.r - e.l;
  const h = e.b - e.t;
  const m = rotatePoint({ x: c.x + (e.l + e.r) / 2, y: c.y + (e.t + e.b) / 2 }, c, rotation);
  return { x: m.x - w / 2, y: m.y - h / 2, w, h };
}

/** Moves the box by `delta` canvas pixels; snaps its (rotated) bounds to the nearest lines. */
export function moveLayout(start: ItemLayout, delta: Point, canvas: Size, snap: Snapping | null): DragResult {
  const box = boxOf(start, canvas);
  let moved: Rect = { ...box, x: box.x + delta.x, y: box.y + delta.y };
  let guides: Guide[] = [];
  if (snap) {
    const s = snapRect(boundsOf(moved, start.rotation), snap.targets, snap.threshold);
    moved = { ...moved, x: moved.x + s.dx, y: moved.y + s.dy };
    guides = s.guides;
  }
  return { layout: placed(start, moved, canvas), guides };
}

export interface ResizeOptions {
  /** Keep the box's aspect (Shift): corners scale, edges grow the other side around the middle. */
  keepAspect: boolean;
  /** Snapping of the moved edges (upright boxes only, where edges are canvas lines). */
  snap: Snapping | null;
}

/**
 * Resizes with a handle dragged to `pointer` (canvas pixels). Works in the box's own frame, so a
 * rotated box grows along its own sides and the opposite corner or edge stays where it was.
 */
export function resizeLayout(start: ItemLayout, handle: ResizeHandle, pointer: Point, canvas: Size, opts: ResizeOptions): DragResult {
  const box = boxOf(start, canvas);
  const c = centreOf(box);
  const [sx, sy] = HANDLE_DIRS[handle];
  const q = local(pointer, c, start.rotation);
  const e: Edges = { l: -box.w / 2, t: -box.h / 2, r: box.w / 2, b: box.h / 2 };
  if (sx > 0) e.r = q.x;
  else if (sx < 0) e.l = q.x;
  if (sy > 0) e.b = q.y;
  else if (sy < 0) e.t = q.y;

  let guides: Guide[] = [];
  let snappedX = false;
  let snappedY = false;
  if (opts.snap && normaliseRotation(start.rotation) === 0) {
    const { targets, threshold } = opts.snap;
    if (sx !== 0) {
      const k = sx > 0 ? 'r' : 'l';
      const s = snapValue(c.x + e[k], 'x', targets, threshold);
      if (s.guide) {
        e[k] = s.value - c.x;
        guides.push(s.guide);
        snappedX = true;
      }
    }
    if (sy !== 0) {
      const k = sy > 0 ? 'b' : 't';
      const s = snapValue(c.y + e[k], 'y', targets, threshold);
      if (s.guide) {
        e[k] = s.value - c.y;
        guides.push(s.guide);
        snappedY = true;
      }
    }
  }

  if (opts.keepAspect && box.w > 0 && box.h > 0) {
    const aspect = box.w / box.h;
    const minScale = Math.max(MIN_BOX / box.w, MIN_BOX / box.h);
    if (sx !== 0 && sy !== 0) {
      // Corner: the axis that snapped leads, else the larger change.
      const fx = (e.r - e.l) / box.w;
      const fy = (e.b - e.t) / box.h;
      const s = Math.max(minScale, snappedX && !snappedY ? fx : snappedY && !snappedX ? fy : Math.max(fx, fy));
      const w = box.w * s;
      const h = box.h * s;
      if (sx > 0) e.r = e.l + w;
      else e.l = e.r - w;
      if (sy > 0) e.b = e.t + h;
      else e.t = e.b - h;
    } else if (sx !== 0) {
      let w = Math.max(e.r - e.l, MIN_BOX, MIN_BOX * aspect);
      if (sx > 0) e.r = e.l + w;
      else e.l = e.r - w;
      w = e.r - e.l;
      e.t = -w / aspect / 2;
      e.b = w / aspect / 2;
    } else {
      let h = Math.max(e.b - e.t, MIN_BOX, MIN_BOX / aspect);
      if (sy > 0) e.b = e.t + h;
      else e.t = e.b - h;
      h = e.b - e.t;
      e.l = (-h * aspect) / 2;
      e.r = (h * aspect) / 2;
    }
  } else {
    if (sx > 0) e.r = Math.max(e.r, e.l + MIN_BOX);
    else if (sx < 0) e.l = Math.min(e.l, e.r - MIN_BOX);
    if (sy > 0) e.b = Math.max(e.b, e.t + MIN_BOX);
    else if (sy < 0) e.t = Math.min(e.t, e.b - MIN_BOX);
  }

  // Only guides the final edges still lie on (aspect or minimum size may have moved them).
  const on = (pos: number, a: number, b: number) => Math.abs(pos - a) < 1e-6 || Math.abs(pos - b) < 1e-6;
  guides = guides.filter((g) => (g.axis === 'x' ? on(g.pos, c.x + e.l, c.x + e.r) : on(g.pos, c.y + e.t, c.y + e.b)));
  return { layout: placed(start, boxFromEdges(c, e, start.rotation), canvas), guides };
}

/**
 * Crops with a handle Alt-dragged to `pointer` (OBS): the dragged edge moves and the same part of
 * the source is cut off, so the rest of the picture keeps its place and scale; dragging outwards
 * uncrops up to the source's edge. The crop is proportional to the box (exact for `stretch`, and
 * for `fit`/`fill` while the source aspect matches the box). `mirror`: the source is drawn
 * mirrored, so the box's right edge shows its left side.
 */
export function cropLayout(start: ItemLayout, handle: ResizeHandle, pointer: Point, canvas: Size, mirror: boolean): ItemLayout {
  const box = boxOf(start, canvas);
  const c = centreOf(box);
  const [sx, sy] = HANDLE_DIRS[handle];
  const q = local(pointer, c, start.rotation);
  const hw = box.w / 2;
  const hh = box.h / 2;
  const e: Edges = { l: -hw, t: -hh, r: hw, b: hh };
  const crop = { ...start.crop };
  if (sx !== 0) {
    const side = sx > 0 !== mirror ? 'r' : 'l';
    const other = side === 'l' ? 'r' : 'l';
    // Box pixels per unit of source width shown.
    const k = box.w / (1 - crop.l - crop.r);
    const inward = sx > 0 ? hw - q.x : q.x + hw;
    const v = clamp(crop[side] + inward / k, 0, 1 - crop[other] - MIN_VISIBLE);
    const d = (v - crop[side]) * k;
    crop[side] = v;
    if (sx > 0) e.r = hw - d;
    else e.l = -hw + d;
  }
  if (sy !== 0) {
    const side = sy > 0 ? 'b' : 't';
    const other = side === 't' ? 'b' : 't';
    const k = box.h / (1 - crop.t - crop.b);
    const inward = sy > 0 ? hh - q.y : q.y + hh;
    const v = clamp(crop[side] + inward / k, 0, 1 - crop[other] - MIN_VISIBLE);
    const d = (v - crop[side]) * k;
    crop[side] = v;
    if (sy > 0) e.b = hh - d;
    else e.t = -hh + d;
  }
  return { ...placed(start, boxFromEdges(c, e, start.rotation), canvas), crop };
}

export interface RotateOptions {
  /** Round to this many degrees (Shift: `ROTATE_STEP`), else free. */
  step: number | null;
  /** Free rotation snaps to multiples of 90° within `ROTATE_SNAP`. */
  snap: boolean;
}

/** Rotates around the box centre by the angle the pointer turned since `from` (canvas pixels). */
export function rotateLayout(start: ItemLayout, from: Point, pointer: Point, canvas: Size, opts: RotateOptions): ItemLayout {
  const c = centreOf(boxOf(start, canvas));
  const angle = (p: Point) => (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
  let deg = start.rotation + angle(pointer) - angle(from);
  if (opts.step) deg = Math.round(deg / opts.step) * opts.step;
  else if (opts.snap) {
    const right = Math.round(deg / 90) * 90;
    if (Math.abs(deg - right) <= ROTATE_SNAP) deg = right;
  }
  return { ...start, rotation: normaliseRotation(Math.round(deg * 1e6) / 1e6) };
}

export type TransformAction = 'fit' | 'fill' | 'stretch' | 'centre' | 'reset' | 'rotateRight' | 'rotateLeft' | 'rotate180' | 'resetCrop';

/**
 * Transform actions of the toolbar and the context menu:
 * - `fit`/`fill`/`stretch`: the box covers the canvas (turned by 90°/270° its sides swap, so the
 *   turned box still covers it) and the source fills it in that mode;
 * - `centre`: the box centred, size and rotation kept;
 * - `reset`: whole canvas, upright, nothing cropped (the fit mode stays);
 * - 90°/180° steps around the centre; `resetCrop`.
 */
export function applyTransform(layout: ItemLayout, action: TransformAction, canvas: Size): ItemLayout {
  switch (action) {
    case 'fit':
    case 'fill':
    case 'stretch': {
      const quarter = normaliseRotation(layout.rotation) % 180 === 90;
      const box = quarter ? { x: (canvas.w - canvas.h) / 2, y: (canvas.h - canvas.w) / 2, w: canvas.h, h: canvas.w } : { x: 0, y: 0, w: canvas.w, h: canvas.h };
      return { ...placed(layout, box, canvas), fit: action };
    }
    case 'centre':
      return { ...layout, x: (1 - layout.w) / 2, y: (1 - layout.h) / 2 };
    case 'reset':
      return { ...layout, x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { ...NO_CROP } };
    case 'rotateRight':
      return { ...layout, rotation: normaliseRotation(layout.rotation + 90) };
    case 'rotateLeft':
      return { ...layout, rotation: normaliseRotation(layout.rotation - 90) };
    case 'rotate180':
      return { ...layout, rotation: normaliseRotation(layout.rotation + 180) };
    case 'resetCrop':
      return { ...layout, crop: { ...NO_CROP } };
  }
}

/** Moves the box by whole canvas pixels (arrow keys; Shift ×10 in the editor). */
export function nudgeLayout(layout: ItemLayout, dx: number, dy: number, canvas: Size): ItemLayout {
  return moveLayout(layout, { x: dx, y: dy }, canvas, null).layout;
}

export function sameLayout(a: ItemLayout, b: ItemLayout): boolean {
  return (
    a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.rotation === b.rotation && a.fit === b.fit && a.hidden === b.hidden &&
    a.crop.l === b.crop.l && a.crop.t === b.crop.t && a.crop.r === b.crop.r && a.crop.b === b.crop.b
  );
}

// ---------------------------------------------------------------------------------------------
// Snapping targets of the edited format.

export interface TargetSettings {
  /** Title-safe lines (the safe-area overlay is on). */
  safeAreas: boolean;
  /** Platform UI zone of vertical video (portrait formats only). */
  platform: PlatformZone['id'] | null;
}

/**
 * Lines a dragged item snaps to: canvas edges and centre, the title-safe area when shown, the
 * platform zone on portrait formats, and the bounds of the other drawn items of the scene.
 */
export function editorTargets(scene: Scene, format: CanvasFormat, formats: readonly CanvasFormat[], exceptId: string, settings: TargetSettings): SnapTargets {
  const others: Rect[] = [];
  for (const item of scene.items) {
    if (item.id === exceptId) continue;
    const l = layoutFor(item, format, formats);
    if (isDrawn(item, l)) others.push(boundsOf(boxOf(l, format.base), l.rotation));
  }
  const platform = format.base.h > format.base.w && settings.platform ? (PLATFORM_ZONES.find((z) => z.id === settings.platform) ?? null) : null;
  return snapTargets(format.base, { safe: settings.safeAreas ? 'title' : null, platform, others });
}

// ---------------------------------------------------------------------------------------------
// Item and scene edits on a show.

/** A name as stored: trimmed, at most `MAX_NAME` characters. */
export function cleanName(name: string): string {
  return Array.from(name.trim()).slice(0, MAX_NAME).join('');
}

export function updateScene(show: LiveShow, sceneId: string, fn: (scene: Scene) => Scene): LiveShow {
  let changed = false;
  const scenes = show.scenes.map((s) => {
    if (s.id !== sceneId) return s;
    const next = fn(s);
    if (next !== s) changed = true;
    return next;
  });
  return changed ? { ...show, scenes } : show;
}

export function updateItem(show: LiveShow, sceneId: string, itemId: string, fn: (item: SceneItem) => SceneItem): LiveShow {
  return updateScene(show, sceneId, (scene) => {
    let changed = false;
    const items = scene.items.map((item) => {
      if (item.id !== itemId) return item;
      const next = fn(item);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? { ...scene, items } : scene;
  });
}

/** Stores `layout` as the item's own layout in `formatId` (a derived layout is detached by this). */
export function setItemLayout(show: LiveShow, sceneId: string, itemId: string, formatId: string, layout: ItemLayout): LiveShow {
  return updateItem(show, sceneId, itemId, (item) => {
    const own = item.layouts[formatId];
    return own && sameLayout(own, layout) ? item : withLayout(item, formatId, layout);
  });
}

/** Drops the item's own layout in `formatId`, so it follows the nearest other format again. */
export function relinkLayout(show: LiveShow, sceneId: string, itemId: string, formatId: string): LiveShow {
  return updateItem(show, sceneId, itemId, (item) => (hasOwnLayout(item, formatId) ? withoutLayout(item, formatId) : item));
}

/** Whether another format has an own layout the item would follow after `relinkLayout`. */
export function canRelink(item: SceneItem, formatId: string): boolean {
  return hasOwnLayout(item, formatId) && Object.keys(item.layouts).some((id) => id !== formatId);
}

/** The format a derived layout follows (`layoutFor`'s choice), or null for an own or a default layout. */
export function linkedFrom(item: SceneItem, format: CanvasFormat, formats: readonly CanvasFormat[]): CanvasFormat | null {
  if (hasOwnLayout(item, format.id)) return null;
  const dist = (a: Size, b: Size) => Math.abs(Math.log(a.w / a.h) - Math.log(b.w / b.h));
  let from: CanvasFormat | null = null;
  for (const f of formats) {
    if (f.id === format.id || !item.layouts[f.id]) continue;
    if (!from || dist(f.base, format.base) < dist(from.base, format.base)) from = f;
  }
  return from;
}

/** Hides or shows the item in one format only (its layout there becomes its own). */
export function setHiddenIn(show: LiveShow, sceneId: string, itemId: string, format: CanvasFormat, hidden: boolean): LiveShow {
  return updateItem(show, sceneId, itemId, (item) => {
    const l = layoutFor(item, format, show.formats);
    return l.hidden === hidden && hasOwnLayout(item, format.id) ? item : withLayout(item, format.id, { ...l, hidden });
  });
}

export function setItemVisible(show: LiveShow, sceneId: string, itemId: string, visible: boolean): LiveShow {
  return updateItem(show, sceneId, itemId, (item) => (item.visible === visible ? item : { ...item, visible }));
}

export function setItemLocked(show: LiveShow, sceneId: string, itemId: string, locked: boolean): LiveShow {
  return updateItem(show, sceneId, itemId, (item) => (item.locked === locked ? item : { ...item, locked }));
}

/** '' = the source's name again. */
export function renameItem(show: LiveShow, sceneId: string, itemId: string, name: string): LiveShow {
  const clean = cleanName(name);
  return updateItem(show, sceneId, itemId, (item) => (item.name === clean ? item : { ...item, name: clean }));
}

export function removeItem(show: LiveShow, sceneId: string, itemId: string): LiveShow {
  return updateScene(show, sceneId, (scene) => (scene.items.some((i) => i.id === itemId) ? { ...scene, items: scene.items.filter((i) => i.id !== itemId) } : scene));
}

function moveInList<T extends { id: string }>(list: readonly T[], id: string, to: number): T[] | null {
  const from = list.findIndex((x) => x.id === id);
  if (from < 0) return null;
  const target = clamp(Math.round(to), 0, list.length - 1);
  if (target === from) return null;
  const out = list.slice();
  const [moved] = out.splice(from, 1);
  out.splice(target, 0, moved!);
  return out;
}

/** Moves an item to z-index `to` (0 = bottom, the end of `Scene.items` = front). */
export function moveItem(show: LiveShow, sceneId: string, itemId: string, to: number): LiveShow {
  return updateScene(show, sceneId, (scene) => {
    const items = moveInList(scene.items, itemId, to);
    return items ? { ...scene, items } : scene;
  });
}

export type OrderAction = 'front' | 'forward' | 'backward' | 'back';

export function orderItem(show: LiveShow, sceneId: string, itemId: string, action: OrderAction): LiveShow {
  const scene = show.scenes.find((s) => s.id === sceneId);
  const at = scene?.items.findIndex((i) => i.id === itemId) ?? -1;
  if (!scene || at < 0) return show;
  const to = action === 'front' ? scene.items.length - 1 : action === 'forward' ? at + 1 : action === 'backward' ? at - 1 : 0;
  return moveItem(show, sceneId, itemId, to);
}

/** Adds an empty scene at the end (unchanged at `MAX_SCENES` or with a taken id). */
export function addScene(show: LiveShow, name: string, id: string = newId()): LiveShow {
  if (show.scenes.length >= MAX_SCENES || show.scenes.some((s) => s.id === id)) return show;
  return { ...show, scenes: [...show.scenes, { id, name: cleanName(name), items: [] }] };
}

/** A copy of a scene right after it, with new scene and item ids (same sources and layouts). */
export function duplicateScene(show: LiveShow, sceneId: string, id: string, name: string, makeId: () => string = newId): LiveShow {
  const at = show.scenes.findIndex((s) => s.id === sceneId);
  if (at < 0 || show.scenes.length >= MAX_SCENES || show.scenes.some((s) => s.id === id)) return show;
  const src = show.scenes[at]!;
  const copy: Scene = {
    id,
    name: cleanName(name),
    items: src.items.map((item) => ({ ...item, id: makeId(), layouts: Object.fromEntries(Object.entries(item.layouts).map(([k, l]) => [k, { ...l, crop: { ...l.crop } }])) })),
  };
  const scenes = show.scenes.slice();
  scenes.splice(at + 1, 0, copy);
  return { ...show, scenes };
}

export function renameScene(show: LiveShow, sceneId: string, name: string): LiveShow {
  const clean = cleanName(name);
  return updateScene(show, sceneId, (scene) => (scene.name === clean ? scene : { ...scene, name: clean }));
}

/**
 * Removes a scene (never the last one); the scene on air and the one in the preview move to its
 * neighbour if it was this one, and a panic scene that was this one is none any more.
 */
export function removeScene(show: LiveShow, sceneId: string): LiveShow {
  const at = show.scenes.findIndex((s) => s.id === sceneId);
  if (at < 0 || show.scenes.length <= 1) return show;
  const scenes = show.scenes.filter((s) => s.id !== sceneId);
  const neighbour = scenes[Math.min(at, scenes.length - 1)]!.id;
  const programSceneId = show.programSceneId === sceneId ? neighbour : show.programSceneId;
  const next: LiveShow = { ...show, scenes, programSceneId };
  if (show.studio) {
    const { previewSceneId, panicSceneId } = show.studio;
    if (previewSceneId === sceneId || panicSceneId === sceneId) {
      next.studio = { ...show.studio, previewSceneId: previewSceneId === sceneId ? neighbour : previewSceneId, panicSceneId: panicSceneId === sceneId ? null : panicSceneId };
    }
  }
  return next;
}

export function moveScene(show: LiveShow, sceneId: string, to: number): LiveShow {
  const scenes = moveInList(show.scenes, sceneId, to);
  return scenes ? { ...show, scenes } : show;
}

/** Puts a scene on air (not an undo step: switching scenes is program control, not editing). */
export function setProgramScene(show: LiveShow, sceneId: string): LiveShow {
  return show.programSceneId === sceneId || !show.scenes.some((s) => s.id === sceneId) ? show : { ...show, programSceneId: sceneId };
}

/**
 * `show` with other studio settings (package I; not an undo step: program control, like switching
 * scenes). Fields missing in `patch` keep their value (`studioOf` defaults when none was saved).
 */
export function setStudio(show: LiveShow, patch: Partial<StudioMode>): LiveShow {
  const cur = studioOf(show);
  const next = { ...cur, ...patch };
  if (show.studio && (Object.keys(next) as (keyof StudioMode)[]).every((k) => next[k] === show.studio![k])) return show;
  if (next.previewSceneId !== cur.previewSceneId && !show.scenes.some((s) => s.id === next.previewSceneId)) return show;
  if (next.panicSceneId !== null && next.panicSceneId !== cur.panicSceneId && !show.scenes.some((s) => s.id === next.panicSceneId)) return show;
  return { ...show, studio: next };
}

/** Puts a scene into the preview of studio mode (the editor edits it from now on). */
export function setPreviewScene(show: LiveShow, sceneId: string): LiveShow {
  return studioOf(show).previewSceneId === sceneId ? show : setStudio(show, { previewSceneId: sceneId });
}

// ---------------------------------------------------------------------------------------------
// Undo history of the editor.

export interface HistoryEntry {
  scenes: Scene[];
  /**
   * The show's sources then, for their video filters (package O): a step puts back the filters of
   * the sources that still exist; the rest of a source is not part of the history.
   */
  sources?: Source[];
  /** The scene on air then (used only if the current one no longer exists after the step). */
  programSceneId: string;
  /** Steps with the same key merge (a whole drag, a burst of arrow-key nudges); null never merges. */
  key: string | null;
  at: number;
}

export interface EditHistory {
  past: HistoryEntry[];
  future: HistoryEntry[];
  /**
   * The `show.scenes` this history belongs to. Scenes replaced outside the editor (a show loaded
   * from disk, another panel's direct write) make it stale: no undo then, the next edit starts anew.
   */
  scenes: Scene[] | null;
}

export const MAX_HISTORY = 200;

export function emptyHistory(): EditHistory {
  return { past: [], future: [], scenes: null };
}

/** Whether some source has other video filters in `after` than in `before` (package O). */
export function filtersChanged(before: readonly Source[], after: readonly Source[]): boolean {
  if (before === after) return false;
  const then = new Map(before.map((s) => [s.id, s.filters]));
  return after.some((s) => then.has(s.id) && then.get(s.id) !== s.filters);
}

/**
 * Records the edit `before` → `after` (call only when the scenes or the video filters changed). An
 * edit with the key of the newest step, within `mergeMs` of it and with nothing undone since, joins
 * that step.
 */
export function recordEdit(h: EditHistory, before: LiveShow, after: LiveShow, key: string | null, now: number, mergeMs = Infinity): EditHistory {
  const valid = h.scenes === before.scenes;
  const past = valid ? h.past : [];
  const last = past[past.length - 1];
  if (valid && key !== null && last?.key === key && now - last.at <= mergeMs && h.future.length === 0) {
    return { past: [...past.slice(0, -1), { ...last, at: now }], future: [], scenes: after.scenes };
  }
  const entry: HistoryEntry = { scenes: before.scenes, sources: before.sources, programSceneId: before.programSceneId, key, at: now };
  return { past: [...past, entry].slice(-MAX_HISTORY), future: [], scenes: after.scenes };
}

/** The show's sources with the video filters they had in `entry` (sources added since keep theirs). */
function restoreFilters(show: LiveShow, entry: HistoryEntry): Source[] {
  if (!entry.sources || entry.sources === show.sources) return show.sources;
  const then = new Map(entry.sources.map((s) => [s.id, s.filters]));
  let changed = false;
  const sources = show.sources.map((s) => {
    if (!then.has(s.id) || then.get(s.id) === s.filters) return s;
    changed = true;
    const filters = then.get(s.id);
    const { filters: _now, ...rest } = s;
    return (filters ? { ...rest, filters } : rest) as Source;
  });
  return changed ? sources : show.sources;
}

/**
 * `show` with the scenes (and video filters) of `entry`. Items whose source is gone since are left
 * out and layouts of removed formats dropped; the scene on air stays unless it no longer exists.
 */
function restore(show: LiveShow, entry: HistoryEntry): LiveShow {
  const sources = new Set(show.sources.map((s) => s.id));
  const formats = new Set(show.formats.map((f) => f.id));
  const cleaned = entry.scenes.map((scene) => {
    let changed = false;
    const items: SceneItem[] = [];
    for (const item of scene.items) {
      if (!sources.has(item.sourceId)) {
        changed = true;
        continue;
      }
      const stale = Object.keys(item.layouts).filter((k) => !formats.has(k));
      if (stale.length === 0) items.push(item);
      else {
        changed = true;
        items.push({ ...item, layouts: Object.fromEntries(Object.entries(item.layouts).filter(([k]) => formats.has(k))) });
      }
    }
    return changed ? { ...scene, items } : scene;
  });
  const scenes = cleaned.every((s, i) => s === entry.scenes[i]) ? entry.scenes : cleaned;
  const has = (id: string) => scenes.some((s) => s.id === id);
  const programSceneId = has(show.programSceneId) ? show.programSceneId : has(entry.programSceneId) ? entry.programSceneId : scenes[0]!.id;
  const next: LiveShow = { ...show, scenes, sources: restoreFilters(show, entry), programSceneId };
  // A preview or panic scene the step took away is replaced like in `removeScene`.
  if (show.studio && (!has(show.studio.previewSceneId) || (show.studio.panicSceneId !== null && !has(show.studio.panicSceneId)))) {
    const s = studioOf(next);
    next.studio = { ...show.studio, previewSceneId: s.previewSceneId, panicSceneId: s.panicSceneId };
  }
  return next;
}

export function canUndo(show: LiveShow, h: EditHistory): boolean {
  return h.scenes === show.scenes && h.past.length > 0;
}

export function canRedo(show: LiveShow, h: EditHistory): boolean {
  return h.scenes === show.scenes && h.future.length > 0;
}

export interface Stepped {
  show: LiveShow;
  history: EditHistory;
}

export function undoEdit(show: LiveShow, h: EditHistory, now: number): Stepped | null {
  if (!canUndo(show, h)) return null;
  const entry = h.past[h.past.length - 1]!;
  const next = restore(show, entry);
  const back: HistoryEntry = { scenes: show.scenes, sources: show.sources, programSceneId: show.programSceneId, key: null, at: now };
  return { show: next, history: { past: h.past.slice(0, -1), future: [...h.future, back], scenes: next.scenes } };
}

export function redoEdit(show: LiveShow, h: EditHistory, now: number): Stepped | null {
  if (!canRedo(show, h)) return null;
  const entry = h.future[h.future.length - 1]!;
  const next = restore(show, entry);
  const back: HistoryEntry = { scenes: show.scenes, sources: show.sources, programSceneId: show.programSceneId, key: null, at: now };
  return { show: next, history: { past: [...h.past, back], future: h.future.slice(0, -1), scenes: next.scenes } };
}

/** Takes the newest step back without a redo step (a drag cancelled with Escape). */
export function revertEdit(show: LiveShow, h: EditHistory): Stepped | null {
  if (!canUndo(show, h)) return null;
  const next = restore(show, h.past[h.past.length - 1]!);
  return { show: next, history: { past: h.past.slice(0, -1), future: h.future, scenes: next.scenes } };
}

// ---------------------------------------------------------------------------------------------
// Editor state (in the studio store) and committing an edit.

export interface EditorState {
  /**
   * The canvas format whose layouts the editor shows and edits (one layout per item and format;
   * an unknown id means the first format). The preview should show this format's picture.
   */
  formatId: string;
  /** Selected item of the edited scene. */
  selected: string | null;
  /** Item whose name is being edited in the layer list. */
  renaming: string | null;
  /** Snapping while dragging (Cmd/Ctrl held skips it for one drag step). */
  snap: boolean;
  /** Action- and title-safe frames shown (and title-safe lines snapped to). */
  safeAreas: boolean;
  /** Platform UI zone shown on portrait formats. */
  platform: PlatformZone['id'] | null;
  history: EditHistory;
}

export function initialEditor(): EditorState {
  return { formatId: 'landscape', selected: null, renaming: null, snap: true, safeAreas: false, platform: null, history: emptyHistory() };
}

export function editedFormat(show: LiveShow, editor: Pick<EditorState, 'formatId'>): CanvasFormat {
  return show.formats.find((f) => f.id === editor.formatId) ?? show.formats[0]!;
}

/** The scene the editor works on: the preview scene in studio mode, else the one on air. */
export function editedScene(show: LiveShow): Scene {
  const studio = studioOf(show);
  const id = studio.on ? studio.previewSceneId : show.programSceneId;
  return show.scenes.find((s) => s.id === id) ?? show.scenes[0]!;
}

export interface Editable {
  show: LiveShow;
  editor: EditorState;
}

/** The state after the edit `next` with its undo step, or null when nothing changed. */
export function commitEdit(s: Editable, next: LiveShow, key: string | null, now: number, mergeMs?: number): Editable | null {
  if (next === s.show) return null;
  if (next.scenes === s.show.scenes && !filtersChanged(s.show.sources, next.sources)) return { show: next, editor: s.editor };
  return { show: next, editor: { ...s.editor, history: recordEdit(s.editor.history, s.show, next, key, now, mergeMs) } };
}
