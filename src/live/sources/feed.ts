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
 * an older one waiting) and a newer fallback frame is skipped.
 */
import { nowMs } from '../clock';
import type { Rgba, ToWorker, WorkerSource } from '../engine/protocol';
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

/** How the worker gets a show source's pictures: tracks/frames, bitmaps painted here, or a colour it draws. */
export function workerSourceOf(source: Source): WorkerSource {
  switch (source.kind) {
    case 'camera':
      return { id: source.id, feed: 'video', mirror: source.mirror };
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

/** Frames or pictures of one source sent and not yet taken by the worker, at most. */
export const MAX_IN_FLIGHT = 2;

interface Waiting {
  bitmap: ImageBitmap | null;
  fadeMs: number;
}

export class SourceFeed {
  /** Sources declared to the worker, with their declaration as sent. */
  private readonly declared = new Map<string, { source: WorkerSource; json: string }>();
  /** Track hand-overs waiting for the worker's answer. */
  private readonly replies = new Map<string, (ok: boolean) => void>();
  private readonly pumps = new Map<string, Pump>();
  /** Per source: frames and pictures the worker has not taken yet. */
  private readonly inFlight = new Map<string, number>();
  /** Per source: the newest picture held back while `MAX_IN_FLIGHT` are on the way. */
  private readonly waiting = new Map<string, Waiting>();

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

  /** New picture of a bitmap source (transferred); `null` empties it. Cross-fades over `fadeMs`. */
  bitmap(id: string, bitmap: ImageBitmap | null, fadeMs: number): void {
    if ((this.inFlight.get(id) ?? 0) >= MAX_IN_FLIGHT) {
      this.waiting.get(id)?.bitmap?.close();
      this.waiting.set(id, { bitmap, fadeMs });
      return;
    }
    this.sendBitmap(id, bitmap, fadeMs);
  }

  /** The worker took a frame or picture of source `id`: the newest one held back goes now. */
  taken(id: string): void {
    const n = this.inFlight.get(id) ?? 0;
    if (n <= 1) this.inFlight.delete(id);
    else this.inFlight.set(id, n - 1);
    const w = this.waiting.get(id);
    if (!w || (this.inFlight.get(id) ?? 0) >= MAX_IN_FLIGHT) return;
    this.waiting.delete(id);
    this.sendBitmap(id, w.bitmap, w.fadeMs);
  }

  private sendBitmap(id: string, bitmap: ImageBitmap | null, fadeMs: number): void {
    this.send({ type: 'sourceBitmap', id, bitmap, fadeMs }, bitmap ? [bitmap] : []);
    this.sent(id);
  }

  private sent(id: string): void {
    this.inFlight.set(id, (this.inFlight.get(id) ?? 0) + 1);
  }

  /** Forgets the flow control of a source: its held-back picture is closed, its count restarts. */
  private forget(id: string): void {
    this.waiting.get(id)?.bitmap?.close();
    this.waiting.delete(id);
    this.inFlight.delete(id);
  }

  /** Stops every pump and answers every waiting hand-over with false (worker gone or engine disposed). */
  dispose(): void {
    for (const id of [...this.pumps.keys()]) this.stopPump(id);
    for (const id of [...this.replies.keys()]) this.settle(id, false);
    for (const id of [...this.waiting.keys()]) this.forget(id);
  }
}
