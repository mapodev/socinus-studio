/**
 * Shared ground of the picture-source painters (1.0.0 package D, `pictures.ts`): what a painter
 * gets, where its bitmaps go, the paint budget, and a one-at-a-time paint loop.
 */
import type { LiveMediaItem } from '../../ipc/api';
import type { ItemLayout, Source, TextFont } from '../scene/model';
import type { Size } from '../scene/transform';

/** Largest bitmap painted or decoded here (a 4K frame). */
export const MAX_PAINT_PIXELS = 3840 * 2160;
/** Longest side of any bitmap (WebGL textures and 2D canvases take this everywhere). */
export const MAX_PAINT_SIDE = 4096;
/** Pictures are decoded at least this large, so a small output still crops and zooms well. */
export const MIN_DECODE_SIDE = 1280;

/** What a painter needs besides its source. */
export interface PaintEnv {
  /** Size to paint at: the item's box in the displayed output in output pixels, cropped parts included. */
  box: Size;
  /** Output pixels per base pixel of the displayed format (text sizes are base pixels). */
  scale: number;
  /** Longest side decoded pictures need: the largest side of the active outputs. */
  maxSide: number;
  /** Frame rate of the displayed output (ticker steps). */
  fps: number;
  /** Runs: shown in the program, the scene going out or the preview of studio mode. Slideshows advance and tickers run only then. */
  onAir: boolean;
  /**
   * Shown in the program or the scene going out, not only in the preview of studio mode: countdowns
   * from going on air run and quotes are fetched only then.
   */
  inProgram: boolean;
  /** How often a broadcast, or a recording alone, has started: countdowns from going on air start again with it. */
  starts: number;
  /** The media library by id (pictures that are gone show nothing). */
  media: ReadonlyMap<string, LiveMediaItem>;
}

/** Sends a source's new picture (transferred; `null` empties it), cross-faded over `fadeMs`. */
export type Sink = (bitmap: ImageBitmap | null, fadeMs: number) => void;

export interface Painter<S extends Source = Source> {
  /** The source or its surroundings may have changed: paints when what it shows did. */
  update(source: S, env: PaintEnv): void;
  /** Paints the current picture again (a new engine). */
  repaint(): void;
  dispose(): void;
}

/** Browser services of the painters, replaced in tests. */
export interface PaintDeps {
  canvas: (w: number, h: number) => OffscreenCanvas;
  /** Decodes a picture of the media library, at most `maxSide` on its longer side. */
  decode: (item: LiveMediaItem, maxSide: number) => Promise<ImageBitmap>;
  /** Resolves once `font` (a CSS font) can be drawn. */
  fontReady: (font: string) => Promise<void>;
  /** CSS font family of an app font (`--font-*`). */
  family: (font: TextFont) => string;
  now: () => number;
  random: () => number;
}

/** Reports a picture that could not be shown (once per change of the source). */
export type PaintError = (error: unknown, source: Source, media: LiveMediaItem | null) => void;

/** `size` rounded to whole pixels, each side within 1..`MAX_PAINT_SIDE`, at most `maxPixels` in all (aspect kept). */
export function capSize(size: Size, maxPixels: number = MAX_PAINT_PIXELS): Size {
  let w = Number.isFinite(size.w) && size.w > 0 ? size.w : 1;
  let h = Number.isFinite(size.h) && size.h > 0 ? size.h : 1;
  const k = Math.min(1, MAX_PAINT_SIDE / w, MAX_PAINT_SIDE / h, Math.sqrt(maxPixels / (w * h)));
  w *= k;
  h *= k;
  return { w: Math.max(1, Math.min(MAX_PAINT_SIDE, Math.round(w))), h: Math.max(1, Math.min(MAX_PAINT_SIDE, Math.round(h))) };
}

/**
 * Size of an item's picture in an output: its box, widened by what the crop cuts away (the
 * visible part then maps 1:1 onto the box), within the paint budget.
 */
export function paintBox(layout: ItemLayout, output: Size): Size {
  const cw = Math.max(0.02, 1 - layout.crop.l - layout.crop.r);
  const ch = Math.max(0.02, 1 - layout.crop.t - layout.crop.b);
  return capSize({ w: (layout.w * output.w) / cw, h: (layout.h * output.h) / ch });
}

/** Runs `run` again after it finished when asked meanwhile: one paint at a time, the newest state last. */
export function serial(run: () => Promise<void>): () => void {
  let running = false;
  let again = false;
  const go = async () => {
    running = true;
    try {
      do {
        again = false;
        await run();
      } while (again);
    } finally {
      running = false;
    }
  };
  return () => {
    if (running) again = true;
    else void go();
  };
}
