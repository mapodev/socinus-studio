/**
 * Colour lookup tables for the LUT filter (1.0.0 package O): `.cube` files (Adobe/Resolve cube
 * format) of the media library, read in the Live Studio window and handed to the compositor as a
 * small 3D texture (`filterLut`). Rust checks the same rules when the file is imported
 * (`src-tauri/src/live/media.rs` `check_cube`), so a file in the library always parses here.
 *
 * Rules: lines with `#` are comments; keywords before the data (`TITLE`, `LUT_1D_SIZE` 2–4096 or
 * `LUT_3D_SIZE` 2–65, `DOMAIN_MIN`/`DOMAIN_MAX` with three numbers, `LUT_1D_INPUT_RANGE`/
 * `LUT_3D_INPUT_RANGE` with two; other keywords are ignored); then exactly size (1D) or size³ (3D)
 * lines of three plain decimal numbers, red changing fastest. Pure: no DOM.
 */

/** Largest `.cube` file the media library takes (`media.rs` `MAX_LUT_BYTES`). */
export const MAX_LUT_BYTES = 16 * 1024 * 1024;
export const MAX_LUT_3D = 65;
export const MAX_LUT_1D = 4096;
/** Edge of the 3D texture a 1D table becomes. */
export const LUT_FROM_1D = 33;

export interface CubeLut {
  /** `1d`: one curve per channel; `3d`: a colour cube. */
  kind: '1d' | '3d';
  size: number;
  /** size (1D) or size³ (3D) RGB triples, red fastest. */
  data: Float32Array;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
}

/** Plain decimal numbers only (no hex, no `Infinity`), the same rule as the Rust check. */
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const numberOf = (token: string | undefined): number | null => {
  if (token === undefined || !NUMBER.test(token)) return null;
  const v = Number(token);
  return Number.isFinite(v) ? v : null;
};

const triple = (tokens: string[]): [number, number, number] | null => {
  if (tokens.length !== 3) return null;
  const v = tokens.map(numberOf);
  return v.every((x): x is number => x !== null) ? [v[0]!, v[1]!, v[2]!] : null;
};

/** Reads a `.cube` file; throws an `Error` with a short reason when it breaks the rules. */
export function parseCube(text: string): CubeLut {
  if (text.length > MAX_LUT_BYTES) throw new Error('LUT file too large');
  let kind: '1d' | '3d' | null = null;
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  let data: Float32Array | null = null;
  let count = 0;
  const lines = text.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    // No valid line has more than four tokens (a keyword and three numbers): a fifth only says
    // there are too many, and the rest of a long line is never split (a 16 MB line of numbers
    // was millions of strings).
    const tokens = line.split(/\s+/, 5);
    const head = tokens[0]!;
    if (/^[A-Za-z]/.test(head)) {
      if (data && count > 0) throw new Error(`LUT keyword after the data: ${head.slice(0, 32)}`);
      const args = tokens.slice(1);
      switch (head) {
        case 'LUT_1D_SIZE':
        case 'LUT_3D_SIZE': {
          if (kind !== null) throw new Error('LUT size given twice');
          const n = args.length === 1 ? numberOf(args[0]) : null;
          const max = head === 'LUT_1D_SIZE' ? MAX_LUT_1D : MAX_LUT_3D;
          if (n === null || !Number.isInteger(n) || n < 2 || n > max) throw new Error(`LUT size out of range (2–${max})`);
          kind = head === 'LUT_1D_SIZE' ? '1d' : '3d';
          size = n;
          data = new Float32Array((kind === '1d' ? n : n * n * n) * 3);
          break;
        }
        case 'DOMAIN_MIN':
        case 'DOMAIN_MAX': {
          const v = triple(args);
          if (!v) throw new Error(`LUT ${head} needs three numbers`);
          if (head === 'DOMAIN_MIN') domainMin = v;
          else domainMax = v;
          break;
        }
        case 'LUT_1D_INPUT_RANGE':
        case 'LUT_3D_INPUT_RANGE': {
          const lo = args.length === 2 ? numberOf(args[0]) : null;
          const hi = args.length === 2 ? numberOf(args[1]) : null;
          if (lo === null || hi === null) throw new Error(`LUT ${head} needs two numbers`);
          domainMin = [lo, lo, lo];
          domainMax = [hi, hi, hi];
          break;
        }
        default:
          // TITLE and keywords of other tools.
          break;
      }
      continue;
    }
    if (!data) throw new Error('LUT data before its size');
    const v = triple(tokens);
    if (!v) throw new Error('LUT data line is not three numbers');
    if (count * 3 >= data.length) throw new Error('LUT has more data lines than its size');
    data[count * 3] = v[0];
    data[count * 3 + 1] = v[1];
    data[count * 3 + 2] = v[2];
    count += 1;
  }
  if (!kind || !data) throw new Error('LUT has no size');
  if (count * 3 !== data.length) throw new Error('LUT has fewer data lines than its size');
  for (let c = 0; c < 3; c++) if (!(domainMax[c]! > domainMin[c]!)) throw new Error('LUT domain is empty');
  return { kind, size, data, domainMin, domainMax };
}

