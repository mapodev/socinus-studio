/**
 * Numbers of the video filters (package O): the colour correction matrix in OBS's order, the key
 * colours, gamma, blur taps, mask placement, scroll offsets, and the resolved chain the worker gets.
 */
import { describe, expect, it } from 'vitest';
import {
  applyMatrix,
  blurTaps,
  chromaOf,
  composeMatrix,
  correctionMatrix,
  gammaExponent,
  hexRgb,
  IDENTITY_MATRIX,
  isIdentity,
  maskRect,
  MAX_BLUR_TAPS,
  scrollOffset,
  workerFilters,
} from './maths';
import { newVideoFilter, type VideoFilter } from './model';

const close = (a: readonly number[], b: readonly number[], digits = 5) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, digits));
const neutral = { brightness: 0, contrast: 0, saturation: 0, hue: 0 };

describe('colour correction', () => {
  it('is the identity at its defaults', () => {
    expect(isIdentity(correctionMatrix(neutral))).toBe(true);
    expect(gammaExponent(0)).toBe(1);
  });

  it('adds brightness, scales contrast around mid grey, mixes saturation with the luma', () => {
    close(applyMatrix(correctionMatrix({ ...neutral, brightness: 0.25 }), [0.1, 0.5, 0.9]), [0.35, 0.75, 1.15]);
    // Contrast +1 doubles the distance from 0.5.
    close(applyMatrix(correctionMatrix({ ...neutral, contrast: 1 }), [0.25, 0.5, 0.75]), [0, 0.5, 1]);
    // Saturation −1 leaves the Rec. 601 luma, the same on every channel.
    const grey = applyMatrix(correctionMatrix({ ...neutral, saturation: -1 }), [1, 0, 0]);
    close(grey, [0.299, 0.299, 0.299]);
    // Saturation never changes a grey.
    close(applyMatrix(correctionMatrix({ ...neutral, saturation: 3 }), [0.4, 0.4, 0.4]), [0.4, 0.4, 0.4]);
  });

  it('rotates hue around the grey axis (red to green at 120°), keeping greys', () => {
    close(applyMatrix(correctionMatrix({ ...neutral, hue: 120 }), [1, 0, 0]), [0, 1, 0]);
    close(applyMatrix(correctionMatrix({ ...neutral, hue: -120 }), [1, 0, 0]), [0, 0, 1]);
    close(applyMatrix(correctionMatrix({ ...neutral, hue: 77 }), [0.3, 0.3, 0.3]), [0.3, 0.3, 0.3]);
  });

  it('applies brightness before contrast (OBS order)', () => {
    const m = correctionMatrix({ ...neutral, brightness: 0.1, contrast: 1 });
    // (0.5 + 0.1 − 0.5) · 2 + 0.5
    close(applyMatrix(m, [0.5, 0.5, 0.5]), [0.7, 0.7, 0.7]);
    // composeMatrix(a, b) applies b first.
    const add: number[] = [1, 0, 0, 0.1, 0, 1, 0, 0.1, 0, 0, 1, 0.1];
    const double: number[] = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0];
    close(applyMatrix(composeMatrix(double, add), [0, 0, 0]), [0.2, 0.2, 0.2]);
    close(applyMatrix(composeMatrix(add, double), [0, 0, 0]), [0.1, 0.1, 0.1]);
    expect(composeMatrix(IDENTITY_MATRIX, add)).toEqual(add);
  });

  it('turns OBS gamma into an exponent: positive brightens, negative darkens', () => {
    expect(gammaExponent(1)).toBe(0.5);
    expect(gammaExponent(3)).toBe(0.25);
    expect(gammaExponent(-1)).toBe(2);
    expect(gammaExponent(-3)).toBe(4);
  });
});

describe('keys', () => {
  it('reads colours and converts the key to BT.709 Cb/Cr', () => {
    expect(hexRgb('#ff8000')).toEqual([1, 128 / 255, 0]);
    expect(hexRgb('#00ff00cc')).toEqual([0, 1, 0]);
    expect(hexRgb('green')).toEqual([0, 0, 0]);
    close(chromaOf([0.5, 0.5, 0.5]), [0.501961 - 0.000000, 0.501961], 4);
    const [cb, cr] = chromaOf([0, 1, 0]);
    expect(cb).toBeLessThan(0.2);
    expect(cr).toBeLessThan(0.15);
  });
});

