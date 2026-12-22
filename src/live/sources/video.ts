/**
 * Video sources of the Live Studio (1.0.0 package F): a video file of the media library (MP4/H.264,
 * MOV, WebM — whatever the webview decodes) played by a `<video>` element, or an animated GIF played
 * by `ImageDecoder` where the webview has it. Each new frame is drawn into a bitmap and sent to the
 * compositor (`LiveEngine.sourceBitmap`, the path of the picture sources), at most at the output
 * frame rate and at most at the largest active output side, so a source that ended can show nothing
 * (no test picture) and fade.
 *
 * - **Only on air**: a player opens its file when its scene first goes on air and plays only while
 *   an item of the source is drawn in the program scene (or in the scene going out while a
 *   transition runs); otherwise it is paused (no decoding). Leaving the air with "restart" on, it
 *   seeks back to its in point at once, so its first frame is ready when the scene comes back. A
 *   source no scene uses, or a new file, closes the element.
 * - **Cued** (studio mode, package I): a video of the preview scene opens and stands paused on its
 *   first frame (or where it stopped, without "restart"); it starts when the scene goes to program.
 * - **Pre-roll** (quick mode too): up to `PREROLL_SOURCES` videos of scenes that are not on air are
 *   cued the same way, the scenes after the program scene first, so a cut to them shows their
 *   picture at once instead of the other layers on black for the first ~200 ms (QA 2026-12-19). An
 *   element stays open once opened (as after its first time on air), up to `MAX_IDLE_PLAYERS` idle
 *   ones: beyond, the longest idle one closes (its picture stays in the compositor).
 * - **Part and end**: from `inS` to `outS` (null = the end of the file); looped (a whole file loops
 *   natively, a part by seeking back), or at its end the last frame stays (`hold`) or fades out
 *   (`hide`).
 * - **Sound**: kept silent until the audio mixer (package H) offers `provideVideoAudio`; then each
 *   element is routed into the program mix there with the source's mute and volume.
 * - **Runtime controls**: play, pause and restart (`VideoSources.command`), not saved with the show.
 * - **WebM**: WebKit plays WebM from `livemedia:` but marks its frames as foreign despite CORS (a
 *   drawn frame taints the canvas). A WebM file up to `MAX_WEBM_BYTES` is therefore read whole and
 *   played through Media Source Extensions (data the page appends is its own in every origin); a
 *   `blob:` URL is the fallback where MSE cannot take the file, but its frames are foreign too in the
 *   app's own origin `tauri://localhost` (only a dev server's `http://localhost` origin draws them;
 *   QA 2026-12-20). A larger file is refused with a hint to convert it to MP4.
 */
import { liveMediaUrl, type LiveMediaItem } from '../../ipc/api';
import { activeFormats, isDrawn, layoutFor, type LiveShow, type VideoSource } from '../scene/model';
import type { Size } from '../scene/transform';
import type { LiveState, LiveStore } from '../store';
import { cuedSceneId, runningSceneIds } from '../studio';
import { capSize, MAX_PAINT_SIDE, MIN_DECODE_SIDE, type PaintError, type Sink } from './paint';

/** Fade of a video that hides at its end, and of its first frame when it comes back. */
export const HIDE_FADE_MS = 300;
/**
 * While playing, a frame is sent at least this often even when the webview stops its frame
 * callbacks (a hidden window throttles them); the out point is checked then too.
 */
export const WATCHDOG_MS = 250;
/** Media times this close (seconds) count as the same position. */
export const EPS = 0.02;
/** Most videos of scenes off air that are opened ahead of their first take (pre-roll, `videoEnvs`). */
export const PREROLL_SOURCES = 4;
/**
 * Elements of videos neither on air, cued nor pre-rolled that stay open at most; beyond, the longest
 * idle one closes and opens again where it stood when it is needed (QA1 #9: a show with many clips
 * kept every one open, up to 256 MB each for WebM, until the decoder sessions ran out).
 */
export const MAX_IDLE_PLAYERS = 2;
/** Largest WebM file played (read whole into memory, see above). */
export const MAX_WEBM_BYTES = 256 * 1024 * 1024;

/** A WebM file too large to be read into memory: convert it to MP4. */
/** The head of a WebM file searched for its codecs (the Tracks element comes before the clusters). */
export const WEBM_HEAD_BYTES = 1024 * 1024;
/** A WebM file goes into its Media Source in parts of this size. */
const MSE_PART_BYTES = 8 * 1024 * 1024;

/**
 * The Media Source type of a WebM file from its head (the tracks' `CodecID`s), e.g.
 * `video/webm; codecs="vp9,opus"`; null without a VP8/VP9 video track (AV1 needs a full codec
 * string that the head does not give; such files take the `blob:` path).
 */
export function webmType(head: Uint8Array): string | null {
  let text = '';
  for (let i = 0; i < head.length; i++) text += String.fromCharCode(head[i]!);
  const video = text.includes('V_VP9') ? 'vp9' : text.includes('V_VP8') ? 'vp8' : null;
  if (!video) return null;
  const audio = text.includes('A_OPUS') ? 'opus' : text.includes('A_VORBIS') ? 'vorbis' : null;
  return `video/webm; codecs="${audio ? `${video},${audio}` : video}"`;
}

