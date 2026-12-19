/**
 * Geometry of the Live Studio scene model (pure, unit-tested): boxes in canvas pixels, rotation,
 * the preview viewport, crop, fit/fill/stretch and the derivation of a layout for another format.
 *
 * Conventions:
 * - Canvas pixels are pixels of an output format's **base** resolution (the editor's coordinate
 *   system); y grows downwards.
 * - A `Transform` stores its box in **fractions of the canvas** (x, y, w, h; 1 = full width or
 *   height), so a new base or output resolution of the same aspect changes nothing. Maths that
 *   needs pixels (rotation, snapping, hit tests) converts with `boxOf` first.
 * - Rotation is in degrees, clockwise on screen, around the box centre.
 */
import type { UvRect } from '../engine/fit';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Fractions of the source picture cut off each side before it is fitted (OBS: Alt-drag). */
export interface Crop {
  l: number;
  t: number;
  r: number;
  b: number;
}

/**
 * How a source fills its box: `fit` scales it inside and letterboxes, `fill` covers the box and
 * cuts the overflow centred, `stretch` distorts it to the box.
 */
export type FitMode = 'fit' | 'fill' | 'stretch';
export const FIT_MODES: readonly FitMode[] = ['fit', 'fill', 'stretch'];

/** Placement of a source on a canvas. */
export interface Transform {
  /** Top-left corner of the unrotated box, in fractions of the canvas width/height. */
  x: number;
  y: number;
  /** Box size in fractions of the canvas width/height (> 0). */
  w: number;
  h: number;
  /** Degrees clockwise around the box centre, in [0, 360). */
  rotation: number;
  crop: Crop;
  fit: FitMode;
}

export const NO_CROP: Readonly<Crop> = Object.freeze({ l: 0, t: 0, r: 0, b: 0 });
/** At least this fraction of the source stays visible in each direction after cropping. */
export const MIN_VISIBLE = 0.02;

/** The whole canvas, nothing cropped. */
export function fullCanvas(fit: FitMode): Transform {
  return { x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { ...NO_CROP }, fit };
}

/** Rotation in [0, 360) (no negative zero). */
export function normaliseRotation(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const r = ((deg % 360) + 360) % 360;
  return r === 0 || r === 360 ? 0 : r;
}

/** The box of `t` in canvas pixels. */
export function boxOf(t: Transform, canvas: Size): Rect {
  return { x: t.x * canvas.w, y: t.y * canvas.h, w: t.w * canvas.w, h: t.h * canvas.h };
}

/** `t` with its box set from canvas pixels. */
export function withBox(t: Transform, box: Rect, canvas: Size): Transform {
  return { ...t, x: box.x / canvas.w, y: box.y / canvas.h, w: box.w / canvas.w, h: box.h / canvas.h };
}

