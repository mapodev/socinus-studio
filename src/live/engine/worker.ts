/**
 * Compositor worker of the Live Studio (docs/livestream/PLAN.md §6.2 and "1.0.0 plan"). Owns the
 * frame clock and a table of sources (video tracks or frames, bitmaps painted by the window,
 * colours). Every frame it uploads each new video frame once, then draws the scene's layers of
 * every output (`scene` message, bottom first) with WebGL2 into that output's region of one hidden
 * canvas (the atlas), and copies the displayed output's region onto the canvas transferred from the
 * window. While live it encodes each output with its own H.264 encoder and batch track, plus one
 * AAC encoder. Encoded chunks leave as one batch per frame tick (`batch.ts`); the window sends them
 * to Rust.
 *
 * Dual output (package M): WebKit's encoders ignore `VideoFrame.visibleRect` (measured
 * 2026-12-19: a frame with the 9:16 region of the atlas as its visible rect came out as the whole
 * atlas scaled to 1080×1920), so each encoded output's region is copied into a canvas of its own
 * size (`drawImage`, a GPU copy of well under a millisecond) and its frames are made from that
 * canvas. The clock runs at the highest frame rate of the encoded outputs and each output takes
 * only the frames of its own rate. When an output keeps dropping frames, the secondary output is
 * first reduced to 720p, then stopped (`degraded`), so the primary output goes on cleanly.
 *
 * Studio mode (package I): the preview scene is drawn for the operator only, into one more region
 * of the atlas (never encoded); the window's canvas shows it and a second canvas of the window the
 * program. A program change with a transition draws both scenes on every drawn output until it is
 * over: a cross-fade draws the scene going out into a render target and lays it over the scene
 * coming in, a slide draws both shifted within the output. A secondary output whose encoder fails
 * again after its rebuild stops on its own (the others go on), and a stopped output can be resumed.
 *
 * Per-format pictures (package SW): a bitmap source may hold one picture per output format
 * (`sourceBitmap` with `format`), each with its own cross-fade; an output draws its own format's
 * picture, else the one without a format, else the first format's (fitted into the box).
 *
 * Video filters (package O): a source's filter chain (`WorkerSource.filters`) runs over each of its
 * pictures when that picture is first drawn after it changed (a new frame, a new bitmap, another
 * chain, a LUT or mask that arrived; a scroll every frame), at the picture's size, once for all
 * outputs, the preview and transitions (`filtered`, `filters.ts`). The test picture is never
 * filtered.
 *
 * Mirrored cameras: a video source's `mirror` flips it only where the operator looks (the window's
 * canvas, the studio-mode preview), as video calls show the self-view; encoded outputs flip it
 * only with `mirrorOutput`, so viewers read text held up to the camera the right way round. An
 * output nobody encodes is drawn for the operator. In studio mode the program view copies the
 * encoded region, so the operator can check the true picture on air. In quick mode, while the
 * displayed output is encoded and its scene shows a camera mirrored for the operator only, the
 * window's picture of it is drawn once more into a region of its own (`monitorRegion`, after the
 * outputs), when a present follows.
 */
import { BatchBuilder, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO, TRACK_VIDEO_LANDSCAPE } from '../batch';
import { AudioClock, dueFrame, frameDelay, frameTimestampUs, nowMs, type AudioSpan } from '../clock';
import { MAX_ENCODE_QUEUE, audioEncoderConfig, descriptionBytes, sameBytes, videoEncoderConfig, wantsKeyFrame, AUDIO, type VideoSettings } from '../encode';
import { palettes } from '../../theme/colors';
import { fadeAlpha, gradientDirection, layerQuad, layoutRegions, QUAD_LENGTH, slideOffsets, type Region } from './fit';
import { ENCODER_STALL_MS, LAG_GRACE_MS, LAG_SECONDS, RecoveryBudget, lagStep, lagging, outputFrameSlot, reducedVideo } from './outputs';
import type { FilterState } from './filters';
import { Compositor, type RenderTarget } from './gl';
import type { EngineStats, FromWorker, OutputStats, ToWorker, WorkerFilter, WorkerLayer, WorkerOutput, WorkerPreview, WorkerSource, WorkerTransition } from './protocol';

