/**
 * Picture sources of the Live Studio (1.0.0 package D): image, slideshow, painted colour and text
 * sources are painted in the window (app fonts, decoded media) and reach the compositor as bitmaps
 * (`sourceBitmap` of protocol v2, `LiveEngine.sourceBitmap`).
 *
 * One painter per such source that a scene uses. A painter paints only when what it shows changed
 * (its source, the size of the item's box, the media library) or the engine is new (a new worker
 * starts empty); slideshows and tickers also on their own clock, and only while their scene is on
 * air (or going out in a transition, or in the preview of studio mode: package I). Sizes: text and gradients are painted at the item's box in the displayed output (output
 * pixels, so the text is sharp at the encoded size), pictures decoded at most at the largest active
 * output side; every bitmap stays within `MAX_PAINT_PIXELS`.
 */
import { liveMediaUrl, type LiveMediaItem } from '../../ipc/api';
import { activeFormats, layoutFor, type LiveShow, type Scene, type SceneItem, type Source, type TextFont } from '../scene/model';
import type { LiveState, LiveStore } from '../store';
import { cuedSceneId, runningSceneIds } from '../studio';
import { colourPainter, isPaintedColour } from './colour';
import { capSize, MAX_PAINT_PIXELS, MAX_PAINT_SIDE, MIN_DECODE_SIDE, paintBox, type PaintDeps, type PaintEnv, type Painter, type PaintError, type Sink } from './paint';
import { imagePainter } from './image';
import { slideshowPainter, type SlideshowPainter } from './slideshow';
import { textPainter } from './text';

/** Whether a source is painted here (a colour only when the worker cannot draw it). */
export function isPicture(source: Source): boolean {
  return source.kind === 'image' || source.kind === 'slideshow' || source.kind === 'text' || (source.kind === 'colour' && isPaintedColour(source));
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
 * Paint surroundings of every painted source a scene uses (pure; the runner adds the media).
 * `outgoing`: the scene going out while a transition runs (it keeps running until it is gone).
 */
export function paintEnvs(show: LiveShow, media: ReadonlyMap<string, LiveMediaItem>, outgoing: LiveState['outgoing'] = null): Map<string, PaintEnv> {
  const active = activeFormats(show);
  const format = active[0] ?? show.formats[0];
  const out = new Map<string, PaintEnv>();
  if (!format) return out;
  const program = show.scenes.find((s) => s.id === show.programSceneId) ?? show.scenes[0];
  const onAir = new Set(program?.items.filter((i) => i.visible).map((i) => i.sourceId) ?? []);
  // The scene going out and the preview of studio mode run too (slideshows, tickers).
  const alsoRunning = [cuedSceneId(show), ...runningSceneIds(show, outgoing)];
  for (const scene of show.scenes) {
    if (scene === program || !alsoRunning.includes(scene.id)) continue;
    for (const item of scene.items) if (item.visible) onAir.add(item.sourceId);
  }
  const items = itemsBySource(show, program);
  const maxSide = Math.min(MAX_PAINT_SIDE, Math.max(MIN_DECODE_SIDE, ...(active.length ? active : [format]).map((f) => Math.max(f.output.w, f.output.h))));
  for (const source of show.sources) {
    const item = items.get(source.id);
    if (!item || !isPicture(source)) continue;
    out.set(source.id, {
      box: paintBox(layoutFor(item, format, show.formats), format.output),
      scale: format.output.w / format.base.w,
      maxSide,
      fps: format.fps,
      onAir: onAir.has(source.id),
      media,
    });
  }
  return out;
}

/** Kind of painter a source needs ('' = none). */
const painterKind = (s: Source) => (isPicture(s) ? s.kind : '');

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
  const painters = new Map<string, { kind: string; painter: Painter }>();
  let engine = store.getState().engine;
  let queued = false;
  let disposed = false;

  const sinkFor =
    (id: string): Sink =>
    (bitmap, fadeMs) => {
      const e = store.getState().engine;
      if (disposed || !e || e.closed) return void bitmap?.close();
      e.sourceBitmap(id, bitmap, fadeMs);
    };

  const sync = () => {
    queued = false;
    if (disposed) return;
    const s = store.getState();
    const media = new Map((s.media?.items ?? []).map((m) => [m.id, m]));
    const envs = paintEnvs(s.show, media, s.outgoing);
    const newEngine = s.engine !== engine;
    engine = s.engine;
    const seen = new Set<string>();
    for (const source of s.show.sources) {
      const env = envs.get(source.id);
      if (!env) continue;
      seen.add(source.id);
      const kind = painterKind(source);
      let entry = painters.get(source.id);
      if (entry && entry.kind !== kind) {
        entry.painter.dispose();
        painters.delete(source.id);
        entry = undefined;
      }
      if (!entry) {
        const painter = makePainter(source, sinkFor(source.id), deps, onError);
        if (!painter) continue;
        entry = { kind, painter };
        painters.set(source.id, entry);
        painter.update(source, env);
      } else {
        entry.painter.update(source, env);
        if (newEngine) entry.painter.repaint();
      }
    }
    for (const [id, entry] of painters) {
      if (seen.has(id)) continue;
      entry.painter.dispose();
      painters.delete(id);
    }
  };

  const queue = () => {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(sync);
  };
  const unsubscribe = store.subscribe((s, prev) => {
    if (s.show !== prev.show || s.media !== prev.media || s.engine !== prev.engine || s.outgoing !== prev.outgoing) queue();
  });
  queue();

  return {
    step(sourceId, delta) {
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
