/**
 * Window side of the Live Studio engine: owns the compositor worker, tells it what to draw (the
 * show resolved by `compositionOf`: outputs, sources, the program scene's layers, in studio mode
 * the preview and the transition of a take), forwards the microphone or the audio mixer's sound
 * and sends the worker's batches to Rust in order (`liveApi.push`). Bible layers are painted by
 * `sources/verse.ts` (package E).
 *
 * Video sources reach the worker through `sources/feed.ts` (a transferred track, or frames from a
 * hidden `<video>` where the webview cannot transfer tracks, PLAN §10): cameras from
 * `sources/camera.ts` (one capture per camera source), screens from `sources/screen.ts`.
 */
import { liveApi, type LiveOutputRequest } from '../ipc/api';
import { nowMs } from './clock';
import { AUDIO, videoSettings } from './encode';
import { BacklogGate } from './backlog';
import { decodeBatch, encodeBatch, FLAG_CONFIG, splitEntries, type BatchEntry } from './batch';
import type { Composition } from './engine/composition';
import type { EngineStats, FromWorker, ToWorker } from './engine/protocol';
import { SourceFeed } from './sources/feed';
import LiveWorker from './engine/worker.ts?worker';
import captureWorkletUrl from './capture-worklet.ts?worker&url';

export interface EngineEvents {
  stats: (s: EngineStats) => void;
  error: (message: string) => void;
  /** An encoder failed while live and was rebuilt; the stream goes on. */
  recovered: (message: string) => void;
  /**
   * Encoding cannot go on: the worker died or lost its GPU context (`worker`), the encoders gave up
   * (`encoder`), or Rust refuses every batch (`push`). With `worker` or `encoder` the Rust session
   * is fine and a new engine can continue it (`broadcast.ts` `engineFailed`).
   */
  failed: (message: string, cause: FailCause) => void;
  /** The encoders could not keep up: the secondary output was reduced or stopped; the stream goes on. */
  degraded?: (d: Degraded) => void;
}

export type Degraded = Omit<Extract<FromWorker, { type: 'degraded' }>, 'type'>;
export type FailCause = 'worker' | 'encoder' | 'push';

/** A decoder configuration of a refused batch goes along with this many later pushes at most (it may be what Rust refused). */
const CARRY_TRIES = 3;

export { PUSH_BACKLOG_WARN } from './backlog';

type StartReply = { ok: boolean; error: string | null; originMs?: number };

/** The worker answers `start` and `stop` within this time, or the engine stops waiting. */
export const WORKER_REPLY_MS = 5000;
/** This many failed `live_push` calls in a row end the broadcast (about two seconds of batches). */
export const PUSH_FAIL_LIMIT = 60;

/** True when `p` settles within `ms`, false when the time ran out first. */
function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    p.then(done, done);
  });
}

const detailOf = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : String((e as { message?: unknown } | null)?.message ?? e)).replace(/^\[live\]\s*/, '');

export class LiveEngine {
  private readonly worker: Worker;
  private readonly ready: Promise<boolean>;
  private readonly feed: SourceFeed;
  private composition: Composition | null = null;
  private outputsKey = '';
  private sceneKey = '';
  /** Studio mode (package I): the preview sent last (`null` = off), the program scene sent last and the last take played. */
  private previewKey = 'null';
  private lastSceneId: string | null = null;
  private takeSeq: number | null = null;
  /** Answers to `resumeOutput` per format. */
  private readonly resumes = new Map<string, (r: { ok: boolean; error: string | null }) => void>();
  /** Answers to `qaPixels` per format ('' = the preview; debug and QA builds). */
  private readonly pixelReads = new Map<string, (pixels: [number, number, number, number][] | null) => void>();
  private readonly sizes = new Map<string, { width: number; height: number }>();
  private mic: { stream: MediaStream; ctx: AudioContext; node: AudioWorkletNode } | null = null;
  /** Sample rate of the audio mixer feeding the stream (`setAudioFeed`); null = none. */
  private feedRate: number | null = null;
  private stopped: (() => void) | null = null;
  private startReply: ((r: StartReply) => void) | null = null;
  private pushChain: Promise<void> = Promise.resolve();
  private pushing = false;
  private disposed = false;
  /** Why the worker died (uncaught error, failed load, undecodable message); null while it runs. */
  private dead: string | null = null;
  private resolveReady: (ok: boolean) => void = () => undefined;
  /** Bumped by every microphone switch: a `getUserMedia` answering late is stopped. */
  private micGen = 0;
  private readonly gate = new BacklogGate();
  /** Batches handed to `live_push` and not yet answered. */
  backlog = 0;
  /** `live_push` calls that failed while live. */
  pushErrors = 0;
  private pushFailuresInRow = 0;
  /** Decoder configurations of refused batches, per track, sent again with the next push (QA1 #11). */
  private readonly carried = new Map<number, { entry: BatchEntry; tries: number }>();
  /** Clock origin and sample rate of the encoding that runs (or ran last): a new engine continues them. */
  private origin: number | null = null;
  private rate: number | null = null;

