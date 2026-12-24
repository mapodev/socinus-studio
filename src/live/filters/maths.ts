/**
 * Numbers of the video filters (1.0.0 package O), pure and unit-tested: what the window computes
 * once per change so the worker's shaders get ready-made uniforms (`workerFilters`), and the little
 * geometry the worker needs per picture (mask placement, scroll offset, blur taps).
 *
 * The colour correction follows OBS's colour correction filter: a gamma exponent first, then one
 * matrix for brightness, contrast, saturation (Rec. 601 weights) and a hue rotation around the grey
 * axis, applied in that order. The keys use OBS's formulas: chroma key in BT.709 Cb/Cr with
 * similarity, smoothness and spill; colour key as the RGB distance.
 */
import type { WorkerFilter } from '../engine/protocol';
import { filterActive, type VideoFilter, type VideoFilterOf } from './model';

/** `#rrggbb[aa]` as straight RGB 0..1 (alpha ignored); anything else is black. */
export function hexRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/i.exec(hex);
  if (!m) return [0, 0, 0];
  return [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255];
}

/** BT.709 Cb and Cr (0..1, limited range as OBS's chroma key) of a straight RGB colour. */
export function chromaOf([r, g, b]: readonly [number, number, number]): [number, number] {
  return [-0.100644 * r - 0.338572 * g + 0.439216 * b + 0.501961, 0.439216 * r - 0.398942 * g - 0.040274 * b + 0.501961];
}

/** OBS's gamma slider (−3…3) as the exponent the colour is raised to (0 = 1, negative darkens). */
export function gammaExponent(gamma: number): number {
  return gamma < 0 ? -gamma + 1 : 1 / (gamma + 1);
}

/** A 3×4 affine colour matrix, rows r, g, b: `[a, b, c, offset]` each (`out = a·r + b·g + c·b + offset`). */
export type ColourMatrix = number[];

export const IDENTITY_MATRIX: ColourMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** `a` after `b` (both 3×4 affine): the matrix that applies `b` first. */
export function composeMatrix(a: ColourMatrix, b: ColourMatrix): ColourMatrix {
  const out: number[] = [];
  for (let row = 0; row < 3; row++) {
    const r = row * 4;
    for (let col = 0; col < 3; col++) out.push(a[r]! * b[col]! + a[r + 1]! * b[4 + col]! + a[r + 2]! * b[8 + col]!);
    out.push(a[r]! * b[3]! + a[r + 1]! * b[7]! + a[r + 2]! * b[11]! + a[r + 3]!);
  }
  return out;
}

/** The matrix applied to a straight RGB colour. */
export function applyMatrix(m: ColourMatrix, [r, g, b]: readonly [number, number, number]): [number, number, number] {
  return [m[0]! * r + m[1]! * g + m[2]! * b + m[3]!, m[4]! * r + m[5]! * g + m[6]! * b + m[7]!, m[8]! * r + m[9]! * g + m[10]! * b + m[11]!];
}

const LUMA = [0.299, 0.587, 0.114] as const;

/**
 * Brightness, contrast, saturation and hue of a colour correction filter as one matrix (OBS's
 * order): brightness adds, contrast scales around mid grey by `contrast + 1`, saturation mixes with
 * the luma by `saturation + 1`, hue rotates around the grey axis by `hue` degrees.
 */
export function correctionMatrix(f: Pick<VideoFilterOf<'correction'>, 'brightness' | 'contrast' | 'saturation' | 'hue'>): ColourMatrix {
  const bright: ColourMatrix = [1, 0, 0, f.brightness, 0, 1, 0, f.brightness, 0, 0, 1, f.brightness];
  const c = f.contrast + 1;
  const o = (1 - c) / 2;
  const contrast: ColourMatrix = [c, 0, 0, o, 0, c, 0, o, 0, 0, c, o];
  const s = f.saturation + 1;
  const sat: ColourMatrix = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) sat.push((1 - s) * LUMA[col]! + (row === col ? s : 0));
    sat.push(0);
  }
  const a = (f.hue * Math.PI) / 180;
  const cos = Math.cos(a);
  const k = (1 - cos) / 3;
  const q = Math.sqrt(1 / 3) * Math.sin(a);
  const hue: ColourMatrix = [cos + k, k - q, k + q, 0, k + q, cos + k, k - q, 0, k - q, k + q, cos + k, 0];
  return composeMatrix(hue, composeMatrix(sat, composeMatrix(contrast, bright)));
}

