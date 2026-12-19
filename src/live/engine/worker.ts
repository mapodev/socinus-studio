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
 */
import { BatchBuilder, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO, TRACK_VIDEO_LANDSCAPE } from '../batch';
import { AudioClock, dueFrame, frameDelay, frameTimestampUs, nowMs } from '../clock';
import { MAX_ENCODE_QUEUE, audioEncoderConfig, descriptionBytes, sameBytes, videoEncoderConfig, wantsKeyFrame, AUDIO, type VideoSettings } from '../encode';
import { palettes } from '../../theme/colors';
import { fadeAlpha, gradientDirection, layerQuad, layoutRegions, QUAD_LENGTH, type Region } from './fit';
import { LAG_GRACE_MS, LAG_SECONDS, lagStep, lagging, outputFrameSlot, reducedVideo } from './outputs';
import { Compositor } from './gl';
import type { EngineStats, FromWorker, OutputStats, ToWorker, WorkerLayer, WorkerOutput, WorkerSource } from './protocol';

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

const isEncoded = (o: WorkerOutput) => o.encode !== false;

/** One picture of a source in the GL context. */
interface Picture {
  tex: WebGLTexture | null;
  w: number;
  h: number;
  shown: boolean;
}

interface Src {
  decl: WorkerSource;
  /** Drawn by a layer of the current scene on some output; only those are uploaded. */
  used: boolean;
  /** Video: the newest frame, not uploaded yet (owned here, closed when replaced or uploaded). */
  frame: VideoFrame | null;
  reader: ReadableStreamDefaultReader<VideoFrame> | null;
  track: MediaStreamTrack | null;
  /** Video: fed by `sourceFrame` (the window's fallback) rather than by a track. */
  viaFrames: boolean;
  /** Video: the last uploaded frame. Bitmap: the current picture. */
  cur: Picture;
  /** Bitmap: the previous picture while it fades out. */
  prev: Picture;
  /** Opacity the previous picture had when the fade began. */
  prevAlpha: number;
  fadeStart: number;
  fadeMs: number;
  /** Colour: gradient direction. */
  dirX: number;
  dirY: number;
}

const sources = new Map<string, Src>();
/** `sources` as a list, for loops in the frame tick that allocate no iterator. */
let sourceList: Src[] = [];

const picture = (): Picture => ({ tex: null, w: 0, h: 0, shown: false });

function newSource(decl: WorkerSource): Src {
  return { decl, used: false, frame: null, reader: null, track: null, viaFrames: false, cur: picture(), prev: picture(), prevAlpha: 0, fadeStart: 0, fadeMs: 0, dirX: 0, dirY: -1 };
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
}

/** Which sources the current scene draws on the current outputs. */
function markUsed(): void {
  for (const s of sourceList) s.used = false;
  for (const o of outputs) {
    for (const l of layers[o.format] ?? []) {
      const s = sources.get(l.source);
      if (s) s.used = true;
    }
  }
}

function setSources(list: WorkerSource[]): void {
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
    if (decl.feed === 'colour') {
      const d = gradientDirection(decl.angle);
      s.dirX = d.x;
      s.dirY = d.y;
    }
  }
  sourceList = [...sources.values()];
  markUsed();
}