interface Scope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
}
const scope = self as unknown as Scope;
const post = (m: FromWorker, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

const TEST_W = 640;
const TEST_H = 360;

/** The window's canvas: shows the displayed output (2D copy of its region of the atlas). */
let canvas: OffscreenCanvas | null = null;
let view: OffscreenCanvasRenderingContext2D | null = null;
/** Hidden WebGL2 canvas with every output in its own region (`layoutRegions`). */
let atlas: OffscreenCanvas | null = null;
let comp: Compositor | null = null;
let fps = 30;
let testLabel = '';

// ---------------------------------------------------------------------------------------------
// Outputs, scene and sources

/** The outputs of the last `canvas` message (encoded ones and preview-only ones). */
let outputs: WorkerOutput[] = [];
/** Where each output lies in the atlas (same order as `outputs`). */
let regions: Region[] = [];
/** The output shown on the window's canvas (format id). */
let display = '';
/** The encoded outputs of the last `canvas` message, as JSON: they cannot change while live. */
let encodedKey = '';
/** The whole atlas while no `canvas` message has set outputs. */
const wholeCanvas: Region = { x: 0, y: 0, w: 0, h: 0 };
let layers: Record<string, WorkerLayer[]> = {};
/** Id of the scene on air (`scene`): a new one may start a transition. */
let sceneId = '';

/** A program change under way: the scene going out and how it goes over into `layers`. */
interface Running extends WorkerTransition {
  from: Record<string, WorkerLayer[]>;
  start: number;
}
let running: Running | null = null;
/** Render targets of the cross-fade per output format (the scene going out is drawn into them). */
const fadeTargets = new Map<string, RenderTarget>();
/** Studio mode: the preview scene (drawn for the displayed format, never encoded); null = off. */
let preview: WorkerPreview | null = null;
/** Where the preview lies in the atlas (after the outputs); null without studio mode. */
let previewRegion: Region | null = null;
/** The window's second canvas: the program of the displayed format in studio mode. */
let programCanvas: OffscreenCanvas | null = null;
let programView: OffscreenCanvasRenderingContext2D | null = null;
const NO_LAYERS: WorkerLayer[] = [];
/** Whether the draw under way is for the operator's eyes only (cameras flip by `mirror`, else by `mirrorOutput`). */
let monitor = false;
/**
 * The window's own picture of the displayed output while that output is encoded and a camera is
 * mirrored for the operator only (`monitorWanted`); null otherwise. Same size as the output's region.
 */
let monitorRegion: Region | null = null;
/** Whether the last `render` drew `monitorRegion` (else the window shows the output's own region). */
let monitorDrawn = false;

const isEncoded = (o: WorkerOutput) => o.encode !== false;

/** One picture of a source in the GL context. */
interface Picture {
  tex: WebGLTexture | null;
  w: number;
  h: number;
  shown: boolean;
  /** Stamp of the upload in `tex` (from `revs`). */
  rev: number;
  /** Filters (package O): the targets of this picture's chain, and its result. */
  fx: FilterState | null;
  fxTex: WebGLTexture | null;
  /** What `fxTex` was made from: the picture's `rev`, the chain's `chainRev`, `assetRev`, the frame (scroll). */
  fxRev: number;
  fxChain: number;
  fxAssets: number;
  fxFrame: number;
}

/** A bitmap picture with its cross-fade: the current picture and the previous one fading out. */
interface Slot {
  /** Bitmap: the current picture. Video: the last uploaded frame. */
  cur: Picture;
  /** Bitmap: the previous picture while it fades out. */
  prev: Picture;
  /** Opacity the previous picture had when the fade began. */
  prevAlpha: number;
  fadeStart: number;
  fadeMs: number;
}

interface Src extends Slot {
  decl: WorkerSource;
  /** Drawn by a layer of the current scene on some output; only those are uploaded. */
  used: boolean;
  /** Video: the newest frame, not uploaded yet (owned here, closed when replaced or uploaded). */
  frame: VideoFrame | null;
  reader: ReadableStreamDefaultReader<VideoFrame> | null;
  track: MediaStreamTrack | null;
  /** Video: fed by `sourceFrame` (the window's fallback) rather than by a track. */
  viaFrames: boolean;
  /**
   * Bitmap: pictures painted for one output format each (`sourceBitmap` with `format`, package
   * SW); null until the first. An output draws its format's picture, else the one without a
   * format (`plain`), else `firstFormat`'s.
   */
  formats: Map<string, Slot> | null;
  /** Bitmap: a picture without a format was sent (it is the fallback of formats without their own). */
  plain: boolean;
  /** Bitmap: the first slot of `formats` (no iterator in the frame loop). */
  firstFormat: Slot | null;
  /** Colour: gradient direction. */
  dirX: number;
  dirY: number;
  /** Video filters (package O), in order; empty = none. */
  chain: WorkerFilter[];
  /** `chain` as sent (to see a change), its stamp (from `revs`) and when it was set (the scroll's clock). */
  chainKey: string;
  chainRev: number;
  chainStart: number;
  /** The chain moves on its own (a scroll): it runs every frame. */
  animated: boolean;
  /** `chainRev` of a chain that failed and was reported (once per chain). */
  failedChain: number;
  /** Video: the bitmap path failed on its last frame and that was reported (once until a frame goes through again). */
  uploadFailed: boolean;
}

const sources = new Map<string, Src>();
/** `sources` as a list, for loops in the frame tick that allocate no iterator. */
let sourceList: Src[] = [];

const picture = (): Picture => ({ tex: null, w: 0, h: 0, shown: false, rev: 0, fx: null, fxTex: null, fxRev: 0, fxChain: 0, fxAssets: 0, fxFrame: 0 });
const slot = (): Slot => ({ cur: picture(), prev: picture(), prevAlpha: 0, fadeStart: 0, fadeMs: 0 });

/** Stamps of uploads and filter chains (package O): every new picture or chain gets the next. */
let revs = 0;
/** Bumped when a LUT or mask picture arrives or goes: every filtered picture is made again. */
let assetRev = 0;
/** Frame counter and time of the frame being drawn (the scroll filter). */
let frameNo = 0;
let frameNow = 0;

function newSource(decl: WorkerSource): Src {
  const s: Src = { decl, used: false, frame: null, reader: null, track: null, viaFrames: false, ...slot(), formats: null, plain: false, firstFormat: null, dirX: 0, dirY: -1, chain: [], chainKey: '[]', chainRev: 0, chainStart: 0, animated: false, failedChain: 0, uploadFailed: false };
  setChain(s, decl.filters);
  return s;
}

/** A source's filter chain, when it changed (a chain that goes frees the filtered pictures). */
function setChain(s: Src, filters: WorkerFilter[] | undefined): void {
  const key = JSON.stringify(filters ?? []);
  if (key === s.chainKey) return;
  s.chainKey = key;
  s.chain = filters ?? [];
  s.chainRev = ++revs;
  s.chainStart = nowMs();
  s.animated = s.chain.some((f) => f.kind === 'scroll');
  if (s.chain.length === 0) {
    dropFiltered(s.cur);
    dropFiltered(s.prev);
    for (const f of s.formats?.values() ?? []) {
      dropFiltered(f.cur);
      dropFiltered(f.prev);
    }
  }
}

function dropFiltered(p: Picture): void {
  if (p.fx) comp?.deleteFilterState(p.fx);
  p.fx = null;
  p.fxTex = null;
}

/**
 * The texture to draw for picture `p` of source `s`: its filtered copy, made again when the picture,
 * the chain or a filter asset changed (a scroll: every frame). A chain that fails draws the picture
 * unfiltered (said once per chain).
 */
function filtered(s: Src, p: Picture): WebGLTexture {
  const tex = p.tex!;
  if (p.fxRev === p.rev && p.fxAssets === assetRev && (!s.animated || p.fxFrame === frameNo)) {
    if (p.fxTex && p.fxChain === s.chainRev) return p.fxTex;
    // This chain failed on this very picture: drawn as it is until something changes.
    if (p.fxChain === -s.chainRev) return tex;
  }
  p.fxRev = p.rev;
  p.fxAssets = assetRev;
  p.fxFrame = frameNo;
  p.fxChain = s.chainRev;
  try {
    p.fx ??= comp!.createFilterState();
    p.fxTex = comp!.runFilters(p.fx, tex, p.w, p.h, s.chain, (frameNow - s.chainStart) / 1000);
  } catch (e) {
    p.fxTex = null;
    // Marked as failed for this chain: tried again with the next picture, said once per chain.
    p.fxChain = -s.chainRev;
    if (s.failedChain !== s.chainRev) post({ type: 'error', message: `[live] compositor: filters of ${s.decl.id}: ${messageOf(e)}` });
    s.failedChain = s.chainRev;
    return tex;
  }
  return p.fxTex;
}

/** The pictures output format `format` draws of bitmap source `s` (see `Src.formats`). */
function slotFor(s: Src, format: string): Slot {
  const own = s.formats?.get(format);
  if (own) return own;
  return s.plain || !s.firstFormat ? s : s.firstFormat;
}

/** Stops a video source's reader and track and drops its pending frame (the picture stays). */
function stopReading(s: Src): void {
  void s.reader?.cancel().catch(() => undefined);
  s.reader = null;
  s.track?.stop();
  s.track = null;
  s.frame?.close();
  s.frame = null;
  s.viaFrames = false;
}

function dropPicture(p: Picture): void {
  dropFiltered(p);
  if (p.tex) comp?.deleteTexture(p.tex);
  p.tex = null;
  p.w = 0;
  p.h = 0;
  p.shown = false;
}

function forget(s: Src): void {
  stopReading(s);
  dropPicture(s.cur);
  dropPicture(s.prev);
  for (const f of s.formats?.values() ?? []) {
    dropPicture(f.cur);
    dropPicture(f.prev);
  }
  s.formats = null;
  s.firstFormat = null;
  s.plain = false;
}

/** The window stopped painting `format` for source `id`: its pictures go (the others stay). */
function forgetFormat(id: string, format: string): void {
  const s = sources.get(id);
  const f = s?.formats?.get(format);
  if (!s || !f) return;
  dropPicture(f.cur);
  dropPicture(f.prev);
  s.formats!.delete(format);
  s.firstFormat = s.formats!.values().next().value ?? null;
}

/** Which sources the current scene (and the one going out, and the preview) draws on the current outputs. */
function markUsed(): void {
  for (const s of sourceList) s.used = false;
  const mark = (list: readonly WorkerLayer[] | undefined) => {
    for (const l of list ?? []) {
      const s = sources.get(l.source);
      if (s) s.used = true;
    }
  };
  for (const o of outputs) {
    mark(layers[o.format]);
    mark(running?.from[o.format]);
  }
  mark(preview?.layers[display]);
}

/**
 * The scene on air. Another scene with a transition starts it (the scene drawn so far goes out;
 * one still running ends first); without one, or before the first scene, it is a cut.
 */
function setScene(id: string, next: Record<string, WorkerLayer[]>, transition: WorkerTransition | undefined): void {
  if (id !== sceneId) {
    running = transition && transition.ms > 0 && sceneId !== '' ? { ...transition, from: layers, start: nowMs() } : null;
    sceneId = id;
  }
  layers = next;
  markUsed();
}

/** Studio mode on (the preview scene) or off (`null`). */
function setPreview(next: WorkerPreview | null): void {
  const toggled = (next === null) !== (preview === null);
  preview = next;
  if (toggled) relayout();
  markUsed();
}

function setSources(list: WorkerSource[]): void {
  const wanted = monitorWanted();
  for (const decl of list) {
    let s = sources.get(decl.id);
    if (s && s.decl.feed !== decl.feed) {
      forget(s);
      s = undefined;
    }
    if (!s) {
      s = newSource(decl);
      sources.set(decl.id, s);
    }
    s.decl = decl;
    setChain(s, decl.filters);
    if (decl.feed === 'colour') {
      const d = gradientDirection(decl.angle);
      s.dirX = d.x;
      s.dirY = d.y;
    }
  }
  sourceList = [...sources.values()];
  if (monitorWanted() !== wanted) relayout();
  markUsed();
}

function removeSource(id: string): void {
  const s = sources.get(id);
  if (!s) return;
  const wanted = monitorWanted();
  forget(s);
  sources.delete(id);
  sourceList = [...sources.values()];
  if (monitorWanted() !== wanted) relayout();
}

/**
 * New outputs and display. While live the encoded outputs must stay as they are (refused with an
 * `error`); preview-only outputs and the displayed one may change at any time.
 */
function setOutputs(list: WorkerOutput[], shown: string): void {
  const key = JSON.stringify(list.filter(isEncoded));
  if (encoding && key !== encodedKey) {
    post({ type: 'error', message: '[live] settings: the outputs cannot change while live' });
    return;
  }
  encodedKey = key;
  outputs = list.slice();
  display = shown;
  relayout();
  // The clock serves the encoded outputs; it never restarts while live.
  const timed = outputs.some(isEncoded) ? outputs.filter(isEncoded) : outputs;
  const clockFps = timed.reduce((max, o) => Math.max(max, o.video.fps), 0);
  if (!encoding && clockFps > 0 && clockFps !== fps) {
    fps = clockFps;
    restartClock();
  }
  markUsed();
}

/** The frame size an output is drawn at: its own, or the one a lagging encoder was reduced to. */
function drawnSize(o: WorkerOutput): { w: number; h: number } {
  const v = encoding?.video(o.format)?.settings ?? o.video;
  return { w: v.width, h: v.height };
}

/**
 * Whether the window needs its own picture of the displayed output: quick mode (no preview), that
 * output has an encoder and some camera is mirrored for the operator only (per frame,
 * `mirroredForMonitor` decides whether the scene on air shows one).
 */
function monitorWanted(): boolean {
  // Studio mode: the window shows the preview (mirrored there), the program view the true picture.
  if (preview || !encoding?.video(display)) return false;
  for (let i = 0; i < sourceList.length; i++) {
    const d = sourceList[i]!.decl;
    if (d.feed === 'video' && d.mirror && d.mirrorOutput !== true) return true;
  }
  return false;
}

/** Whether `list` draws a camera mirrored for the operator only (allocation-free). */
function mirroredForMonitor(list: readonly WorkerLayer[] | undefined): boolean {
  if (!list) return false;
  for (let j = 0; j < list.length; j++) {
    const d = sources.get(list[j]!.source)?.decl;
    if (d && d.feed === 'video' && d.mirror && d.mirrorOutput !== true) return true;
  }
  return false;
}

/**
 * Places the outputs in the atlas again (new outputs, an encoder reduced while live, studio mode on
 * or off, going live with a camera mirrored for the operator); the preview and the window's own
 * picture go last, so they never move an encoded output.
 */
function relayout(): void {
  const sizes = outputs.map(drawnSize);
  const displayed = outputs.find((o) => o.format === display);
  const shown = preview ? displayed : undefined;
  if (shown) sizes.push({ w: shown.video.width, h: shown.video.height });
  const mirrored = displayed && monitorWanted() ? displayed : undefined;
  if (mirrored) sizes.push(drawnSize(mirrored));
  const layout = layoutRegions(sizes);
  regions = layout.regions.slice(0, outputs.length);
  previewRegion = shown ? layout.regions[outputs.length]! : null;
  monitorRegion = mirrored ? layout.regions[outputs.length + (shown ? 1 : 0)]! : null;
  if (atlas && outputs.length > 0 && (atlas.width !== layout.w || atlas.height !== layout.h)) {
    atlas.width = layout.w;
    atlas.height = layout.h;
  }
  // Render targets of formats that are gone (sizes are checked when one is used).
  for (const [format, t] of fadeTargets) {
    if (outputs.some((o) => o.format === format)) continue;
    comp?.deleteTarget(t);
    fadeTargets.delete(format);
  }
  encoding?.place(outputs, regions);
}

/** A video source's new picture; reports a changed size. */
function pictureUploaded(s: Src, frame: VideoFrame): void {
  const w = frame.displayWidth;
  const h = frame.displayHeight;
  if (w !== s.cur.w || h !== s.cur.h) post({ type: 'sourceSize', id: s.decl.id, width: w, height: h });
  s.cur.w = w;
  s.cur.h = h;
  s.cur.shown = true;
  s.cur.rev = ++revs;
}

async function uploadViaBitmap(s: Src, tex: WebGLTexture, frame: VideoFrame): Promise<void> {
  try {
    await comp!.uploadViaBitmap(tex, frame);
    // Removed or replaced while uploading: its texture is gone.
    if (sources.get(s.decl.id) === s && s.cur.tex === tex) pictureUploaded(s, frame);
    s.uploadFailed = false;
  } catch (e) {
    // A frame the webview cannot make a bitmap of fails the same way 30 times a second: said once
    // per source until a frame goes through again (QA1 #21); the other sources are still drawn.
    if (!s.uploadFailed) post({ type: 'error', message: `[live] compositor: ${messageOf(e)}` });
    s.uploadFailed = true;
  } finally {
    frame.close();
  }
}

/**
 * Uploads the newest frame of every drawn video source, once for all outputs. A promise only when
 * a frame has to take the (asynchronous) bitmap path.
 */
function uploadFrames(): Promise<void> | null {
  if (!comp) return null;
  for (let i = 0; i < sourceList.length; i++) {
    const s = sourceList[i]!;
    const frame = s.frame;
    if (!frame || !s.used) continue;
    s.frame = null;
    let tex: WebGLTexture;
    let direct: boolean;
    try {
      // Inside the try: a lost GPU context fails here too, and the frame must still be closed.
      tex = s.cur.tex ??= comp.createTexture();
      direct = comp.upload(tex, frame);
    } catch (e) {
      frame.close();
      throw e;
    }
    if (!direct) return uploadViaBitmap(s, tex, frame).then(() => uploadFrames() ?? undefined);
    pictureUploaded(s, frame);
    frame.close();
  }
  return null;
}

/**
 * A bitmap source's new picture (null = empty), for output `format` only when given: the old one
 * fades out over `fadeMs`, the new one in.
 */
function setBitmap(id: string, bitmap: ImageBitmap | null, fadeMs: number, format?: string): void {
  const src = sources.get(id);
  if (!src || src.decl.feed !== 'bitmap' || !comp) {
    bitmap?.close();
    return;
  }
  let s: Slot = src;
  if (format === undefined) src.plain = true;
  else {
    const formats = (src.formats ??= new Map());
    let f = formats.get(format);
    if (!f) {
      f = slot();
      formats.set(format, f);
      src.firstFormat ??= f;
    }
    s = f;
  }
  const now = nowMs();
  const visible = s.cur.shown ? fadeAlpha(0, 1, s.fadeStart, s.fadeMs, now) : 0;
  const spare = s.prev;
  s.prev = s.cur;
  s.prevAlpha = visible;
  s.cur = spare;
  s.cur.shown = false;
  if (bitmap) {
    try {
      s.cur.tex ??= comp.createTexture();
      comp.upload(s.cur.tex, bitmap);
      s.cur.w = bitmap.width;
      s.cur.h = bitmap.height;
      s.cur.shown = true;
      s.cur.rev = ++revs;
    } finally {
      bitmap.close();
    }
  }
  s.fadeStart = now;
  s.fadeMs = Math.max(0, fadeMs);
}

async function readTrack(s: Src, track: MediaStreamTrack): Promise<void> {
  const id = s.decl.id;
  stopReading(s);
  if (typeof MediaStreamTrackProcessor !== 'function') {
    track.stop();
    post({ type: 'sourceTrack', id, ok: false, error: 'MediaStreamTrackProcessor missing' });
    return;
  }
  let reader: ReadableStreamDefaultReader<VideoFrame>;
  try {
    reader = new MediaStreamTrackProcessor<VideoFrame>({ track }).readable.getReader();
  } catch (e) {
    track.stop();
    post({ type: 'sourceTrack', id, ok: false, error: messageOf(e) });
    return;
  }
  s.track = track;
  s.reader = reader;
  post({ type: 'sourceTrack', id, ok: true, error: null });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || s.reader !== reader || sources.get(id) !== s) {
        value?.close();
        break;
      }
      s.frame?.close();
      s.frame = value;
    }
  } catch {
    // The track ended or was replaced.
  }
}

