/**
 * Placement maths of the compositor worker in GL coordinates (pure, unit-tested, allocation-free so
 * the frame loop creates no garbage). The geometry is the one of `scene/transform.ts` (`placeSource`,
 * `rotatePoint`): box in fractions of the canvas, crop, fit/fill/stretch, mirroring, rotation
 * clockwise around the box centre; this module turns it into what the vertex shader needs.
 */
import type { WorkerLayer, WorkerOutput } from './protocol';

export interface UvRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/**
 * A layer as a quad for the shader, in one `Float32Array(QUAD_LENGTH)`:
 * - `[QUAD_X..+3]`, `[QUAD_Y..+3]`: clip x and y of a unit-quad point (s, t) are
 *   `X = q[0]·s + q[1]·t + q[2]` and `Y = q[3]·s + q[4]·t + q[5]` (s right, t down on the picture);
 * - `[QUAD_UV..+4]`: texture coordinates u0, v0, u1, v1 at (0, 0) and (1, 1);
 * - `[QUAD_SIZE..+2]`: the drawn picture in output pixels (edge smoothing, gradients).
 */
export const QUAD_X = 0;
export const QUAD_Y = 3;
export const QUAD_UV = 6;
export const QUAD_SIZE = 10;
export const QUAD_LENGTH = 12;

export type LayerBox = Pick<WorkerLayer, 'x' | 'y' | 'w' | 'h' | 'rotation' | 'crop' | 'fit'>;

const DEG = Math.PI / 180;

/**
 * Writes the quad of `layer` on a `viewW`×`viewH` output into `out`: the `srcW`×`srcH` picture
 * cropped, fitted into the layer box (an unknown size, 0, is stretched), mirrored when asked,
 * rotated around the box centre. Returns false when nothing would be visible (empty box or picture).
 */
export function layerQuad(out: Float32Array, layer: LayerBox, viewW: number, viewH: number, srcW: number, srcH: number, mirror: boolean): boolean {
  const bx = layer.x * viewW;
  const by = layer.y * viewH;
  const bw = layer.w * viewW;
  const bh = layer.h * viewH;
  if (!(bw > 0 && bh > 0 && viewW > 0 && viewH > 0)) return false;
  const crop = layer.crop;
  let u0 = crop.l;
  let v0 = crop.t;
  let u1 = 1 - crop.r;
  let v1 = 1 - crop.b;
  let dx = 0;
  let dy = 0;
  let dw = bw;
  let dh = bh;
  const visW = srcW * (u1 - u0);
  const visH = srcH * (v1 - v0);
  if (visW > 0 && visH > 0 && layer.fit !== 'stretch') {
    if (layer.fit === 'fit') {
      const scale = Math.min(bw / visW, bh / visH);
      dw = visW * scale;
      dh = visH * scale;
      dx = (bw - dw) / 2;
      dy = (bh - dh) / 2;
    } else {
      const srcAspect = visW / visH;
      const boxAspect = bw / bh;
      if (srcAspect > boxAspect) {
        const cut = ((u1 - u0) * (1 - boxAspect / srcAspect)) / 2;
        u0 += cut;
        u1 -= cut;
      } else if (srcAspect < boxAspect) {
        const cut = ((v1 - v0) * (1 - srcAspect / boxAspect)) / 2;
        v0 += cut;
        v1 -= cut;
      }
    }
  }
  if (!(dw > 0 && dh > 0)) return false;
  const a = layer.rotation * DEG;
  const cos = layer.rotation === 0 ? 1 : Math.cos(a);
  const sin = layer.rotation === 0 ? 0 : Math.sin(a);
  // Picture corner (s, t) = (0, 0) relative to the box centre, then rotated (y grows downwards).
  const cx = bx + bw / 2;
  const cy = by + bh / 2;
  const ox = bx + dx - cx;
  const oy = by + dy - cy;
  const qx = cx + cos * ox - sin * oy;
  const qy = cy + sin * ox + cos * oy;
  out[QUAD_X] = (2 * cos * dw) / viewW;
  out[QUAD_X + 1] = (-2 * sin * dh) / viewW;
  out[QUAD_X + 2] = (2 * qx) / viewW - 1;
  out[QUAD_Y] = (-2 * sin * dw) / viewH;
  out[QUAD_Y + 1] = (-2 * cos * dh) / viewH;
  out[QUAD_Y + 2] = 1 - (2 * qy) / viewH;
  out[QUAD_UV] = mirror ? u1 : u0;
  out[QUAD_UV + 1] = v0;
  out[QUAD_UV + 2] = mirror ? u0 : u1;
  out[QUAD_UV + 3] = v1;
  out[QUAD_SIZE] = dw;
  out[QUAD_SIZE + 1] = dh;
  return true;
}

/** Where an output lies in the compositor canvas (pixels, y down). */
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Regions of the outputs in one canvas (same order as `outputs`): the displayed output at the left
 * edge, the others to its right, all top-aligned. One GL context draws them all, so each source
 * picture is uploaded once per frame for every output. Returns the regions and the canvas size.
 */
export function layoutRegions(outputs: readonly WorkerOutput[], display: string): { regions: Region[]; w: number; h: number } {
  const regions: Region[] = outputs.map(() => ({ x: 0, y: 0, w: 0, h: 0 }));
  const first = Math.max(0, outputs.findIndex((o) => o.format === display));
  let w = 0;
  let h = 0;
  for (let k = 0; k < outputs.length; k++) {
    const i = k === 0 ? first : k <= first ? k - 1 : k;
    const v = outputs[i]!.video;
    regions[i] = { x: w, y: 0, w: v.width, h: v.height };
    w += v.width;
    h = Math.max(h, v.height);
  }
  return { regions, w, h };
}

/** Opacity of a fade from `from` to `to` that started at `startMs` and lasts `durationMs`. */
export function fadeAlpha(from: number, to: number, startMs: number, durationMs: number, now: number): number {
  if (durationMs <= 0 || now >= startMs + durationMs) return to;
  if (now <= startMs) return from;
  const t = (now - startMs) / durationMs;
  const eased = t * t * (3 - 2 * t);
  return from + (to - from) * eased;
}

/** Linear gradient direction for `angle` degrees, CSS convention (0 = upwards, 90 = to the right). */
export function gradientDirection(angle: number): { x: number; y: number } {
  const a = angle * DEG;
  return { x: Math.sin(a), y: -Math.cos(a) };
}
