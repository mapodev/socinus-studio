import { describe, expect, it } from 'vitest';
import {
  boundsOf,
  boxOf,
  canvasToPreview,
  clampCrop,
  containsPoint,
  cornersOf,
  deriveTransform,
  fitViewport,
  fullCanvas,
  normaliseRotation,
  placeSource,
  previewToCanvas,
  rotatePoint,
  toLocal,
  withBox,
  NO_CROP,
  type Transform,
} from './transform';

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);
const FHD = { w: 1920, h: 1080 };
const VERT = { w: 1080, h: 1920 };

describe('rotation', () => {
  it('normalises degrees into [0, 360)', () => {
    expect(normaliseRotation(-90)).toBe(270);
    expect(normaliseRotation(720)).toBe(0);
    expect(Object.is(normaliseRotation(-0), 0)).toBe(true);
    expect(normaliseRotation(Number.NaN)).toBe(0);
  });

  it('turns clockwise on screen (y down)', () => {
    const p = rotatePoint({ x: 10, y: 0 }, { x: 0, y: 0 }, 90);
    close(p.x, 0);
    close(p.y, 10);
  });

  it('gives the corners and bounds of a box turned by 90°', () => {
    const r = { x: 0, y: 0, w: 200, h: 100 };
    const [tl] = cornersOf(r, 90);
    close(tl.x, 150);
    close(tl.y, -50);
    const b = boundsOf(r, 90);
    close(b.x, 50);
    close(b.y, -50);
    close(b.w, 100);
    close(b.h, 200);
  });

  it('maps canvas points into the unrotated box and tests containment', () => {
    const r = { x: 100, y: 100, w: 200, h: 100 };
    const local = toLocal({ x: 200, y: 150 }, r, 45);
    close(local.x, 100);
    close(local.y, 50);
    // A corner of the unrotated box lies outside once the box is turned by 45°.
    expect(containsPoint(r, 0, { x: 101, y: 101 })).toBe(true);
    expect(containsPoint(r, 45, { x: 101, y: 101 })).toBe(false);
    expect(containsPoint(r, 45, { x: 200, y: 150 })).toBe(true);
  });
});

describe('canvas and preview coordinates', () => {
  it('letterboxes the canvas in the preview and maps both ways', () => {
    const vp = fitViewport(FHD, { w: 960, h: 600 });
    close(vp.scale, 0.5);
    close(vp.x, 0);
    close(vp.y, 30);
    const p = canvasToPreview({ x: 1920, y: 1080 }, vp);
    expect(p).toEqual({ x: 960, y: 570 });
    expect(previewToCanvas(p, vp)).toEqual({ x: 1920, y: 1080 });
  });

  it('pillarboxes a 9:16 canvas', () => {
    const vp = fitViewport(VERT, { w: 960, h: 540 });
    close(vp.scale, 540 / 1920);
    close(vp.x, (960 - 1080 * (540 / 1920)) / 2);
    close(vp.y, 0);
  });

  it('converts boxes between fractions and pixels', () => {
    const t: Transform = { ...fullCanvas('fit'), x: 0.25, y: 0.5, w: 0.5, h: 0.25 };
    expect(boxOf(t, FHD)).toEqual({ x: 480, y: 540, w: 960, h: 270 });
    expect(withBox(t, { x: 0, y: 0, w: 960, h: 540 }, FHD)).toMatchObject({ x: 0, y: 0, w: 0.5, h: 0.5 });
  });
});

describe('crop', () => {
  it('keeps every side in range and at least 2 % visible', () => {
    expect(clampCrop({ l: -1, t: 0.2, r: 2, b: Number.NaN })).toEqual({ l: 0, t: 0.2, r: 0.98, b: 0 });
    const c = clampCrop({ l: 0.6, t: 0, r: 0.6, b: 0 });
    close(c.l, 0.49);
    close(c.r, 0.49);
  });
});

