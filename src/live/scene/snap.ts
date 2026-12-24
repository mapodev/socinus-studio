/**
 * Snapping of the Live Studio canvas editor (pure, unit-tested): canvas edges and centre lines,
 * broadcast safe areas, platform UI zones of vertical video and the edges/centres of other items.
 * Everything in canvas pixels of the format being edited; the editor converts its screen-pixel
 * threshold with the preview scale (`threshold = 8 / viewport.scale`).
 */
import type { Rect, Size } from './transform';

/** Insets in fractions of the canvas width (left/right) and height (top/bottom). */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Broadcast safe areas (EBU R 95): action-safe 3.5 %, graphics/title-safe 5 % per side. */
export const SAFE_AREAS: Readonly<Record<'action' | 'title', Insets>> = {
  action: { top: 0.035, right: 0.035, bottom: 0.035, left: 0.035 },
  title: { top: 0.05, right: 0.05, bottom: 0.05, left: 0.05 },
};

export interface PlatformZone {
  id: 'tiktok' | 'shorts';
  /** Parts of a 9:16 frame the platform's own buttons, captions and bars cover. */
  covered: Insets;
}

/**
 * Areas covered by platform UI on vertical video, as guides only: approximate values from the
 * creative safe-zone templates for 1080×1920 (2026-12), rounded up; the apps change their UI, so
 * re-check before relying on a pixel. TikTok: caption and sound line at the bottom, action buttons
 * on the right, tabs at the top. Shorts: title, channel and buttons at the bottom and right.
 */
export const PLATFORM_ZONES: readonly PlatformZone[] = [
  { id: 'tiktok', covered: { top: 0.07, right: 0.15, bottom: 0.26, left: 0.04 } },
  { id: 'shorts', covered: { top: 0.07, right: 0.12, bottom: 0.2, left: 0.04 } },
];

/** The canvas without `insets`, in canvas pixels. */
export function insetRect(canvas: Size, insets: Insets): Rect {
  const x = canvas.w * insets.left;
  const y = canvas.h * insets.top;
  return { x, y, w: canvas.w * (1 - insets.left - insets.right), h: canvas.h * (1 - insets.top - insets.bottom) };
}

export type GuideKind = 'edge' | 'centre' | 'safe' | 'platform' | 'item';

/** A vertical (`x`) or horizontal (`y`) line something can snap to. */
export interface SnapLine {
  pos: number;
  kind: GuideKind;
}

export interface SnapTargets {
  x: SnapLine[];
  y: SnapLine[];
}

export interface TargetOptions {
  /** Canvas edges and centre lines (default true). */
  canvas?: boolean;
  safe?: 'action' | 'title' | null;
  platform?: PlatformZone | null;
  /** Axis-aligned bounds of the other items (their edges and centres). */
  others?: readonly Rect[];
}

function addRect(t: SnapTargets, r: Rect, kind: GuideKind, centre: boolean): void {
  t.x.push({ pos: r.x, kind }, { pos: r.x + r.w, kind });
  t.y.push({ pos: r.y, kind }, { pos: r.y + r.h, kind });
  if (centre) {
    t.x.push({ pos: r.x + r.w / 2, kind });
    t.y.push({ pos: r.y + r.h / 2, kind });
  }
}

/** Lines to snap to on a `canvas`-sized format. */
export function snapTargets(canvas: Size, opts: TargetOptions = {}): SnapTargets {
  const t: SnapTargets = { x: [], y: [] };
  if (opts.canvas !== false) {
    addRect(t, { x: 0, y: 0, w: canvas.w, h: canvas.h }, 'edge', false);
    t.x.push({ pos: canvas.w / 2, kind: 'centre' });
    t.y.push({ pos: canvas.h / 2, kind: 'centre' });
  }
  if (opts.safe) addRect(t, insetRect(canvas, SAFE_AREAS[opts.safe]), 'safe', false);
  if (opts.platform) addRect(t, insetRect(canvas, opts.platform.covered), 'platform', false);
  for (const r of opts.others ?? []) addRect(t, r, 'item', true);
  return t;
}

export interface Guide {
  axis: 'x' | 'y';
  pos: number;
  kind: GuideKind;
}

/** The nearest line within `threshold` of any of `values` (first line wins a tie), or null. */
export function nearestLine(values: readonly number[], lines: readonly SnapLine[], threshold: number): { delta: number; line: SnapLine } | null {
  let best: { delta: number; line: SnapLine } | null = null;
  for (const line of lines) {
    for (const v of values) {
      const delta = line.pos - v;
      if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, line };
    }
  }
  return best;
}

export interface SnapResult {
  /** Shift to apply to the moved box. */
  dx: number;
  dy: number;
  /** Lines the box snapped to (for drawing). */
  guides: Guide[];
}

/**
 * Snaps a moved box (axis-aligned bounds, canvas pixels): its left/centre/right edge to the
 * nearest x-line and its top/middle/bottom edge to the nearest y-line within `threshold`.
 */
export function snapRect(r: Rect, targets: SnapTargets, threshold: number): SnapResult {
  const sx = nearestLine([r.x, r.x + r.w / 2, r.x + r.w], targets.x, threshold);
  const sy = nearestLine([r.y, r.y + r.h / 2, r.y + r.h], targets.y, threshold);
  const guides: Guide[] = [];
  if (sx) guides.push({ axis: 'x', pos: sx.line.pos, kind: sx.line.kind });
  if (sy) guides.push({ axis: 'y', pos: sy.line.pos, kind: sy.line.kind });
  return { dx: sx?.delta ?? 0, dy: sy?.delta ?? 0, guides };
}

/** Snaps one coordinate (a dragged edge or handle) on `axis`; returns the new value and its guide. */
export function snapValue(v: number, axis: 'x' | 'y', targets: SnapTargets, threshold: number): { value: number; guide: Guide | null } {
  const hit = nearestLine([v], targets[axis], threshold);
  return hit ? { value: hit.line.pos, guide: { axis, pos: hit.line.pos, kind: hit.line.kind } } : { value: v, guide: null };
}
