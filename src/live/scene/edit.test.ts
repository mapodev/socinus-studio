import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import {
  addScene,
  applyTransform,
  canRedo,
  canRelink,
  canUndo,
  commitEdit,
  cropLayout,
  duplicateScene,
  editorTargets,
  filtersChanged,
  emptyHistory,
  initialEditor,
  linkedFrom,
  MAX_HISTORY,
  MIN_BOX,
  moveItem,
  moveLayout,
  moveScene,
  nudgeLayout,
  orderItem,
  recordEdit,
  redoEdit,
  relinkLayout,
  removeItem,
  removeScene,
  renameItem,
  renameScene,
  resizeLayout,
  revertEdit,
  rotateLayout,
  setHiddenIn,
  setItemLayout,
  setItemLocked,
  setItemVisible,
  setProgramScene,
  undoEdit,
  type Editable,
} from './edit';
import { addVideoFilter, filtersOf, newVideoFilter, patchVideoFilter } from '../filters/model';
import { defaultShow, layoutFor, type ItemLayout, type LiveShow } from './model';
import { snapTargets } from './snap';
import { boxOf, cornersOf, fullCanvas, type Point } from './transform';

const canvas = { w: 1920, h: 1080 };
/** A layout from a box in canvas pixels of `canvas`. */
const px = (x: number, y: number, w: number, h: number, rotation = 0, fit: ItemLayout['fit'] = 'stretch'): ItemLayout => ({
  ...fullCanvas(fit),
  x: x / canvas.w,
  y: y / canvas.h,
  w: w / canvas.w,
  h: h / canvas.h,
  rotation,
  hidden: false,
});
const box = (l: ItemLayout) => {
  const b = boxOf(l, canvas);
  return { x: +b.x.toFixed(6), y: +b.y.toFixed(6), w: +b.w.toFixed(6), h: +b.h.toFixed(6) };
};
const near = (a: Point, b: Point) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};
const show = (): LiveShow => defaultShow(videoSettings('1080p30'), videoSettings('1080p30', 'portrait'));

describe('move', () => {
  it('moves by canvas pixels and snaps the bounds to the nearest line', () => {
    const start = px(100, 100, 400, 200);
    expect(box(moveLayout(start, { x: 50, y: -20 }, canvas, null).layout)).toEqual({ x: 150, y: 80, w: 400, h: 200 });
    // Centre line x = 960: the box centre (300 + 197) lands 3 px off and snaps.
    const snap = { targets: snapTargets(canvas), threshold: 8 };
    const r = moveLayout(start, { x: 657, y: 0 }, canvas, snap);
    expect(box(r.layout).x).toBe(760);
    expect(r.guides).toEqual([{ axis: 'x', pos: 960, kind: 'centre' }]);
    // Out of reach: no snap.
    expect(moveLayout(start, { x: 640, y: 0 }, canvas, snap).guides).toEqual([]);
  });

  it('snaps a rotated box by its bounds', () => {
    // 200×200 turned 45°: bounds half-width 141.42; centre at 300 → left bound 158.58.
    const start = px(200, 400, 200, 200, 45);
    const snap = { targets: { x: [{ pos: 160, kind: 'item' as const }], y: [] }, threshold: 8 };
    const r = moveLayout(start, { x: 0, y: 0 }, canvas, snap);
    expect(boxOf(r.layout, canvas).x).toBeCloseTo(200 + (160 - (300 - 100 * Math.SQRT2)), 6);
    expect(r.layout.rotation).toBe(45);
  });

  it('nudges by whole pixels', () => {
    expect(box(nudgeLayout(px(10, 10, 100, 100), -10, 1, canvas))).toEqual({ x: 0, y: 11, w: 100, h: 100 });
  });
});

