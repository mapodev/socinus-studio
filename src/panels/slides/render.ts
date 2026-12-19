/**
 * Draws slides on a canvas: the same code paints the thumbnails, the preview, the presentation
 * window and the exported PNG/PDF pages, so all of them look identical. Canvas text also keeps
 * slide text out of the DOM of the presentation window. The Live Studio paints slides with it too
 * (in its window, as bitmaps for the compositor), also in the portrait layout (`format: '9:16'`).
 */
import type { Slide, SlideStyle } from './deck';
import { BLACKOUT_COLOR, FORMAT_SIZE, layoutSlide, type FontSpec, type LayoutFormat, type LayoutLabels, type Measure, type SlideLayout } from './layout';
import { slideTheme, type ThemeId } from './themes';

const FAMILY: Record<FontSpec['family'], string> = {
  display: '"Inter Display", "Inter Text", system-ui, sans-serif',
  text: '"Inter Text", system-ui, sans-serif',
  small: '"Inter Small", "Inter Text", system-ui, sans-serif',
  hebrew: '"Noto Sans Hebrew", "Inter Text", sans-serif',
};

export function cssFont(f: FontSpec): string {
  return `${f.italic ? 'italic ' : ''}${f.weight} ${f.size}px ${FAMILY[f.family]}`;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Canvas letter spacing is not available in every WebView; without it text is set untracked. */
function setTracking(ctx: Ctx, f: FontSpec): void {
  if ('letterSpacing' in ctx) (ctx as { letterSpacing: string }).letterSpacing = `${((f.tracking ?? 0) * f.size).toFixed(2)}px`;
}

let measureCtx: Ctx | null = null;

/** Measures with a shared offscreen context (same fonts and tracking as drawing). */
export const canvasMeasure: Measure = (text, font) => {
  if (!measureCtx) {
    const c = document.createElement('canvas');
    measureCtx = c.getContext('2d');
  }
  const ctx = measureCtx;
  if (!ctx) return text.length * font.size * 0.5;
  ctx.font = cssFont(font);
  setTracking(ctx, font);
  return ctx.measureText(text).width;
};

const FONTS_TO_LOAD = [
  '600 40px "Inter Display"',
  '700 40px "Inter Display"',
  '400 40px "Inter Text"',
  'italic 400 40px "Inter Text"',
  '500 40px "Inter Text"',
  '600 40px "Inter Text"',
  '600 40px "Inter Small"',
  '500 40px "Noto Sans Hebrew"',
];

let fontsReady: Promise<void> | null = null;
/** Bumped when the fonts have loaded: layouts measured with fallback fonts are laid out again. */
let fontEpoch = 0;

/** Resolves once the bundled fonts are loaded (canvas does not wait for them by itself). */
export function slideFontsReady(): Promise<void> {
  if (!fontsReady) {
    fontsReady = Promise.all(FONTS_TO_LOAD.map((f) => document.fonts.load(f, 'Aaא'))).then(
      () => void fontEpoch++,
      () => void fontEpoch++,
    );
  }
  return fontsReady;
}

/**
 * Layouts by slide object: laying out fits the text by trying every size step and measuring every
 * word, but the result (in base pixels) does not depend on the canvas size. A resize, a repaint or
 * the same slide in the list, preview and presenter view reuses it; an edited slide is a new object
 * and is laid out again. A few designs are kept per slide, so a slide painted for 16:9 and 9:16
 * outputs at once (Live Studio) is not laid out again on every repaint.
 */
const layouts = new WeakMap<Slide, Map<string, SlideLayout>>();
const LAYOUTS_PER_SLIDE = 4;
const BLANK: Slide = { id: '', kind: 'blank', notes: '' };

function layoutKey(opts: DrawOptions): string {
  const l = opts.labels;
  return `${fontEpoch}|${opts.format}|${opts.theme ?? ''}|${opts.style}|${l.wordmark}|${l.wordStudy}|${l.quotePending}`;
}

/** The layout of `slide` (`null`: the empty ground at the end of a deck), cached per slide. */
export function cachedLayout(slide: Slide | null, opts: DrawOptions): SlideLayout {
  const key = layoutKey(opts);
  const target = slide ?? BLANK;
  let byKey = layouts.get(target);
  const hit = byKey?.get(key);
  if (hit) return hit;
  const theme = slideTheme(opts.theme, opts.style);
  const layout = slide
    ? layoutSlide(slide, opts.format, opts.labels, canvasMeasure, theme)
    : layoutSlide(BLANK, opts.format, { ...opts.labels, wordmark: '' }, canvasMeasure, theme);
  if (!byKey) {
    byKey = new Map();
    layouts.set(target, byKey);
  }
  // The oldest design goes first (a Map keeps insertion order).
  if (byKey.size >= LAYOUTS_PER_SLIDE) byKey.delete(byKey.keys().next().value as string);
  byKey.set(key, layout);
  return layout;
}

export interface DrawOptions {
  style: SlideStyle;
  /** Deck theme; missing = Socinus. */
  theme?: ThemeId;
  /** The deck's format, or `'9:16'` for the portrait layout of the same slide (Live Studio). */
  format: LayoutFormat;
  labels: LayoutLabels;
  /** Black screen instead of the slide. */
  blackout?: boolean;
}

/**
 * Draws `slide` into a rectangle of the context (device pixels), letterboxed to `opts.format`.
 * `null` draws an empty ground (end of the deck).
 */
export function drawSlide(ctx: Ctx, slide: Slide | null, opts: DrawOptions, width: number, height: number): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = BLACKOUT_COLOR;
  ctx.fillRect(0, 0, width, height);
  if (opts.blackout) {
    ctx.restore();
    return;
  }
  const base = FORMAT_SIZE[opts.format];
  const scale = Math.min(width / base.width, height / base.height);
  const ox = (width - base.width * scale) / 2;
  const oy = (height - base.height * scale) / 2;
  ctx.setTransform(scale, 0, 0, scale, ox, oy);
  const colors = slideTheme(opts.theme, opts.style).colors;
  const layout = cachedLayout(slide, opts);
  for (const op of layout.ops) {
    if (op.t === 'rect') {
      ctx.fillStyle = colors[op.color];
      ctx.fillRect(op.x, op.y, op.w, op.h);
      continue;
    }
    ctx.save();
    ctx.font = cssFont(op.font);
    setTracking(ctx, op.font);
    ctx.fillStyle = colors[op.color];
    ctx.textBaseline = 'alphabetic';
    ctx.direction = op.rtl ? 'rtl' : 'ltr';
    ctx.textAlign = op.align;
    if (op.rotate) {
      ctx.translate(op.x, op.y);
      ctx.rotate(op.rotate);
      ctx.fillText(op.text, 0, 0);
    } else {
      ctx.fillText(op.text, op.x, op.y);
    }
    ctx.restore();
  }
  ctx.restore();
}

/** Sizes a canvas to its CSS box times the device pixel ratio and draws the slide. */
export function paintCanvas(canvas: HTMLCanvasElement, slide: Slide | null, opts: DrawOptions): void {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) drawSlide(ctx, slide, opts, w, h);
}

/** Renders a slide as PNG at the full base size of its format (1920×1080, 1440×1080 or 1080×1920). */
export async function slidePng(slide: Slide, opts: DrawOptions): Promise<Uint8Array> {
  const { width, height } = FORMAT_SIZE[opts.format];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  drawSlide(ctx, slide, opts, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('png');
  return new Uint8Array(await blob.arrayBuffer());
}
