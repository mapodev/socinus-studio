/**
 * Window side of the compositor's sources (protocol v2, `engine/protocol.ts`): declares the show's
 * sources to the worker, hands video tracks over (a transferred clone, read there by
 * `MediaStreamTrackProcessor`), sends pictures painted in the window and removes sources. Where the
 * webview cannot transfer tracks, a hidden `<video>` sends the frames instead (PLAN §10). One feed
 * per engine; the engine routes the worker's `sourceTrack` answers to `reply` and its `sourceTaken`
 * receipts to `taken`.
 *
 * Flow control (QA night 2026-12-19): every frame and picture holds a full-size GPU image until the
 * worker takes it. A video sends 30 of them a second (8 MB each at 1080p), so a worker that stalls
 * (GPU busy or lost) would let its message queue grow by about 250 MB/s. So at most
 * `MAX_IN_FLIGHT` of a source are on the way; a newer picture waits (only the newest, it replaces
 * an older one waiting) and a newer fallback frame is skipped. Pictures painted per output format
 * (package SW) are counted per source and format, so one format's picture never replaces another's.
 */
import { nowMs } from '../clock';
import type { Rgba, ToWorker, WorkerSource } from '../engine/protocol';
import { workerFilters } from '../filters/maths';
import { filtersOf } from '../filters/model';
import type { Source } from '../scene/model';
import { isPaintedColour } from './colour';

export type Send = (m: ToWorker, transfer?: Transferable[]) => void;

/** `#rrggbb[aa]` (`scene/model.ts` `validColour`) as straight RGBA 0..1; anything else is opaque black. */
export function rgbaOf(hex: string): Rgba {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(hex);
  if (!m) return [0, 0, 0, 1];
  const c = (s: string | undefined) => (s === undefined ? 1 : parseInt(s, 16) / 255);
  return [c(m[1]), c(m[2]), c(m[3]), c(m[4])];
}

/**
 * How the worker gets a show source's pictures: tracks/frames, bitmaps painted here, or a colour it
 * draws; with the video filters it applies to them (package O).
 */
export function workerSourceOf(source: Source): WorkerSource {
  const filters = workerFilters(filtersOf(source));
  const feed = feedOf(source);
  return filters.length > 0 ? { ...feed, filters } : feed;
}

function feedOf(source: Source): WorkerSource {
  switch (source.kind) {
    case 'camera':
      return { id: source.id, feed: 'video', mirror: source.mirror || source.mirrorOutput === true, ...(source.mirrorOutput ? { mirrorOutput: true as const } : {}) };
    case 'screen':
      return { id: source.id, feed: 'video', mirror: false };
    case 'colour':
      // Radial gradients and stops are painted in the window (`colour.ts`).
      if (isPaintedColour(source)) return { id: source.id, feed: 'bitmap' };
      return { id: source.id, feed: 'colour', colour: rgbaOf(source.colour), colour2: source.colour2 === null ? null : rgbaOf(source.colour2), angle: source.angle };
    default:
      // Video files too: their frames are drawn in the window (`video.ts`), so a source that
      // ended or has no file yet shows nothing rather than the test picture.
      return { id: source.id, feed: 'bitmap' };
  }
}

interface Pump {
  video: HTMLVideoElement;
  timer: number;
}

/** Frames or pictures of one source (and format) sent and not yet taken by the worker, at most. */
export const MAX_IN_FLIGHT = 2;

interface Waiting {
  id: string;
  bitmap: ImageBitmap | null;
  fadeMs: number;
  format: string | undefined;
}

/** Flow-control key of a source's pictures for one output format (`undefined`: frames, or pictures for every format). */
const flowKey = (id: string, format?: string) => (format === undefined ? id : `${id}\u0000${format}`);
/** Whether flow-control key `key` belongs to source `id`. */
const ofSource = (key: string, id: string) => key === id || key.startsWith(`${id}\u0000`);

