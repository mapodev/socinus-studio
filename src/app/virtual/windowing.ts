/**
 * Pure math for virtualised lists (FEATURES 0.7 "large result virtualisation"): which rows to
 * render for a scroll position, for fixed and for measured (variable) row heights. Kept free of
 * React and the DOM so it is unit-tested on its own.
 */

/** Half-open index range `[first, last)` of rows to render. */
export interface RowWindow {
  first: number;
  last: number;
}

/** Rows to render for fixed-height rows: the visible ones plus `overscan` on each side. */
export function fixedWindow(count: number, rowHeight: number, scrollTop: number, viewport: number, overscan: number): RowWindow {
  if (count <= 0 || rowHeight <= 0) return { first: 0, last: 0 };
  const top = Math.max(0, scrollTop);
  const first = Math.min(count, Math.max(0, Math.floor(top / rowHeight) - overscan));
  const last = Math.max(first, Math.min(count, Math.ceil((top + Math.max(0, viewport)) / rowHeight) + overscan));
  return { first, last };
}

/**
 * Start offsets of every row plus the total height at the end (`length = heights.length + 1`).
 * A missing or non-positive height (not measured yet, or measured while hidden) counts as `estimate`.
 */
export function rowOffsets(heights: ReadonlyArray<number | undefined>, estimate: number): Float64Array {
  const out = new Float64Array(heights.length + 1);
  let y = 0;
  for (let i = 0; i < heights.length; i += 1) {
    out[i] = y;
    const h = heights[i];
    y += h !== undefined && h > 0 ? h : estimate;
  }
  out[heights.length] = y;
  return out;
}

/** Index of the row containing `y` (binary search over `rowOffsets`); clamps to the last row. */
export function rowAt(offsets: Float64Array, y: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return 0;
  if (y <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Rows to render for measured rows: those intersecting `[scrollTop, scrollTop + viewport)` plus overscan. */
export function variableWindow(offsets: Float64Array, scrollTop: number, viewport: number, overscan: number): RowWindow {
  const count = offsets.length - 1;
  if (count <= 0) return { first: 0, last: 0 };
  const top = Math.max(0, scrollTop);
  const bottom = top + Math.max(0, viewport);
  const first = Math.max(0, rowAt(offsets, top) - overscan);
  // The last visible row is the one containing the pixel just above `bottom`.
  const lastVisible = bottom > top ? rowAt(offsets, bottom - 0.5) : rowAt(offsets, top);
  const last = Math.min(count, lastVisible + 1 + overscan);
  return { first, last };
}

/**
 * Scroll position that brings row `[rowTop, rowTop + rowHeight)` into a viewport of `viewport`
 * pixels currently at `scrollTop`: unchanged if already fully visible, else the nearest edge
 * (`align: 'start'` always puts the row at the top).
 */
export function scrollToReveal(rowTop: number, rowHeight: number, scrollTop: number, viewport: number, align: 'nearest' | 'start' = 'nearest'): number {
  if (align === 'start') return Math.max(0, rowTop);
  if (rowTop < scrollTop) return Math.max(0, rowTop);
  if (rowTop + rowHeight > scrollTop + viewport) return Math.max(0, rowTop + rowHeight - viewport);
  return scrollTop;
}

/**
 * Measured row heights by row key, with their running sum: rows not measured yet are assumed to be
 * as tall as the measured average rather than a fixed guess, so the scroll height stays close to
 * the real one after the first screen of rows.
 */
export class HeightCache {
  private readonly heights = new Map<string | number, number>();
  private sum = 0;

  get(key: string | number): number | undefined {
    return this.heights.get(key);
  }

  /** Records a measured height; returns whether it changed. Zero heights (hidden rows) are ignored. */
  set(key: string | number, height: number): boolean {
    if (!(height > 0)) return false;
    const old = this.heights.get(key);
    if (old === height) return false;
    this.sum += height - (old ?? 0);
    this.heights.set(key, height);
    return true;
  }

  clear(): void {
    this.heights.clear();
    this.sum = 0;
  }

  get size(): number {
    return this.heights.size;
  }

  /** Height assumed for a row not measured yet: the measured average, else `fallback`. */
  estimate(fallback: number): number {
    return this.heights.size > 0 ? this.sum / this.heights.size : fallback;
  }
}

/** `next` itself, or `prev` when both hold the same keys (memoised offsets stay valid). */
export function sameKeys<T>(prev: readonly T[] | null, next: readonly T[]): readonly T[] {
  if (!prev || prev.length !== next.length) return next;
  for (let i = 0; i < next.length; i += 1) if (prev[i] !== next[i]) return next;
  return prev;
}