function removeSource(id: string): void {
  const s = sources.get(id);
  if (!s) return;
  forget(s);
  sources.delete(id);
  sourceList = [...sources.values()];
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

/** Places the outputs in the atlas again (new outputs, or an encoder reduced while live). */
function relayout(): void {
  const layout = layoutRegions(outputs.map(drawnSize));
  regions = layout.regions;
  if (atlas && outputs.length > 0 && (atlas.width !== layout.w || atlas.height !== layout.h)) {
    atlas.width = layout.w;
    atlas.height = layout.h;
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
}

async function uploadViaBitmap(s: Src, tex: WebGLTexture, frame: VideoFrame): Promise<void> {
  try {
    await comp!.uploadViaBitmap(tex, frame);
    // Removed or replaced while uploading: its texture is gone.
    if (sources.get(s.decl.id) === s && s.cur.tex === tex) pictureUploaded(s, frame);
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
    const tex = (s.cur.tex ??= comp.createTexture());
    let direct: boolean;
    try {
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

/** A bitmap source's new picture (null = empty): the old one fades out over `fadeMs`, the new one in. */
function setBitmap(id: string, bitmap: ImageBitmap | null, fadeMs: number): void {
  const s = sources.get(id);
  if (!s || s.decl.feed !== 'bitmap' || !comp) {
    bitmap?.close();
    return;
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
const testPicture: Picture = { tex: null, w: TEST_W, h: TEST_H, shown: true };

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

function drawPicture(p: Picture, l: WorkerLayer, r: Region, mirror: boolean, alpha: number): void {
  if (!comp || !p.tex || !p.shown || alpha <= 0) return;
  if (layerQuad(quad, l, r.w, r.h, p.w, p.h, mirror)) comp.drawTexture(p.tex, quad, alpha);
}

function drawLayer(l: WorkerLayer, r: Region, now: number): void {
  const s = sources.get(l.source);
  if (!s || !comp) return;
  const d = s.decl;
  switch (d.feed) {
    case 'colour':
      if (layerQuad(quad, l, r.w, r.h, 0, 0, false)) comp.drawColour(quad, d.colour, d.colour2 ?? d.colour, s.dirX, s.dirY, l.opacity);
      return;
    case 'video':
      if (s.cur.shown) drawPicture(s.cur, l, r, d.mirror, l.opacity);
      else drawPicture(testPicture, l, r, false, l.opacity);
      return;
    case 'bitmap': {
      const e = fadeAlpha(0, 1, s.fadeStart, s.fadeMs, now);
      if (e < 1) drawPicture(s.prev, l, r, false, l.opacity * s.prevAlpha * (1 - e));
      drawPicture(s.cur, l, r, false, l.opacity * e);
      return;
    }
  }
}

/** Whether an output is drawn this frame: the displayed one, and those encoded right now. */
function drawn(o: WorkerOutput): boolean {
  return o.format === display || (encoding?.encodes(o.format) ?? false);
}

/**
 * Composes the drawn outputs into their regions; before the first `canvas` message, the whole
 * atlas stays black.
 */
function render(now: number): void {
  if (!comp) return;
  if (outputs.length === 0) {
    wholeCanvas.w = atlas?.width ?? 0;
    wholeCanvas.h = atlas?.height ?? 0;
    comp.target(wholeCanvas);
    comp.clear(0, 0, 0);
    return;
  }
  for (let i = 0; i < outputs.length; i++) {
    const o = outputs[i]!;
    if (!drawn(o)) continue;
    const r = regions[i]!;
    comp.target(r);
    comp.clear(0, 0, 0);
    const list = layers[o.format];
    if (!list) continue;
    for (let j = 0; j < list.length; j++) drawLayer(list[j]!, r, now);
  }
}

/** Copies the displayed output (before the first `canvas` message: the whole atlas) onto the window's canvas. */
function present(): void {
  if (!view || !canvas || !atlas) return;
  let r: Region | null = outputs.length === 0 ? wholeCanvas : null;
  for (let i = 0; i < outputs.length; i++) if (outputs[i]!.format === display) r = regions[i]!;
  if (!r) return;
  if (canvas.width !== r.w || canvas.height !== r.h) {
    canvas.width = r.w;
    canvas.height = r.h;
  }
  view.drawImage(atlas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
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

/** Without microphone input for this long while the microphone is on, silence fills the gap. */
const MIC_GAP_MS = 300;
/** An encoder that fails while live is rebuilt this often per broadcast before the stream stops. */
const MAX_RECOVERIES = 1;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Error text in the `[live] <code>: <detail>` form the window translates (`src/live/errors.ts`). */
const coded = (e: unknown) => {
  const m = messageOf(e);
  return m.startsWith('[live]') ? m : `[live] ${m}`;
};

function restartClock(): void {
  origin = nowMs();
  next = 0;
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
  /** The last frame of the output's own rate that was taken (`outputFrameSlot`). */
  private slot = -1;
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
  private recoveries = 0;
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
    this.audioClock = new AudioClock(sampleRate, originMs);
    this.lastAudioMs = originMs;
    this.lastStep = originMs;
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
    return encoder;
  }

  private createAudio(): AudioEncoder {
    const encoder: AudioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        if (encoder !== this.audio) return;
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
    return encoder;
  }

  /**
   * An encoder errored or closed while live. It is rebuilt once per broadcast (video with a key
   * frame and its configuration sent again); a second failure, or a failing rebuild, ends it.
   */
  private failed(encoder: VideoEncoder | AudioEncoder, message: string): void {
    const video = this.videos.find((v) => v.encoder === encoder);
    if (this.over || (!video && encoder !== this.audio) || (video && !video.active)) return;
    if (this.recoveries >= MAX_RECOVERIES) {
      this.giveUp(message);
      return;
    }
    this.recoveries += 1;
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
      this.giveUp(`${message}; ${messageOf(e)}`);
    }
  }

  private giveUp(message: string): void {
    this.over = true;
    this.abort();
    this.onFailure(message);
  }

  requestKeyFrames(): void {
    for (const v of this.videos) v.keyRequested = true;
  }

  encodeFrames(source: OffscreenCanvas, index: number): void {
    for (let i = 0; i < this.videos.length && !this.over; i++) this.encodeFrame(this.videos[i]!, source, index);
  }

  private encodeFrame(v: VideoOut, source: OffscreenCanvas, index: number): void {
    if (!v.active || !v.takes(index)) return;
    if (v.encoder.state === 'closed') {
      this.failed(v.encoder, '[live] video encoder: closed');
      return;
    }
    if (v.encoder.state !== 'configured') return;
    if (v.encoder.encodeQueueSize > MAX_ENCODE_QUEUE) {
      v.dropped += 1;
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
    v.active = false;
    closeQuietly(v.encoder);
    post({ type: 'degraded', format: v.output.format, action: 'stopped', width: v.settings.width, height: v.settings.height });
  }

  private encodeSamples(channels: Float32Array[], arrivalMs: number): void {
    if (this.audio.state === 'closed') {
      this.failed(this.audio, '[live] audio encoder: closed');
      return;
    }
    if (this.audio.state !== 'configured') return;
    const left = channels[0];
    if (!left || left.length === 0) return;
    const right = channels[1] ?? left;
    const frames = left.length;
    const planar = new Float32Array(frames * AUDIO.channels);
    planar.set(left, 0);
    planar.set(right, frames);
    const data = new AudioData({ format: 'f32-planar', sampleRate: this.sampleRate, numberOfFrames: frames, numberOfChannels: AUDIO.channels, timestamp: this.audioClock.stamp(arrivalMs, frames), data: planar });
    try {
      this.audio.encode(data);
    } finally {
      data.close();
    }
  }

  /** Microphone samples; another sample rate than configured is refused (silence instead). */
  encodeAudio(channels: Float32Array[], sampleRate: number, arrivalMs: number): boolean {
    if (sampleRate !== this.sampleRate) {
      if (!this.rateWarned) post({ type: 'error', message: `[live] microphone rate: ${sampleRate} Hz, stream ${this.sampleRate} Hz` });
      this.rateWarned = true;
      return false;
    }
    this.encodeSamples(channels, arrivalMs);
    this.lastAudioMs = arrivalMs;
    return true;
  }

  /** Silence up to `now` so the stream keeps a continuous audio track without a microphone. */
  encodeSilence(now: number): void {
    const frames = Math.min(Math.round(((now - this.lastAudioMs) / 1000) * this.sampleRate), this.sampleRate);
    if (frames < 256) return;
    this.lastAudioMs = now;
    const zero = new Float32Array(frames);
    this.encodeSamples([zero, zero], now);
  }

  /**
   * With the microphone on but no samples for `MIC_GAP_MS` (device stalled, worklet starved), the
   * gap is filled with silence; the audio clock re-anchors when real samples return.
   */
  fillMicrophoneGap(now: number): void {
    if (now - this.lastAudioMs >= MIC_GAP_MS) this.encodeSilence(now);
  }

  takeBatch(): void {
    const b = this.batch.take();
    if (b) post({ type: 'batch', bytes: b.buffer as ArrayBuffer }, [b.buffer as ArrayBuffer]);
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
    present();
    // The clock restarted (Go live) during the uploads: this frame belongs to the old clock and
    // is neither encoded nor allowed to move `next` (that would stall the new clock).
    if (epoch === clockEpoch && encoding && atlas) {
      encoding.encodeFrames(atlas, due.index);
      if (microphone) encoding?.fillMicrophoneGap(now);
      else encoding?.encodeSilence(now);
      encoding?.takeBatch();
    }
  } catch (e) {
    post({ type: 'error', message: `[live] compositor: ${messageOf(e)}` });
  }
  const end = nowMs();
  const took = end - started;
  frameMsSum += took;
  if (took > frameMsMax) frameMsMax = took;
  renderedInSecond += 1;
  if (end - statsStart >= 1000) sendStats(end);
  if (epoch === clockEpoch) next = due.index + 1;
  setTimeout(loop, frameDelay(nowMs(), origin, fps, next));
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
  post({ type: 'stats', stats });
  renderedInSecond = 0;
  statsStart = now;
  peak = 0;
  frameMsSum = 0;
  frameMsMax = 0;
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

async function startEncoding(video: VideoSettings, sampleRate: number): Promise<void> {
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
    restartClock();
    encoding = new Encoding(list, sampleRate, origin, encodingFailed);
    relayout();
    post({ type: 'started', ok: true, error: null });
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
      let webgl2 = true;
      try {
        comp = new Compositor(atlas);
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
      layers = m.layers;
      markUsed();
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
      setBitmap(m.id, m.bitmap, m.fadeMs);
      break;
    case 'sourceRemove':
      removeSource(m.id);
      break;
    case 'audio':
      levelOf(m.channels);
      if (encoding && microphone) encoding.encodeAudio(m.channels, m.sampleRate, m.arrivalMs);
      break;
    case 'microphone':
      microphone = m.on;
      break;
    case 'start':
      void startEncoding(m.video, m.sampleRate);
      break;
    case 'stop':
      void stopEncoding();
      break;
    case 'keyframe':
      encoding?.requestKeyFrames();
      break;
  }
};