export function centreOf(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** `p` rotated by `deg` (clockwise on screen) around `c`. */
export function rotatePoint(p: Point, c: Point, deg: number): Point {
  if (deg === 0) return { x: p.x, y: p.y };
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

/** Corners of a rotated box: top-left, top-right, bottom-right, bottom-left (of the unrotated box). */
export function cornersOf(r: Rect, rotation: number): [Point, Point, Point, Point] {
  const c = centreOf(r);
  return [
    rotatePoint({ x: r.x, y: r.y }, c, rotation),
    rotatePoint({ x: r.x + r.w, y: r.y }, c, rotation),
    rotatePoint({ x: r.x + r.w, y: r.y + r.h }, c, rotation),
    rotatePoint({ x: r.x, y: r.y + r.h }, c, rotation),
  ];
}

/** Axis-aligned bounds of a rotated box. */
export function boundsOf(r: Rect, rotation: number): Rect {
  if (normaliseRotation(rotation) === 0) return { ...r };
  const pts = cornersOf(r, rotation);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** A canvas point in the coordinates of the unrotated box (0,0 = its top-left corner). */
export function toLocal(p: Point, r: Rect, rotation: number): Point {
  const q = rotatePoint(p, centreOf(r), -rotation);
  return { x: q.x - r.x, y: q.y - r.y };
}

/** Whether canvas point `p` lies in the rotated box (edges included). */
export function containsPoint(r: Rect, rotation: number, p: Point): boolean {
  const q = toLocal(p, r, rotation);
  const eps = 1e-9;
  return q.x >= -eps && q.y >= -eps && q.x <= r.w + eps && q.y <= r.h + eps;
}

/** Canvas shown in a preview element: preview = canvas × scale + offset. */
export interface Viewport {
  scale: number;
  x: number;
  y: number;
}

/** The canvas letterboxed and centred in a `view`-sized preview element. */
export function fitViewport(canvas: Size, view: Size): Viewport {
  if (canvas.w <= 0 || canvas.h <= 0 || view.w <= 0 || view.h <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = Math.min(view.w / canvas.w, view.h / canvas.h);
  return { scale, x: (view.w - canvas.w * scale) / 2, y: (view.h - canvas.h * scale) / 2 };
}

export function canvasToPreview(p: Point, vp: Viewport): Point {
  return { x: p.x * vp.scale + vp.x, y: p.y * vp.scale + vp.y };
}

export function previewToCanvas(p: Point, vp: Viewport): Point {
  return { x: (p.x - vp.x) / vp.scale, y: (p.y - vp.y) / vp.scale };
}

export function rectToPreview(r: Rect, vp: Viewport): Rect {
  return { x: r.x * vp.scale + vp.x, y: r.y * vp.scale + vp.y, w: r.w * vp.scale, h: r.h * vp.scale };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: number) => (Number.isFinite(v) ? v : 0);

/** A crop with every side in [0, 1) that leaves at least `MIN_VISIBLE` of the source in each direction. */
export function clampCrop(c: Crop): Crop {
  let l = clamp(finite(c.l), 0, 1);
  let r = clamp(finite(c.r), 0, 1);
  let t = clamp(finite(c.t), 0, 1);
  let b = clamp(finite(c.b), 0, 1);
  const max = 1 - MIN_VISIBLE;
  if (l + r > max) {
    const k = max / (l + r);
    l *= k;
    r *= k;
  }
  if (t + b > max) {
    const k = max / (t + b);
    t *= k;
    b *= k;
  }
  return { l, t, r, b };
}

/** Size of the source picture left after cropping (source pixels). */
export function croppedSize(source: Size, crop: Crop): Size {
  return { w: source.w * (1 - crop.l - crop.r), h: source.h * (1 - crop.t - crop.b) };
}

/** Where a source lands in its box: `dst` in box pixels (unrotated), `uv` the part of the source shown. */
export interface Placement {
  dst: Rect;
  uv: UvRect;
}

/**
 * Places a `source`-sized picture in a `box`-sized box with `crop` and `fit`. An unknown source
 * size (0) is drawn like `stretch`. `mirror` flips the picture horizontally (swapped u).
 */
export function placeSource(source: Size, crop: Crop, fit: FitMode, box: Size, mirror = false): Placement {
  let uv: UvRect = { u0: crop.l, v0: crop.t, u1: 1 - crop.r, v1: 1 - crop.b };
  let dst: Rect = { x: 0, y: 0, w: box.w, h: box.h };
  const vis = croppedSize(source, crop);
  if (vis.w > 0 && vis.h > 0 && box.w > 0 && box.h > 0 && fit !== 'stretch') {
    const srcAspect = vis.w / vis.h;
    const boxAspect = box.w / box.h;
    if (fit === 'fit') {
      const scale = Math.min(box.w / vis.w, box.h / vis.h);
      const w = vis.w * scale;
      const h = vis.h * scale;
      dst = { x: (box.w - w) / 2, y: (box.h - h) / 2, w, h };
    } else if (srcAspect > boxAspect) {
      // fill, source wider than the box: keep the middle part of its width
      const cut = ((uv.u1 - uv.u0) * (1 - boxAspect / srcAspect)) / 2;
      uv = { ...uv, u0: uv.u0 + cut, u1: uv.u1 - cut };
    } else if (srcAspect < boxAspect) {
      const cut = ((uv.v1 - uv.v0) * (1 - srcAspect / boxAspect)) / 2;
      uv = { ...uv, v0: uv.v0 + cut, v1: uv.v1 - cut };
    }
  }
  return { dst, uv: mirror ? { ...uv, u0: uv.u1, u1: uv.u0 } : uv };
}

/** Tolerance (fraction of the canvas) for "this box spans the whole width/height". */
const SPAN_EPS = 0.01;

/**
 * The transform `t`, made on a `from` canvas, adapted to a `to` canvas of another aspect (layout
 * derivation for a format without its own layout):
 * - an axis the box spans edge to edge (backgrounds, full-frame camera, a full-width lower third)
 *   keeps spanning it;
 * - otherwise the box keeps its pixel aspect, scaled by the factor that fits the old canvas into
 *   the new one, with its centre at the same relative position, moved back inside the canvas if
 *   it was inside before;
 * - rotation, crop and fit stay.
 */
export function deriveTransform(t: Transform, from: Size, to: Size): Transform {
  if (from.w <= 0 || from.h <= 0 || to.w <= 0 || to.h <= 0) return { ...t, crop: { ...t.crop } };
  const upright = normaliseRotation(t.rotation) % 180 === 0;
  const spansX = upright && t.x <= SPAN_EPS && t.x + t.w >= 1 - SPAN_EPS;
  const spansY = upright && t.y <= SPAN_EPS && t.y + t.h >= 1 - SPAN_EPS;
  const scale = Math.min(to.w / from.w, to.h / from.h);
  /** Start and length (fractions) on one axis; `start`/`len` in fractions of the old canvas. */
  const place = (spans: boolean, start: number, len: number, oldCanvas: number, canvas: number): [number, number] => {
    if (spans) return [start, len];
    const size = len * oldCanvas * scale;
    let pos = (start + len / 2) * canvas - size / 2;
    const wasInside = start >= -1e-9 && start + len <= 1 + 1e-9;
    if (wasInside && size <= canvas) pos = clamp(pos, 0, canvas - size);
    return [pos / canvas, size / canvas];
  };
  const [x, w] = place(spansX, t.x, t.w, from.w, to.w);
  const [y, h] = place(spansY, t.y, t.h, from.h, to.h);
  return { x, y, w, h, rotation: t.rotation, crop: { ...t.crop }, fit: t.fit };
}