export class SourceFeed {
  /** Sources declared to the worker, with their declaration as sent. */
  private readonly declared = new Map<string, { source: WorkerSource; json: string }>();
  /** Track hand-overs waiting for the worker's answer. */
  private readonly replies = new Map<string, (ok: boolean) => void>();
  private readonly pumps = new Map<string, Pump>();
  /** Per source and format (`flowKey`): frames and pictures the worker has not taken yet. */
  private readonly inFlight = new Map<string, number>();
  /** Per source and format (`flowKey`): the newest picture held back while `MAX_IN_FLIGHT` are on the way. */
  private readonly waiting = new Map<string, Waiting>();
  /**
   * Per source and format: receipts still to come for frames and pictures sent before a reset or a
   * forgotten format (QA1 #20). The worker answers in order, so the next receipts of the key are
   * these; they must not count against what was sent since.
   */
  private readonly stale = new Map<string, number>();

  constructor(
    private readonly send: Send,
    /** False once the worker is gone: nothing is handed over any more. */
    private readonly alive: () => boolean,
    /** Frame rate of the fallback frames. */
    private readonly fps: () => number,
    private readonly onError: (e: unknown) => void,
  ) {}

  /** Declares the sources of `list` that are new or changed and removes those no longer in it. */
  declare(list: readonly WorkerSource[]): void {
    const keep = new Set(list.map((s) => s.id));
    for (const id of [...this.declared.keys()]) if (!keep.has(id)) this.remove(id);
    const changed: WorkerSource[] = [];
    for (const source of list) {
      const json = JSON.stringify(source);
      if (this.declared.get(source.id)?.json === json) continue;
      this.declared.set(source.id, { source, json });
      changed.push(source);
    }
    if (changed.length > 0) this.send({ type: 'sources', sources: changed });
  }

  /** The worker forgets the source (picture, track, frames). */
  remove(id: string): void {
    this.stopPump(id);
    this.settle(id, false);
    this.forget(id);
    this.declared.delete(id);
    this.send({ type: 'sourceRemove', id });
  }

  /** Empties a declared source in the worker (its track, frames and picture) and declares it again. */
  reset(id: string): void {
    const d = this.declared.get(id);
    if (!d) return;
    this.remove(id);
    this.declared.set(id, d);
    this.send({ type: 'sources', sources: [d.source] });
  }

  /**
   * Hands a clone of `track` to video source `id` (the caller keeps the original). Resolves true
   * when the worker reads it; false when it cannot (then `pump` the original) or the hand-over was
   * replaced, removed or the worker is gone.
   */
  track(id: string, track: MediaStreamTrack): Promise<boolean> {
    this.stopPump(id);
    this.settle(id, false);
    return new Promise<boolean>((resolve) => {
      if (!this.alive()) return resolve(false);
      const clone = track.clone();
      this.replies.set(id, resolve);
      try {
        this.send({ type: 'sourceTrack', id, track: clone }, [clone as unknown as Transferable]);
      } catch {
        clone.stop();
        this.settle(id, false);
      }
    });
  }

  /** The worker's answer to a track hand-over. */
  reply(id: string, ok: boolean): void {
    this.settle(id, ok);
  }

  private settle(id: string, ok: boolean): void {
    const resolve = this.replies.get(id);
    this.replies.delete(id);
    resolve?.(ok);
  }

  /** Window-side frame pump for webviews that cannot transfer tracks: frames of `track` to source `id`. */
  pump(id: string, track: MediaStreamTrack): void {
    this.stopPump(id);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    void video.play();
    const timer = window.setInterval(() => {
      if (video.readyState < 2 || video.videoWidth === 0) return;
      let frame: VideoFrame | null = null;
      // The worker has not taken the last frames yet: skip this one rather than queue it.
      if ((this.inFlight.get(id) ?? 0) >= MAX_IN_FLIGHT) return;
      try {
        frame = new VideoFrame(video, { timestamp: Math.round(nowMs() * 1000) });
        this.send({ type: 'sourceFrame', id, frame }, [frame]);
        this.sent(id);
      } catch (e) {
        // Not transferred: release it here (a no-op for a frame that did move).
        frame?.close();
        this.onError(e);
      }
    }, 1000 / this.fps());
    this.pumps.set(id, { video, timer });
  }