describe('resize', () => {
  const free = { keepAspect: false, snap: null };

  it('keeps the opposite corner or edge in place (upright)', () => {
    const start = px(100, 100, 400, 200);
    expect(box(resizeLayout(start, 'se', { x: 600, y: 400 }, canvas, free).layout)).toEqual({ x: 100, y: 100, w: 500, h: 300 });
    expect(box(resizeLayout(start, 'nw', { x: 50, y: 0 }, canvas, free).layout)).toEqual({ x: 50, y: 0, w: 450, h: 300 });
    expect(box(resizeLayout(start, 'e', { x: 800, y: 999 }, canvas, free).layout)).toEqual({ x: 100, y: 100, w: 700, h: 200 });
    expect(box(resizeLayout(start, 'n', { x: 0, y: 50 }, canvas, free).layout)).toEqual({ x: 100, y: 50, w: 400, h: 250 });
  });

  it('keeps the aspect with Shift', () => {
    const start = px(100, 100, 400, 200);
    const keep = { keepAspect: true, snap: null };
    // The larger change wins at a corner.
    expect(box(resizeLayout(start, 'se', { x: 900, y: 320 }, canvas, keep).layout)).toEqual({ x: 100, y: 100, w: 800, h: 400 });
    // An edge grows the other side around the middle.
    expect(box(resizeLayout(start, 'e', { x: 700, y: 0 }, canvas, keep).layout)).toEqual({ x: 100, y: 50, w: 600, h: 300 });
  });

  it('never goes below the minimum size or flips', () => {
    const start = px(100, 100, 400, 200);
    const r = box(resizeLayout(start, 'se', { x: 0, y: 0 }, canvas, free).layout);
    expect(r).toEqual({ x: 100, y: 100, w: MIN_BOX, h: MIN_BOX });
  });

  it('resizes a rotated box along its own sides, the opposite corner fixed', () => {
    for (const rotation of [30, 90, 200, 315]) {
      const start = px(500, 300, 400, 200, rotation);
      const before = cornersOf(boxOf(start, canvas), rotation);
      // Drag the se corner 100 px out along the box's own x axis and 50 px along its y axis.
      const a = (rotation * Math.PI) / 180;
      const se = before[2];
      const pointer = { x: se.x + 100 * Math.cos(a) - 50 * Math.sin(a), y: se.y + 100 * Math.sin(a) + 50 * Math.cos(a) };
      const r = resizeLayout(start, 'se', pointer, canvas, free).layout;
      const b = boxOf(r, canvas);
      expect(b.w).toBeCloseTo(500, 6);
      expect(b.h).toBeCloseTo(250, 6);
      const after = cornersOf(b, rotation);
      near(after[0], before[0]); // nw stays
      near(after[2], pointer); // se follows the pointer
    }
  });

  it('keeps a rotated box anchored on edge handles', () => {
    const start = px(500, 300, 400, 200, 60);
    const before = cornersOf(boxOf(start, canvas), 60);
    const r = resizeLayout(start, 'w', { x: 0, y: 0 }, canvas, free).layout;
    const after = cornersOf(boxOf(r, canvas), 60);
    near(after[1], before[1]); // ne
    near(after[2], before[2]); // se
  });

  it('snaps the moved edge of an upright box', () => {
    const start = px(100, 100, 400, 200);
    const snap = { targets: snapTargets(canvas), threshold: 8 };
    const r = resizeLayout(start, 'e', { x: 955, y: 0 }, canvas, { keepAspect: false, snap });
    expect(box(r.layout)).toEqual({ x: 100, y: 100, w: 860, h: 200 });
    expect(r.guides).toEqual([{ axis: 'x', pos: 960, kind: 'centre' }]);
    // With aspect kept, the snapped axis leads at a corner.
    const k = resizeLayout(start, 'se', { x: 958, y: 300 }, canvas, { keepAspect: true, snap });
    expect(box(k.layout)).toEqual({ x: 100, y: 100, w: 860, h: 430 });
    expect(k.guides).toEqual([{ axis: 'x', pos: 960, kind: 'centre' }]);
  });
});

