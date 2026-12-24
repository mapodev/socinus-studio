/**
 * Picture sources of the Live Studio (1.0.0 package D): image, slideshow, painted colour and text
 * sources are painted in the window (app fonts, decoded media) and reach the compositor as bitmaps
 * (`sourceBitmap` of protocol v2, `LiveEngine.sourceBitmap`).
 *
 * One painter per such source that a scene uses. A painter paints only when what it shows changed
 * (its source, the size of the item's box, the media library) or the engine is new (a new worker
 * starts empty); slideshows and tickers also on their own clock, and only while their scene is on
 * air (or going out in a transition, or in the preview of studio mode: package I).
 *
 * Sizes: text, painted gradients and the provided kinds (cards, slides …) are painted once per
 * painted format (package SW: the active formats and the one shown in the editor, `paintedFormats`)
 * at the item's box in that format's output (output pixels, so text is sharp at every encoded
 * size and each format gets its own layout), and sent with that format; pictures (image,
 * slideshow) are decoded once, at most at the largest active output side, and every format shows
 * them fitted. Every bitmap stays within `MAX_PAINT_PIXELS`.
 */
import { liveMediaUrl, type LiveMediaItem } from '../../ipc/api';
import { activeFormats, layoutFor, type CanvasFormat, type ItemLayout, type LiveShow, type Scene, type SceneItem, type Source, type SourceKind, type TextFont } from '../scene/model';
import type { LiveState, LiveStore } from '../store';
import { cuedSceneId, runningSceneIds } from '../studio';
import { colourPainter, isPaintedColour } from './colour';
import { capSize, MAX_PAINT_PIXELS, MAX_PAINT_SIDE, MIN_DECODE_SIDE, paintBox, type PaintDeps, type PaintEnv, type Painter, type PaintError, type Sink } from './paint';
import { imagePainter } from './image';
import { slideshowPainter, type SlideshowPainter } from './slideshow';
import { textPainter } from './text';
import { paintedFormats } from './verse';

/** Whether a source is painted here (a colour only when the worker cannot draw it; provided kinds always). */
export function isPicture(source: Source): boolean {
  return source.kind === 'image' || source.kind === 'slideshow' || source.kind === 'text' || (source.kind === 'colour' && isPaintedColour(source)) || provided.has(source.kind);
}

// ---------------------------------------------------------------------------------------------
// Provided painters (docs/livestream/PLAN.md §13.3, package S3).

/**
 * Surroundings of a painter that paints for one format (package SW: text, painted colours and the
 * provided kinds): D's, plus the canvas format painted for and the item's box in it. One painter
 * runs per painted format (`paintedFormats`).
 */
export interface ProvidedPaintEnv extends PaintEnv {
  format: CanvasFormat;
  /** The item's layout in `format` (fractions of its canvas). */
  layout: ItemLayout;
  /** Output pixels per pixel of a 1080p frame (the output's shorter side / 1080). */
  unit: number;
}

/** What a provided painter is made with: its window's store (for its own state), its sink and services. */
export interface PainterContext {
  store: LiveStore;
  sink: Sink;
  deps: PaintDeps;
  /** Reports a picture that could not be shown (the Sources panel's message line). */
  onError: (e: unknown) => void;
}

export interface ProvidedPainter {
  /** The source or its surroundings may have changed: paints when what it shows did. */
  update(source: Source, env: ProvidedPaintEnv): void;
  /** Sends the current picture again (a new engine). */
  repaint(): void;
  dispose(): void;
}

export type PainterFactory = (ctx: PainterContext) => ProvidedPainter;

const provided = new Map<SourceKind, PainterFactory>();

/**
 * Paints the sources of `kind` with painters `make` makes (one per source a scene uses; `null`
 * removes the kind). Call at module load of the providing package: S3 `card`, S5 `slide`. The kind
 * must be one of `SOURCE_KINDS` whose worker feed is a bitmap (`feed.ts`).
 */
export function providePainter(kind: SourceKind, make: PainterFactory | null): void {
  if (make) provided.set(kind, make);
  else provided.delete(kind);
}

/**
 * Whether a painted source is painted once per painted format (package SW): what is painted at its
 * item's box (text, painted colours, the provided kinds). Images and slideshows are decoded once
 * and fitted into every format's box.
 */
export function paintsPerFormat(source: Source): boolean {
  return source.kind === 'text' || (source.kind === 'colour' && isPaintedColour(source)) || provided.has(source.kind);
}

