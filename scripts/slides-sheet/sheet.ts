/**
 * QA sheets of the portrait (9:16) slide layout (docs/livestream/PLAN.md §13.5, package S2): every
 * sample and limit slide of `src/panels/slides/testing/samples.ts` in every theme, painted by the
 * app's own `drawSlide` with the bundled fonts in the browser engine `run.mjs` starts. Dev tool,
 * not part of the app bundle; the PNGs go to the runner (`window.__sheets`, data URLs).
 *
 * - `portrait-sheet`: the sample slides (every kind) × the eight themes;
 * - `portrait-limits`: the limit slides × the eight themes;
 * - `portrait-zones`: the sample slides with the covered platform zones tinted (TikTok red, the
 *   Shorts edge dashed);
 * - `portrait-colourways`: the Socinus theme in its four colourways;
 * - `tiles/<theme>-<nn>-<kind>`: each slide at half size, to judge type and spacing.
 */
import '../../src/theme/fonts.css';
import { SLIDE_STYLES, type Slide, type SlideStyle } from '../../src/panels/slides/deck';
import { FORMAT_SIZE } from '../../src/panels/slides/layout';
import { drawSlide, slideFontsReady } from '../../src/panels/slides/render';
import { LABELS, limitSlides, sampleSlides } from '../../src/panels/slides/testing/samples';
import { THEME_IDS, type ThemeId } from '../../src/panels/slides/themes';
import { insetRect, PLATFORM_ZONES } from '../../src/live/scene/snap';

declare global {
  interface Window {
    __sheets?: Record<string, string>;
    __sheetsDone?: boolean;
    __sheetsError?: string;
  }
}

const log = document.getElementById('log') as HTMLElement;
const BASE = FORMAT_SIZE['9:16'];
const INK = '#1b1b1f';
const PAPER = '#f4f3ef';

interface Column {
  theme: ThemeId;
  style: SlideStyle;
  label: string;
}

const THEME_COLUMNS: Column[] = THEME_IDS.map((theme) => ({ theme, style: 'paper', label: theme }));
const COLOURWAYS: Column[] = SLIDE_STYLES.map((style) => ({ theme: 'socinus', style, label: `socinus/${style}` }));

/** One slide at full base size. */
function paint(slide: Slide, col: Column): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = BASE.width;
  c.height = BASE.height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('canvas');
  drawSlide(ctx, slide, { style: col.style, theme: col.theme, format: '9:16', labels: LABELS }, BASE.width, BASE.height);
  return c;
}

/** Covered platform zones over a tile: TikTok's tinted, the edge of Shorts' safe region dashed. */
function zones(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void {
  const size = { w: BASE.width, h: BASE.height };
  const tiktok = PLATFORM_ZONES.find((z) => z.id === 'tiktok');
  const shorts = PLATFORM_ZONES.find((z) => z.id === 'shorts');
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  if (tiktok) {
    const r = insetRect(size, tiktok.covered);
    ctx.fillStyle = 'rgba(230, 30, 70, 0.28)';
    ctx.beginPath();
    ctx.rect(0, 0, size.w, size.h);
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.fill('evenodd');
  }
  if (shorts) {
    const r = insetRect(size, shorts.covered);
    ctx.strokeStyle = 'rgba(20, 90, 230, 0.9)';
    ctx.lineWidth = 4;
    ctx.setLineDash([18, 12]);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  }
  ctx.restore();
}

/** A grid: one row per slide, one column per theme or colourway, with headers. */
function grid(slides: Slide[], cols: Column[], scale: number, withZones: boolean): HTMLCanvasElement {
  const tw = Math.round(BASE.width * scale);
  const th = Math.round(BASE.height * scale);
  const gap = 16;
  const head = 44;
  const side = 150;
  const c = document.createElement('canvas');
  c.width = side + cols.length * (tw + gap) + gap;
  c.height = head + slides.length * (th + gap) + gap;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = INK;
  ctx.font = '600 20px "Inter Text", system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  cols.forEach((col, i) => ctx.fillText(col.label, side + i * (tw + gap), head / 2));
  ctx.imageSmoothingQuality = 'high';
  slides.forEach((slide, r) => {
    const y = head + r * (th + gap);
    ctx.fillStyle = INK;
    ctx.font = '500 18px "Inter Text", system-ui, sans-serif';
    ctx.fillText(slide.kind, 12, y + 20);
    ctx.fillStyle = '#6b6b70';
    ctx.fillText(slide.id, 12, y + 44);
    cols.forEach((col, i) => {
      const x = side + i * (tw + gap);
      ctx.drawImage(paint(slide, col), x, y, tw, th);
      if (withZones) zones(ctx, x, y, scale);
    });
  });
  return c;
}

const sheets: Record<string, string> = {};

async function run(): Promise<void> {
  await slideFontsReady();
  await document.fonts.ready;
  const samples = sampleSlides();
  const limits = limitSlides();
  sheets['portrait-sheet'] = grid(samples, THEME_COLUMNS, 0.2, false).toDataURL('image/png');
  log.textContent = 'sheet';
  sheets['portrait-limits'] = grid(limits, THEME_COLUMNS, 0.2, false).toDataURL('image/png');
  sheets['portrait-zones'] = grid(samples, THEME_COLUMNS, 0.2, true).toDataURL('image/png');
  sheets['portrait-colourways'] = grid(samples, COLOURWAYS, 0.2, false).toDataURL('image/png');
  log.textContent = 'tiles';
  const half = document.createElement('canvas');
  half.width = BASE.width / 2;
  half.height = BASE.height / 2;
  const hctx = half.getContext('2d');
  if (!hctx) throw new Error('canvas');
  hctx.imageSmoothingQuality = 'high';
  for (const col of THEME_COLUMNS) {
    [...samples, ...limits].forEach((slide, i) => {
      hctx.clearRect(0, 0, half.width, half.height);
      hctx.drawImage(paint(slide, col), 0, 0, half.width, half.height);
      sheets[`tiles/${col.theme}-${String(i + 1).padStart(2, '0')}-${slide.kind}`] = half.toDataURL('image/png');
    });
  }
}

run().then(
  () => {
    window.__sheets = sheets;
    window.__sheetsDone = true;
    log.textContent = `done: ${Object.keys(sheets).length} images`;
  },
  (e: unknown) => {
    window.__sheetsError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    log.textContent = window.__sheetsError;
  },
);