describe('crop (Alt-drag)', () => {
  it('cuts the source with the edge so the picture keeps its scale', () => {
    const start = px(100, 100, 400, 200);
    const r = cropLayout(start, 'e', { x: 400, y: 0 }, canvas, false);
    expect(box(r)).toEqual({ x: 100, y: 100, w: 300, h: 200 });
    expect(r.crop).toEqual({ l: 0, t: 0, r: 0.25, b: 0 });
    // Further from the cropped state: scale stays 400 px per source width.
    const r2 = cropLayout(r, 'w', { x: 200, y: 150 }, canvas, false);
    expect(box(r2)).toEqual({ x: 200, y: 100, w: 200, h: 200 });
    expect(r2.crop.l).toBeCloseTo(0.25, 9);
    expect(r2.crop.r).toBeCloseTo(0.25, 9);
    // Dragging out uncrops, but not beyond the source.
    const r3 = cropLayout(r2, 'w', { x: -500, y: 150 }, canvas, false);
    expect(box(r3)).toEqual({ x: 100, y: 100, w: 300, h: 200 });
    expect(r3.crop.l).toBe(0);
  });

  it('crops both axes at a corner and keeps some of the source', () => {
    const start = px(0, 0, 400, 200);
    const r = cropLayout(start, 'se', { x: -100, y: -100 }, canvas, false);
    expect(r.crop.r).toBeCloseTo(0.98, 9);
    expect(r.crop.b).toBeCloseTo(0.98, 9);
    expect(box(r).w).toBeCloseTo(8, 6);
  });

  it('crops the other side of a mirrored source', () => {
    const r = cropLayout(px(100, 100, 400, 200), 'e', { x: 400, y: 0 }, canvas, true);
    expect(r.crop).toEqual({ l: 0.25, t: 0, r: 0, b: 0 });
  });

  it('crops along the sides of a rotated box', () => {
    const start = px(500, 300, 400, 200, 90);
    const before = cornersOf(boxOf(start, canvas), 90);
    // Turned 90° clockwise the box's bottom edge (s) faces left on screen; drag it 50 px right.
    const mid = { x: (before[2].x + before[3].x) / 2 + 50, y: (before[2].y + before[3].y) / 2 };
    const r = cropLayout(start, 's', mid, canvas, false);
    expect(r.crop.b).toBeCloseTo(0.25, 9);
    const after = cornersOf(boxOf(r, canvas), 90);
    near(after[0], before[0]);
    near(after[1], before[1]);
  });
});

describe('rotate', () => {
  const start = px(860, 440, 200, 200); // centre 960,540
  const top = { x: 960, y: 400 };

  it('turns by the angle the pointer moved around the centre', () => {
    expect(rotateLayout(start, top, { x: 1100, y: 540 }, canvas, { step: null, snap: false }).rotation).toBe(90);
    expect(rotateLayout(start, top, { x: 960 + 100, y: 540 - 100 }, canvas, { step: null, snap: false }).rotation).toBe(45);
    expect(rotateLayout(start, top, { x: 820, y: 540 }, canvas, { step: null, snap: false }).rotation).toBe(270);
  });

  it('steps by 15° with Shift and snaps near right angles', () => {
    const a = (deg: number) => ({ x: 960 + 100 * Math.sin((deg * Math.PI) / 180), y: 540 - 100 * Math.cos((deg * Math.PI) / 180) });
    expect(rotateLayout(start, top, a(37), canvas, { step: 15, snap: false }).rotation).toBe(30);
    expect(rotateLayout(start, top, a(88), canvas, { step: null, snap: true }).rotation).toBe(90);
    expect(rotateLayout(start, top, a(80), canvas, { step: null, snap: true }).rotation).toBeCloseTo(80, 6);
  });
});

