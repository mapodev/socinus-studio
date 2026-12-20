/**
 * Bible layers of the Live Studio (1.0.0 package E): verse sources (lower third or full-screen
 * card) and quiz sources are painted in the window and reach the compositor as bitmaps
 * (`sourceBitmap`, `LiveEngine.sourceBitmap`), like the picture sources of package D
 * (`pictures.ts`, `paint.ts`): one painter per such source that a scene uses and per painted
 * format (package SW: the active formats and the one shown in the editor, `paintedFormats`),
 * painting only when what it shows changed, at the size of the item's box in that format's output.
 * So they can be placed, sized, cropped and shown or hidden per scene and format like any layer,
 * and each format gets a picture laid out and sharp for its own box.
 *
 * What they show comes from the window's `BibleLayers` (`bible.ts`): every verse layer shows the
 * verse box's current page (if shown), every quiz layer the quiz card on air. A quiz card goes to
 * the lower thirds when the scene on air has no quiz layer (the 0.4.x behaviour of a workspace quiz).
 *
 * Only free Bible editions and what the user typed reach these layers (`verses.ts`
 * `isFreeEdition`); protected works, footnotes and glossaries never do. The text is painted, never
 * put into the DOM of the stream (PLAN §3 no. 4).
 */
import type { StoreApi } from 'zustand/vanilla';
import { slideFontsReady } from '../../panels/slides/render';
import { ensureFonts } from '../../share/fonts';
import { drawLowerThird, lowerThirdBox, type LowerThird } from '../overlay';
import { layoutFor, type CanvasFormat, type ItemLayout, type LiveShow, type QuizSource, type Scene, type SceneItem, type Source, type VerseSource, type VerseStyle } from '../scene/model';
import { fullCanvas, type Size } from '../scene/transform';
import type { LiveStore } from '../store';
import type { BibleState } from './bible';
import { paintBox, serial, type Sink } from './paint';
import { drawQuizCard, drawVerseCard, type QuizPicture, type VerseCardText } from './verseCard';
import { lowerThirdOf, pageReference, quizLowerThird, type QuizLabels } from '../verses';

/** Fade when a layer's picture appears or goes (the 0.4.x lower third's `LOWER_THIRD_FADE_MS`). */
export const APPEAR_MS = 250;
/** Cross-fade when the picture changes (next page, revealed answer). */
export const CHANGE_MS = 150;

export type BibleSource = VerseSource | QuizSource;

export function isBibleLayer(source: Source): source is BibleSource {
  return source.kind === 'verse' || source.kind === 'quiz';
}

/** Style of a Bible layer (sources saved before package E have none). */
export const styleOf = (source: BibleSource): VerseStyle => source.style ?? 'ink';

// ---------------------------------------------------------------------------------------------
// New sources and their first layout.

export function newVerseSource(id: string, name: string, layout: VerseSource['layout'] = 'lowerThird'): VerseSource {
  return { id, kind: 'verse', name, layout, style: layout === 'fullScreen' ? 'paper' : 'ink' };
}

export function newQuizSource(id: string, name: string): QuizSource {
  return { id, kind: 'quiz', name, style: 'ink' };
}

/** Natural layout of a Bible layer in a format: a lower third in the title-safe band at the bottom, cards the whole canvas. */
export function bibleLayout(source: BibleSource, format: CanvasFormat): ItemLayout {
  if (source.kind === 'verse' && source.layout === 'lowerThird') return { ...fullCanvas('fit'), ...lowerThirdBox(format.base), hidden: false };
  return { ...fullCanvas('fit'), hidden: false };
}

/**
 * `show` with a verse source switched between lower third and full screen: every unlocked item of
 * it gets the natural box of the new layout as its own layout in every format (a card in a band,
 * or a band over the whole frame, would look broken; a band derived from 16:9 is a thin strip in
 * 9:16). Hidden stays hidden.
 */
export function switchVerseLayout(show: LiveShow, sourceId: string, layout: VerseSource['layout']): LiveShow {
  const source = show.sources.find((s) => s.id === sourceId);
  if (!source || source.kind !== 'verse' || source.layout === layout) return show;
  const next: VerseSource = { ...source, layout };
  const relaid = (item: SceneItem): SceneItem => {
    if (item.sourceId !== sourceId || item.locked) return item;
    const layouts: Record<string, ItemLayout> = { ...item.layouts };
    for (const f of show.formats) layouts[f.id] = { ...bibleLayout(next, f), hidden: layoutFor(item, f, show.formats).hidden };
    return { ...item, layouts };
  };
  return {
    ...show,
    sources: show.sources.map((s) => (s.id === sourceId ? next : s)),
    scenes: show.scenes.map((sc) => (sc.items.some((i) => i.sourceId === sourceId) ? { ...sc, items: sc.items.map(relaid) } : sc)),
  };
}

// ---------------------------------------------------------------------------------------------
// What each layer shows.