describe('fit, fill and stretch', () => {
  const src = { w: 1920, h: 1080 };
  const box = { w: 400, h: 400 };

  it('fit letterboxes inside the box with the whole (cropped) source', () => {
    const p = placeSource(src, NO_CROP, 'fit', box);
    close(p.dst.w, 400);
    close(p.dst.h, 225);
    close(p.dst.y, 87.5);
    expect(p.uv).toEqual({ u0: 0, v0: 0, u1: 1, v1: 1 });
  });

  it('fill covers the box and cuts the overflow centred', () => {
    const p = placeSource(src, NO_CROP, 'fill', box);
    expect(p.dst).toEqual({ x: 0, y: 0, w: 400, h: 400 });
    // 1080 of 1920 columns stay: (1 - 0.5625) / 2 cut from each side.
    close(p.uv.u0, 0.21875);
    close(p.uv.u1, 0.78125);
    close(p.uv.v0, 0);
    close(p.uv.v1, 1);
  });

  it('fill works inside the crop and mirroring swaps u', () => {
    const p = placeSource({ w: 1000, h: 1000 }, { l: 0.1, t: 0, r: 0.1, b: 0.5 }, 'fill', { w: 100, h: 100 }, true);
    // Cropped: 800 × 500 (wider than the square box): keep 500 of 800 columns of the crop.
    const cut = (0.8 * (1 - 500 / 800)) / 2;
    close(p.uv.u0, 0.9 - cut);
    close(p.uv.u1, 0.1 + cut);
    close(p.uv.v0, 0);
    close(p.uv.v1, 0.5);
  });

  it('stretch and an unknown source size use the whole box and the crop as is', () => {
    const crop = { l: 0.1, t: 0.2, r: 0.3, b: 0.1 };
    for (const p of [placeSource(src, crop, 'stretch', box), placeSource({ w: 0, h: 0 }, crop, 'fit', box)]) {
      expect(p.dst).toEqual({ x: 0, y: 0, w: 400, h: 400 });
      close(p.uv.u0, 0.1);
      close(p.uv.u1, 0.7);
      close(p.uv.v0, 0.2);
      close(p.uv.v1, 0.9);
    }
  });
});

describe('layout derivation for another aspect', () => {
  it('keeps a full-frame item full frame', () => {
    const d = deriveTransform(fullCanvas('fill'), FHD, VERT);
    expect(d).toMatchObject({ x: 0, y: 0, w: 1, h: 1, fit: 'fill' });
  });

  it('keeps a full-width lower third full width and scales its height', () => {
    const lt: Transform = { ...fullCanvas('stretch'), y: 0.75, h: 0.2 };
    const d = deriveTransform(lt, FHD, VERT);
    close(d.x, 0);
    close(d.w, 1);
    // 216 px high in 16:9 → × 0.5625 = 121.5 px of 1920.
    close(d.h, 121.5 / 1920);
    // Centre stays at 85 % of the height.
    close(d.y + d.h / 2, 0.85);
  });

  it('scales a corner logo, keeps its pixel aspect and keeps it inside', () => {
    const logo: Transform = { ...fullCanvas('fit'), x: 1700 / 1920, y: 20 / 1080, w: 200 / 1920, h: 200 / 1080 };
    const d = deriveTransform(logo, FHD, VERT);
    const px = boxOf(d, VERT);
    close(px.w, 112.5);
    close(px.h, 112.5);
    expect(px.x + px.w).toBeLessThanOrEqual(1080 + 1e-6);
    expect(px.x).toBeGreaterThanOrEqual(0);
    close(px.x + px.w / 2, (1800 / 1920) * 1080);
  });

  it('keeps rotation, crop and fit', () => {
    const t: Transform = { x: 0.1, y: 0.1, w: 0.2, h: 0.2, rotation: 30, crop: { l: 0.1, t: 0, r: 0, b: 0 }, fit: 'stretch' };
    expect(deriveTransform(t, FHD, VERT)).toMatchObject({ rotation: 30, crop: { l: 0.1, t: 0, r: 0, b: 0 }, fit: 'stretch' });
  });
});