describe('transform actions', () => {
  const l = { ...px(100, 100, 400, 200, 0, 'fit'), crop: { l: 0.1, t: 0, r: 0, b: 0.2 } };

  it('fits, fills and stretches to the canvas', () => {
    expect(box(applyTransform(l, 'fill', canvas))).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(applyTransform(l, 'stretch', canvas).fit).toBe('stretch');
    // Turned a quarter, the sides swap so the turned box covers the canvas.
    const turned = applyTransform({ ...l, rotation: 90 }, 'fit', canvas);
    expect(box(turned)).toEqual({ x: 420, y: -420, w: 1080, h: 1920 });
  });

  it('centres, resets and turns', () => {
    expect(box(applyTransform(l, 'centre', canvas))).toEqual({ x: 760, y: 440, w: 400, h: 200 });
    const reset = applyTransform({ ...l, rotation: 33 }, 'reset', canvas);
    expect(reset).toEqual({ ...fullCanvas('fit'), hidden: false });
    expect(applyTransform(l, 'rotateLeft', canvas).rotation).toBe(270);
    expect(applyTransform({ ...l, rotation: 270 }, 'rotateRight', canvas).rotation).toBe(0);
    expect(applyTransform(l, 'rotate180', canvas).rotation).toBe(180);
    expect(applyTransform(l, 'resetCrop', canvas).crop).toEqual({ l: 0, t: 0, r: 0, b: 0 });
  });
});

describe('snap targets of the editor', () => {
  it('collects canvas, safe area, platform zone (portrait only) and the other drawn items', () => {
    const s = show();
    const [landscape, portrait] = s.formats as [(typeof s.formats)[0], (typeof s.formats)[0]];
    const scene = s.scenes[0]!;
    const t = editorTargets(scene, landscape, s.formats, 'item-verse', { safeAreas: true, platform: 'tiktok' });
    // edges 0/1920 + centre, title-safe 96/1824, the camera item 0/1920/960 (no platform zone on 16:9)
    expect(t.x.map((l) => l.kind).sort()).toEqual(['centre', 'edge', 'edge', 'item', 'item', 'item', 'safe', 'safe']);
    const p = editorTargets(scene, portrait, s.formats, 'item-verse', { safeAreas: false, platform: 'tiktok' });
    expect(p.x.some((l) => l.kind === 'platform')).toBe(true);
    expect(p.x.some((l) => l.kind === 'safe')).toBe(false);
  });
});

describe('item edits', () => {
  it('stores a layout per format and detaches a derived one', () => {
    const s = show();
    const [landscape, portrait] = s.formats as [(typeof s.formats)[0], (typeof s.formats)[0]];
    const item = s.scenes[0]!.items[0]!;
    expect(linkedFrom(item, portrait, s.formats)?.id).toBe('landscape');
    const moved = setItemLayout(s, 'scene-1', 'item-camera', 'portrait', { ...layoutFor(item, portrait, s.formats), x: 0.1 });
    const after = moved.scenes[0]!.items[0]!;
    expect(after.layouts.portrait!.x).toBe(0.1);
    expect(after.layouts.landscape).toBe(item.layouts.landscape);
    expect(linkedFrom(after, portrait, moved.formats)).toBeNull();
    expect(canRelink(after, 'portrait')).toBe(true);
    expect(canRelink(after, 'landscape')).toBe(true);
    const relinked = relinkLayout(moved, 'scene-1', 'item-camera', 'portrait');
    expect(relinked.scenes[0]!.items[0]!.layouts.portrait).toBeUndefined();
    // The same layout again is no change.
    expect(setItemLayout(moved, 'scene-1', 'item-camera', 'portrait', { ...after.layouts.portrait! })).toBe(moved);
    expect(layoutFor(item, landscape, s.formats)).toBe(item.layouts.landscape);
  });

  it('hides in one format, toggles visibility and lock, renames, removes', () => {
    const s = show();
    const portrait = s.formats[1]!;
    const hidden = setHiddenIn(s, 'scene-1', 'item-verse', portrait, true);
    expect(hidden.scenes[0]!.items[1]!.layouts.portrait!.hidden).toBe(true);
    expect(hidden.scenes[0]!.items[1]!.layouts.landscape!.hidden).toBe(false);
    expect(setItemVisible(s, 'scene-1', 'item-verse', true)).toBe(s);
    expect(setItemVisible(s, 'scene-1', 'item-verse', false).scenes[0]!.items[1]!.visible).toBe(false);
    expect(setItemLocked(s, 'scene-1', 'item-verse', true).scenes[0]!.items[1]!.locked).toBe(true);
    expect(renameItem(s, 'scene-1', 'item-verse', '  Lower third  ').scenes[0]!.items[1]!.name).toBe('Lower third');
    expect(renameItem(s, 'scene-1', 'item-verse', 'x'.repeat(200)).scenes[0]!.items[1]!.name).toHaveLength(80);
    expect(removeItem(s, 'scene-1', 'item-camera').scenes[0]!.items.map((i) => i.id)).toEqual(['item-verse']);
    expect(removeItem(s, 'scene-1', 'nope')).toBe(s);
  });

  it('reorders items (index = z-order)', () => {
    let s = show();
    s = { ...s, scenes: [{ ...s.scenes[0]!, items: [...s.scenes[0]!.items, { ...s.scenes[0]!.items[0]!, id: 'item-3' }] }] };
    const ids = (x: LiveShow) => x.scenes[0]!.items.map((i) => i.id);
    expect(ids(orderItem(s, 'scene-1', 'item-camera', 'front'))).toEqual(['item-verse', 'item-3', 'item-camera']);
    expect(ids(orderItem(s, 'scene-1', 'item-camera', 'forward'))).toEqual(['item-verse', 'item-camera', 'item-3']);
    expect(ids(orderItem(s, 'scene-1', 'item-3', 'back'))).toEqual(['item-3', 'item-camera', 'item-verse']);
    expect(ids(orderItem(s, 'scene-1', 'item-3', 'backward'))).toEqual(['item-camera', 'item-3', 'item-verse']);
    expect(orderItem(s, 'scene-1', 'item-3', 'front')).toBe(s);
    expect(ids(moveItem(s, 'scene-1', 'item-camera', 99))).toEqual(['item-verse', 'item-3', 'item-camera']);
  });
});

