/**
 * `.cube` tables of the LUT filter (package O): what parses (the same rules as the import check in
 * `src-tauri/src/live/media.rs` `check_cube`), lookups, and the 3D texture the worker gets.
 */
import { describe, expect, it } from 'vitest';
import { LUT_FROM_1D, lookUp, lutTexture, parseCube } from './lut';

/** A 3D identity table of edge `n` with `head` lines before the data. */
function cube(n: number, head = '', map: (r: number, g: number, b: number) => [number, number, number] = (r, g, b) => [r, g, b]): string {
  const lines = ['# test', 'TITLE "test"', ...(head ? [head] : []), `LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) lines.push(map(r / (n - 1), g / (n - 1), b / (n - 1)).map((v) => v.toFixed(6)).join(' '));
  return `${lines.join('\n')}\n`;
}

describe('parseCube', () => {
  it('reads 3D tables, red changing fastest', () => {
    const lut = parseCube(cube(3, '', (r, g, b) => [r, g * 0.5, b]));
    expect(lut).toMatchObject({ kind: '3d', size: 3, domainMin: [0, 0, 0], domainMax: [1, 1, 1] });
    expect(lut.data).toHaveLength(27 * 3);
    // Entry (r=1, g=0, b=0) is the third.
    expect(Array.from(lut.data.slice(6, 9))).toEqual([1, 0, 0]);
  });

  it('reads 1D tables, domains, a byte order mark and CR line ends', () => {
    const lut = parseCube('﻿LUT_1D_SIZE 2\r\nDOMAIN_MIN 0 0 0\r\nDOMAIN_MAX 2 2 2\r\n0 0 0\r\n1 1 1\r\n');
    expect(lut).toMatchObject({ kind: '1d', size: 2, domainMax: [2, 2, 2] });
    expect(parseCube('LUT_3D_INPUT_RANGE -1 1\nLUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(8)).domainMin).toEqual([-1, -1, -1]);
    expect(parseCube('LUT_1D_SIZE 2\n.5 1. +1e0\n0 0 0\n').data[0]).toBe(0.5);
  });

  it('refuses what breaks the rules', () => {
    const bad: [string, RegExp][] = [
      ['0 0 0\n', /before its size/],
      ['TITLE "x"\n', /no size/],
      ['LUT_3D_SIZE 66\n', /out of range/],
      ['LUT_3D_SIZE 1\n', /out of range/],
      ['LUT_1D_SIZE 4097\n', /out of range/],
      ['LUT_3D_SIZE 2.5\n', /out of range/],
      ['LUT_3D_SIZE 2\nLUT_1D_SIZE 2\n', /twice/],
      ['LUT_1D_SIZE 2\n0 0 0\n', /fewer/],
      ['LUT_1D_SIZE 2\n0 0 0\n1 1 1\n1 1 1\n', /more/],
      ['LUT_1D_SIZE 2\n0 0\n1 1 1\n', /three numbers/],
      ['LUT_1D_SIZE 2\n0 0 inf\n1 1 1\n', /three numbers/],
      ['LUT_1D_SIZE 2\n0 0 0x1\n1 1 1\n', /three numbers/],
      ['LUT_1D_SIZE 2\n0 0 1e999\n1 1 1\n', /three numbers/],
      ['LUT_1D_SIZE 2\n0 0 0\nTITLE late\n1 1 1\n', /after the data/],
      ['DOMAIN_MIN 1 0 0\nLUT_1D_SIZE 2\n0 0 0\n1 1 1\n', /domain is empty/],
      ['DOMAIN_MAX 1 1\nLUT_1D_SIZE 2\n', /three numbers/],
      ['LUT_1D_INPUT_RANGE 0\nLUT_1D_SIZE 2\n', /two numbers/],
    ];
    for (const [text, reason] of bad) expect(() => parseCube(text), text).toThrow(reason);
  });

  // QA2 security #5: only the first five tokens of a line are split off; lines with more are
  // refused (or ignored, for keywords of other tools) as before.
  it('judges long lines by their first tokens', () => {
    expect(() => parseCube(`LUT_1D_SIZE 2\n${'0.5 '.repeat(200_000)}\n1 1 1\n`)).toThrow(/three numbers/);
    expect(() => parseCube('LUT_1D_SIZE 2 2 2 2 2\n')).toThrow(/out of range/);
    expect(() => parseCube('DOMAIN_MIN 0 0 0 0 0 0\nLUT_1D_SIZE 2\n')).toThrow(/three numbers/);
    expect(parseCube(`TITLE ${'"long title" '.repeat(1_000)}\nLUT_1D_SIZE 2\n0 0 0\n1 1 1\n`).kind).toBe('1d');
  });
});

describe('lookUp and lutTexture', () => {
  it('interpolates 3D tables trilinearly and 1D tables per channel', () => {
    const invert = parseCube(cube(2, '', (r, g, b) => [1 - r, 1 - g, 1 - b]));
    expect(lookUp(invert, [0.25, 0.5, 1]).map((v) => +v.toFixed(6))).toEqual([0.75, 0.5, 0]);
    const curve = parseCube('LUT_1D_SIZE 3\n0 0 0\n0.25 0.5 1\n1 1 1\n');
    expect(lookUp(curve, [0.5, 0.25, 0.75]).map((v) => +v.toFixed(6))).toEqual([0.25, 0.25, 1]);
    // Inputs outside the domain are clamped to its edges.
    expect(lookUp(curve, [-1, 2, 0.5])).toEqual([0, 1, 1]);
  });

  it('copies a plain 3D table to bytes and samples 1D tables into a cube', () => {
    const tex = lutTexture(parseCube(cube(2)));
    expect(tex.size).toBe(2);
    expect(Array.from(tex.data)).toEqual([0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255]);
    const oneD = lutTexture(parseCube('LUT_1D_SIZE 2\n1 1 1\n0 0 0\n'));
    expect(oneD.size).toBe(LUT_FROM_1D);
    expect(oneD.data).toHaveLength(LUT_FROM_1D ** 3 * 4);
    // The first entry (input black) maps to white, the last (input white) to black.
    expect(Array.from(oneD.data.slice(0, 4))).toEqual([255, 255, 255, 255]);
    expect(Array.from(oneD.data.slice(-4))).toEqual([0, 0, 0, 255]);
    // Outputs beyond 0..1 are clamped.
    expect(Array.from(lutTexture(parseCube('LUT_3D_SIZE 2\n' + '2 -1 0.5\n'.repeat(8))).data.slice(0, 4))).toEqual([255, 0, 128, 255]);
  });
});