  /**
   * Takes over `canvas` for good (`transferControlToOffscreen` works once per canvas): create one
   * engine per canvas element, and a new canvas for a new engine. `size` is the frame size and rate
   * of the displayed output (lower third); `composition` what to draw from the
   * start (`setComposition` changes it later).
   */
  constructor(
    canvas: HTMLCanvasElement,
    readonly size: { width: number; height: number; fps: number },
    testLabel: string,
    private readonly events: EngineEvents,
    composition?: Composition,
  ) {
    this.worker = new LiveWorker();
    this.ready = new Promise((r) => (this.resolveReady = r));
    this.feed = new SourceFeed(
      (m, transfer) => this.send(m, transfer),
      () => !this.dead && !this.disposed,
      () => this.size.fps,
      (e) => this.events.error(`[live] compositor: ${detailOf(e)}`),
    );
    // Every promise below is answered by a worker message; a worker that dies answers none of
    // them, so its death answers them all (and ends the stream like an encoder failure).
    this.worker.onerror = (e: ErrorEvent) => {
      e.preventDefault();
      this.workerDied(`[live] compositor: ${e.message || 'worker stopped'}`);
    };
    this.worker.onmessageerror = () => this.workerDied('[live] compositor: worker message could not be read');
    // One present per animation frame of this window (`presentToken`, worker.ts): a window that
    // falls behind or is hidden gets fewer pictures instead of a pile of them. The first token goes
    // at once, so the worker is gated from its first tick: a window whose animation frames never
    // come (hidden, or its UI process busy taking in canvas pictures) must not get every frame.
    const frame = () => {
      if (this.disposed || this.dead) return;
      this.send({ type: 'presentToken' });
      this.raf = requestAnimationFrame(frame);
    };
    if (typeof requestAnimationFrame === 'function') {
      this.send({ type: 'presentToken' });
      this.raf = requestAnimationFrame(frame);
    }
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      switch (m.type) {
        case 'ready':
          this.resolveReady(m.webgl2);
          break;
        case 'sourceTrack':
          this.feed.reply(m.id, m.ok);
          break;
        case 'sourceTaken':
          this.feed.taken(m.id, m.format);
          break;
        case 'sourceSize':
          this.sizes.set(m.id, { width: m.width, height: m.height });
          break;
        case 'batch':
          this.push(new Uint8Array(m.bytes));
          break;
        case 'stats':
          this.events.stats(m.stats);
          break;
        case 'stopped':
          this.stopped?.();
          this.stopped = null;
          this.resendCanvas();
          break;
        case 'started':
          this.startReply?.({ ok: m.ok, error: m.error, ...(m.originMs !== undefined ? { originMs: m.originMs } : {}) });
          this.startReply = null;
          break;
        case 'recovered':
          this.events.recovered(m.message);
          break;
        case 'degraded':
          // A stopped output's track sends nothing until it is resumed: the backlog gate waits for none of its frames.
          if (m.action === 'stopped') {
            const track = this.composition?.outputs.find((o) => o.format === m.format && o.encode !== false)?.track;
            if (track !== undefined) this.gate.forget(track);
          }
          this.events.degraded?.({ format: m.format, action: m.action, width: m.width, height: m.height, ...(m.reason ? { reason: m.reason } : {}) });
          break;
        case 'resumed':
          this.resumes.get(m.format)?.({ ok: m.ok, error: m.error });
          this.resumes.delete(m.format);
          break;
        case 'qaPixels':
          this.pixelReads.get(m.format ?? '')?.(m.pixels);
          this.pixelReads.delete(m.format ?? '');
          break;
        case 'failed':
          // The worker sent its last batch before this; nothing follows.
          this.pushing = false;
          this.resendCanvas();
          this.events.failed(m.message, 'encoder');
          break;
        case 'error':
          this.events.error(m.message);
          break;
        case 'lost':
          // Nothing draws in that worker any more: it ends like a dead one, and the window makes a new engine (on air: `restartEngine`).
          this.workerDied(m.message);
          break;
      }
    };
    const offscreen = canvas.transferControlToOffscreen();
    this.send({ type: 'init', canvas: offscreen, width: size.width, height: size.height, fps: size.fps, testLabel }, [offscreen]);
    if (composition) this.setComposition(composition);
  }

  private send(m: ToWorker, transfer: Transferable[] = []): void {
    if (this.dead || this.disposed) {
      // Frames and bitmaps nobody receives hold GPU/camera memory until closed.
      for (const t of transfer) (t as { close?: () => void }).close?.();
      return;
    }
    this.worker.postMessage(m, transfer);
  }

  /** The worker is gone: settle everything waiting for it and report the failure once. */
  private workerDied(message: string): void {
    if (this.dead || this.disposed) return;
    this.dead = message;
    this.pushing = false;
    // A worker that threw or lost its GPU context may still run its clock: end it for good.
    this.worker.terminate();
    this.feed.dispose();
    this.resolveReady(false);
    this.settleResumes(message);
    this.startReply?.({ ok: false, error: message });
    this.startReply = null;
    this.stopped?.();
    this.stopped = null;
    this.events.failed(message, 'worker');
  }

  /** Resolves with whether WebGL2 works in the worker. */
  whenReady(): Promise<boolean> {
    return this.ready;
  }

  /** Batches dropped because Rust fell behind (drop-to-key-frame, `backlog.ts`). */
  get droppedBatches(): number {
    return this.gate.dropped;
  }

  /** Dropping batches right now until the next key frame. */
  get droppingBacklog(): boolean {
    return this.gate.dropping;
  }

  /**
   * New picture of a bitmap source painted in the window (`sources/pictures.ts`; transferred,
   * `null` empties it), cross-faded over `fadeMs`. With `format`, painted for that output format
   * only (package SW); outputs of other formats keep their own pictures.
   */
  sourceBitmap(id: string, bitmap: ImageBitmap | null, fadeMs: number, format?: string): void {
    this.feed.bitmap(id, bitmap, fadeMs, format);
  }

  /** Source `id` is no longer painted for output format `format`: the worker drops that picture (package SW). */
  sourceForget(id: string, format: string): void {
    this.feed.forgetFormat(id, format);
  }

  /**
   * The 3D table of the LUT filters using media `id` (package O, `filters/lut.ts` `lutTexture`;
   * transferred); `null` forgets it.
   */
  filterLut(id: string, size: number, data: Uint8Array | null): void {
    this.send({ type: 'filterLut', id, size, data }, data ? [data.buffer] : []);
  }

  /** The picture of the mask filters using media `id` (package O; transferred); `null` forgets it. */
  filterImage(id: string, bitmap: ImageBitmap | null): void {
    this.send({ type: 'filterImage', id, bitmap }, bitmap ? [bitmap] : []);
  }

  /** Picture size of a video source as the worker last reported it (null before its first frame). */
  sourceSize(id: string): { width: number; height: number } | null {
    return this.sizes.get(id) ?? null;
  }

  private push(batch: Uint8Array): void {
    if (!this.pushing) return;
    let admitted;
    try {
      admitted = this.gate.admit(batch, this.backlog);
    } catch (e) {
      this.events.error(`[live] push: ${detailOf(e)}`);
      return;
    }
    if (admitted.requestKey) this.requestKeyFrame();
    const bytes = admitted.bytes;
    if (!bytes) return;
    this.backlog += 1;
    this.pushChain = this.pushChain
      .then(() => this.pushOne(bytes))
      .finally(() => {
        this.backlog -= 1;
      });
  }

  /**
   * Hands one batch to Rust, with the decoder configurations of batches it refused before. A refused
   * batch's configurations go along with the next push (Rust needs the newest of each track for
   * every destination that connects and for the recording; the encoder sends one only when it
   * changes), at most `CARRY_TRIES` times, a newer one of the same track replacing it (QA1 #11).
   */
  private async pushOne(bytes: Uint8Array): Promise<void> {
    const own = this.carried.size > 0 ? decodeBatch(bytes) : null;
    const carried = [...this.carried.values()];
    const runs = own ? splitEntries([...carried.map((c) => c.entry).filter((e) => !own.some((o) => o.track === e.track && (o.flags & FLAG_CONFIG) !== 0)), ...own]) : null;
    try {
      if (!runs) await liveApi.push(bytes);
      else for (const run of runs) await liveApi.push(encodeBatch(run));
      this.carried.clear();
      this.pushFailuresInRow = 0;
    } catch (e) {
      if (!this.pushing) return;
      for (const [track, c] of this.carried) if (++c.tries >= CARRY_TRIES) this.carried.delete(track);
      for (const entry of own ?? decodeBatchQuietly(bytes)) if ((entry.flags & FLAG_CONFIG) !== 0) this.carried.set(entry.track, { entry, tries: 0 });
      this.pushErrors += 1;
      this.pushFailuresInRow += 1;
      // Rust takes nothing any more (session gone, every batch refused): end the broadcast.
      if (this.pushFailuresInRow >= PUSH_FAIL_LIMIT) {
        this.pushing = false;
        this.events.failed(`[live] push: ${detailOf(e)}`, 'push');
      }
    }
  }

  /**
   * The outputs again, after encoding stopped: the worker refuses a change of the encoded outputs
   * while live, so one made meanwhile reaches it only now (QA1 #19).
   */
  private resendCanvas(): void {
    if (!this.composition || this.closed) return;
    this.outputsKey = '';
    this.setComposition(this.composition);
  }

  // -----------------------------------------------------------------------------------------------
  // Composition
  // -----------------------------------------------------------------------------------------------

  /**
   * What the worker draws: outputs (only off air: the worker refuses a change while encoding),
   * sources and the scene. Only what changed is sent.
   */
  setComposition(c: Composition): void {
    this.composition = c;
    const outputsKey = JSON.stringify([c.outputs, c.display]);
    if (outputsKey !== this.outputsKey) {
      this.outputsKey = outputsKey;
      this.send({ type: 'canvas', outputs: c.outputs, display: c.display });
    }
    this.feed.declare(c.sources);
    const sceneKey = JSON.stringify([c.sceneId, c.layers]);
    if (sceneKey !== this.sceneKey) {
      this.sceneKey = sceneKey;
      // Another scene on air goes over with the take that put it there (once), else it is a cut.
      const fresh = this.lastSceneId !== null && c.sceneId !== this.lastSceneId;
      const t = fresh && c.transition && c.transition.seq !== this.takeSeq ? c.transition : null;
      if (t) this.takeSeq = t.seq;
      this.lastSceneId = c.sceneId;
      this.send({ type: 'scene', sceneId: c.sceneId, layers: c.layers, ...(t ? { transition: { kind: t.kind, ms: t.ms, direction: t.direction } } : {}) });
    }
    const previewKey = JSON.stringify(c.preview);
    if (previewKey !== this.previewKey) {
      this.previewKey = previewKey;
      this.send({ type: 'preview', preview: c.preview });
    }
  }

  /**
   * Studio mode (package I): the canvas that shows the program while the engine's own canvas shows
   * the preview (`null` drops it). Its control moves to the worker for good, like the engine's
   * canvas: a new view needs a new canvas element.
   */
  setProgramView(canvas: HTMLCanvasElement | null): void {
    if (!canvas) return this.send({ type: 'programView', canvas: null });
    const offscreen = canvas.transferControlToOffscreen();
    this.send({ type: 'programView', canvas: offscreen }, [offscreen]);
  }

  /**
   * Encodes output `format` again after the lag fallback or a failed encoder stopped it (from a key
   * frame). Resolves with whether it runs again.
   */
  resumeOutput(format: string): Promise<{ ok: boolean; error: string | null }> {
    if (this.closed) return Promise.resolve({ ok: false, error: this.dead ?? '[live] compositor: engine closed' });
    return new Promise((resolve) => {
      this.resumes.get(format)?.({ ok: false, error: '[live] settings: resumed again' });
      const timer = setTimeout(() => {
        if (this.resumes.get(format) !== settle) return;
        this.resumes.delete(format);
        resolve({ ok: false, error: '[live] engine timeout: resume' });
      }, WORKER_REPLY_MS);
      const settle = (r: { ok: boolean; error: string | null }) => {
        clearTimeout(timer);
        resolve(r);
      };
      this.resumes.set(format, settle);
      this.send({ type: 'resumeOutput', format });
    });
  }

  /** Debug builds only (QA hook): the encoder of output `format` fails as a broken one would. */
  qaFailOutput(format: string): void {
    if (import.meta.env.DEV) this.send({ type: 'qaFailOutput', format });
  }

  /** Debug and QA builds only (QA hook, `livestability` flow): the compositor loses its GPU context as after a GPU process restart. */
  qaLoseContext(): void {
    if (import.meta.env.DEV || __SOZZINI_QA__) this.send({ type: 'qaLoseContext' });
  }

  /**
   * Debug and QA builds only: the colours (RGBA 0..255) of the last composed frame at `points`,
   * pixels of output `format`'s region (null: the studio-mode preview); null when it is not drawn.
   */
  qaPixels(format: string | null, points: [number, number][]): Promise<[number, number, number, number][] | null> {
    if (!(import.meta.env.DEV || __SOZZINI_QA__) || this.closed) return Promise.resolve(null);
    const key = format ?? '';
    return new Promise((resolve) => {
      this.pixelReads.get(key)?.(null);
      const timer = setTimeout(() => {
        if (this.pixelReads.get(key) !== settle) return;
        this.pixelReads.delete(key);
        resolve(null);
      }, WORKER_REPLY_MS);
      const settle = (pixels: [number, number, number, number][] | null) => {
        clearTimeout(timer);
        resolve(pixels);
      };
      this.pixelReads.set(key, settle);
      this.send({ type: 'qaPixels', format, points });
    });
  }

  private settleResumes(error: string): void {
    for (const settle of this.resumes.values()) settle({ ok: false, error });
    this.resumes.clear();
    for (const settle of this.pixelReads.values()) settle(null);
    this.pixelReads.clear();
  }

  /** Pending `requestAnimationFrame` of the present tokens. */
  private raf: number | null = null;

  // -----------------------------------------------------------------------------------------------
  // Video sources fed by their own modules (cameras: `sources/camera.ts`, screens: `sources/screen.ts`)
  // -----------------------------------------------------------------------------------------------

  /** Hands a clone of `track` to video source `id` (the caller keeps the original): true when the worker reads it. */
  sourceTrack(id: string, track: MediaStreamTrack): Promise<boolean> {
    return this.feed.track(id, track);
  }

  /** Feeds video source `id` frame by frame from `track` (webviews that cannot transfer tracks). */
  sourcePump(id: string, track: MediaStreamTrack): void {
    this.feed.pump(id, track);
  }

  /** Empties source `id` in the worker (a video source shows its test picture again). */
  sourceReset(id: string): void {
    this.feed.reset(id);
  }

  // -----------------------------------------------------------------------------------------------
  // Microphone
  // -----------------------------------------------------------------------------------------------

  /** Sample rate of the stream's audio (the microphone or the audio mixer runs at the same rate). */
  get sampleRate(): number {
    return this.mic?.ctx.sampleRate ?? this.feedRate ?? AUDIO.sampleRate;
  }

  // -----------------------------------------------------------------------------------------------
  // Audio mixer (package H, `src/live/audio/`): it captures and mixes; the engine only forwards.

  /**
   * The audio mixer feeds the stream at `sampleRate` from now on (`null`: it stopped, the stream
   * carries silence). The rate is fixed while encoding.
   */
  setAudioFeed(sampleRate: number | null): void {
    this.feedRate = sampleRate;
    if (!this.mic) this.send({ type: 'microphone', on: sampleRate !== null });
  }

  /** One block of the program mix (planar stereo; the buffers are transferred to the worker). */
  pushAudio(channels: Float32Array[], arrivalMs: number): void {
    if (this.feedRate === null || this.mic) return;
    this.send({ type: 'audio', channels, sampleRate: this.feedRate, arrivalMs }, channels.map((c) => c.buffer as ArrayBuffer));
  }

  /** Switches the microphone (`null` = off, the stream carries silence). */
  async setMicrophone(deviceId: string | null): Promise<void> {
    const gen = ++this.micGen;
    const stale = () => gen !== this.micGen || this.disposed;
    // Detached before the first await, so a switch that starts meanwhile never closes it twice.
    const old = this.mic;
    this.mic = null;
    if (old) {
      old.node.port.onmessage = null;
      old.node.disconnect();
      old.stream.getTracks().forEach((t) => t.stop());
      await old.ctx.close().catch(() => undefined);
    }
    if (stale()) return;
    if (this.disposed) return;
    this.send({ type: 'microphone', on: false });
    if (deviceId === null) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    if (stale()) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const ctx = new AudioContext({ sampleRate: AUDIO.sampleRate, latencyHint: 'interactive' });
    const abandon = () => {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    };
    try {
      await ctx.audioWorklet.addModule(captureWorkletUrl);
    } catch (e) {
      abandon();
      throw e;
    }
    if (stale()) return abandon();
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'live-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute).connect(ctx.destination);
    node.port.onmessage = (e: MessageEvent<Float32Array[]>) => {
      const channels = e.data;
      this.send({ type: 'audio', channels, sampleRate: ctx.sampleRate, arrivalMs: nowMs() }, channels.map((c) => c.buffer as ArrayBuffer));
    };
    try {
      if (ctx.state === 'suspended') await ctx.resume();
    } catch (e) {
      node.port.onmessage = null;
      abandon();
      throw e;
    }
    if (stale()) {
      node.port.onmessage = null;
      return abandon();
    }
    this.mic = { stream, ctx, node };
    this.send({ type: 'microphone', on: true });
  }

  // -----------------------------------------------------------------------------------------------
  // Encoding
  // -----------------------------------------------------------------------------------------------

  /** Clock origin of the encoding that runs or ran last (absolute ms, `nowMs`); null before the first start. */
  get encodingOrigin(): number | null {
    return this.origin;
  }

  /** Sample rate the encoding that runs or ran last was started with; null before the first start. */
  get encodingSampleRate(): number | null {
    return this.rate;
  }

  /**
   * Starts encoding; batches go to Rust from now on (the session must be started with `outputs`).
   * Rejects when the worker cannot configure the encoders, or when `outputs` are not what the
   * composition encodes (format, track, size, rate); nothing is pushed then. `resume` continues the
   * clock and sample rate of a session another engine fed (QA1 #3: its timestamps go on).
   */
  async startEncoding(outputs: readonly LiveOutputRequest[], resume?: { originMs: number; sampleRate: number }): Promise<void> {
    if (this.dead) throw new Error(this.dead);
    // A disposed engine would drop the start message and only time out after WORKER_REPLY_MS.
    if (this.disposed) throw new Error('[live] compositor: engine closed');
    const encoded = (this.composition?.outputs ?? []).filter((o) => o.encode !== false);
    const same =
      encoded.length === outputs.length &&
      encoded.every((o, i) => {
        const r = outputs[i]!;
        return o.format === r.format && o.track === r.track && o.video.width === r.width && o.video.height === r.height && o.video.fps === r.fps;
      });
    if (this.composition && !same) {
      const list = (l: readonly { format: string }[]) => l.map((o) => o.format).join('+') || '-';
      throw new Error(`[live] settings: the stream is ${list(outputs)}, the canvas ${list(encoded)}`);
    }
    // `start.video` only matters to a worker without outputs (an engine made without a composition).
    const video = encoded[0]?.video ?? { ...videoSettings('720p30'), width: this.size.width, height: this.size.height, fps: this.size.fps };
    this.pushing = true;
    this.pushErrors = 0;
    this.pushFailuresInRow = 0;
    this.carried.clear();
    this.gate.reset();
    const sampleRate = resume?.sampleRate ?? this.sampleRate;
    const reply = await new Promise<StartReply>((resolve) => {
      const timer = setTimeout(() => {
        if (this.startReply !== settle) return;
        this.startReply = null;
        // Cancels a start still checking the encoder configuration (or ends a late one).
        this.send({ type: 'stop' });
        resolve({ ok: false, error: '[live] engine timeout: start' });
      }, WORKER_REPLY_MS);
      const settle = (r: StartReply) => {
        clearTimeout(timer);
        resolve(r);
      };
      this.startReply = settle;
      this.send({ type: 'start', video, sampleRate, ...(resume ? { originMs: resume.originMs } : {}) });
    });
    if (!reply.ok) {
      this.pushing = false;
      throw new Error(reply.error ?? '[live] video encoder: did not start');
    }
    this.origin = reply.originMs ?? resume?.originMs ?? null;
    this.rate = sampleRate;
  }

  /**
   * Stops encoding and waits until the last batch reached Rust. A worker that does not confirm
   * within `WORKER_REPLY_MS` (an encoder flush that never settles) is ended for good: the engine
   * is disposed and the call rejects; the window then needs a new engine (`closed`).
   */
  stopEncoding(): Promise<void> {
    // A second stop while one runs (a double click, the status poll) waits for the same one: a
    // second `stop` message would be answered at once and cut off the last batches.
    this.stopping ??= this.stopEncodingOnce().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private stopping: Promise<void> | null = null;

  private async stopEncodingOnce(): Promise<void> {
    const done = this.dead || this.disposed ? Promise.resolve() : new Promise<void>((resolve) => (this.stopped = resolve));
    this.send({ type: 'stop' });
    const finished = await settlesWithin(
      done.then(() => this.pushChain),
      WORKER_REPLY_MS,
    );
    this.pushing = false;
    if (!finished) {
      this.dispose();
      throw new Error('[live] engine timeout: stop');
    }
  }

  /** Disposed, or its worker died: it shows and encodes nothing any more. */
  get closed(): boolean {
    return this.disposed || this.dead !== null;
  }

  requestKeyFrame(): void {
    this.send({ type: 'keyframe' });
  }

  dispose(): void {
    this.disposed = true;
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.micGen += 1;
    this.pushing = false;
    this.feed.dispose();
    this.mic?.stream.getTracks().forEach((t) => t.stop());
    void this.mic?.ctx.close();
    this.mic = null;
    this.worker.terminate();
    this.settleResumes('[live] compositor: engine closed');
    this.startReply?.({ ok: false, error: '[live] compositor: engine closed' });
    this.startReply = null;
    this.stopped?.();
    this.stopped = null;
  }
}

/** The entries of a batch, or none when it cannot be read (it was refused; nothing to carry then). */
function decodeBatchQuietly(bytes: Uint8Array): BatchEntry[] {
  try {
    return decodeBatch(bytes);
  } catch {
    return [];
  }
}
