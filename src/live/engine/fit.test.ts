/**
 * The worker's quad maths (`layerQuad`) in GL clip space must put pictures exactly where the
 * editor's geometry (`scene/transform.ts`) says: same box, crop, fit/fill/stretch, mirroring and
 * rotation. Checked by mapping unit-quad corners back to canvas pixels.
 */
import { describe, expect, it } from 'vitest';
import { boxOf, cornersOf, fullCanvas, NO_CROP, placeSource, rotatePoint, centreOf, type Crop, type FitMode, type Transform } from '../scene/transform';
import { gradientDirection, layerQuad, layoutRegions, MAX_ATLAS_WIDTH, QUAD_LENGTH, QUAD_SIZE, QUAD_UV, QUAD_X, QUAD_Y } from './fit';

const q = new Float32Array(QUAD_LENGTH);

/** Canvas pixel (y down) of unit-quad point (s, t). */
function at(s: number, t: number, w: number, h: number): { x: number; y: number } {
  const X = q[QUAD_X]! * s + q[QUAD_X + 1]! * t + q[QUAD_X + 2]!;
  const Y = q[QUAD_Y]! * s + q[QUAD_Y + 1]! * t + q[QUAD_Y + 2]!;
  return { x: ((X + 1) / 2) * w, y: ((1 - Y) / 2) * h };
}
const uv = () => ({ u0: q[QUAD_UV]!, v0: q[QUAD_UV + 1]!, u1: q[QUAD_UV + 2]!, v1: q[QUAD_UV + 3]! });
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 3);
  expect(a.y).toBeCloseTo(b.y, 3);
};
const layer = (t: Partial<Transform>): Transform => ({ ...fullCanvas('stretch'), ...t });

