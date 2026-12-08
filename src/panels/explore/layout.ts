/**
 * Pure layout helpers of the visual set (FEATURES L72): book dots (L73), the works × books heat map
 * (B11) and the OT ↔ NT arc diagram (L75). No DOM, no React — tested in `layout.test.ts`.
 */
import { CANON_BOOK_GROUPS, type BookGroupId } from '../../core/bibleref/bookGroups';

// ---------------------------------------------------------------------------------------------
// Books explorer: one row per book group, dots with area proportional to the chosen metric.

export interface DotInput {
  book: number;
  value: number;
}

export interface Dot {
  book: number;
  group: BookGroupId;
  value: number;
  /** Centre and radius in SVG units. */
  cx: number;
  cy: number;
  r: number;
}

export interface GroupRow {
  group: BookGroupId;
  /** Top of the row (the group label sits here). */
  y: number;
  height: number;
}

export interface DotLayout {
  dots: Dot[];
  rows: GroupRow[];
  width: number;
  height: number;
}

export const DOT_LABEL_H = 16;
const ROW_LABEL_H = 22;
const ROW_GAP = 10;
const MIN_R = 3;

/** Radius for `value` so that the dot area is proportional to it (at least `MIN_R`). */
export function dotRadius(value: number, max: number, maxR: number): number {
  if (max <= 0 || value <= 0) return MIN_R;
  return Math.max(MIN_R, Math.sqrt(value / max) * maxR);
}

/**
 * Lays out the books of `items`, one row block per book group (in canonical group order), the books
 * of a group in the order of `items`, wrapping when a group is wider than `width`. Every slot has
 * the same width so dots of one group line up regardless of size. Books not in `items` are left out.
 */
export function layoutDots(items: DotInput[], width: number, maxR: number): DotLayout {
  const byBook = new Map(items.map((i) => [i.book, i.value]));
  const max = Math.max(0, ...items.map((i) => i.value));
  const slot = Math.max(2 * maxR + 8, 40);
  const perLine = Math.max(1, Math.floor(width / slot));
  const lineH = 2 * maxR + DOT_LABEL_H + 6;
  const dots: Dot[] = [];
  const rows: GroupRow[] = [];
  let y = 0;
  for (const g of CANON_BOOK_GROUPS) {
    const top = y;
    const books = items.filter((it) => g.books.includes(it.book)).map((it) => it.book);
    if (books.length === 0) continue;
    const lines = Math.max(1, Math.ceil(books.length / perLine));
    books.forEach((book, i) => {
      const line = Math.floor(i / perLine);
      const col = i % perLine;
      const value = byBook.get(book) ?? 0;
      dots.push({
        book,
        group: g.id,
        value,
        cx: col * slot + slot / 2,
        cy: top + ROW_LABEL_H + line * lineH + maxR,
        r: dotRadius(value, max, maxR),
      });
    });
    const height = ROW_LABEL_H + lines * lineH;
    rows.push({ group: g.id, y: top, height });
    y = top + height + ROW_GAP;
  }
  return { dots, rows, width: Math.max(width, slot), height: Math.max(0, y - ROW_GAP) };
}

/** Sorting of the dots inside each group: canonical order or by the metric (largest first). */
export function sortWithinGroups(items: DotInput[], order: 'canon' | 'value'): DotInput[] {
  if (order === 'canon') return [...items].sort((a, b) => a.book - b.book);
  const groupIndex = (book: number) => CANON_BOOK_GROUPS.findIndex((g) => g.books.includes(book));
  return [...items].sort((a, b) => groupIndex(a.book) - groupIndex(b.book) || b.value - a.value || a.book - b.book);
}

// ---------------------------------------------------------------------------------------------
// Heat map: count → one of a few calm intensity steps (log scale, 0 = empty).

export const HEAT_STEPS = 5;

/** Intensity step 0..HEAT_STEPS for `n` relative to `max` on a log scale (0 only for n = 0). */
export function heatStep(n: number, max: number): number {
  if (n <= 0 || max <= 0) return 0;
  if (max === 1) return HEAT_STEPS;
  const s = Math.ceil((Math.log(n + 1) / Math.log(max + 1)) * HEAT_STEPS);
  return Math.min(HEAT_STEPS, Math.max(1, s));
}

/** Colour-mix percentage of the accent for a heat step (step 0 → transparent). */
export function heatPercent(step: number): number {
  return step <= 0 ? 0 : Math.round(12 + ((88 - 12) * (step - 1)) / (HEAT_STEPS - 1));
}

// ---------------------------------------------------------------------------------------------
// Arc diagram: books evenly spaced on a baseline, OT left, NT right with a small gap.

/** x position of each book 1..66 across `width` (with `margin` on both sides, gap between testaments). */
export function bookAxis(width: number, margin = 16, gap = 18): Map<number, number> {
  const usable = Math.max(66, width - 2 * margin - gap);
  const step = usable / 65;
  const out = new Map<number, number>();
  for (let b = 1; b <= 66; b++) out.set(b, margin + (b - 1) * step + (b >= 40 ? gap : 0));
  return out;
}

/** Semicircular arc from x1 to x2 above the baseline `y` (SVG path). */
export function arcPath(x1: number, x2: number, y: number): string {
  const [a, b] = x1 <= x2 ? [x1, x2] : [x2, x1];
  const r = (b - a) / 2;
  return `M ${round(a)} ${round(y)} A ${round(r)} ${round(r)} 0 0 1 ${round(b)} ${round(y)}`;
}

/** Stroke width for an arc of `n` links (square-root scale between 0.6 and `maxW`). */
export function arcWidth(n: number, max: number, maxW = 7): number {
  if (max <= 0) return 0.6;
  return Math.max(0.6, Math.sqrt(n / max) * maxW);
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}