// ---------------------------------------------------------------------------------------------
// Drawing

const quad = new Float32Array(QUAD_LENGTH);
const testCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(TEST_W, TEST_H) : null;
let testTex: WebGLTexture | null = null;
const testPicture: Picture = { ...picture(), w: TEST_W, h: TEST_H, shown: true };

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** The "no signal yet" picture of video sources without frames: moving bar, clock, frame number. */
function drawTestPicture(index: number): void {
  const ctx = testCanvas?.getContext('2d');
  if (!ctx || !comp) return;
  const c = palettes.dark;
  const g = ctx.createLinearGradient(0, 0, TEST_W, TEST_H);
  g.addColorStop(0, c.groupedBackground);
  g.addColorStop(1, c.background);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, TEST_W, TEST_H);
  const period = fps * 4;
  const x = ((index % period) / period) * TEST_W;
  ctx.fillStyle = c.accent;
  ctx.fillRect(x - 12, 0, 24, TEST_H);
  ctx.fillStyle = c.text;
  ctx.textAlign = 'center';
  ctx.font = '600 30px system-ui, sans-serif';
  ctx.fillText(testLabel, TEST_W / 2, TEST_H / 2 - 10);
  const d = new Date();
  ctx.font = '500 24px ui-monospace, monospace';
  ctx.fillStyle = c.reference;
  ctx.fillText(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}  #${index}`, TEST_W / 2, TEST_H / 2 + 34);
  testTex ??= comp.createTexture();
  testPicture.tex = testTex;
  comp.upload(testTex, testCanvas!);
}