describe('blur, mask and scroll geometry', () => {
  it('spreads a blur over at most the tap limit', () => {
    expect(blurTaps(0)).toBeNull();
    expect(blurTaps(0.4)).toBeNull();
    expect(blurTaps(3)).toEqual({ taps: 3, step: 1, sigma: 1.5 });
    const wide = blurTaps(64)!;
    expect(wide.taps).toBe(MAX_BLUR_TAPS);
    expect(wide.step * wide.taps).toBeCloseTo(64);
  });

  it('fits a mask picture inside its source unless stretched', () => {
    expect(maskRect(1920, 1080, 500, 500, true)).toEqual([0, 0, 1, 1]);
    // A square on 16:9: full height, centred.
    close(maskRect(1920, 1080, 500, 500, false), [(1 - 1080 / 1920) / 2, 0, 1080 / 1920, 1]);
    // A wide strip on a square: full width.
    close(maskRect(1000, 1000, 400, 100, false), [0, 0.375, 1, 0.25]);
    expect(maskRect(0, 0, 10, 10, false)).toEqual([0, 0, 1, 1]);
  });

  it('offsets a scroll in texture units, wrapped when it loops', () => {
    close(scrollOffset(100, 0, 1, 400, 200, true), [0.25, 0]);
    close(scrollOffset(100, -50, 5, 400, 200, true), [0.25, 0.75]);
    close(scrollOffset(100, 0, 5, 400, 200, false), [1.25, 0]);
    // A long show stays within 0..1 (no precision loss).
    const [x] = scrollOffset(333, 0, 86_400, 1920, 1080, true);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThan(1);
    expect(scrollOffset(100, 100, 1, 0, 0, true)).toEqual([0, 0]);
  });
});

describe('workerFilters', () => {
  it('keeps only filters that change something, in order, in shader units', () => {
    const list: VideoFilter[] = [
      newVideoFilter('correction', 'neutral'),
      { ...newVideoFilter('correction', 'warm'), hue: 10, gamma: 1 } as VideoFilter,
      { ...newVideoFilter('blur', 'off'), on: false } as VideoFilter,
      { ...newVideoFilter('blur', 'tiny'), radius: 0.2 } as VideoFilter,
      newVideoFilter('chromaKey', 'key'),
      newVideoFilter('lut', 'no-file'),
      { ...newVideoFilter('lut', 'lut'), mediaId: 'cube' } as VideoFilter,
      { ...newVideoFilter('lut', 'none'), mediaId: 'cube', amount: 0 } as VideoFilter,
      { ...newVideoFilter('mask', 'mask'), mediaId: 'pic', mode: 'luma' } as VideoFilter,
      { ...newVideoFilter('scroll', 'still'), speedX: 0 } as VideoFilter,
      newVideoFilter('scroll', 'scroll'),
      { ...newVideoFilter('sharpen', 'flat'), amount: 0 } as VideoFilter,
      newVideoFilter('colourKey', 'ck'),
    ];
    const out = workerFilters(list);
    expect(out.map((f) => f.kind)).toEqual(['correction', 'chromaKey', 'lut', 'mask', 'scroll', 'colourKey']);
    expect(out[0]).toMatchObject({ kind: 'correction', gamma: 0.5, opacity: 1 });
    expect(out[1]).toMatchObject({ kind: 'chromaKey', similarity: 0.4, smoothness: 0.08, spill: 0.1 });
    expect(out[2]).toEqual({ kind: 'lut', lut: 'cube', amount: 1 });
    expect(out[3]).toEqual({ kind: 'mask', image: 'pic', mode: 'luma', opacity: 1, stretch: false });
    expect(out[4]).toEqual({ kind: 'scroll', speedX: 100, speedY: 0, loop: true });
    expect(out[5]).toMatchObject({ kind: 'colourKey', key: [0, 1, 0], similarity: 0.08, smoothness: 0.05 });
  });

  it('keeps a correction that only changes the opacity', () => {
    expect(workerFilters([{ ...newVideoFilter('correction', 'o'), opacity: 0.5 } as VideoFilter])).toHaveLength(1);
  });
});
