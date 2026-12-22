/**
 * Colour sources of the Live Studio (1.0.0 package D). A solid colour and a two-colour linear
 * gradient are drawn by the compositor itself (`feed: 'colour'`, `sources/feed.ts`); a radial
 * gradient or one with stops in between is painted here once per change, at the item's box in the
 * displayed output (`pictures.ts`), and sent as a bitmap. Both paths use the CSS conventions of the
 * worker's shader (angle 0 = upwards, gradient line through the box centre, radial = ellipse to the
 * farthest corner), so a gradient keeps its look when it gains its first stop.
 */
import { hasActiveFilters } from '../filters/model';
import type { ColourSource, ColourStop } from '../scene/model';
import type { Size } from '../scene/transform';
import { capSize, type Painter, type PaintEnv, type Sink } from './paint';

/** Gradient bitmaps are smooth: this many pixels are plenty even for a full 4K canvas. */
export const MAX_GRADIENT_PIXELS = 1920 * 1080;

/**
 * Whether the source needs a painted bitmap: the worker draws solid colours and plain linear
 * gradients itself, but video filters (package O) need a picture to work on.
 */
export function isPaintedColour(source: ColourSource): boolean {
  return (source.colour2 !== null && (source.shape === 'radial' || source.stops.length > 0)) || hasActiveFilters(source);
}

/** All stops of a gradient from 0 to 1, sorted (equal positions keep their order: a hard edge). */
export function gradientStops(source: ColourSource): ColourStop[] {
  const inner = source.stops.map((s, i) => ({ s, i })).sort((a, b) => a.s.at - b.s.at || a.i - b.i);
  return [{ colour: source.colour, at: 0 }, ...inner.map((x) => x.s), { colour: source.colour2 ?? source.colour, at: 1 }];
}

/**
 * Start and end of the linear gradient line in a `w`×`h` box (the worker's shader: direction
 * (sin a, −cos a), length |w·sin a| + |h·cos a|, centred).
 */
export function linearLine(angle: number, w: number, h: number): { x0: number; y0: number; x1: number; y1: number } {
  const a = (angle * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  return { x0: w / 2 - dx * half, y0: h / 2 - dy * half, x1: w / 2 + dx * half, y1: h / 2 + dy * half };
}

type Ctx2D = OffscreenCanvasRenderingContext2D;

/** Paints the gradient of `source` over a whole `w`×`h` canvas. */
export function drawGradient(ctx: Ctx2D, source: ColourSource, w: number, h: number): void {
  const stops = gradientStops(source);
  let g: CanvasGradient;
  if (source.shape === 'radial') {
    // An ellipse with the box's aspect reaching the corners: a circle of radius w/√2 in a square
    // space squeezed to the box height.
    ctx.setTransform(1, 0, 0, h / w, 0, 0);
    g = ctx.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, (w / 2) * Math.SQRT2);
  } else {
    const l = linearLine(source.angle, w, h);
    g = ctx.createLinearGradient(l.x0, l.y0, l.x1, l.y1);
  }
  for (const s of stops) g.addColorStop(s.at, s.colour);
  ctx.fillStyle = g;
  ctx.clearRect(0, 0, w, source.shape === 'radial' ? w : h);
  ctx.fillRect(0, 0, w, source.shape === 'radial' ? w : h);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** Size of the painted gradient: the box's aspect, at most `MAX_GRADIENT_PIXELS`. */
export function gradientSize(box: Size): Size {
  return capSize(box, MAX_GRADIENT_PIXELS);
}

export interface ColourDeps {
  canvas: (w: number, h: number) => OffscreenCanvas;
}

/** Painter of a painted colour source: one bitmap per change of the gradient or of the box size. */
export function colourPainter(sink: Sink, deps: ColourDeps): Painter<ColourSource> {
  let key = '';
  let latest: { source: ColourSource; size: Size } | null = null;
  const paint = () => {
    if (!latest) return;
    const { source, size } = latest;
    const canvas = deps.canvas(size.w, size.h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawGradient(ctx, source, size.w, size.h);
    sink(canvas.transferToImageBitmap(), 0);
  };
  return {
    update(source: ColourSource, env: PaintEnv) {
      const size = gradientSize(env.box);
      const next = JSON.stringify([source.colour, source.colour2, source.angle, source.shape, source.stops, size]);
      latest = { source, size };
      if (next === key) return;
      key = next;
      paint();
    },
    repaint: paint,
    dispose() {
      latest = null;
    },
  };
}