function needsTestPicture(): boolean {
  for (let i = 0; i < sourceList.length; i++) {
    const s = sourceList[i]!;
    if (s.used && s.decl.feed === 'video' && !s.cur.shown) return true;
  }
  return false;
}

/** Picture `p` (of source `s`, filtered by its chain) as layer `l` in region `r`. */
function drawPicture(p: Picture, l: WorkerLayer, r: Region, mirror: boolean, alpha: number, s?: Src): void {
  if (!comp || !p.tex || !p.shown || alpha <= 0) return;
  if (!layerQuad(quad, l, r.w, r.h, p.w, p.h, mirror)) return;
  comp.drawTexture(s && s.chain.length > 0 ? filtered(s, p) : p.tex, quad, alpha);
}

/** Layer `l` of output format `format` in region `r`. */
function drawLayer(l: WorkerLayer, r: Region, now: number, format: string): void {
  const s = sources.get(l.source);
  if (!s || !comp) return;
  const d = s.decl;
  switch (d.feed) {
    case 'colour':
      if (layerQuad(quad, l, r.w, r.h, 0, 0, false)) comp.drawColour(quad, d.colour, d.colour2 ?? d.colour, s.dirX, s.dirY, l.opacity);
      return;
    case 'video':
      if (s.cur.shown) drawPicture(s.cur, l, r, monitor ? d.mirror : d.mirrorOutput === true, l.opacity, s);
      else drawPicture(testPicture, l, r, false, l.opacity);
      return;
    case 'bitmap': {
      const p = slotFor(s, format);
      const e = fadeAlpha(0, 1, p.fadeStart, p.fadeMs, now);
      if (e < 1) drawPicture(p.prev, l, r, false, l.opacity * p.prevAlpha * (1 - e), s);
      drawPicture(p.cur, l, r, false, l.opacity * e, s);
      return;
    }
  }
}

/** Whether an output is drawn this frame: the displayed one, and those encoded right now. */
function drawn(o: WorkerOutput): boolean {
  return o.format === display || (encoding?.encodes(o.format) ?? false);
}

function drawLayers(list: readonly WorkerLayer[], r: Region, now: number, format: string): void {
  for (let j = 0; j < list.length; j++) drawLayer(list[j]!, r, now, format);
}

/** The cross-fade's render target of output `format`, at `w`×`h` (made when first needed); null when GL has none. */
function fadeTarget(format: string, w: number, h: number): RenderTarget | null {
  let t = fadeTargets.get(format);
  if (t && (t.w !== w || t.h !== h)) {
    comp!.deleteTarget(t);
    fadeTargets.delete(format);
    t = undefined;
  }
  if (!t) {
    try {
      t = comp!.createTarget(w, h);
    } catch (e) {
      post({ type: 'error', message: `[live] compositor: ${messageOf(e)}` });
      return null;
    }
    fadeTargets.set(format, t);
  }
  return t;
}

const shift = new Float32Array(4);
/** The whole of a render target (reused: no allocation per frame). */
const targetRegion: Region = { x: 0, y: 0, w: 0, h: 0 };

/** Output `format` in region `r`, `e` (0..1) into the running transition. */
function drawTransition(t: Running, format: string, r: Region, e: number, now: number): void {
  const from = t.from[format] ?? NO_LAYERS;
  const to = layers[format] ?? NO_LAYERS;
  const c = comp!;
  if (t.kind === 'fade') {
    // The scene going out into its render target, the one coming in into the region, then the
    // first laid over the second at 1 - e (both opaque: to·e + from·(1 - e)). Without a render
    // target the new scene shows at once (a cut).
    const target = fadeTarget(format, r.w, r.h);
    if (target) {
      c.renderTo(target);
      targetRegion.w = r.w;
      targetRegion.h = r.h;
      c.target(targetRegion);
      c.clear(0, 0, 0);
      drawLayers(from, r, now, format);
      c.renderTo(null);
    }
    c.target(r);
    c.clear(0, 0, 0);
    drawLayers(to, r, now, format);
    if (target) c.drawTarget(target, 1 - e);
    return;
  }
  c.target(r);
  c.clear(0, 0, 0);
  slideOffsets(shift, t.direction, e, r.w, r.h);
  c.targetShifted(r, shift[0]!, shift[1]!);
  drawLayers(from, r, now, format);
  c.targetShifted(r, shift[2]!, shift[3]!);
  drawLayers(to, r, now, format);
}

/** Whether the last `render` drew a transition (frame times of transitions are counted apart). */
let drewTransition = false;

/**
 * Composes the drawn outputs into their regions, and the preview in studio mode; before the first
 * `canvas` message, the whole atlas stays black.
 */
function render(now: number): void {
  drewTransition = false;
  frameNo += 1;
  frameNow = now;
  if (!comp) return;
  if (outputs.length === 0) {
    wholeCanvas.w = atlas?.width ?? 0;
    wholeCanvas.h = atlas?.height ?? 0;
    comp.target(wholeCanvas);
    comp.clear(0, 0, 0);
    return;
  }
  const t = running;
  const e = t ? fadeAlpha(0, 1, t.start, t.ms, now) : 1;
  if (t && e >= 1) {
    running = null;
    markUsed();
  }
  for (let i = 0; i < outputs.length; i++) {
    const o = outputs[i]!;
    if (!drawn(o)) continue;
    // A region nobody encodes is only seen in the window.
    monitor = !(encoding?.encodes(o.format) ?? false);
    drawProgram(t, e, o.format, regions[i]!, now);
  }
  monitor = true;
  monitorDrawn = false;
  const transiting = t !== null && e < 1;
  // Only when a present follows (a hidden or overloaded window takes no picture).
  const presents = presentTokens === null || presentTokens > 0;
  if (presents && monitorRegion && (encoding?.encodes(display) ?? false) && (mirroredForMonitor(layers[display]) || (transiting && mirroredForMonitor(t.from[display])))) {
    drawProgram(t, e, display, monitorRegion, now);
    monitorDrawn = true;
  }
  if (preview && previewRegion) {
    comp.target(previewRegion);
    comp.clear(0, 0, 0);
    drawLayers(preview.layers[display] ?? NO_LAYERS, previewRegion, now, display);
  }
  monitor = false;
}

/** The program of output `format` (with the transition under way, `e` into it) in region `r`. */
function drawProgram(t: Running | null, e: number, format: string, r: Region, now: number): void {
  if (t && e < 1) {
    drewTransition = true;
    drawTransition(t, format, r, e, now);
    return;
  }
  comp!.target(r);
  comp!.clear(0, 0, 0);
  const list = layers[format];
  if (list) drawLayers(list, r, now, format);
}