/** A Bible layer's picture: a lower third, a verse card or a quiz card. */
export type BiblePicture = { kind: 'lowerThird'; lt: LowerThird } | { kind: 'verseCard'; card: VerseCardText } | { kind: 'quiz'; quiz: QuizPicture };

/** Whether the scene on air shows a quiz layer (else quiz cards go to its lower thirds). */
export function programHasQuiz(show: LiveShow): boolean {
  const scene = show.scenes.find((s) => s.id === show.programSceneId) ?? show.scenes[0];
  const quiz = new Set(show.sources.filter((s) => s.kind === 'quiz').map((s) => s.id));
  return !!scene?.items.some((i) => i.visible && quiz.has(i.sourceId));
}

/** What `source` shows now (null: empty). */
export function pictureOf(source: BibleSource, bible: BibleState, quizLayerOnAir: boolean, labels: QuizLabels): BiblePicture | null {
  const v = bible.verse;
  const page = bible.shown && v ? (v.pages[v.page] ?? null) : null;
  if (source.kind === 'quiz') {
    if (bible.external) return { kind: 'quiz', quiz: { kind: 'text', ...bible.external } };
    if (bible.quiz) return { kind: 'quiz', quiz: { kind: 'studio', quiz: bible.quiz, title: labels.quiz } };
    return null;
  }
  if (source.layout === 'lowerThird') {
    if (!quizLayerOnAir && bible.external) return { kind: 'lowerThird', lt: bible.external };
    if (!quizLayerOnAir && bible.quiz) return { kind: 'lowerThird', lt: quizLowerThird(bible.quiz, labels) };
    return page ? { kind: 'lowerThird', lt: lowerThirdOf(page) } : null;
  }
  return page ? { kind: 'verseCard', card: { text: page.text, reference: pageReference(page), edition: page.edition } } : null;
}

// ---------------------------------------------------------------------------------------------
// Sizes.

export interface LayerEnv {
  /** The item's box in the output of the format painted for, in output pixels (cropped parts included). */
  box: Size;
  /** Output pixels per pixel of a 1080p frame (the output's shorter side / 1080). */
  unit: number;
}

/** The item that decides a source's size: its first in the scene on air, else its first anywhere. */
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
 * The formats painted sources are painted for (package SW), in show order: the compositor's
 * outputs, i.e. every active format and the one shown in the editor and preview (the first format
 * when `shownFormatId` is unknown). Each gets its own picture of every such source, so no output
 * shows a picture painted for another format's box.
 */
export function paintedFormats(show: LiveShow, shownFormatId?: string): CanvasFormat[] {
  const shown = show.formats.find((f) => f.id === shownFormatId) ?? show.formats[0];
  return show.formats.filter((f) => f.active || f === shown);
}