/** Appends a whole file to a Media Source on `v`; resolves with the object URL once all is in. */
async function playThroughMediaSource(v: HTMLVideoElement, buf: ArrayBuffer, type: string, signal: AbortSignal): Promise<string> {
  const ms = new MediaSource();
  const url = URL.createObjectURL(ms);
  try {
    v.src = url;
    await new Promise<void>((resolve, reject) => {
      ms.addEventListener('sourceopen', () => resolve(), { once: true });
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
    const sb = ms.addSourceBuffer(type);
    // In parts: one append of a large file can exceed what the webview takes at once.
    for (let at = 0; at < buf.byteLength; at += MSE_PART_BYTES) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      await new Promise<void>((resolve, reject) => {
        sb.addEventListener('updateend', () => resolve(), { once: true });
        sb.addEventListener('error', () => reject(new Error('MSE append failed')), { once: true });
        sb.appendBuffer(buf.slice(at, Math.min(buf.byteLength, at + MSE_PART_BYTES)));
      });
    }
    ms.endOfStream();
    return url;
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

export function webmTooLarge(item: Pick<LiveMediaItem, 'format' | 'bytes'>): boolean {
  return item.format === 'webm' && item.bytes > MAX_WEBM_BYTES;
}

// ---------------------------------------------------------------------------------------------
// Pure parts.

/** Whether a library item can be played by a video source: a video, or a GIF where `gif` says GIFs animate. */
export function isPlayable(item: LiveMediaItem, gif: boolean): boolean {
  return item.kind === 'video' || (gif && item.kind === 'image' && item.format === 'gif');
}

/** What a player needs besides its source. */
export interface VideoEnv {
  /** Drawn in the program scene on some active output: plays (else paused). */
  onAir: boolean;
  /** In the preview scene of studio mode, or pre-rolled (not on air): opened, paused at its first frame. */
  cued?: boolean;
  /** Highest frame rate of the active outputs: frames are sent at most this often. */
  fps: number;
  /** Longest side of the bitmaps: the largest active output side. */
  maxSide: number;
  /** The chosen file; null when none is chosen, it is gone, or it cannot be played here. */
  media: LiveMediaItem | null;
}

/**
 * Surroundings of every video source a scene uses (pure). `gif`: GIFs can be played here.
 * `outgoing`: the scene going out while a transition runs (on air until it is gone).
 */
export function videoEnvs(show: LiveShow, media: ReadonlyMap<string, LiveMediaItem>, gif: boolean, outgoing: LiveState['outgoing'] = null): Map<string, VideoEnv> {
  const active = activeFormats(show);
  const formats = active.length ? active : show.formats.slice(0, 1);
  const out = new Map<string, VideoEnv>();
  if (formats.length === 0) return out;
  const fps = Math.max(...formats.map((f) => f.fps));
  const maxSide = Math.min(MAX_PAINT_SIDE, Math.max(MIN_DECODE_SIDE, ...formats.map((f) => Math.max(f.output.w, f.output.h))));
  const drawnIn = (sceneId: string | null, into: Set<string>) => {
    const scene = show.scenes.find((s) => s.id === sceneId);
    for (const item of scene?.items ?? []) {
      if (formats.some((f) => isDrawn(item, layoutFor(item, f, show.formats)))) into.add(item.sourceId);
    }
  };
  const onAir = new Set<string>();
  const running = show.scenes.some((s) => s.id === show.programSceneId) ? runningSceneIds(show, outgoing) : [show.scenes[0]?.id ?? null];
  for (const id of running) drawnIn(id, onAir);
  const cued = new Set<string>();
  drawnIn(cuedSceneId(show), cued);
  // Pre-roll: videos of the scenes after the program scene (wrapping), up to PREROLL_SOURCES.
  const videos = new Set(show.sources.filter((s) => s.kind === 'video').map((s) => s.id));
  const at = show.scenes.findIndex((s) => s.id === show.programSceneId);
  const ahead = [...show.scenes.slice(at + 1), ...show.scenes.slice(0, Math.max(0, at))];
  const preroll = new Set<string>();
  for (const scene of ahead) {
    const drawn = new Set<string>();
    drawnIn(scene.id, drawn);
    for (const id of drawn) {
      if (preroll.size >= PREROLL_SOURCES) break;
      if (videos.has(id) && !onAir.has(id) && !cued.has(id)) preroll.add(id);
    }
  }
  const used = new Set(show.scenes.flatMap((s) => s.items.map((i) => i.sourceId)));
  for (const source of show.sources) {
    if (source.kind !== 'video' || !used.has(source.id)) continue;
    const item = source.mediaId ? media.get(source.mediaId) : undefined;
    const env: VideoEnv = { onAir: onAir.has(source.id), fps, maxSide, media: item && isPlayable(item, gif) ? item : null };
    if (!env.onAir && (cued.has(source.id) || preroll.has(source.id))) env.cued = true;
    out.set(source.id, env);
  }
  return out;
}

/** The part played, within a file of `duration` seconds (not known yet: as set). */
export function partOf(source: Pick<VideoSource, 'inS' | 'outS'>, duration: number): { start: number; end: number } {
  const known = Number.isFinite(duration) && duration > 0;
  const start = known ? Math.min(source.inS, Math.max(0, duration - EPS)) : source.inS;
  let end = source.outS ?? (known ? duration : Infinity);
  if (known) end = Math.min(end, duration);
  if (end <= start + EPS) end = known ? duration : Infinity;
  return { start, end };
}

/** A whole file that loops: the element loops it without a seek (no gap). */
export function loopsNatively(source: Pick<VideoSource, 'loop' | 'inS' | 'outS'>): boolean {
  return source.loop && source.inS <= 0 && source.outS === null;
}

/** Bitmap size of a frame: the picture's own size, scaled down to `maxSide` and the paint budget. */
export function frameSize(width: number, height: number, maxSide: number): Size {
  const k = Math.min(1, maxSide / Math.max(width, height, 1));
  return capSize({ w: width * k, h: height * k });
}

// ---------------------------------------------------------------------------------------------
// Media drivers: what plays a file (a `<video>`, the GIF decoder, or a fake in tests).

/** `loaded`: length and size known; `data`: the current frame can be drawn (it may come after `seeked`). */
export type DriverEvent = 'loaded' | 'seeked' | 'data' | 'ended' | 'time' | 'error';

export interface MediaDriver {
  /** Picture size; 0 until known. */
  readonly width: number;
  readonly height: number;
  /** Seconds; NaN until known. */
  readonly duration: number;
  readonly currentTime: number;
  readonly paused: boolean;
  /** A frame can be drawn. */
  readonly ready: boolean;
  /** The element to route into the audio mixer (videos only). */
  readonly element: HTMLMediaElement | null;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  /** Loops the whole file by itself. */
  setLoop(loop: boolean): void;
  /** Draws the current frame into a `w`×`h` canvas. */
  draw(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number): void;
  /**
   * Calls `cb` with the media time of every new frame shown while playing (without frame
   * callbacks: polled at `fps`); returns the stop.
   */
  onFrame(cb: (mediaTime: number) => void, fps: number): () => void;
  on(event: DriverEvent, cb: (error?: unknown) => void): void;
  /** Stops and releases the decoder (`<video>`: no source, `load()`). */
  dispose(): void;
}

/** Browser services of the players, replaced in tests. */
export interface VideoDeps {
  open: (item: LiveMediaItem) => MediaDriver;
  canvas: (w: number, h: number) => OffscreenCanvas;
  now: () => number;
  /** Calls `fn` every `ms`; returns the stop. */
  every: (ms: number, fn: () => void) => () => void;
  /** GIFs can be decoded frame by frame (`ImageDecoder`). */
  gif: boolean;
}

// ---------------------------------------------------------------------------------------------
// Sound: the interface the audio mixer (package H) provides.

/**
 * What the audio mixer offers for the sound of video sources. Until one is provided, every video
 * element stays muted (nothing of a video reaches the stream or the speakers).
 */
export interface VideoAudio {
  /**
   * Routes the element's sound into the program mix (e.g. `createMediaElementSource` in the
   * mixer's `AudioContext`, which takes it away from the speakers). True when routed: the player
   * then unmutes the element and leaves level and mute to `level`. Called once per element.
   */
  attach(sourceId: string, element: HTMLMediaElement): boolean;
  /** Mute and volume (0..1) of the source; called after `attach` and on every change. */
  level(sourceId: string, muted: boolean, volume: number): void;
  /** The element goes away (source removed, other file, runner disposed). */
  detach(sourceId: string): void;
}

let audio: VideoAudio | null = null;
const audioListeners = new Set<() => void>();

/** The audio mixer's offer for video sound (`null` withdraws it; elements are then reopened muted). */
export function provideVideoAudio(next: VideoAudio | null): void {
  audio = next;
  for (const l of audioListeners) l();
}

/** Whether the sound of video sources reaches the program audio. */
export function videoAudioRouted(): boolean {
  return audio !== null;
}

/** Subscribes to `provideVideoAudio` changes. */
export function subscribeVideoAudio(listener: () => void): () => void {
  audioListeners.add(listener);
  return () => void audioListeners.delete(listener);
}

// ---------------------------------------------------------------------------------------------
// One player per video source.

export type VideoCommand = 'play' | 'pause' | 'restart';

export type VideoState = 'none' | 'waiting' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

export interface VideoStatus {
  /** `none`: no playable file; `waiting`: not on air yet (nothing opened). */
  state: VideoState;
  onAir: boolean;
  /** Play is wanted (not paused by hand). */
  wanted: boolean;
  time: number;
  duration: number;
}

const NO_STATUS: VideoStatus = { state: 'none', onAir: false, wanted: true, time: 0, duration: NaN };

export class VideoPlayer {
  private source: VideoSource | null = null;
  private env: VideoEnv = { onAir: false, fps: 30, maxSide: MIN_DECODE_SIDE, media: null };
  private driver: MediaDriver | null = null;
  private mediaId = '';
  private wanted = true;
  private ended = false;
  private failed = false;
  /** Seek to the start once the file's length is known. */
  private startPending = true;
  /** At the in point after a seek, not played since. */
  private atStart = false;
  /** A seek is under way: frames until it lands are from before it. */
  private seeking = false;
  /** Seek here once the file is open (reopened after the audio mixer changed). */
  private resumeAt: number | null = null;
  /** The compositor holds a picture of this source; and whether it ever did. */
  private shown = false;
  private everShown = false;
  private lastSent = -Infinity;
  /** Media time of the last frame sent, and from when (minus a quarter frame) the next may go. */
  private lastTime = NaN;
  private due = -Infinity;
  private stopFrames: (() => void) | null = null;
  private stopWatchdog: (() => void) | null = null;
  private canvas: OffscreenCanvas | null = null;
  private routed = false;
  /** Mute and volume last handed to the mixer. */
  private levelKey = '';
  private disposed = false;

  constructor(
    readonly id: string,
    private readonly sink: Sink,
    private readonly deps: VideoDeps,
    private readonly report: (e: unknown, media: LiveMediaItem) => void,
    private readonly changed: () => void,
  ) {}

  update(source: VideoSource, env: VideoEnv): void {
    if (this.disposed) return;
    const before = this.source;
    const wasOnAir = this.env.onAir;
    this.source = source;
    this.env = env;
    const key = env.media?.id ?? '';
    if (key !== this.mediaId) {
      this.close();
      this.mediaId = key;
      this.ended = false;
      this.failed = false;
      this.startPending = true;
      this.resumeAt = null;
      this.empty(0);
    }
    if ((env.onAir || env.cued) && !this.driver) this.open();
    const d = this.driver;
    if (!d) return this.changed();
    d.setLoop(loopsNatively(source));
    this.level();
    if (env.onAir && !wasOnAir && source.restart) {
      this.wanted = true;
      this.ended = false;
      if (!this.atStart) this.toStart();
    } else if (!env.onAir && wasOnAir && source.restart) {
      // Ready at the in point when the scene comes back.
      this.ended = false;
      this.toStart();
    }
    if (before && (before.inS !== source.inS || before.outS !== source.outS)) {
      const p = partOf(source, d.duration);
      if (d.currentTime < p.start - EPS || d.currentTime > p.end + EPS) {
        this.ended = false;
        this.toStart();
      }
    }
    if (this.ended && source.loop) {
      this.ended = false;
      this.toStart();
    }
    if (this.ended && source.end === 'hide') this.empty(HIDE_FADE_MS);
    else if (this.ended && !this.shown) this.send();
    this.apply();
  }

  /** Play, pause or start again from the in point (runtime only). */
  command(cmd: VideoCommand): void {
    if (this.disposed) return;
    if (cmd === 'pause') this.wanted = false;
    else {
      this.wanted = true;
      if (this.failed) {
        this.failed = false;
        this.startPending = true;
        if (this.env.onAir || this.env.cued) this.open();
      }
      if (cmd === 'restart' || this.ended) {
        this.ended = false;
        this.toStart();
      }
    }
    this.apply();
  }

  /** The element is open. */
  get isOpen(): boolean {
    return this.driver !== null;
  }

  /** On air or cued: the element must stay open. */
  get needed(): boolean {
    return this.env.onAir || this.env.cued === true;
  }

  /**
   * Closes the element of a source neither on air nor cued (`MAX_IDLE_PLAYERS`); it opens again when
   * needed: at its in point with "restart", else where it stood.
   */
  release(): void {
    const d = this.driver;
    if (!d || this.disposed || this.needed) return;
    if (this.source?.restart) {
      this.resumeAt = null;
      this.startPending = true;
    } else this.resumeAt = d.currentTime;
    this.close();
    this.changed();
  }

  /** A new engine (it starts empty): the current frame again. */
  repaint(): void {
    if (this.disposed) return;
    this.shown = false;
    if (this.driver && !(this.ended && this.source?.end === 'hide')) this.send();
  }

  /** The audio mixer came or went: the element is opened again (an element is routed only once). */
  reopen(): void {
    const d = this.driver;
    if (!d || this.disposed) return;
    this.resumeAt = d.currentTime;
    this.close();
    if (this.env.onAir || this.env.cued) this.open();
    this.apply();
  }

  status(): VideoStatus {
    if (!this.env.media) return { ...NO_STATUS, onAir: this.env.onAir, wanted: this.wanted };
    const d = this.driver;
    const base = { onAir: this.env.onAir, wanted: this.wanted, time: d?.currentTime ?? 0, duration: d?.duration ?? (this.env.media.durationMs ?? NaN) / 1000 };
    if (this.failed) return { ...base, state: 'error' };
    if (!d) return { ...base, state: 'waiting' };
    if (this.ended) return { ...base, state: 'ended' };
    if (!d.ready) return { ...base, state: 'loading' };
    return { ...base, state: d.paused ? 'paused' : 'playing' };
  }

  dispose(): void {
    this.close();
    this.disposed = true;
  }

  // -------------------------------------------------------------------------------------------

  private part(): { start: number; end: number } {
    return partOf(this.source ?? { inS: 0, outS: null }, this.driver?.duration ?? NaN);
  }

  private open(): void {
    const media = this.env.media;
    if (!media || this.failed || this.driver) return;
    let d: MediaDriver;
    try {
      d = this.deps.open(media);
    } catch (e) {
      return this.fail(e);
    }
    this.driver = d;
    this.routed = false;
    d.on('loaded', () => {
      if (this.driver !== d) return;
      if (this.resumeAt !== null) {
        this.seekTo(d, this.resumeAt);
        this.resumeAt = null;
        this.startPending = false;
      } else if (this.startPending) {
        this.startPending = false;
        this.seekTo(d, this.part().start);
        this.atStart = true;
      }
      this.changed();
    });
    d.on('seeked', () => {
      if (this.driver !== d) return;
      this.seeking = false;
      // The picture follows a seek also while paused (and is ready before the scene comes back).
      if (!(this.ended && this.source?.end === 'hide')) this.send();
      this.changed();
    });
    // WebKit lands the first seek of a file while only its metadata is there (no frame yet), and
    // a paused element gets no frame callbacks: the frame goes out once it is decoded, so a cued
    // video has its picture in the compositor before the cut (QA 2026-12-20: else ~0.6 s on black).
    d.on('data', () => {
      if (this.driver !== d || this.seeking || this.shown) return;
      if (!(this.ended && this.source?.end === 'hide')) this.send();
    });
    d.on('ended', () => {
      if (this.driver === d) this.atEnd();
    });
    d.on('time', () => {
      if (this.driver !== d) return;
      this.checkEnd(d.currentTime);
      this.changed();
    });
    d.on('error', (e) => {
      if (this.driver === d) this.fail(e ?? new Error('video cannot be played'));
    });
  }

  private close(): void {
    this.stopLoop();
    const d = this.driver;
    if (!d) return;
    this.driver = null;
    if (this.routed) audio?.detach(this.id);
    this.routed = false;
    this.levelKey = '';
    this.atStart = false;
    this.seeking = false;
    d.dispose();
  }

  private fail(e: unknown): void {
    const media = this.env.media;
    this.failed = true;
    this.close();
    this.empty(0);
    if (media) this.report(e, media);
    this.changed();
  }

  /** Mute and volume: muted unless the audio mixer took the element. */
  private level(): void {
    const el = this.driver?.element;
    const s = this.source;
    if (!el || !s) return;
    if (!this.routed && audio) this.routed = audio.attach(this.id, el);
    if (this.routed && audio) {
      el.muted = false;
      const key = `${s.muted}|${s.volume}`;
      if (key === this.levelKey) return;
      this.levelKey = key;
      audio.level(this.id, s.muted, s.volume);
    } else el.muted = true;
  }

  private toStart(): void {
    const d = this.driver;
    if (!d) {
      this.startPending = true;
      return;
    }
    if (!(d.duration > 0)) {
      this.startPending = true;
      return;
    }
    this.seekTo(d, this.part().start);
    this.atStart = true;
  }

  private seekTo(d: MediaDriver, seconds: number): void {
    this.seeking = true;
    d.seek(seconds);
  }

  private apply(): void {
    const d = this.driver;
    if (d) {
      const play = this.env.onAir && this.wanted && !this.ended && !this.failed;
      if (play) {
        this.atStart = false;
        if (d.paused) d.play().catch((e: unknown) => this.playRefused(d, e));
        this.startLoop(d);
      } else {
        if (!d.paused) d.pause();
        this.stopLoop();
      }
    }
    this.changed();
  }

  private playRefused(d: MediaDriver, e: unknown): void {
    // A pause or a new file interrupted the start: not an error.
    if (this.driver !== d || (e instanceof DOMException && e.name === 'AbortError')) return;
    this.fail(e);
  }

  private startLoop(d: MediaDriver): void {
    if (this.stopFrames) return;
    this.stopFrames = d.onFrame((t) => this.frame(t), this.env.fps);
    this.stopWatchdog = this.deps.every(WATCHDOG_MS, () => {
      if (this.driver !== d || d.paused || this.seeking) return;
      const t = d.currentTime;
      if (this.checkEnd(t)) return;
      if (this.deps.now() - this.lastSent >= WATCHDOG_MS && Math.abs(t - this.lastTime) > 1e-3) this.send();
    });
  }

  private stopLoop(): void {
    this.stopFrames?.();
    this.stopFrames = null;
    this.stopWatchdog?.();
    this.stopWatchdog = null;
  }

  /** A new frame is shown by the element (media time `t`). */
  private frame(t: number): void {
    const d = this.driver;
    if (!d || this.disposed || this.seeking) return;
    const { end } = this.part();
    if (this.source?.outS != null && t >= end - EPS) {
      if (t <= end + EPS) this.send(t);
      this.atEnd();
      return;
    }
    // Paced by media time, not by the clock: frame callbacks come at display refreshes and
    // jitter (WebKit: 33, 17, 50 ms for a 30 fps file), and a draw takes a few milliseconds.
    // A jump back (loop, seek) is sent at once.
    if (t >= this.lastTime && t < this.due - this.step() / 4) return;
    this.send(t);
  }

  /** One output frame, in seconds. */
  private step(): number {
    return 1 / Math.max(1, this.env.fps);
  }

  /** Ends the part when `t` passed the out point; true when it did. */
  private checkEnd(t: number): boolean {
    if (this.source?.outS == null || this.ended || this.seeking) return false;
    if (t < this.part().end - EPS) return false;
    this.atEnd();
    return true;
  }

  private atEnd(): void {
    const d = this.driver;
    const s = this.source;
    if (!d || !s) return;
    if (s.loop) {
      this.toStart();
      this.apply();
      return;
    }
    this.ended = true;
    if (s.end === 'hide') this.empty(HIDE_FADE_MS);
    this.apply();
  }

  /** Draws the current frame (media time `t`, else the element's time) and sends it to the compositor. */
  private send(t?: number): void {
    const d = this.driver;
    if (!d || !d.ready || d.width <= 0 || d.height <= 0) return;
    const size = frameSize(d.width, d.height, this.env.maxSide);
    if (this.canvas?.width !== size.w || this.canvas.height !== size.h) this.canvas = this.deps.canvas(size.w, size.h);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    try {
      d.draw(ctx, size.w, size.h);
    } catch (e) {
      return this.fail(e);
    }
    this.sink(this.canvas.transferToImageBitmap(), this.shown || !this.everShown ? 0 : HIDE_FADE_MS);
    this.shown = true;
    this.everShown = true;
    this.lastSent = this.deps.now();
    const time = t ?? d.currentTime;
    const step = this.step();
    // Keeps the cadence, without catching up in a burst after a stall.
    this.due = time >= this.lastTime ? Math.max(this.due + step, time + step / 2) : time + step / 2;
    this.lastTime = time;
  }

  /** The compositor shows nothing of this source (fading out over `fadeMs`). */
  private empty(fadeMs: number): void {
    if (!this.shown) return;
    this.sink(null, fadeMs);
    this.shown = false;
  }
}

// ---------------------------------------------------------------------------------------------
// The runner of a studio window.

export interface VideoSources {
  command: (sourceId: string, cmd: VideoCommand) => void;
  status: (sourceId: string) => VideoStatus;
  /** Status changes (play state, time ~4 times a second while playing). */
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
}

/**
 * Starts playing the video sources of the studio's show into its engine (one runner per studio
 * window). Store changes are handled after the other listeners of the same change, so the engine
 * has declared a new source before its first frame arrives.
 */
export function startVideoSources(store: LiveStore, onError: PaintError, deps: VideoDeps = browserVideoDeps()): VideoSources {
  const players = new Map<string, VideoPlayer>();
  /** When each player was last needed (on air or cued), counted in syncs: the longest idle closes first. */
  const neededAt = new Map<string, number>();
  let syncs = 0;
  const listeners = new Set<() => void>();
  let engine = store.getState().engine;
  let queued = false;
  let notifyQueued = false;
  let disposed = false;

  const notify = () => {
    if (notifyQueued || disposed) return;
    notifyQueued = true;
    queueMicrotask(() => {
      notifyQueued = false;
      for (const l of listeners) l();
    });
  };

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
    const envs = videoEnvs(s.show, media, deps.gif, s.outgoing);
    const newEngine = s.engine !== engine;
    engine = s.engine;
    for (const source of s.show.sources) {
      const env = envs.get(source.id);
      if (!env || source.kind !== 'video') continue;
      let player = players.get(source.id);
      if (!player) {
        player = new VideoPlayer(source.id, sinkFor(source.id), deps, (e, m) => onError(e, source, m), notify);
        players.set(source.id, player);
      } else if (newEngine) player.repaint();
      player.update(source, env);
    }
    for (const [id, player] of players) {
      if (envs.has(id)) continue;
      player.dispose();
      players.delete(id);
      neededAt.delete(id);
    }
    syncs += 1;
    const idle: [string, VideoPlayer][] = [];
    for (const [id, player] of players) {
      if (player.needed) neededAt.set(id, syncs);
      else if (player.isOpen) idle.push([id, player]);
    }
    idle.sort((a, b) => (neededAt.get(a[0]) ?? 0) - (neededAt.get(b[0]) ?? 0));
    for (const [, player] of idle.slice(0, Math.max(0, idle.length - MAX_IDLE_PLAYERS))) player.release();
    notify();
  };

  const queue = () => {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(sync);
  };
  const unsubscribe = store.subscribe((s, prev) => {
    if (s.show !== prev.show || s.media !== prev.media || s.engine !== prev.engine || s.outgoing !== prev.outgoing) queue();
  });
  const unsubscribeAudio = subscribeVideoAudio(() => {
    for (const p of players.values()) p.reopen();
  });
  queue();

  return {
    command(sourceId, cmd) {
      players.get(sourceId)?.command(cmd);
    },
    status(sourceId) {
      return players.get(sourceId)?.status() ?? NO_STATUS;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      unsubscribe();
      unsubscribeAudio();
      for (const p of players.values()) p.dispose();
      players.clear();
      listeners.clear();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Browser drivers.

type Listeners = Map<DriverEvent, ((error?: unknown) => void)[]>;

function emitter() {
  const all: Listeners = new Map();
  return {
    on(event: DriverEvent, cb: (error?: unknown) => void) {
      all.set(event, [...(all.get(event) ?? []), cb]);
    },
    emit(event: DriverEvent, error?: unknown) {
      for (const cb of all.get(event) ?? []) cb(error);
    },
    clear() {
      all.clear();
    },
  };
}

/** Thrown when the webview will not hand out the frames of a file (a tainted canvas). */
export class ForeignFramesError extends Error {
  constructor() {
    super('the webview does not allow drawing the frames of this file');
    this.name = 'ForeignFramesError';
  }
}

/**
 * The error of a `<video>` that cannot play its file, as a `[live]` code the message line explains
 * (`errors.ts`): `MediaError` codes 2 (network: the file could not be read), 3 (decode: damaged) and
 * 4 (source not supported: format or codec); the webview's own message goes to the console only, so
 * the line never shows a bare "media error 4".
 */
export function mediaError(code: number | undefined, message?: string): Error {
  if (message) console.warn(`video: ${message}`);
  if (code === 3) return new Error('[live] media damaged');
  if (code === 4) return new Error('[live] media unsupported');
  return new Error('[live] media read');
}

/**
 * A `<video>` of the media library (CORS through `livemedia:`, so its frames can be drawn).
 * `whole`: read the file into a `blob:` URL first (WebM, see the top of this file).
 */
export function videoElementDriver(url: string, whole = false): MediaDriver {
  const v = document.createElement('video');
  v.crossOrigin = 'anonymous';
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  const events = emitter();
  const handlers: [string, () => void][] = [
    ['loadedmetadata', () => events.emit('loaded')],
    ['seeked', () => events.emit('seeked')],
    ['loadeddata', () => events.emit('data')],
    ['ended', () => events.emit('ended')],
    ['timeupdate', () => events.emit('time')],
    ['error', () => events.emit('error', mediaError(v.error?.code, v.error?.message))],
  ];
  for (const [name, fn] of handlers) v.addEventListener(name, fn);
  let objectUrl: string | null = null;
  const abort = new AbortController();
  if (whole) {
    fetch(url, { signal: abort.signal })
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(async (buf) => {
        if (abort.signal.aborted) return;
        const type = webmType(new Uint8Array(buf, 0, Math.min(buf.byteLength, WEBM_HEAD_BYTES)));
        if (type && typeof MediaSource === 'function' && MediaSource.isTypeSupported(type)) {
          try {
            objectUrl = await playThroughMediaSource(v, buf, type, abort.signal);
            return;
          } catch (e) {
            if (abort.signal.aborted) return;
            console.warn(`video: Media Source refused the WebM file (${String(e)}), reading it as a blob`);
          }
        }
        objectUrl = URL.createObjectURL(new Blob([buf], { type: 'video/webm' }));
        v.src = objectUrl;
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted) events.emit('error', e);
      });
  } else {
    v.src = url;
  }
  // The first frame drawn proves the webview hands the frames out (else every bitmap would be
  // refused by the compositor without a word).
  let checked = false;
  return {
    get width() {
      return v.videoWidth;
    },
    get height() {
      return v.videoHeight;
    },
    get duration() {
      return v.duration;
    },
    get currentTime() {
      return v.currentTime;
    },
    get paused() {
      return v.paused;
    },
    get ready() {
      return v.readyState >= 2;
    },
    element: v,
    play: () => v.play(),
    pause: () => v.pause(),
    seek: (s) => void (v.currentTime = s),
    setLoop: (loop) => void (v.loop = loop),
    draw: (ctx, w, h) => {
      ctx.drawImage(v, 0, 0, w, h);
      if (checked) return;
      try {
        ctx.getImageData(0, 0, 1, 1);
      } catch {
        throw new ForeignFramesError();
      }
      checked = true;
    },
    onFrame(cb, fps) {
      let stopped = false;
      if (typeof v.requestVideoFrameCallback === 'function') {
        let handle = 0;
        const next = (_now: number, meta: VideoFrameCallbackMetadata) => {
          if (stopped) return;
          cb(meta.mediaTime);
          handle = v.requestVideoFrameCallback(next);
        };
        handle = v.requestVideoFrameCallback(next);
        return () => {
          stopped = true;
          v.cancelVideoFrameCallback(handle);
        };
      }
      // No frame callbacks: look for a new frame at the output rate.
      let last = NaN;
      const timer = setInterval(() => {
        if (v.paused || v.readyState < 2 || v.currentTime === last) return;
        last = v.currentTime;
        cb(last);
      }, 1000 / Math.max(1, fps));
      return () => clearInterval(timer);
    },
    on: events.on,
    dispose() {
      abort.abort();
      events.clear();
      for (const [name, fn] of handlers) v.removeEventListener(name, fn);
      v.pause();
      v.removeAttribute('src');
      v.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    },
  };
}

/** Whether this webview decodes GIF frames one by one (WebCodecs `ImageDecoder`). */
export function gifSupported(): boolean {
  return typeof ImageDecoder === 'function';
}

/**
 * An animated GIF played frame by frame with `ImageDecoder`: only the frame shown is decoded, each
 * for its own duration. Its length is known once every frame was shown once (trim is for videos).
 */
export function gifDriver(url: string): MediaDriver {
  const events = emitter();
  let decoder: ImageDecoder | null = null;
  let frame: VideoFrame | null = null;
  let index = 0;
  let count = 0;
  /** Start time of each frame shown so far (seconds). */
  const starts: number[] = [0];
  let duration = NaN;
  let paused = true;
  let loop = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let frameCb: ((t: number) => void) | null = null;
  let disposed = false;
  let seq = 0;

  const show = async (i: number): Promise<boolean> => {
    if (!decoder) return false;
    const mine = ++seq;
    const r = await decoder.decode({ frameIndex: i });
    if (disposed || mine !== seq) {
      r.image.close();
      return false;
    }
    frame?.close();
    frame = r.image;
    index = i;
    const length = (frame.duration ?? 100_000) / 1e6;
    starts[i + 1] ??= (starts[i] ?? 0) + Math.max(0.02, length);
    if (i === count - 1 && !Number.isFinite(duration)) duration = starts[count]!;
    return true;
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (paused || !frame) return;
    const wait = Math.max(20, ((starts[index + 1] ?? 0) - (starts[index] ?? 0)) * 1000);
    timer = setTimeout(() => void step(), wait);
  };

  const step = async () => {
    if (paused || disposed) return;
    let next = index + 1;
    if (next >= count) {
      if (!loop) {
        paused = true;
        events.emit('ended');
        return;
      }
      next = 0;
    }
    try {
      if (!(await show(next))) return;
    } catch (e) {
      return events.emit('error', e);
    }
    frameCb?.(starts[index] ?? 0);
    events.emit('time');
    schedule();
  };

  void (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.arrayBuffer();
      if (disposed) return;
      decoder = new ImageDecoder({ data, type: 'image/gif' });
      await decoder.tracks.ready;
      count = Math.max(1, decoder.tracks.selectedTrack?.frameCount ?? 1);
      if (!(await show(0))) return;
      events.emit('loaded');
    } catch (e) {
      if (!disposed) events.emit('error', e);
    }
  })();

  return {
    get width() {
      return frame?.displayWidth ?? 0;
    },
    get height() {
      return frame?.displayHeight ?? 0;
    },
    get duration() {
      return duration;
    },
    get currentTime() {
      return starts[index] ?? 0;
    },
    get paused() {
      return paused;
    },
    get ready() {
      return frame !== null;
    },
    element: null,
    play() {
      paused = false;
      schedule();
      return Promise.resolve();
    },
    pause() {
      paused = true;
      schedule();
    },
    seek(s) {
      // Frames are known up to the furthest one shown; later times start from the first frame.
      let i = 0;
      while (i + 1 < count && (starts[i + 1] ?? Infinity) <= s) i++;
      void show(i).then(
        (ok) => {
          if (!ok) return;
          events.emit('seeked');
          schedule();
        },
        (e: unknown) => events.emit('error', e),
      );
    },
    setLoop(l) {
      loop = l;
    },
    draw: (ctx, w, h) => {
      if (frame) ctx.drawImage(frame, 0, 0, w, h);
    },
    onFrame(cb) {
      frameCb = cb;
      return () => {
        if (frameCb === cb) frameCb = null;
      };
    },
    on: events.on,
    dispose() {
      disposed = true;
      paused = true;
      if (timer) clearTimeout(timer);
      events.clear();
      frame?.close();
      frame = null;
      decoder?.close();
      decoder = null;
    },
  };
}

export function browserVideoDeps(): VideoDeps {
  return {
    open: (item) => {
      const url = liveMediaUrl(item.id);
      if (item.kind === 'image') return gifDriver(url);
      if (webmTooLarge(item)) throw new Error(`WebM over ${MAX_WEBM_BYTES / 1024 / 1024} MB`);
      return videoElementDriver(url, item.format === 'webm');
    },
    canvas: (w, h) => new OffscreenCanvas(w, h),
    now: () => performance.now(),
    every: (ms, fn) => {
      const timer = setInterval(fn, ms);
      return () => clearInterval(timer);
    },
    gif: gifSupported(),
  };
}