/** Longest side pictures are decoded at: the largest side of the active outputs (at least `MIN_DECODE_SIDE`). */
function decodeSide(show: LiveShow): number {
  const active = activeFormats(show);
  const formats = active.length ? active : show.formats.slice(0, 1);
  return Math.min(MAX_PAINT_SIDE, Math.max(MIN_DECODE_SIDE, ...formats.map((f) => Math.max(f.output.w, f.output.h))));
}

/**
 * Paint surroundings, per format of `formats` (`paintedFormats`), of every source a scene uses
 * that is painted per format (`paintsPerFormat`; pure): source id → format id → surroundings.
 * `outgoing`: the scene going out while a transition runs (it keeps running until it is gone);
 * `starts`: how often a broadcast or a recording alone has started.
 */
export function formatEnvs(
  show: LiveShow,
  media: ReadonlyMap<string, LiveMediaItem>,
  formats: readonly CanvasFormat[],
  outgoing: LiveState['outgoing'] = null,
  starts = 0,
): Map<string, Map<string, ProvidedPaintEnv>> {
  const out = new Map<string, Map<string, ProvidedPaintEnv>>();
  if (formats.length === 0) return out;
  const program = show.scenes.find((s) => s.id === show.programSceneId) ?? show.scenes[0];
  const { inProgram, onAir } = runningSources(show, program, outgoing);
  const items = itemsBySource(show, program);
  const maxSide = decodeSide(show);
  for (const source of show.sources) {
    const item = items.get(source.id);
    if (!item || !isPicture(source) || !paintsPerFormat(source)) continue;
    const perFormat = new Map<string, ProvidedPaintEnv>();
    for (const format of formats) {
      const layout = layoutFor(item, format, show.formats);
      perFormat.set(format.id, {
        box: paintBox(layout, format.output),
        scale: format.output.w / format.base.w,
        maxSide,
        fps: format.fps,
        onAir: onAir.has(source.id),
        inProgram: inProgram.has(source.id),
        starts,
        media,
        format,
        layout,
        unit: Math.min(format.output.w, format.output.h) / 1080,
      });
    }
    out.set(source.id, perFormat);
  }
  return out;
}

/**
 * Sources visible in the program and the scene going out (`inProgram`), and those with the ones of
 * the preview of studio mode (`onAir`: they run — slideshows, tickers).
 */
function runningSources(show: LiveShow, program: Scene | undefined, outgoing: LiveState['outgoing']): { inProgram: Set<string>; onAir: Set<string> } {
  const visibleIn = (scenes: readonly (Scene | undefined)[]) => scenes.flatMap((scene) => scene?.items.filter((i) => i.visible).map((i) => i.sourceId) ?? []);
  const running = runningSceneIds(show, outgoing);
  const cued = cuedSceneId(show);
  const inProgram = new Set(visibleIn([program, ...show.scenes.filter((s) => running.includes(s.id))]));
  return { inProgram, onAir: new Set([...inProgram, ...visibleIn(show.scenes.filter((s) => s.id === cued))]) };
}

/** The item that decides how a source is painted: its first in the scene on air, else its first anywhere. */
function itemsBySource(show: LiveShow, program: Scene | undefined): Map<string, SceneItem> {
  const out = new Map<string, SceneItem>();
  const add = (scene: Scene) => {
    for (const item of scene.items) if (!out.has(item.sourceId)) out.set(item.sourceId, item);
  };
  if (program) add(program);
  for (const scene of show.scenes) if (scene !== program) add(scene);
  return out;
}

/**
 * Paint surroundings of every picture a scene uses that is painted once for every format (images
 * and slideshows; `formatEnvs` has the others), in the first active format (pure; the runner adds
 * the media). `outgoing`: the scene going out while a transition runs (it keeps running until it
 * is gone); `starts`: how often a broadcast or a recording alone has started.
 */