function copyRegion(to: OffscreenCanvas, ctx: OffscreenCanvasRenderingContext2D, r: Region): void {
  if (to.width !== r.w || to.height !== r.h) {
    to.width = r.w;
    to.height = r.h;
  }
  ctx.drawImage(atlas!, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
}

/**
 * Copies the displayed output (before the first `canvas` message: the whole atlas) onto the
 * window's canvas; in studio mode that canvas gets the preview and the program view the program.
 */
/**
 * Presents the window allows (`presentToken`, one per animation frame of the window, at most
 * `MAX_PRESENT_TOKENS` kept); `null` until the first token arrives: then every frame is presented.
 * A canvas of this worker reaches the screen through the app's UI process, one surface per
 * present. Without this gate the worker kept presenting when that process fell behind (a loaded
 * machine) or the window was hidden: the surfaces piled up (QA 2026-12-19: the window's graphics
 * memory swung between 0.5 and 7 GB until its process was killed; hidden, 5 GB in 20 s) and the UI
 * process's main thread, which also carries every command (`live_push`), stalled for seconds. The
 * engine sends the first token at once, so a hidden window (no animation frames) presents once.
 */
let presentTokens: number | null = null;
const MAX_PRESENT_TOKENS = 2;

/** `present`, if the window is ready for another picture. */
function presentIfTaken(): void {
  if (presentTokens === null) return present();
  if (presentTokens <= 0) return;
  presentTokens -= 1;
  present();
}

function present(): void {
  if (!view || !canvas || !atlas) return;
  let program: Region | null = outputs.length === 0 ? wholeCanvas : null;
  for (let i = 0; i < outputs.length; i++) if (outputs[i]!.format === display) program = regions[i]!;
  if (monitorDrawn && monitorRegion) program = monitorRegion;
  const main = previewRegion ?? program;
  if (main) copyRegion(canvas, view, main);
  if (previewRegion && program && programCanvas && programView) copyRegion(programCanvas, programView, program);
}

// ---------------------------------------------------------------------------------------------
// Encoding

let origin = nowMs();
let next = 0;
/** Bumped whenever `origin` and `next` restart; a tick that spans a restart discards its frame. */
let clockEpoch = 0;
let encoding: Encoding | null = null;
let microphone = false;

let renderedInSecond = 0;
let statsStart = nowMs();
let peak = 0;
let frameMsSum = 0;
let frameMsMax = 0;
/** Ticks of the last second that drew a transition, and their times. */
let transitionFrames = 0;
let transitionMsSum = 0;
let transitionMsMax = 0;

/** Without microphone input for this long while the microphone is on, silence fills the gap. */
const MIC_GAP_MS = 300;
/** Audio blocks waiting in the encoder at most (about a second of microphone blocks); beyond, samples are dropped. */
const MAX_AUDIO_QUEUE = 48;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Error text in the `[live] <code>: <detail>` form the window translates (`src/live/errors.ts`). */
const coded = (e: unknown) => {
  const m = messageOf(e);
  return m.startsWith('[live]') ? m : `[live] ${m}`;
};

/**
 * Starts the clock at 0 now, or continues a session's clock that started at `at` (an engine made
 * again while live, QA1 #3: the timestamps go on where the old engine's stopped).
 */
function restartClock(at?: number): void {
  const now = nowMs();
  origin = at ?? now;
  next = at === undefined ? 0 : Math.max(0, Math.floor(((now - at) * fps) / 1000));
  clockEpoch += 1;
}

function closeQuietly(encoder: VideoEncoder | AudioEncoder): void {
  try {
    if (encoder.state !== 'closed') encoder.close();
  } catch {
    // Already closed by an error.
  }
}

/** The video encoder of one output, the canvas its frames are made from, and its figures. */
class VideoOut {
  encoder!: VideoEncoder;
  config: Uint8Array | null = null;
  lastKey: number | null = null;
  keyRequested = false;
  encoded = 0;
  dropped = 0;
  keyFrames = 0;
  /** Still encoded (false once the lag fallback stopped it). */
  active = true;
  /** Reduced by the lag fallback. */
  reduced = false;
  /** What is encoded now: the output's own settings, or reduced ones. */
  settings: VideoSettings;
  /** The output's region of the atlas (`relayout`). */
  region: Region;
  /** Encoded and dropped frames at the last lag check. */
  checkedEncoded = 0;
  checkedDropped = 0;
  /** Rebuilds left for this output's encoder (QA1 #4). */
  readonly budget = new RecoveryBudget();
  /** When the encoder last handed out a chunk (or was made): a full queue without output for `ENCODER_STALL_MS` is a stall. */
  lastOutputMs = nowMs();
  /** The last frame of the output's own rate that was taken (`outputFrameSlot`). */
  private slot = -1;
  /**
   * The next frame taken continues the count without counting drops: after a resume, and for the
   * first frame (a clock continued by a new engine starts far from 0).
   */
  private resync = true;
  private crop: OffscreenCanvas | null = null;
  private cropView: OffscreenCanvasRenderingContext2D | null = null;
  /** Reused for every frame: no allocation per frame beyond the VideoFrame itself. */
  private readonly init: VideoFrameInit;

  constructor(readonly output: WorkerOutput) {
    this.settings = output.video;
    this.region = { x: 0, y: 0, w: output.video.width, h: output.video.height };
    this.init = { timestamp: 0, duration: Math.round(1_000_000 / output.video.fps) };
  }

  /**
   * Whether clock frame `index` is one of this output's frames. Frames of its own rate the clock
   * skipped are counted as dropped.
   */
  takes(index: number): boolean {
    const slot = outputFrameSlot(index, fps, this.settings.fps);
    if (this.resync) {
      this.resync = false;
      this.slot = slot - 1;
    }
    if (slot <= this.slot) return false;
    this.dropped += slot - this.slot - 1;
    this.slot = slot;
    return true;
  }

  /** A frame of the output's region of `source`, copied into a canvas of exactly its size. */
  frame(source: OffscreenCanvas, index: number): VideoFrame {
    const { width, height } = this.settings;
    if (!this.crop || this.crop.width !== width || this.crop.height !== height) {
      this.crop = new OffscreenCanvas(width, height);
      this.cropView = this.crop.getContext('2d', { alpha: false });
    }
    if (!this.cropView) throw new Error('no 2D canvas');
    const r = this.region;
    this.cropView.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, width, height);
    this.init.timestamp = frameTimestampUs(index, fps);
    return new VideoFrame(this.crop, this.init);
  }

  /** Encoded again after a stop: the next frame taken continues the count without a gap. */
  resumed(): void {
    this.resync = true;
    this.checkedEncoded = this.encoded;
    this.checkedDropped = this.dropped;
  }
}

/** Encoders and their state while live. */
class Encoding {
  readonly batch = new BatchBuilder();
  readonly videos: VideoOut[];
  audio: AudioEncoder;
  readonly audioClock: AudioClock;
  private audioConfig: Uint8Array | null = null;
  private lastAudioMs: number;
  private rateWarned = false;
  /** Rebuilds left for the audio encoder (each video output has its own, QA1 #4). */
  private readonly audioBudget = new RecoveryBudget();
  /** When the audio encoder last handed out a chunk (or was made). */
  private lastAudioOutputMs: number;
  private over = false;
  /** Seconds in a row in which an output lagged, and when the last fallback step (or the start) was. */
  private lagSeconds = 0;
  private lastStep: number;

  constructor(
    list: readonly WorkerOutput[],
    readonly sampleRate: number,
    originMs: number,
    /** The encoders cannot go on: the stream must stop. */
    private readonly onFailure: (message: string) => void,
  ) {
    // A clock continued by a new engine (`start.originMs`) hands out audio only from now on.
    const now = nowMs();
    this.audioClock = new AudioClock(sampleRate, originMs, now);
    this.lastAudioMs = now;
    this.lastAudioOutputMs = now;
    this.lastStep = now;
    this.videos = list.map((o) => new VideoOut(o));
    for (const v of this.videos) v.encoder = this.createVideo(v);
    this.audio = this.createAudio();
  }

  /** The encoder of output `format` (allocation-free: called per output and frame). */
  video(format: string): VideoOut | null {
    for (let i = 0; i < this.videos.length; i++) if (this.videos[i]!.output.format === format) return this.videos[i]!;
    return null;
  }

  /** Whether output `format` is encoded right now. */
  encodes(format: string): boolean {
    return this.video(format)?.active ?? false;
  }

  /** The regions of the outputs in the atlas (`relayout`). */
  place(list: readonly WorkerOutput[], regionList: readonly Region[]): void {
    for (let i = 0; i < list.length; i++) {
      const v = this.video(list[i]!.format);
      if (v && regionList[i]) v.region = regionList[i]!;
    }
  }