  private stopPump(id: string): void {
    const p = this.pumps.get(id);
    if (!p) return;
    clearInterval(p.timer);
    p.video.srcObject = null;
    this.pumps.delete(id);
  }

  /**
   * New picture of a bitmap source (transferred); `null` empties it. Cross-fades over `fadeMs`.
   * With `format`, the picture is for that output format only (package SW).
   */
  bitmap(id: string, bitmap: ImageBitmap | null, fadeMs: number, format?: string): void {
    const key = flowKey(id, format);
    if ((this.inFlight.get(key) ?? 0) >= MAX_IN_FLIGHT) {
      this.waiting.get(key)?.bitmap?.close();
      this.waiting.set(key, { id, bitmap, fadeMs, format });
      return;
    }
    this.sendBitmap(id, bitmap, fadeMs, format);
  }

  /**
   * Source `id` is no longer painted for `format`: a picture of it held back is closed and the
   * worker drops its picture of that format (its other pictures stay).
   */
  forgetFormat(id: string, format: string): void {
    const key = flowKey(id, format);
    this.waiting.get(key)?.bitmap?.close();
    this.waiting.delete(key);
    this.orphan(key);
    if (this.declared.has(id)) this.send({ type: 'sourceForget', id, format });
  }

  /** The worker took a frame or picture of source `id` (for `format`): the newest one held back goes now. */
  taken(id: string, format?: string): void {
    const key = flowKey(id, format);
    const old = this.stale.get(key) ?? 0;
    if (old > 0) {
      if (old === 1) this.stale.delete(key);
      else this.stale.set(key, old - 1);
      return;
    }
    const n = this.inFlight.get(key) ?? 0;
    if (n <= 1) this.inFlight.delete(key);
    else this.inFlight.set(key, n - 1);
    const w = this.waiting.get(key);
    if (!w || (this.inFlight.get(key) ?? 0) >= MAX_IN_FLIGHT) return;
    this.waiting.delete(key);
    this.sendBitmap(w.id, w.bitmap, w.fadeMs, w.format);
  }

  private sendBitmap(id: string, bitmap: ImageBitmap | null, fadeMs: number, format?: string): void {
    this.send(format === undefined ? { type: 'sourceBitmap', id, bitmap, fadeMs } : { type: 'sourceBitmap', id, bitmap, fadeMs, format }, bitmap ? [bitmap] : []);
    this.sent(flowKey(id, format));
  }

  private sent(key: string): void {
    this.inFlight.set(key, (this.inFlight.get(key) ?? 0) + 1);
  }

  /** Forgets the flow control of a source (every format): its held-back pictures are closed, its counts restart. */
  private forget(id: string): void {
    for (const [key, w] of [...this.waiting]) {
      if (!ofSource(key, id)) continue;
      w.bitmap?.close();
      this.waiting.delete(key);
    }
    for (const key of [...this.inFlight.keys()]) if (ofSource(key, id)) this.orphan(key);
  }

  /** The count of `key` starts again; receipts for what is on the way now are stale. */
  private orphan(key: string): void {
    const n = this.inFlight.get(key) ?? 0;
    this.inFlight.delete(key);
    if (n > 0) this.stale.set(key, (this.stale.get(key) ?? 0) + n);
  }

  /** Stops every pump and answers every waiting hand-over with false (worker gone or engine disposed). */
  dispose(): void {
    for (const id of [...this.pumps.keys()]) this.stopPump(id);
    for (const id of [...this.replies.keys()]) this.settle(id, false);
    for (const w of this.waiting.values()) w.bitmap?.close();
    this.waiting.clear();
    this.inFlight.clear();
    this.stale.clear();
  }
}