const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

/** One channel of a 1D table at input `x` (0..1 of its domain), linearly interpolated. */
function curve(lut: CubeLut, channel: number, x: number): number {
  const p = clamp01(x) * (lut.size - 1);
  const i = Math.min(lut.size - 2, Math.floor(p));
  const t = p - i;
  return lut.data[i * 3 + channel]! * (1 - t) + lut.data[(i + 1) * 3 + channel]! * t;
}

/** The colour of a 3D table at input `r`, `g`, `b` (0..1 of its domain), trilinearly interpolated. */
function cube(lut: CubeLut, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size;
  const at = (v: number) => {
    const p = clamp01(v) * (n - 1);
    const i = Math.min(n - 2, Math.floor(p));
    return [i, p - i] as const;
  };
  const [ri, rt] = at(r);
  const [gi, gt] = at(g);
  const [bi, bt] = at(b);
  const out: [number, number, number] = [0, 0, 0];
  for (let dz = 0; dz < 2; dz++) {
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const w = (dx ? rt : 1 - rt) * (dy ? gt : 1 - gt) * (dz ? bt : 1 - bt);
        if (w === 0) continue;
        const k = ((bi + dz) * n * n + (gi + dy) * n + (ri + dx)) * 3;
        out[0] += lut.data[k]! * w;
        out[1] += lut.data[k + 1]! * w;
        out[2] += lut.data[k + 2]! * w;
      }
    }
  }
  return out;
}

/** The table's output for an input colour 0..1 (its domain applied), like the shader samples it. */
export function lookUp(lut: CubeLut, rgb: readonly [number, number, number]): [number, number, number] {
  const x = rgb.map((v, c) => (v - lut.domainMin[c]!) / (lut.domainMax[c]! - lut.domainMin[c]!)) as [number, number, number];
  if (lut.kind === '1d') return [curve(lut, 0, x[0]), curve(lut, 1, x[1]), curve(lut, 2, x[2])];
  return cube(lut, x[0], x[1], x[2]);
}

const isPlainDomain = (lut: CubeLut) => lut.domainMin.every((v) => v === 0) && lut.domainMax.every((v) => v === 1);

/**
 * The 3D texture of a table for the worker: `size`³ RGBA bytes (red fastest, alpha 255), outputs
 * clamped to 0..1. A 3D table over 0..1 is copied as it is; a 1D table or another domain is sampled
 * into a cube over 0..1 (1D: `LUT_FROM_1D`³).
 */
export function lutTexture(lut: CubeLut): { size: number; data: Uint8Array } {
  const size = lut.kind === '3d' ? lut.size : LUT_FROM_1D;
  const data = new Uint8Array(size * size * size * 4);
  const direct = lut.kind === '3d' && isPlainDomain(lut);
  const byte = (v: number) => Math.round(clamp01(v) * 255);
  let i = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++, i++) {
        const k = i * 3;
        const c = direct ? [lut.data[k]!, lut.data[k + 1]!, lut.data[k + 2]!] : lookUp(lut, [r / (size - 1), g / (size - 1), b / (size - 1)]);
        data[i * 4] = byte(c[0]!);
        data[i * 4 + 1] = byte(c[1]!);
        data[i * 4 + 2] = byte(c[2]!);
        data[i * 4 + 3] = 255;
      }
    }
  }
  return { size, data };
}