  private createVideo(out: VideoOut): VideoEncoder {
    const track = out.output.track;
    const encoder: VideoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (encoder !== out.encoder) return;
        out.lastOutputMs = nowMs();
        const desc = descriptionBytes(meta?.decoderConfig?.description);
        if (desc && !sameBytes(out.config, desc)) {
          out.config = desc;
          this.batch.add({ track, flags: FLAG_CONFIG, tsUs: chunk.timestamp, data: desc });
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.batch.add({ track, flags: chunk.type === 'key' ? FLAG_KEY : 0, tsUs: chunk.timestamp, data });
      },
      error: (e) => this.failed(encoder, `[live] video encoder: ${e.message}`),
    });
    encoder.configure(videoEncoderConfig(out.settings));
    out.lastOutputMs = nowMs();
    return encoder;
  }

  private createAudio(): AudioEncoder {
    const encoder: AudioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        if (encoder !== this.audio) return;
        this.lastAudioOutputMs = nowMs();
        const desc = descriptionBytes(meta?.decoderConfig?.description);
        if (desc && !sameBytes(this.audioConfig, desc)) {
          this.audioConfig = desc;
          this.batch.add({ track: TRACK_AUDIO, flags: FLAG_CONFIG, tsUs: chunk.timestamp, data: desc });
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.batch.add({ track: TRACK_AUDIO, flags: 0, tsUs: chunk.timestamp, data });
      },
      error: (e) => this.failed(encoder, `[live] audio encoder: ${e.message}`),
    });
    encoder.configure({ ...audioEncoderConfig(), sampleRate: this.sampleRate });
    this.lastAudioOutputMs = nowMs();
    return encoder;
  }

  /**
   * An encoder errored, closed or stalled while live. Each encoder is rebuilt on its own budget
   * (`RecoveryBudget`: `MAX_RECOVERIES` within `RECOVERY_WINDOW_MS`; video with a key frame and its
   * configuration sent again). When the primary video's or the audio's budget is spent, or its
   * rebuild fails, encoding gives up (`failed`: the window restarts the engine or ends the
   * broadcast). When a secondary output's is spent (or its rebuild fails) only that output stops,
   * the others go on (`halt`).
   */
  private failed(encoder: VideoEncoder | AudioEncoder, message: string): void {
    const video = this.videos.find((v) => v.encoder === encoder);
    if (this.over || (!video && encoder !== this.audio) || (video && !video.active)) return;
    const secondary = video !== undefined && video !== this.videos[0];
    const budget = video ? video.budget : this.audioBudget;
    if (!budget.take(nowMs())) {
      if (secondary) this.halt(video, 'failed');
      else this.giveUp(message);
      return;
    }
    try {
      if (video) {
        closeQuietly(video.encoder);
        video.config = null;
        video.encoder = this.createVideo(video);
        video.keyRequested = true;
      } else {
        closeQuietly(this.audio);
        this.audioConfig = null;
        this.audio = this.createAudio();
      }
      post({ type: 'recovered', message });
    } catch (e) {
      if (secondary) this.halt(video, 'failed');
      else this.giveUp(`${message}; ${messageOf(e)}`);
    }
  }

  /**
   * Stops encoding output `v` (lag fallback, or its encoder failed again); the other outputs go on.
   * What it encoded leaves first: nothing of its track follows `degraded`, which takes the track
   * out of the window's backlog gate.
   */
  private halt(v: VideoOut, reason: 'lag' | 'failed'): void {
    v.active = false;
    closeQuietly(v.encoder);
    this.takeBatch();
    post({ type: 'degraded', format: v.output.format, action: 'stopped', width: v.settings.width, height: v.settings.height, reason });
  }

  /**
   * Encodes a stopped output again with a new encoder (its reduced size, if the fallback reduced
   * it), from a key frame; it gets a fresh rebuild and a fresh grace before the lag fallback looks
   * at it again. Null when it runs, else why not.
   */
  resume(format: string, now: number): string | null {
    const v = this.video(format);
    if (!v) return 'unknown output';
    if (this.over) return 'not live';
    if (v.active) return null;
    try {
      v.config = null;
      v.lastKey = null;
      v.keyRequested = true;
      v.budget.reset();
      v.encoder = this.createVideo(v);
      v.active = true;
      v.resumed();
    } catch (e) {
      v.active = false;
      return messageOf(e);
    }
    this.lagSeconds = 0;
    this.lastStep = now;
    return null;
  }

  /** A stalled encoder is closed (its queue goes with it) and rebuilt or given up as a failed one. */
  private stalled(encoder: VideoEncoder | AudioEncoder, message: string): void {
    closeQuietly(encoder);
    this.failed(encoder, message);
  }

  /** QA (debug builds): the encoder of output `format` closes and reports an error, as a failing one does. */
  simulateFailure(format: string): void {
    const v = this.video(format);
    if (!v?.active) return;
    const encoder = v.encoder;
    closeQuietly(encoder);
    this.failed(encoder, '[live] video encoder: QA failure');
  }

  private giveUp(message: string): void {
    this.over = true;
    this.abort();
    this.onFailure(message);
  }

  requestKeyFrames(): void {
    for (const v of this.videos) v.keyRequested = true;
  }

  encodeFrames(source: OffscreenCanvas, index: number, now: number): void {
    for (let i = 0; i < this.videos.length && !this.over; i++) this.encodeFrame(this.videos[i]!, source, index, now);
  }

  private encodeFrame(v: VideoOut, source: OffscreenCanvas, index: number, now: number): void {
    if (!v.active || !v.takes(index)) return;
    if (v.encoder.state === 'closed') {
      this.failed(v.encoder, '[live] video encoder: closed');
      return;
    }
    if (v.encoder.state !== 'configured') return;
    if (v.encoder.encodeQueueSize > MAX_ENCODE_QUEUE) {
      v.dropped += 1;
      // A full queue that hands out nothing any more is a stalled encoder (no error callback ever
      // comes): rebuilt like a failed one (QA1 #8).
      if (now - v.lastOutputMs >= ENCODER_STALL_MS) this.stalled(v.encoder, '[live] video encoder: stalled');
      return;
    }
    const key = wantsKeyFrame(index, fps, v.lastKey, v.keyRequested);
    const frame = v.frame(source, index);
    try {
      v.encoder.encode(frame, { keyFrame: key });
    } finally {
      frame.close();
    }
    if (key) {
      v.lastKey = index;
      v.keyRequested = false;
      v.keyFrames += 1;
    }
    v.encoded += 1;
  }

  /**
   * Once a second: when an output lagged for `LAG_SECONDS` in a row after a grace of
   * `LAG_GRACE_MS` since the start or the last step (encoders settling in do not count), the
   * secondary output is reduced to 720p, or stopped when it is that small already. The primary
   * output is never touched.
   */
  checkLag(now: number): void {
    let lag = false;
    for (const v of this.videos) {
      if (!v.active) continue;
      if (lagging(v.encoded - v.checkedEncoded, v.dropped - v.checkedDropped)) lag = true;
      v.checkedEncoded = v.encoded;
      v.checkedDropped = v.dropped;
    }
    this.lagSeconds = lag && now - this.lastStep >= LAG_GRACE_MS ? this.lagSeconds + 1 : 0;
    if (this.over || this.lagSeconds < LAG_SECONDS) return;
    const step = lagStep(this.videos.map((v) => ({ active: v.active, width: v.settings.width, height: v.settings.height })));
    if (!step) return;
    this.lagSeconds = 0;
    this.lastStep = now;
    const v = this.videos[step.index]!;
    if (step.action === 'reduce') {
      const to = reducedVideo(v.settings);
      try {
        v.encoder.configure(videoEncoderConfig(to));
        v.lastOutputMs = now;
        v.settings = to;
        v.reduced = true;
        v.keyRequested = true;
        relayout();
        post({ type: 'degraded', format: v.output.format, action: 'reduced', width: to.width, height: to.height });
        return;
      } catch {
        // The encoder refused the smaller size: stop the output instead.
      }
    }
    this.halt(v, 'lag');
  }

  /**
   * Hands `frames` samples of `left`/`right` from `skip` on to the audio encoder at `tsUs`. Its
   * queue is bounded (`MAX_AUDIO_QUEUE`): beyond it the samples are dropped, and a full queue that
   * hands out nothing for `ENCODER_STALL_MS` is a stalled encoder (QA1 #8).
   */
  private encodeSamples(left: Float32Array, right: Float32Array, skip: number, frames: number, tsUs: number): void {
    if (this.audio.state === 'closed') {
      this.failed(this.audio, '[live] audio encoder: closed');
      return;
    }
    if (this.audio.state !== 'configured') return;
    if (this.audio.encodeQueueSize > MAX_AUDIO_QUEUE) {
      if (nowMs() - this.lastAudioOutputMs >= ENCODER_STALL_MS) this.stalled(this.audio, '[live] audio encoder: stalled');
      return;
    }
    const planar = new Float32Array(frames * AUDIO.channels);
    planar.set(left.subarray(skip, skip + frames), 0);
    planar.set(right.subarray(skip, skip + frames), frames);
    const data = new AudioData({ format: 'f32-planar', sampleRate: this.sampleRate, numberOfFrames: frames, numberOfChannels: AUDIO.channels, timestamp: tsUs, data: planar });
    try {
      this.audio.encode(data);
    } finally {
      data.close();
    }
  }

  /** Silence for `span`, in parts of at most a second. */
  private encodeZeros(span: AudioSpan): void {
    for (let done = 0; done < span.frames; ) {
      const frames = Math.min(this.sampleRate, span.frames - done);
      const zero = new Float32Array(frames);
      this.encodeSamples(zero, zero, 0, frames, span.tsUs + Math.round((done * 1_000_000) / this.sampleRate));
      done += frames;
    }
  }

  /**
   * Microphone samples, placed on the audio track by the clock (`AudioClock.place`): a block whose
   * time silence already covered is trimmed or dropped. Another sample rate than configured is
   * refused (silence instead).
   */
  encodeAudio(channels: Float32Array[], sampleRate: number, arrivalMs: number): boolean {
    if (sampleRate !== this.sampleRate) {
      if (!this.rateWarned) post({ type: 'error', message: `[live] microphone rate: ${sampleRate} Hz, stream ${this.sampleRate} Hz` });
      this.rateWarned = true;
      return false;
    }
    const left = channels[0];
    if (!left || left.length === 0) return true;
    const p = this.audioClock.place(arrivalMs, left.length);
    // Covered already: not counted as samples that came (the gap rule may fill on).
    if (!p) return true;
    if (p.gap) this.encodeZeros(p.gap);
    this.encodeSamples(left, channels[1] ?? left, p.skip, left.length - p.skip, p.tsUs);
    this.lastAudioMs = arrivalMs;
    return true;
  }

  /** The microphone came on: its first block anchors the audio clock again. */
  microphoneOn(): void {
    this.audioClock.restart();
  }

  /** Silence up to `now` so the stream keeps a continuous audio track without a microphone. */
  encodeSilence(now: number): void {
    const s = this.audioClock.silence(now);
    if (!s) return;
    this.lastAudioMs = now;
    this.encodeZeros(s);
  }

  /**
   * With the microphone on but no samples for `MIC_GAP_MS` (device stalled, window stalled), the
   * gap is filled with silence; real samples of that time that arrive later are dropped.
   */
  fillMicrophoneGap(now: number): void {
    if (now - this.lastAudioMs >= MIC_GAP_MS) this.encodeSilence(now);
  }

  /** The batch of this tick, split at the limits Rust takes (QA1 #11). */
  takeBatch(): void {
    for (const b of this.batch.takeParts()) post({ type: 'batch', bytes: b.buffer as ArrayBuffer }, [b.buffer as ArrayBuffer]);
  }

  /** Closes the encoders without flushing (they failed); what was encoded still leaves. */
  abort(): void {
    this.takeBatch();
    for (const v of this.videos) closeQuietly(v.encoder);
    closeQuietly(this.audio);
  }

  async finish(): Promise<void> {
    this.over = true;
    try {
      for (const v of this.videos) if (v.active && v.encoder.state === 'configured') await v.encoder.flush();
      if (this.audio.state === 'configured') await this.audio.flush();
    } finally {
      this.takeBatch();
      for (const v of this.videos) closeQuietly(v.encoder);
      closeQuietly(this.audio);
    }
  }

  stats(): { totals: OutputStats; outputs: Record<string, OutputStats> } {
    const totals: OutputStats = { encoded: 0, dropped: 0, keyFrames: 0, encodeQueue: 0 };
    const out: Record<string, OutputStats> = {};
    for (const v of this.videos) {
      const s: OutputStats = {
        encoded: v.encoded,
        dropped: v.dropped,
        keyFrames: v.keyFrames,
        encodeQueue: v.active ? v.encoder.encodeQueueSize : 0,
        width: v.settings.width,
        height: v.settings.height,
        state: !v.active ? 'stopped' : v.reduced ? 'reduced' : 'ok',
      };
      out[v.output.format] = s;
      totals.encoded += s.encoded;
      totals.dropped += s.dropped;
      totals.keyFrames += s.keyFrames;
      totals.encodeQueue = Math.max(totals.encodeQueue, s.encodeQueue);
    }
    return { totals, outputs: out };
  }
}