describe('scene edits', () => {
  it('adds, duplicates, renames, reorders and removes scenes', () => {
    let s = addScene(show(), ' Intro ', 'scene-2');
    expect(s.scenes.map((x) => [x.id, x.name])).toEqual([
      ['scene-1', ''],
      ['scene-2', 'Intro'],
    ]);
    expect(addScene(s, 'again', 'scene-2')).toBe(s);
    let n = 0;
    s = duplicateScene(s, 'scene-1', 'scene-3', 'Copy', () => `copy-${++n}`);
    expect(s.scenes.map((x) => x.id)).toEqual(['scene-1', 'scene-3', 'scene-2']);
    expect(s.scenes[1]!.items.map((i) => [i.id, i.sourceId])).toEqual([
      ['copy-1', 'camera-1'],
      ['copy-2', 'verse-1'],
    ]);
    // Deep enough: editing the copy leaves the original.
    expect(s.scenes[1]!.items[0]!.layouts.landscape).not.toBe(s.scenes[0]!.items[0]!.layouts.landscape);
    s = renameScene(s, 'scene-3', 'Camera');
    expect(s.scenes[1]!.name).toBe('Camera');
    s = moveScene(s, 'scene-2', 0);
    expect(s.scenes.map((x) => x.id)).toEqual(['scene-2', 'scene-1', 'scene-3']);
    s = setProgramScene(s, 'scene-1');
    expect(setProgramScene(s, 'nope')).toBe(s);
    // Removing the scene on air moves the program to the scene that takes its place.
    s = removeScene(s, 'scene-1');
    expect(s.scenes.map((x) => x.id)).toEqual(['scene-2', 'scene-3']);
    expect(s.programSceneId).toBe('scene-3');
    s = removeScene(s, 'scene-3');
    expect(s.programSceneId).toBe('scene-2');
    expect(removeScene(s, 'scene-2')).toBe(s);
  });
});