describe('layer quads in GL coordinates', () => {
  it('a full-canvas layer covers clip space edge to edge, texture upright', () => {
    expect(layerQuad(q, layer({}), 1280, 720, 1280, 720, false)).toBe(true);
    // (s, t) = (0, 0) is the top-left corner: clip (-1, 1); (1, 1) the bottom-right: clip (1, -1).
    expect([q[QUAD_X + 2], q[QUAD_Y + 2]]).toEqual([-1, 1]);
    expect(q[QUAD_X]! + q[QUAD_X + 1]! + q[QUAD_X + 2]!).toBeCloseTo(1);
    expect(q[QUAD_Y]! + q[QUAD_Y + 1]! + q[QUAD_Y + 2]!).toBeCloseTo(-1);
    expect(uv()).toEqual({ u0: 0, v0: 0, u1: 1, v1: 1 });
    expect([q[QUAD_SIZE], q[QUAD_SIZE + 1]]).toEqual([1280, 720]);
  });

  it('fill crops a 4:3 camera to 16:9 centred, and mirrors', () => {
    layerQuad(q, layer({ fit: 'fill' }), 1280, 720, 640, 480, false);
    expect(uv().u0).toBe(0);
    expect(uv().v0).toBeCloseTo(0.125);
    expect(uv().v1).toBeCloseTo(0.875);
    layerQuad(q, layer({ fit: 'fill' }), 720, 1280, 1920, 1080, true);
    expect(uv().u0).toBeGreaterThan(uv().u1);
    expect(uv().u0 - uv().u1).toBeCloseTo(720 / 1280 / (1920 / 1080));
  });

  it('fit letterboxes inside the box', () => {
    layerQuad(q, layer({ fit: 'fit' }), 720, 1280, 1280, 720, false);
    close(at(0, 0, 720, 1280), { x: 0, y: (1280 - 405) / 2 });
    close(at(1, 1, 720, 1280), { x: 720, y: (1280 + 405) / 2 });
  });

  it('agrees with the editor geometry for crop, fit modes, mirroring and rotation', () => {
    const view = { w: 1920, h: 1080 };
    const src = { w: 1280, h: 960 };
    const crops: Crop[] = [NO_CROP, { l: 0.1, t: 0.05, r: 0.2, b: 0 }];
    const fits: FitMode[] = ['fit', 'fill', 'stretch'];
    for (const crop of crops) {
      for (const fit of fits) {
        for (const rotation of [0, 30, 90, 215]) {
          for (const mirror of [false, true]) {
            const t: Transform = { x: 0.1, y: 0.2, w: 0.5, h: 0.4, rotation, crop, fit };
            expect(layerQuad(q, t, view.w, view.h, src.w, src.h, mirror)).toBe(true);
            const box = boxOf(t, view);
            const p = placeSource(src, crop, fit, { w: box.w, h: box.h }, mirror);
            expect(uv().u0).toBeCloseTo(p.uv.u0, 6);
            expect(uv().v0).toBeCloseTo(p.uv.v0, 6);
            expect(uv().u1).toBeCloseTo(p.uv.u1, 6);
            expect(uv().v1).toBeCloseTo(p.uv.v1, 6);
            const c = centreOf(box);
            const corner = (s: number, tt: number) => rotatePoint({ x: box.x + p.dst.x + s * p.dst.w, y: box.y + p.dst.y + tt * p.dst.h }, c, rotation);
            for (const [s, tt] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) close(at(s, tt, view.w, view.h), corner(s, tt));
          }
        }
      }
    }
  });

  it('a picture never reaches outside its box: fill crops, fit letterboxes, in 16:9 and 9:16 (QA 2026-12-20)', () => {
    // Boxes as the templates use them (full, a half, picture-in-picture), pictures wider and taller than them.
    const canvases = [
      { w: 1920, h: 1080 },
      { w: 1080, h: 1920 },
    ];
    const boxes = [
      { x: 0, y: 0, w: 1, h: 1 },
      { x: 0, y: 0.5, w: 1, h: 0.5 },
      { x: 0.6, y: 0.62, w: 0.31, h: 0.2 },
    ];
    const pictures = [
      { w: 1280, h: 720 },
      { w: 720, h: 1280 },
      { w: 640, h: 480 },
    ];
    for (const c of canvases) {
      for (const b of boxes) {
        for (const p of pictures) {
          for (const fit of ['fill', 'fit', 'stretch'] as FitMode[]) {
            for (const crop of [NO_CROP, { l: 0.1, t: 0, r: 0, b: 0.2 }]) {
              expect(layerQuad(q, layer({ ...b, fit, crop }), c.w, c.h, p.w, p.h, false)).toBe(true);
              const corners = [at(0, 0, c.w, c.h), at(1, 0, c.w, c.h), at(0, 1, c.w, c.h), at(1, 1, c.w, c.h)];
              for (const k of corners) {
                expect(k.x).toBeGreaterThanOrEqual(b.x * c.w - 1e-3);
                expect(k.x).toBeLessThanOrEqual((b.x + b.w) * c.w + 1e-3);
                expect(k.y).toBeGreaterThanOrEqual(b.y * c.h - 1e-3);
                expect(k.y).toBeLessThanOrEqual((b.y + b.h) * c.h + 1e-3);
              }
              // Fill and stretch cover the box exactly; the texture part shown stays inside the picture.
              if (fit !== 'fit') {
                close(corners[0]!, { x: b.x * c.w, y: b.y * c.h });
                close(corners[3]!, { x: (b.x + b.w) * c.w, y: (b.y + b.h) * c.h });
              }
              const t = uv();
              for (const v of [t.u0, t.u1, t.v0, t.v1]) {
                expect(v).toBeGreaterThanOrEqual(-1e-6);
                expect(v).toBeLessThanOrEqual(1 + 1e-6);
              }
            }
          }
        }
      }
    }
  });

  it('a stretched rotated layer has the corners of the editor box', () => {
    const t = layer({ x: 0.25, y: 0.25, w: 0.5, h: 0.25, rotation: 90 });
    layerQuad(q, t, 1280, 720, 0, 0, false);
    const [tl, tr, br, bl] = cornersOf(boxOf(t, { w: 1280, h: 720 }), 90);
    close(at(0, 0, 1280, 720), tl);
    close(at(1, 0, 1280, 720), tr);
    close(at(1, 1, 1280, 720), br);
    close(at(0, 1, 1280, 720), bl);
  });

  it('draws nothing for an empty box or a zero-sized output', () => {
    expect(layerQuad(q, layer({ w: 0 }), 1280, 720, 640, 360, false)).toBe(false);
    expect(layerQuad(q, layer({}), 0, 720, 640, 360, false)).toBe(false);
  });
});

describe('output regions', () => {
  it('one output fills the canvas', () => {
    const { regions, w, h } = layoutRegions([{ w: 1920, h: 1080 }]);
    expect(regions).toEqual([{ x: 0, y: 0, w: 1920, h: 1080 }]);
    expect([w, h]).toEqual([1920, 1080]);
  });

  it('outputs lie left to right in their order, top-aligned', () => {
    const { regions, w, h } = layoutRegions([
      { w: 1920, h: 1080 },
      { w: 1080, h: 1920 },
    ]);
    expect(regions).toEqual([
      { x: 0, y: 0, w: 1920, h: 1080 },
      { x: 1920, y: 0, w: 1080, h: 1920 },
    ]);
    expect([w, h]).toEqual([3000, 1920]);
  });

  it('a row wider than the atlas limit wraps', () => {
    const { regions, w, h } = layoutRegions([
      { w: 3840, h: 2160 },
      { w: 3840, h: 2160 },
      { w: 2160, h: 3840 },
    ]);
    expect(regions[2]).toEqual({ x: 0, y: 2160, w: 2160, h: 3840 });
    expect(w).toBeLessThanOrEqual(MAX_ATLAS_WIDTH);
    expect([w, h]).toEqual([7680, 6000]);
  });
});

describe('gradients', () => {
  it('follow the CSS angle convention (0 = up, 90 = right)', () => {
    const up = gradientDirection(0);
    expect(up.x).toBeCloseTo(0);
    expect(up.y).toBeCloseTo(-1);
    const right = gradientDirection(90);
    expect(right.x).toBeCloseTo(1);
    expect(right.y).toBeCloseTo(0);
  });
});