// ---------------------------------------------------------------------------------------------
// Frame clock

const loop = () => void tick();

async function tick(): Promise<void> {
  const epoch = clockEpoch;
  const started = nowMs();
  const due = dueFrame(started, origin, fps, next);
  try {
    const uploading = uploadFrames();
    if (uploading) await uploading;
    if (needsTestPicture()) drawTestPicture(due.index);
    const now = nowMs();
    render(now);
    presentIfTaken();
    // The clock restarted (Go live) during the uploads: this frame belongs to the old clock and
    // is neither encoded nor allowed to move `next` (that would stall the new clock).
    if (epoch === clockEpoch && encoding && atlas) {
      encoding.encodeFrames(atlas, due.index, now);
      if (microphone) encoding?.fillMicrophoneGap(now);
      else encoding?.encodeSilence(now);
      encoding?.takeBatch();
    }
  } catch (e) {
    tickError(`[live] compositor: ${messageOf(e)}`, started);
  }
  const end = nowMs();
  const took = end - started;
  frameMsSum += took;
  if (took > frameMsMax) frameMsMax = took;
  if (drewTransition) {
    transitionFrames += 1;
    transitionMsSum += took;
    if (took > transitionMsMax) transitionMsMax = took;
  }
  renderedInSecond += 1;
  if (end - statsStart >= 1000) sendStats(end);
  if (epoch === clockEpoch) next = due.index + 1;
  setTimeout(loop, frameDelay(nowMs(), origin, fps, next));
}

/** The last error of a frame tick and when it was said: the same one again is said at most every `TICK_ERROR_EVERY_MS`. */
let lastTickError = '';
let lastTickErrorAt = -Infinity;
const TICK_ERROR_EVERY_MS = 10_000;

/** An error of a frame tick; one that repeats every frame is said once per `TICK_ERROR_EVERY_MS` (QA1 #21). */
function tickError(message: string, now: number): void {
  if (message === lastTickError && now - lastTickErrorAt < TICK_ERROR_EVERY_MS) return;
  lastTickError = message;
  lastTickErrorAt = now;
  post({ type: 'error', message });
}

function sendStats(now: number): void {
  encoding?.checkLag(now);
  const enc = encoding?.stats();
  let trackInWorker = true;
  for (const s of sourceList) if (s.decl.feed === 'video' && s.viaFrames && s.cur.shown) trackInWorker = false;
  const stats: EngineStats = {
    fps: Math.round((renderedInSecond * 1000) / (now - statsStart)),
    encoding: encoding !== null,
    encoded: enc?.totals.encoded ?? 0,
    dropped: enc?.totals.dropped ?? 0,
    keyFrames: enc?.totals.keyFrames ?? 0,
    encodeQueue: enc?.totals.encodeQueue ?? 0,
    levelDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity,
    trackInWorker,
    outputs: enc?.outputs ?? {},
    frameMs: renderedInSecond > 0 ? Math.round((frameMsSum / renderedInSecond) * 100) / 100 : 0,
    frameMsMax: Math.round(frameMsMax * 100) / 100,
  };
  if (transitionFrames > 0) {
    stats.transition = { frames: transitionFrames, frameMs: Math.round((transitionMsSum / transitionFrames) * 100) / 100, frameMsMax: Math.round(transitionMsMax * 100) / 100 };
  }
  post({ type: 'stats', stats });
  renderedInSecond = 0;
  statsStart = now;
  peak = 0;
  frameMsSum = 0;
  frameMsMax = 0;
  transitionFrames = 0;
  transitionMsSum = 0;
  transitionMsMax = 0;
}

