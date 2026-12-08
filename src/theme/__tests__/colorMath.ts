/**
 * Colour maths for the palette tests (ported from the Socinus Bible): WCAG 2.2 contrast, HSL,
 * CIELAB (D65) and CIEDE2000. Not a test file (vitest only collects *.test.ts[x]).
 */

type Rgb = readonly [number, number, number];

export function hexToRgb(hex: string): Rgb {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`Not a #RRGGBB colour: ${hex}`);
  }
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function linear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

// WCAG contrast lives in `../contrast.ts` (shared with the AA check `../contrast.test.ts`).
export { contrast, luminance } from '../contrast';

/** Hue in degrees, saturation and lightness (0 to 1) in the HSL model. */
export function hsl(hex: string): { hue: number; saturation: number; lightness: number } {
  const [r, g, b] = hexToRgb(hex).map((c) => c / 255) as unknown as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  let hue = 0;
  if (delta !== 0) {
    if (max === r) {
      hue = 60 * (((g - b) / delta) % 6);
    } else if (max === g) {
      hue = 60 * ((b - r) / delta + 2);
    } else {
      hue = 60 * ((r - g) / delta + 4);
    }
  }
  return { hue: (hue + 360) % 360, saturation, lightness };
}

export type Lab = readonly [number, number, number];

/** CIELAB, white point D65. */
export function toLab(hex: string): Lab {
  const [r, g, b] = hexToRgb(hex).map(linear) as unknown as Rgb;
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** Chroma C* and hue angle h in degrees. */
export function chromaAndHue(lab: Lab): { chroma: number; hue: number } {
  const [, a, b] = lab;
  return { chroma: Math.hypot(a, b), hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}

const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Colour difference CIEDE2000 (Sharma, Wu, Dalal 2005). */
export function deltaE2000(first: Lab, second: Lab): number {
  const [l1, a1, b1] = first;
  const [l2, a2, b2] = second;
  const meanChroma = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(meanChroma ** 7 / (meanChroma ** 7 + 25 ** 7)));
  const a1p = (1 + g) * a1;
  const a2p = (1 + g) * a2;
  const c1p = Math.hypot(a1p, b1);
  const c2p = Math.hypot(a2p, b2);
  const hueOf = (a: number, b: number) =>
    a === 0 && b === 0 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  const h1p = hueOf(a1p, b1);
  const h2p = hueOf(a2p, b2);

  const deltaL = l2 - l1;
  const deltaC = c2p - c1p;
  let deltaHue = 0;
  if (c1p * c2p !== 0) {
    deltaHue = h2p - h1p;
    if (deltaHue > 180) {
      deltaHue -= 360;
    } else if (deltaHue < -180) {
      deltaHue += 360;
    }
  }
  const deltaH = 2 * Math.sqrt(c1p * c2p) * Math.sin(rad(deltaHue / 2));

  const meanL = (l1 + l2) / 2;
  const meanC = (c1p + c2p) / 2;
  let meanHue = h1p + h2p;
  if (c1p * c2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) {
      meanHue = (h1p + h2p) / 2;
    } else {
      meanHue = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
    }
  }
  const t =
    1 -
    0.17 * Math.cos(rad(meanHue - 30)) +
    0.24 * Math.cos(rad(2 * meanHue)) +
    0.32 * Math.cos(rad(3 * meanHue + 6)) -
    0.2 * Math.cos(rad(4 * meanHue - 63));
  const deltaTheta = 30 * Math.exp(-(((meanHue - 275) / 25) ** 2));
  const rc = 2 * Math.sqrt(meanC ** 7 / (meanC ** 7 + 25 ** 7));
  const sl = 1 + (0.015 * (meanL - 50) ** 2) / Math.sqrt(20 + (meanL - 50) ** 2);
  const sc = 1 + 0.045 * meanC;
  const sh = 1 + 0.015 * meanC * t;
  const rt = -Math.sin(rad(2 * deltaTheta)) * rc;
  return Math.sqrt(
    (deltaL / sl) ** 2 + (deltaC / sc) ** 2 + (deltaH / sh) ** 2 + rt * (deltaC / sc) * (deltaH / sh)
  );
}