describe('undo history', () => {
  const state = (): Editable => ({ show: show(), editor: initialEditor() });
  const move = (s: Editable, x: number): LiveShow => {
    const item = s.show.scenes[0]!.items[1]!;
    return setItemLayout(s.show, 'scene-1', item.id, 'landscape', { ...item.layouts.landscape!, x });
  };
  const x = (s: LiveShow) => s.scenes[0]!.items[1]!.layouts.landscape!.x;

  it('undoes and redoes edits; a new edit drops the redo branch', () => {
    let s = state();
    const original = s.show;
    s = commitEdit(s, move(s, 0.1), null, 1)!;
    s = commitEdit(s, move(s, 0.2), null, 2)!;
    expect(canUndo(s.show, s.editor.history)).toBe(true);
    let u = undoEdit(s.show, s.editor.history, 3)!;
    expect(x(u.show)).toBe(0.1);
    u = undoEdit(u.show, u.history, 4)!;
    expect(u.show.scenes).toBe(original.scenes);
    expect(undoEdit(u.show, u.history, 5)).toBeNull();
    const r = redoEdit(u.show, u.history, 6)!;
    expect(x(r.show)).toBe(0.1);
    expect(canRedo(r.show, r.history)).toBe(true);
    const fresh = commitEdit({ show: r.show, editor: { ...s.editor, history: r.history } }, move({ show: r.show, editor: s.editor }, 0.5), null, 7)!;
    expect(canRedo(fresh.show, fresh.editor.history)).toBe(false);
  });

  it('merges steps with the same key (a drag, nudges within the window)', () => {
    let s = state();
    s = commitEdit(s, move(s, 0.1), 'drag:1', 1)!;
    s = commitEdit(s, move(s, 0.2), 'drag:1', 5000)!;
    s = commitEdit(s, move(s, 0.3), 'drag:1', 9000)!;
    expect(s.editor.history.past).toHaveLength(1);
    s = commitEdit(s, move(s, 0.4), 'nudge', 10_000, 1000)!;
    s = commitEdit(s, move(s, 0.5), 'nudge', 10_500, 1000)!;
    s = commitEdit(s, move(s, 0.6), 'nudge', 12_000, 1000)!;
    expect(s.editor.history.past).toHaveLength(3);
    const u = undoEdit(s.show, s.editor.history, 13_000)!;
    expect(x(u.show)).toBe(0.5);
  });

  it('skips non-changes and scene switches, keeps the scene on air, caps its size', () => {
    let s = state();
    expect(commitEdit(s, s.show, null, 1)).toBeNull();
    s = { ...s, show: addScene(s.show, 'B', 'scene-2') };
    const switched = commitEdit(s, setProgramScene(s.show, 'scene-2'), null, 1)!;
    expect(switched.editor.history.past).toHaveLength(0);
    s = commitEdit(switched, move(switched, 0.3), null, 2)!;
    const u = undoEdit(s.show, s.editor.history, 3)!;
    expect(u.show.programSceneId).toBe('scene-2');
    let h = emptyHistory();
    let cur = s.show;
    for (let i = 0; i < MAX_HISTORY + 10; i++) {
      const next = move({ show: cur, editor: s.editor }, i / 1000 + 0.001);
      h = recordEdit(h, cur, next, null, i);
      cur = next;
    }
    expect(h.past).toHaveLength(MAX_HISTORY);
  });

  it('brings a removed scene on air back only if the current one is gone', () => {
    let s = state();
    s = commitEdit(s, addScene(s.show, 'B', 'scene-2'), null, 1)!;
    s = { ...s, show: setProgramScene(s.show, 'scene-2') };
    const u = undoEdit(s.show, s.editor.history, 2)!;
    expect(u.show.scenes.map((x) => x.id)).toEqual(['scene-1']);
    expect(u.show.programSceneId).toBe('scene-1');
  });

  it('is stale once the scenes were replaced elsewhere; leaves out items of removed sources', () => {
    let s = state();
    s = commitEdit(s, move(s, 0.1), null, 1)!;
    const loaded = { ...s.show, scenes: [...s.show.scenes] };
    expect(canUndo(loaded, s.editor.history)).toBe(false);
    expect(undoEdit(loaded, s.editor.history, 2)).toBeNull();
    // A source removed after the edit (another panel): undo restores the scene without its items.
    const noVerse = { ...s.show, sources: s.show.sources.filter((x) => x.id !== 'verse-1') };
    const u = undoEdit(noVerse, s.editor.history, 3)!;
    expect(u.show.scenes[0]!.items.map((i) => i.id)).toEqual(['item-camera']);
  });

  it('reverts a cancelled drag without a redo step', () => {
    let s = state();
    const original = s.show;
    s = commitEdit(s, move(s, 0.3), 'drag:2', 1)!;
    const r = revertEdit(s.show, s.editor.history)!;
    expect(r.show.scenes).toBe(original.scenes);
    expect(canRedo(r.show, r.history)).toBe(false);
  });
});

