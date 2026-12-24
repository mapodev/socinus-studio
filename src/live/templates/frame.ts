/**
 * Geometry of the templates (1.0.0 package N; pure): a canvas format seen as a frame with its safe
 * area, and boxes placed in it. Every template lays its items out per frame, so one scene fits 16:9
 * and 9:16 alike; text always stays inside the safe area (`content/safe.ts`: title-safe, and in
 * portrait clear of what TikTok, Shorts and Reels cover).
 */
import { safeRect, zonesFor, type RoutedDestination } from '../content/safe';
import type { CanvasFormat, ItemLayout } from '../scene/model';
import type { PlatformZone } from '../scene/snap';
import { NO_CROP, type FitMode, type Size } from '../scene/transform';
import { LINE_HEIGHT, PADDING } from '../sources/text';

/** A box in fractions of the canvas. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Frame {
  base: Size;
  portrait: boolean;
  /** Where text may sit, in fractions of the canvas. */
  safe: Box;
  /** Parts the platform apps cover (portrait). */
  zones: PlatformZone[];
}

/** The frame of a format: its safe area follows the platforms routed to it (all of them by default). */
export function frameOf(format: Pick<CanvasFormat, 'id' | 'base'>, destinations: readonly RoutedDestination[] = []): Frame {
  const { base } = format;
  const zones = zonesFor(format, destinations);
  const r = safeRect(base, zones);
  return { base, portrait: base.h > base.w, safe: { x: r.x / base.w, y: r.y / base.h, w: r.w / base.w, h: r.h / base.h }, zones };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** An item layout for a box (kept on the canvas). */
export function place(b: Box, fit: FitMode = 'fit'): ItemLayout {
  const x = clamp01(b.x);
  const y = clamp01(b.y);
  return { x, y, w: Math.max(0.001, Math.min(1 - x, b.w)), h: Math.max(0.001, Math.min(1 - y, b.h)), rotation: 0, crop: { ...NO_CROP }, fit, hidden: false };
}

export const FULL: Box = { x: 0, y: 0, w: 1, h: 1 };

/** Height (fraction of the canvas) of a box of aspect `aspect` (w/h) that is `w` wide. */
export function heightFor(f: Frame, w: number, aspect = 16 / 9): number {
  return (w * f.base.w) / aspect / f.base.h;
}

/** Height (fraction of the canvas) of `lines` lines of a text source of `size` base pixels, with its padding. */
export function textHeight(f: Frame, size: number, lines = 1): number {
  return Math.min(1, (size * (lines * LINE_HEIGHT + 2 * PADDING)) / f.base.h);
}

/**
 * A text box inside the safe area: `size` and `lines` give its height, `at` where its middle sits
 * (0 = top of the safe area, 1 = bottom), `from`/`to` its horizontal part of the safe area.
 */
export function textBox(f: Frame, size: number, lines: number, at: number, from = 0, to = 1): Box {
  const s = f.safe;
  const h = Math.min(s.h, textHeight(f, size, lines));
  const y = Math.min(s.y + s.h - h, Math.max(s.y, s.y + at * s.h - h / 2));
  return { x: s.x + from * s.w, y, w: (to - from) * s.w, h };
}

/** A part of the safe area (fractions of it). */
export function inSafe(f: Frame, x: number, y: number, w: number, h: number): Box {
  const s = f.safe;
  return { x: s.x + x * s.w, y: s.y + y * s.h, w: w * s.w, h: h * s.h };
}

/** Whether box `b` lies inside the frame's safe area (a hair of rounding allowed). */
export function insideSafe(f: Frame, b: Box, slack = 1e-6): boolean {
  const s = f.safe;
  return b.x >= s.x - slack && b.y >= s.y - slack && b.x + b.w <= s.x + s.w + slack && b.y + b.h <= s.y + s.h + slack;
}