export function paintEnvs(show: LiveShow, media: ReadonlyMap<string, LiveMediaItem>, outgoing: LiveState['outgoing'] = null, starts = 0): Map<string, PaintEnv> {
  const format = activeFormats(show)[0] ?? show.formats[0];
  const out = new Map<string, PaintEnv>();
  if (!format) return out;
  const program = show.scenes.find((s) => s.id === show.programSceneId) ?? show.scenes[0];
  const { inProgram, onAir } = runningSources(show, program, outgoing);
  const items = itemsBySource(show, program);
  const maxSide = decodeSide(show);
  for (const source of show.sources) {
    const item = items.get(source.id);
    if (!item || !isPicture(source) || paintsPerFormat(source)) continue;
    out.set(source.id, {
      box: paintBox(layoutFor(item, format, show.formats), format.output),
      scale: format.output.w / format.base.w,
      maxSide,
      fps: format.fps,
      onAir: onAir.has(source.id),
      inProgram: inProgram.has(source.id),
      starts,
      media,
    });
  }
  return out;
}

/** Kind of painter a source needs ('' = none). */
const painterKind = (s: Source) => (isPicture(s) ? s.kind : '');

/** Key of a painter: the source id, with the format for one painted per format. */
const painterKey = (id: string, format: string | null) => (format === null ? id : `${id}\u0000${format}`);

function makePainter(source: Source, sink: Sink, deps: PaintDeps, onError: PaintError): Painter | null {
  switch (source.kind) {
    case 'image':
      return imagePainter(sink, deps, (e, media) => onError(e, source, media)) as Painter;
    case 'slideshow':
      return slideshowPainter(sink, deps, (e, media) => onError(e, source, media)) as Painter;
    case 'text':
      return textPainter(sink, deps, (e) => onError(e, source, null)) as Painter;
    case 'colour':
      return colourPainter(sink, deps) as Painter;
    default:
      return null;
  }
}

/** A painter for a source: D's own kinds, else a provided one. */
function painterFor(store: LiveStore, source: Source, sink: Sink, deps: PaintDeps, onError: PaintError): Painter | ProvidedPainter | null {
  const make = provided.get(source.kind);
  if (make) return make({ store, sink, deps, onError: (e) => onError(e, source, null) });
  return makePainter(source, sink, deps, onError);
}

/** The viewers see the program from now on: the broadcast is on air, or a recording alone runs. */
function justStarted(s: LiveState, prev: LiveState): boolean {
  if (s.phase === 'live') return prev.phase === 'starting';
  return s.phase === 'recording' && s.recording?.step === 'on' && prev.recording?.step === 'starting';
}

export interface PictureSources {
  /** Next (+1) or previous (−1) picture of a slideshow; false when it has no painter. */
  step: (sourceId: string, delta: 1 | -1) => boolean;
  dispose: () => void;
}

/**
 * Starts painting the picture sources of the studio's show into its engine (one runner per studio
 * window). Store changes are handled after the other listeners of the same change, so the engine
 * has declared a new source before its first picture arrives.
 */