/** Paint sizes of every Bible layer a scene uses, per format of `formats` (pure): source id → format id → size. */
export function layerEnvs(show: LiveShow, formats: readonly CanvasFormat[]): Map<string, Map<string, LayerEnv>> {
  const out = new Map<string, Map<string, LayerEnv>>();
  if (formats.length === 0) return out;
  const program = show.scenes.find((s) => s.id === show.programSceneId) ?? show.scenes[0];
  const items = itemsBySource(show, program);
  for (const source of show.sources) {
    const item = items.get(source.id);
    if (!item || !isBibleLayer(source)) continue;
    const perFormat = new Map<string, LayerEnv>();
    for (const format of formats) perFormat.set(format.id, { box: paintBox(layoutFor(item, format, show.formats), format.output), unit: Math.min(format.output.w, format.output.h) / 1080 });
    out.set(source.id, perFormat);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Painter.

export interface LayerDeps {
  canvas: (w: number, h: number) => OffscreenCanvas;
  /** Resolves once the card and slide fonts can be drawn. */
  fontsReady: () => Promise<void>;
}

export function browserLayerDeps(): LayerDeps {
  return {
    canvas: (w, h) => new OffscreenCanvas(w, h),
    fontsReady: () => Promise.all([ensureFonts(), slideFontsReady()]).then(() => undefined),
  };
}

export interface LayerPainter {
  /** What the layer shows or its size may have changed: paints when the picture did. */
  update(picture: BiblePicture | null, style: VerseStyle, env: LayerEnv): void;
  /** Sends the current picture again (a new engine). */
  repaint(): void;
  dispose(): void;
}

/** Draws a picture on a fresh canvas of the box's size. */
export function drawPicture(ctx: OffscreenCanvasRenderingContext2D, picture: BiblePicture, style: VerseStyle, env: LayerEnv): void {
  const { box, unit } = env;
  if (picture.kind === 'lowerThird') drawLowerThird(ctx, picture.lt, box.w, box.h, { style, unit });
  else if (picture.kind === 'verseCard') drawVerseCard(ctx, picture.card, style, box);
  else drawQuizCard(ctx, picture.quiz, style, box);
}

/**
 * One Bible layer's painter: paints on change only. A picture that appears or goes fades over
 * `APPEAR_MS`, a changed picture cross-fades over `CHANGE_MS`, a new size or style is a cut.
 */
export function bibleLayerPainter(sink: Sink, deps: LayerDeps, onError: (e: unknown) => void): LayerPainter {
  let want: { picture: BiblePicture | null; style: VerseStyle; env: LayerEnv } | null = null;
  let key = '';
  let contentKey = 'null';
  /** Fade of the next paint (set by `update`, used once). */
  let fade = 0;
  /** Whether the compositor holds a picture of this layer. */
  let has = false;
  let disposed = false;

  const paint = serial(async () => {
    const w = want;
    if (!w || disposed) return;
    const ms = fade;
    fade = 0;
    try {
      if (!w.picture) {
        // Nothing to take off when the compositor holds no picture of this layer.
        if (has) sink(null, ms);
        has = false;
        return;
      }
      await deps.fontsReady();
      if (disposed || want !== w) {
        // A newer state paints next; keep its fade.
        fade = Math.max(fade, ms);
        return;
      }
      const canvas = deps.canvas(w.env.box.w, w.env.box.h);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2D canvas');
      drawPicture(ctx, w.picture, w.style, w.env);
      sink(canvas.transferToImageBitmap(), ms);
      has = true;
    } catch (e) {
      onError(e);
    }
  });

  return {
    update(picture, style, env) {
      const content = JSON.stringify(picture);
      const next = JSON.stringify([content, style, env.box, env.unit]);
      want = { picture, style, env };
      if (next === key) return;
      key = next;
      if (content !== contentKey) {
        const appears = (contentKey === 'null') !== (content === 'null');
        fade = appears ? APPEAR_MS : CHANGE_MS;
        contentKey = content;
      }
      paint();
    },
    repaint() {
      // The compositor's copy is gone: what comes next appears.
      has = false;
      fade = 0;
      paint();
    },
    dispose() {
      disposed = true;
      want = null;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Runner.

export interface BibleLayersRunner {
  dispose: () => void;
}

/**
 * Paints the Bible layers of a studio window into its engine, once per painted format
 * (`paintedFormats`), each picture sent with its format. Store changes are handled in a microtask,
 * after the engine (`PreviewPanel`) declared new sources and applied the show.
 */
export function startBibleLayers(
  live: LiveStore,
  bible: StoreApi<BibleState>,
  labels: () => QuizLabels,
  onError: (e: unknown, source: BibleSource) => void,
  deps: LayerDeps = browserLayerDeps(),
): BibleLayersRunner {
  /** Painters by source id and format. */
  const painters = new Map<string, { painter: LayerPainter; sourceId: string; format: string }>();
  let engine = live.getState().engine;
  let queued = false;
  let disposed = false;

  const sinkFor =
    (id: string, format: string): Sink =>
    (bitmap, fadeMs) => {
      const e = live.getState().engine;
      if (disposed || !e || e.closed) return void bitmap?.close();
      e.sourceBitmap(id, bitmap, fadeMs, format);
    };

  const sync = () => {
    queued = false;
    if (disposed) return;
    const s = live.getState();
    const b = bible.getState();
    const envs = layerEnvs(s.show, paintedFormats(s.show, s.editor.formatId));
    const newEngine = s.engine !== engine;
    engine = s.engine;
    const quizOnAir = programHasQuiz(s.show);
    const l = labels();
    const seen = new Set<string>();
    for (const source of s.show.sources) {
      const perFormat = envs.get(source.id);
      if (!perFormat || !isBibleLayer(source)) continue;
      const picture = pictureOf(source, b, quizOnAir, l);
      for (const [format, env] of perFormat) {
        const key = `${source.id}\u0000${format}`;
        seen.add(key);
        let entry = painters.get(key);
        const fresh = !entry;
        if (!entry) {
          entry = { painter: bibleLayerPainter(sinkFor(source.id, format), deps, (e) => onError(e, source)), sourceId: source.id, format };
          painters.set(key, entry);
        }
        entry.painter.update(picture, styleOf(source), env);
        if (!fresh && newEngine) entry.painter.repaint();
      }
    }
    for (const [key, entry] of painters) {
      if (seen.has(key)) continue;
      entry.painter.dispose();
      painters.delete(key);
      // A format no longer painted: the worker drops its picture (a removed source is gone anyway).
      if (s.engine && !s.engine.closed) s.engine.sourceForget(entry.sourceId, entry.format);
    }
  };

  const queue = () => {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(sync);
  };
  const offLive = live.subscribe((s, prev) => {
    if (s.show !== prev.show || s.engine !== prev.engine || s.editor.formatId !== prev.editor.formatId || s.phase !== prev.phase) queue();
  });
  const offBible = bible.subscribe(queue);
  queue();

  return {
    dispose() {
      disposed = true;
      offLive();
      offBible();
      for (const { painter } of painters.values()) painter.dispose();
      painters.clear();
    },
  };
}
