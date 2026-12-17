/**
 * Reading ruler (FEATURES C6), pure geometry: a band `lines` text lines tall over the visible part
 * of a scroll box. It follows the pointer (centred on it) or moves one line per ↑/↓; at the edge of
 * the box the text scrolls by a line instead, so the band never leaves the view. All values are
 * pixels relative to the top of the visible box.
 */

export const RULER_LINES_MIN = 1;
export const RULER_LINES_MAX = 5;
export const RULER_LINES_DEFAULT = 2;
export const RULER_DIM_MIN = 0.2;
export const RULER_DIM_MAX = 0.85;
export const RULER_DIM_DEFAULT = 0.55;
/** Where the band starts when it is turned on: a third down the view. */
export const RULER_START = 1 / 3;

export interface RulerBox {
  /** Height of the visible box. */
  viewport: number;
  /** Height of one text line. */
  line: number;
  /** Band height in lines. */
  lines: number;
}

export interface RulerScroll {
  top: number;
  /** Largest scroll offset (scrollHeight − clientHeight). */
  max: number;
}

export const bandHeight = (b: RulerBox): number => Math.min(b.viewport, Math.max(1, b.line * b.lines));

/** The band top kept inside the box. */
export function clampBand(top: number, b: RulerBox): number {
  return Math.max(0, Math.min(b.viewport - bandHeight(b), top));
}

/** The band centred on the pointer at `y`. */
export function bandAtPointer(y: number, b: RulerBox): number {
  return clampBand(y - bandHeight(b) / 2, b);
}

/** The band where it starts. */
export function bandStart(b: RulerBox): number {
  return clampBand(b.viewport * RULER_START - bandHeight(b) / 2, b);
}

/**
 * One keyboard step (`dir` −1 = up, 1 = down): the band moves a line; at the edge of the box it
 * stays and the text scrolls a line (as far as it can). Returns the band top and scroll offset.
 */
export function stepBand(top: number, dir: 1 | -1, b: RulerBox, scroll: RulerScroll): { top: number; scroll: number } {
  const cur = clampBand(top, b);
  const next = cur + dir * b.line;
  const clamped = clampBand(next, b);
  if (clamped === next) return { top: next, scroll: scroll.top };
  // At the edge: move to it, then scroll the remaining distance.
  const rest = Math.abs(next - clamped);
  const to = Math.max(0, Math.min(scroll.max, scroll.top + dir * rest));
  return { top: clamped, scroll: to };
}
