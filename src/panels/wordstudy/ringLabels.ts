/**
 * Labels around a donut ring with leader lines (as Logos draws its translation donut): each large
 * enough slice gets a label on its side of the ring at the height of its middle angle; labels on one
 * side are pushed apart to `gap` and kept within the band beside the ring. A side takes only as many
 * labels as fit into the band (the widest slices win); texts are cut to the measured width.
 */

export interface RingLabel {
  index: number;
  side: 'left' | 'right';
  /** Text anchor point (start on the right, end on the left). */
  x: number;
  y: number;
  /** Leader line: ring edge → elbow (same height as the label) → just before the text. */
  path: string;
}

export interface RingLabelOptions {
  cx: number;
  cy: number;
  /** Outer radius of the ring. */
  r: number;
  /** Horizontal distance of the text from the ring. */
  offset?: number;
  /** Minimum vertical distance between labels on one side. */
  gap?: number;
  /** Slices narrower than this (radians) get no label. */
  minSweep?: number;
  /** At most this many labels (the widest slices win). */
  max?: number;
}

export function layoutRingLabels(arcs: readonly { a0: number; a1: number }[], o: RingLabelOptions): RingLabel[] {
  const offset = o.offset ?? 22;
  const gap = o.gap ?? 15;
  const minSweep = o.minSweep ?? 0.07;
  const max = o.max ?? 16;
  const chosen = arcs
    .map((a, index) => ({ index, mid: (a.a0 + a.a1) / 2, sweep: a.a1 - a.a0 }))
    .filter((a) => a.sweep >= minSweep)
    .sort((a, b) => b.sweep - a.sweep || a.index - b.index)
    .slice(0, max);
  const top = o.cy - o.r - gap;
  const bottom = o.cy + o.r + gap;
  // Labels that fit into the band at `gap` apart.
  const fit = Math.floor((bottom - top) / gap) + 1;
  const out: RingLabel[] = [];
  for (const side of ['right', 'left'] as const) {
    const items = chosen
      .filter((a) => (side === 'right' ? Math.sin(a.mid) >= 0 : Math.sin(a.mid) < 0))
      .slice(0, fit)
      .map((a) => ({ ...a, y: o.cy - (o.r + 8) * Math.cos(a.mid) }))
      .sort((a, b) => a.y - b.y);
    // Push down, then back up from the bottom edge; never above the top edge.
    for (let i = 0; i < items.length; i++) items[i]!.y = Math.max(items[i]!.y, i === 0 ? top : items[i - 1]!.y + gap);
    for (let i = items.length - 1; i >= 0; i--) items[i]!.y = Math.min(items[i]!.y, i === items.length - 1 ? bottom : items[i + 1]!.y - gap);
    for (let i = 0; i < items.length; i++) items[i]!.y = Math.max(items[i]!.y, i === 0 ? top : items[i - 1]!.y + gap);
    const sign = side === 'right' ? 1 : -1;
    const textX = o.cx + sign * (o.r + offset);
    for (const it of items) {
      const sx = o.cx + (o.r + 1) * Math.sin(it.mid);
      const sy = o.cy - (o.r + 1) * Math.cos(it.mid);
      const ex = o.cx + (o.r + 9) * Math.sin(it.mid);
      // The elbow never crosses past the text column.
      const elbowX = sign > 0 ? Math.min(ex, textX - 6) : Math.max(ex, textX + 6);
      const path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${elbowX.toFixed(1)} ${it.y.toFixed(1)} L ${(textX - sign * 3).toFixed(1)} ${it.y.toFixed(1)}`;
      out.push({ index: it.index, side, x: textX, y: it.y, path });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

let measure: OffscreenCanvasRenderingContext2D | null | undefined;

/** Width of `text` in pixels at `font` (a CSS font shorthand); estimated where no canvas exists. */
export function textWidth(text: string, font: string, px: number): number {
  if (measure === undefined) measure = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d');
  if (!measure) return text.length * px * 0.58;
  measure.font = font;
  return measure.measureText(text).width;
}

/** CSS font shorthand with the family of a theme variable (`--font-small`). */
export function themeFont(weight: number, px: number, variable = '--font-small'): string {
  const family = typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  return `${weight} ${px}px ${family || 'sans-serif'}`;
}

/** Shortens a label to `maxWidth` pixels (the full text stays in the legend and the card). */
export function ringText(label: string, maxWidth: number, font = themeFont(500, 12)): string {
  const px = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
  if (textWidth(label, font, px) <= maxWidth) return label;
  let lo = 0;
  let hi = label.length;
  // Longest prefix that fits together with the ellipsis.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(`${label.slice(0, mid).trimEnd()}…`, font, px) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${label.slice(0, lo).trimEnd()}…`;
}