export function startPictureSources(store: LiveStore, onError: PaintError, deps: PaintDeps = browserDeps()): PictureSources {
  /** Painters by source id, or by source id and format for those painted per format (`painterKey`). */
  const painters = new Map<string, { kind: string; painter: Painter | ProvidedPainter; sourceId: string; format: string | null }>();
  let engine = store.getState().engine;
  let queued = false;
  let disposed = false;
  /** Broadcasts and recordings alone started so far (`PaintEnv.starts`); a restarted engine is no start. */
  let starts = 0;

  const sinkFor =
    (id: string, format: string | null): Sink =>
    (bitmap, fadeMs) => {
      const e = store.getState().engine;
      if (disposed || !e || e.closed) return void bitmap?.close();
      if (format === null) e.sourceBitmap(id, bitmap, fadeMs);
      else e.sourceBitmap(id, bitmap, fadeMs, format);
    };

  const sync = () => {
    queued = false;
    if (disposed) return;
    const s = store.getState();
    const media = new Map((s.media?.items ?? []).map((m) => [m.id, m]));
    const once = paintEnvs(s.show, media, s.outgoing, starts);
    const perFormat = formatEnvs(s.show, media, paintedFormats(s.show, s.editor.formatId), s.outgoing, starts);
    const newEngine = s.engine !== engine;
    engine = s.engine;
    const seen = new Set<string>();
    const visit = (source: Source, format: string | null, env: PaintEnv) => {
      const key = painterKey(source.id, format);
      seen.add(key);
      const kind = painterKind(source);
      let entry = painters.get(key);
      if (entry && entry.kind !== kind) {
        entry.painter.dispose();
        painters.delete(key);
        entry = undefined;
      }
      if (!entry) {
        const painter = painterFor(store, source, sinkFor(source.id, format), deps, onError);
        if (!painter) return;
        entry = { kind, painter, sourceId: source.id, format };
        painters.set(key, entry);
        painter.update(source, env as ProvidedPaintEnv);
      } else {
        entry.painter.update(source, env as ProvidedPaintEnv);
        if (newEngine) entry.painter.repaint();
      }
    };
    for (const source of s.show.sources) {
      const env = once.get(source.id);
      if (env) visit(source, null, env);
      for (const [format, fenv] of perFormat.get(source.id) ?? []) visit(source, format, fenv);
    }
    for (const [key, entry] of painters) {
      if (seen.has(key)) continue;
      entry.painter.dispose();
      painters.delete(key);
      // A format no longer painted: the worker drops its picture (a removed source is gone anyway).
      if (entry.format !== null && s.engine && !s.engine.closed) s.engine.sourceForget(entry.sourceId, entry.format);
    }
  };

  const queue = () => {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(sync);
  };
  const unsubscribe = store.subscribe((s, prev) => {
    if (justStarted(s, prev)) {
      starts += 1;
      queue();
    }
    if (s.show !== prev.show || s.media !== prev.media || s.engine !== prev.engine || s.outgoing !== prev.outgoing || s.editor.formatId !== prev.editor.formatId || s.phase !== prev.phase) queue();
  });
  queue();

  return {
    step(sourceId, delta) {
      // Slideshows are painted once for every format: their key is the source id.
      const entry = painters.get(sourceId);
      if (entry?.kind !== 'slideshow') return false;
      (entry.painter as unknown as SlideshowPainter).step(delta);
      return true;
    },
    dispose() {
      disposed = true;
      unsubscribe();
      for (const { painter } of painters.values()) painter.dispose();
      painters.clear();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Browser services.

/** Fonts of the app (`--font-*` in `styles.css`), with the same fallbacks when a variable is missing. */
const FALLBACK_FAMILY: Record<TextFont, string> = {
  text: "'Inter Text', system-ui, sans-serif",
  small: "'Inter Small', system-ui, sans-serif",
  display: "'Inter Display', system-ui, sans-serif",
  hebrew: "'Noto Sans Hebrew', 'Inter Text', sans-serif",
  mono: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
};

/** Pictures up to this many pixels are decoded whole and then scaled (the browser applies EXIF rotation first). */
const MAX_WHOLE_DECODE = 64_000_000;

/**
 * Decodes a picture of the media library through the `livemedia:` protocol, at most `maxSide` on
 * its longer side: decoded whole and scaled down on a canvas, so the webview's EXIF rotation is
 * already applied; only giant pictures are scaled while decoding (bounded memory).
 */
async function decodeMedia(item: LiveMediaItem, maxSide: number): Promise<ImageBitmap> {
  const res = await fetch(liveMediaUrl(item.id));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const w = item.width ?? 0;
  const h = item.height ?? 0;
  const k = w > 0 && h > 0 ? Math.min(1, maxSide / Math.max(w, h)) : 1;
  let bitmap = await (k < 1 && w * h > MAX_WHOLE_DECODE
    ? createImageBitmap(blob, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'high' })
    : createImageBitmap(blob));
  const side = Math.max(bitmap.width, bitmap.height);
  if (side > maxSide || bitmap.width * bitmap.height > MAX_PAINT_PIXELS) {
    const size = capSize({ w: (bitmap.width * Math.min(side, maxSide)) / side, h: (bitmap.height * Math.min(side, maxSide)) / side });
    const canvas = new OffscreenCanvas(size.w, size.h);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      throw new Error('no 2D canvas');
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, size.w, size.h);
    bitmap.close();
    bitmap = canvas.transferToImageBitmap();
  }
  return bitmap;
}

const loadedFonts = new Map<string, Promise<void>>();

export function browserDeps(): PaintDeps {
  return {
    canvas: (w, h) => new OffscreenCanvas(w, h),
    decode: decodeMedia,
    fontReady: (font) => {
      let p = loadedFonts.get(font);
      if (!p) {
        // A font that does not load still draws with its fallback.
        p = Promise.resolve(document.fonts?.load(font, 'Aaא')).then(
          () => undefined,
          () => undefined,
        );
        loadedFonts.set(font, p);
      }
      return p;
    },
    family: (font) => getComputedStyle(document.documentElement).getPropertyValue(`--font-${font}`).trim() || FALLBACK_FAMILY[font],
    now: () => performance.now(),
    random: Math.random,
  };
}