function levelOf(channels: Float32Array[]): void {
  for (const ch of channels) for (let i = 0; i < ch.length; i += 4) peak = Math.max(peak, Math.abs(ch[i]!));
}

/** Bumped by `stop`: a start still checking the encoder configuration is then abandoned. */
let startToken = 0;

/** The encoders gave up while live (`Encoding.giveUp`): no more batches; the window stops the stream. */
function encodingFailed(message: string): void {
  encoding = null;
  relayout();
  post({ type: 'failed', message });
}

async function startEncoding(video: VideoSettings, sampleRate: number, originMs: number | undefined): Promise<void> {
  if (encoding) {
    post({ type: 'started', ok: false, error: '[live] settings: already live' });
    return;
  }
  const token = ++startToken;
  const key = encodedKey;
  // Without encoded outputs set (`canvas`), one output from `start.video` on the 16:9 track.
  const encoded = outputs.filter(isEncoded);
  const list: WorkerOutput[] = encoded.length > 0 ? encoded : [{ format: 'landscape', base: { w: video.width, h: video.height }, video, track: TRACK_VIDEO_LANDSCAPE }];
  try {
    const audioConfig = { ...audioEncoderConfig(), sampleRate };
    const [a, ...v] = await Promise.all([AudioEncoder.isConfigSupported(audioConfig), ...list.map((o) => VideoEncoder.isConfigSupported(videoEncoderConfig(o.video)))]);
    const refused = list.find((_, i) => !v[i]?.supported);
    if (refused) throw new Error(`[live] video unsupported: ${refused.video.codec} ${refused.video.width}×${refused.video.height}`);
    if (!a?.supported) throw new Error(`[live] audio unsupported: ${audioConfig.codec} ${sampleRate} Hz`);
    if (token !== startToken || encoding || key !== encodedKey) throw new Error('[live] settings: start cancelled');
    restartClock(originMs);
    encoding = new Encoding(list, sampleRate, origin, encodingFailed);
    relayout();
    post({ type: 'started', ok: true, error: null, originMs: origin });
  } catch (err) {
    encoding = null;
    post({ type: 'started', ok: false, error: coded(err) });
  }
}

async function stopEncoding(): Promise<void> {
  startToken += 1;
  const e = encoding;
  encoding = null;
  // An output reduced while live is drawn at its own size again.
  if (e) relayout();
  if (e) {
    try {
      await e.finish();
    } catch (err) {
      post({ type: 'error', message: coded(err) });
    }
  }
  post({ type: 'stopped' });
}

/** Debug and QA builds: colours at `points` of output `format`'s region (null: the preview) in the last frame. */
function qaPixels(format: string | null, points: [number, number][]): [number, number, number, number][] | null {
  const i = format === null ? -1 : outputs.findIndex((o) => o.format === format);
  const r = format === null ? previewRegion : (regions[i] ?? null);
  if (!comp || !r) return null;
  return points.map(([x, y]) => comp!.readPixel(r.x + Math.min(r.w - 1, Math.max(0, x)), r.y + Math.min(r.h - 1, Math.max(0, y))));
}

/** The GPU context is gone: draw nothing more and tell the window once (it makes a new engine, which on air continues the session: QA1 #3). */
function contextLost(): void {
  if (!comp) return;
  comp = null;
  post({ type: 'lost', message: '[live] compositor: the graphics context was lost (GPU restarted)' });
}

scope.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'init': {
      canvas = m.canvas;
      fps = m.fps;
      testLabel = m.testLabel;
      canvas.width = m.width;
      canvas.height = m.height;
      view = canvas.getContext('2d', { alpha: false });
      atlas = new OffscreenCanvas(m.width, m.height);
      // A lost GPU context (GPU process restarted, GPU switched) leaves every GL call without effect:
      // the picture would freeze or go black on air without a word. Say so; the window replaces
      // the engine (a new worker with a new context gets every source again).
      atlas.addEventListener('webglcontextlost', (ev) => {
        ev.preventDefault();
        contextLost();
      });
      let webgl2 = true;
      try {
        comp = new Compositor(atlas, (message) => post({ type: 'error', message: `[live] compositor: ${message}` }));
      } catch (err) {
        webgl2 = false;
        post({ type: 'error', message: `[live] compositor: ${messageOf(err)}` });
      }
      post({ type: 'ready', webgl2 });
      restartClock();
      void tick();
      break;
    }
    case 'canvas':
      setOutputs(m.outputs, m.display);
      break;
    case 'scene':
      setScene(m.sceneId, m.layers, m.transition);
      break;
    case 'preview':
      setPreview(m.preview);
      break;
    case 'programView':
      programCanvas = m.canvas;
      programView = m.canvas?.getContext('2d', { alpha: false }) ?? null;
      break;
    case 'resumeOutput': {
      const error = encoding ? encoding.resume(m.format, nowMs()) : 'not live';
      post({ type: 'resumed', format: m.format, ok: error === null, error });
      break;
    }
    case 'qaFailOutput':
      if (import.meta.env.DEV) encoding?.simulateFailure(m.format);
      break;
    case 'qaLoseContext':
      if (import.meta.env.DEV || __SOZZINI_QA__) comp?.qaLoseContext();
      break;
    case 'presentToken':
      presentTokens = Math.min(MAX_PRESENT_TOKENS, (presentTokens ?? 0) + 1);
      break;
    case 'sources':
      setSources(m.sources);
      break;
    case 'sourceTrack': {
      const s = sources.get(m.id);
      if (!s || s.decl.feed !== 'video') {
        m.track.stop();
        post({ type: 'sourceTrack', id: m.id, ok: false, error: 'unknown video source' });
        break;
      }
      void readTrack(s, m.track);
      break;
    }
    case 'sourceFrame': {
      // The receipt first: the window sends the next frame of this source only after it.
      post({ type: 'sourceTaken', id: m.id });
      const s = sources.get(m.id);
      if (!s || s.decl.feed !== 'video' || s.reader) {
        m.frame.close();
        break;
      }
      s.frame?.close();
      s.frame = m.frame;
      s.viaFrames = true;
      break;
    }
    case 'sourceBitmap':
      try {
        setBitmap(m.id, m.bitmap, m.fadeMs, m.format);
      } finally {
        post(m.format === undefined ? { type: 'sourceTaken', id: m.id } : { type: 'sourceTaken', id: m.id, format: m.format });
      }
      break;
    case 'sourceForget':
      forgetFormat(m.id, m.format);
      break;
    case 'sourceRemove':
      removeSource(m.id);
      break;
    case 'filterLut':
      if (!comp) break;
      try {
        comp.setFilterLut(m.id, m.size, m.data);
      } catch (err) {
        post({ type: 'error', message: `[live] compositor: LUT ${m.id}: ${messageOf(err)}` });
      }
      assetRev += 1;
      break;
    case 'filterImage':
      try {
        comp?.setFilterImage(m.id, m.bitmap);
      } catch (err) {
        post({ type: 'error', message: `[live] compositor: mask ${m.id}: ${messageOf(err)}` });
      } finally {
        m.bitmap?.close();
      }
      assetRev += 1;
      break;
    case 'qaPixels':
      if (import.meta.env.DEV || __SOZZINI_QA__) post({ type: 'qaPixels', format: m.format, pixels: qaPixels(m.format, m.points) });
      break;
    case 'audio':
      levelOf(m.channels);
      if (encoding && microphone) encoding.encodeAudio(m.channels, m.sampleRate, m.arrivalMs);
      break;
    case 'microphone':
      if (m.on && !microphone) encoding?.microphoneOn();
      microphone = m.on;
      break;
    case 'start':
      void startEncoding(m.video, m.sampleRate, m.originMs);
      break;
    case 'stop':
      void stopEncoding();
      break;
    case 'keyframe':
      encoding?.requestKeyFrames();
      break;
  }
};