describe('undo history of video filters (package O)', () => {
  const state = (): Editable => ({ show: show(), editor: initialEditor() });
  const sourceId = (s: LiveShow) => s.sources[0]!.id;
  const filters = (s: LiveShow) => filtersOf(s.sources[0]!);
  const move = (s: Editable, x: number): LiveShow => {
    const item = s.show.scenes[0]!.items[1]!;
    return setItemLayout(s.show, 'scene-1', item.id, 'landscape', { ...item.layouts.landscape!, x });
  };

  it('records filter edits as steps and puts the filters back on undo and redo', () => {
    let s = state();
    const id = sourceId(s.show);
    s = commitEdit(s, addVideoFilter(s.show, id, newVideoFilter('blur', 'b1')), null, 1)!;
    expect(canUndo(s.show, s.editor.history)).toBe(true);
    s = commitEdit(s, patchVideoFilter(s.show, id, 'b1', { radius: 20 }), null, 2)!;
    expect(filters(s.show)[0]).toMatchObject({ radius: 20 });
    let u = undoEdit(s.show, s.editor.history, 3)!;
    expect(filters(u.show)[0]).toMatchObject({ radius: 8 });
    u = undoEdit(u.show, u.history, 4)!;
    expect('filters' in u.show.sources[0]!).toBe(false);
    // The rest of the show is untouched by the steps.
    expect(u.show.scenes).toBe(s.show.scenes);
    u = redoEdit(u.show, u.history, 5)!;
    u = redoEdit(u.show, u.history, 6)!;
    expect(filters(u.show)[0]).toMatchObject({ radius: 20 });
  });

  it('merges a slider drag into one step', () => {
    let s = state();
    const id = sourceId(s.show);
    s = commitEdit(s, addVideoFilter(s.show, id, newVideoFilter('correction', 'c')), null, 1)!;
    for (let i = 1; i <= 5; i++) s = commitEdit(s, patchVideoFilter(s.show, id, 'c', { hue: i * 10 }), 'filter:c:hue', 100 + i, 1500)!;
    expect(s.editor.history.past).toHaveLength(2);
    const u = undoEdit(s.show, s.editor.history, 200)!;
    expect(filters(u.show)[0]).toMatchObject({ hue: 0 });
  });

  it('undoes a scene edit without losing later filters, and the filter edit before it', () => {
    let s = state();
    const id = sourceId(s.show);
    s = commitEdit(s, addVideoFilter(s.show, id, newVideoFilter('sharpen', 's')), null, 1)!;
    s = commitEdit(s, move(s, 0.4), null, 2)!;
    let u = undoEdit(s.show, s.editor.history, 3)!;
    expect(filters(u.show).map((f) => f.id)).toEqual(['s']);
    u = undoEdit(u.show, u.history, 4)!;
    expect(filters(u.show)).toEqual([]);
  });

  it('sees which sources got other filters', () => {
    const a = show();
    const b = addVideoFilter(a, sourceId(a), newVideoFilter('blur', 'x'));
    expect(filtersChanged(a.sources, a.sources)).toBe(false);
    expect(filtersChanged(a.sources, b.sources)).toBe(true);
    // Another field of a source is not a filter change.
    expect(filtersChanged(a.sources, a.sources.map((src, i) => (i === 0 ? { ...src, name: 'renamed' } : src)))).toBe(false);
  });
});
