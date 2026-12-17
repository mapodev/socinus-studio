/**
 * Vector PDF of a deck: the slides are laid out here exactly as on screen, then sent to Rust as
 * drawing operations with resolved colours (`src-tauri/src/pdf/slides.rs`); Typst sets the lines
 * with the embedded fonts. Optional handouts with 2, 4 or 6 slides per A4 page and note lines.
 */
import type { Slide, SlideFormat } from './deck';
import type { DrawOp, LayoutLabels, SlideLayout } from './layout';
import type { SlideTheme } from './themes';

export type HandoutLayout = 0 | 2 | 4 | 6;
export const HANDOUT_LAYOUTS: readonly HandoutLayout[] = [2, 4, 6];

export type PdfOp =
  | { t: 'r'; x: number; y: number; w: number; h: number; c: string }
  | { t: 't'; x: number; y: number; s: string; f: string; w: number; z: number; i: boolean; k: number; c: string; a: 'l' | 'r' | 'c'; rtl: boolean; rot: number };

export interface SlidesPdfDoc {
  title: string;
  lang: string;
  format: SlideFormat;
  handout: HandoutLayout;
  slides: { ops: PdfOp[] }[];
}

const round = (v: number) => Math.round(v * 100) / 100;

/** Drawing operations with the theme's colours (hex) instead of colour roles. */
export function pdfOps(ops: readonly DrawOp[], theme: SlideTheme): PdfOp[] {
  return ops.map((op): PdfOp => {
    const c = theme.colors[op.color];
    if (op.t === 'rect') return { t: 'r', x: round(op.x), y: round(op.y), w: round(op.w), h: round(op.h), c };
    return {
      t: 't',
      x: round(op.x),
      y: round(op.y),
      s: op.text,
      f: op.font.family,
      w: op.font.weight,
      z: round(op.font.size),
      i: op.font.italic === true,
      k: round((op.font.tracking ?? 0) * 1000) / 1000,
      c,
      a: op.align === 'right' ? 'r' : op.align === 'center' ? 'c' : 'l',
      rtl: op.rtl === true,
      rot: op.rotate ? round((op.rotate * 180) / Math.PI) : 0,
    };
  });
}

/**
 * The PDF document of a deck's slides (already filtered by the export guard). `layout` lays a
 * slide out in `opts.format` with `opts.theme` and `opts.labels`; the app passes the cached
 * layouts of the canvas (`render.cachedLayout`), so slides already shown are not fitted again.
 */
export function deckPdfDocument(
  slides: readonly Slide[],
  opts: { title: string; lang: string; format: SlideFormat; handout: HandoutLayout; theme: SlideTheme; labels: LayoutLabels },
  layout: (slide: Slide) => SlideLayout,
): SlidesPdfDoc {
  return {
    title: opts.title,
    lang: opts.lang,
    format: opts.format,
    handout: opts.handout,
    slides: slides.map((s) => ({ ops: pdfOps(layout(s).ops, opts.theme) })),
  };
}