/** Whether a matrix changes nothing (within float noise). */
export function isIdentity(m: ColourMatrix): boolean {
  return m.every((v, i) => Math.abs(v - IDENTITY_MATRIX[i]!) < 1e-6);
}

/** Taps per side of a blur pass, at most (larger radii space them out). */
export const MAX_BLUR_TAPS = 24;

/**
 * A Gaussian blur of `radius` source pixels as two passes of `taps` samples per side, `step`
 * pixels apart, with the Gaussian's `sigma` in taps (the outermost tap weighs e⁻²). Null for none.
 */
export function blurTaps(radius: number): { taps: number; step: number; sigma: number } | null {
  if (!(radius >= 0.5)) return null;
  const taps = Math.min(MAX_BLUR_TAPS, Math.ceil(radius));
  return { taps, step: radius / taps, sigma: taps / 2 };
}

/**
 * Where a mask picture lies on its source, in texture units `[x, y, w, h]`: the whole source when
 * stretched, else the picture's aspect kept, centred and fitted inside.
 */
export function maskRect(srcW: number, srcH: number, maskW: number, maskH: number, stretch: boolean): [number, number, number, number] {
  if (stretch || !(srcW > 0 && srcH > 0 && maskW > 0 && maskH > 0)) return [0, 0, 1, 1];
  const scale = Math.min(srcW / maskW, srcH / maskH);
  const w = (maskW * scale) / srcW;
  const h = (maskH * scale) / srcH;
  return [(1 - w) / 2, (1 - h) / 2, w, h];
}

/**
 * Texture offset of a scroll filter `seconds` after it started on a `w`×`h` picture: positive speeds
 * move the picture left and up (OBS). Looped offsets stay within 0..1 (no precision loss on long
 * shows); a scroll that does not loop keeps moving, so the picture leaves once.
 */
export function scrollOffset(speedX: number, speedY: number, seconds: number, w: number, h: number, loop: boolean): [number, number] {
  const x = w > 0 ? (speedX * seconds) / w : 0;
  const y = h > 0 ? (speedY * seconds) / h : 0;
  return loop ? [x - Math.floor(x), y - Math.floor(y)] : [x, y];
}

/**
 * The filters of a source as the worker applies them: only switched-on filters that change
 * something, in their order, with key colours, matrices and OBS's 1–1000 scales converted.
 */
export function workerFilters(filters: readonly VideoFilter[]): WorkerFilter[] {
  const out: WorkerFilter[] = [];
  for (const f of filters) {
    if (!filterActive(f)) continue;
    switch (f.kind) {
      case 'correction': {
        const matrix = correctionMatrix(f);
        const gamma = gammaExponent(f.gamma);
        if (isIdentity(matrix) && gamma === 1 && f.opacity >= 1) break;
        out.push({ kind: 'correction', matrix, gamma, opacity: f.opacity });
        break;
      }
      case 'chromaKey':
        out.push({ kind: 'chromaKey', key: chromaOf(hexRgb(f.keyColour)), similarity: f.similarity / 1000, smoothness: f.smoothness / 1000, spill: f.spill / 1000 });
        break;
      case 'colourKey':
        out.push({ kind: 'colourKey', key: hexRgb(f.keyColour), similarity: f.similarity / 1000, smoothness: f.smoothness / 1000 });
        break;
      case 'lut':
        if (f.amount > 0 && f.mediaId) out.push({ kind: 'lut', lut: f.mediaId, amount: f.amount });
        break;
      case 'sharpen':
        if (f.amount > 0) out.push({ kind: 'sharpen', amount: f.amount });
        break;
      case 'blur':
        if (blurTaps(f.radius)) out.push({ kind: 'blur', radius: f.radius });
        break;
      case 'mask':
        if (f.opacity > 0 && f.mediaId) out.push({ kind: 'mask', image: f.mediaId, mode: f.mode, opacity: f.opacity, stretch: f.stretch });
        break;
      case 'scroll':
        if (f.speedX !== 0 || f.speedY !== 0) out.push({ kind: 'scroll', speedX: f.speedX, speedY: f.speedY, loop: f.loop });
        break;
    }
  }
  return out;
}
