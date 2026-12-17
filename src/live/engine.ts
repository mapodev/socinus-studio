/**
 * Window side of the Live Studio engine: owns the compositor worker, captures camera and
 * microphone (`getUserMedia`, allowed only in this window by `live::permission`), paints the lower
 * third with the app fonts and sends the worker's batches to Rust in order (`liveApi.push`).
 *
 * Camera frames reach the worker as a transferred track (`MediaStreamTrackProcessor` there); where
 * the webview cannot transfer tracks, a hidden `<video>` feeds `VideoFrame`s instead (PLAN §10).
 */
import { liveApi } from '../ipc/api';
import { slideFontsReady } from '../panels/slides/render';
import { nowMs } from './clock';
import { AUDIO, type VideoSettings } from './encode';
import { BacklogGate } from './backlog';
import { drawLowerThird, type LowerThird } from './overlay';
import type { EngineStats, FromWorker, ToWorker } from './engine/protocol';
import LiveWorker from './engine/worker.ts?worker';
import captureWorkletUrl from './capture-worklet.ts?worker&url';

export interface EngineEvents {
  stats: (s: EngineStats) => void;
  error: (message: string) => void;
  /** An encoder failed while live and was rebuilt; the stream goes on. */
  recovered: (message: string) => void;
  /** The encoders failed for good while live: encoding has stopped, the stream must stop. */
  failed: (message: string) => void;
}

export { PUSH_BACKLOG_WARN } from './backlog';

type StartReply = { ok: boolean; error: string | null };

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
  private camera: MediaStream | null = null;
  private fallbackVideo: HTMLVideoElement | null = null;
  private fallbackTimer: number | null = null;
  private mic: { stream: MediaStream; ctx: AudioContext; node: AudioWorkletNode } | null = null;
  private trackReply: ((ok: boolean) => void) | null = null;
  private stopped: (() => void) | null = null;
  private startReply: ((r: StartReply) => void) | null = null;
  private pushChain: Promise<void> = Promise.resolve();
  private pushing = false;
  private disposed = false;
  /** Why the worker died (uncaught error, failed load, undecodable message); null while it runs. */
  private dead: string | null = null;
  private resolveReady: (ok: boolean) => void = () => undefined;
  /** Bumped by every camera/microphone switch: a `getUserMedia` answering late is stopped. */
  private cameraGen = 0;
  private micGen = 0;
  private readonly gate = new BacklogGate();
  /** Batches handed to `live_push` and not yet answered. */
  backlog = 0;
  /** `live_push` calls that failed while live. */
  pushErrors = 0;
  private pushFailuresInRow = 0;

  /**
   * Takes over `canvas` for good (`transferControlToOffscreen` works once per canvas): create one
   * engine per canvas element, and a new canvas for a new engine.
   */
  constructor(
    canvas: HTMLCanvasElement,
    readonly size: { width: number; height: number; fps: number },
    testLabel: string,
    private readonly events: EngineEvents,
  ) {
    this.worker = new LiveWorker();
    this.ready = new Promise((r) => (this.resolveReady = r));
    // Every promise below is answered by a worker message; a worker that dies answers none of
    // them, so its death answers them all (and ends the stream like an encoder failure).
    this.worker.onerror = (e: ErrorEvent) => {
      e.preventDefault();
      this.workerDied(`[live] compositor: ${e.message || 'worker stopped'}`);
    };
    this.worker.onmessageerror = () => this.workerDied('[live] compositor: worker message could not be read');
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      switch (m.type) {
        case 'ready':
          this.resolveReady(m.webgl2);
          break;
        case 'track':
          this.trackReply?.(m.ok);
          this.trackReply = null;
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
          break;
        case 'started':
          this.startReply?.({ ok: m.ok, error: m.error });
          this.startReply = null;
          break;
        case 'recovered':
          this.events.recovered(m.message);
          break;
        case 'failed':
          // The worker sent its last batch before this; nothing follows.
          this.pushing = false;
          this.events.failed(m.message);
          break;
        case 'error':
          this.events.error(m.message);
          break;
      }
    };
    const offscreen = canvas.transferControlToOffscreen();
    this.send({ type: 'init', canvas: offscreen, width: size.width, height: size.height, fps: size.fps, testLabel }, [offscreen]);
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
    this.stopFallback();
    this.resolveReady(false);
    this.trackReply?.(false);
    this.trackReply = null;
    this.startReply?.({ ok: false, error: message });
    this.startReply = null;
    this.stopped?.();
    this.stopped = null;
    this.events.failed(message);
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
      .then(() => liveApi.push(bytes))
      .then(
        () => {
          this.pushFailuresInRow = 0;
        },
        (e: unknown) => {
          if (!this.pushing) return;
          this.pushErrors += 1;
          this.pushFailuresInRow += 1;
          // Rust takes nothing any more (session gone, every batch refused): end the broadcast.
          if (this.pushFailuresInRow >= PUSH_FAIL_LIMIT) {
            this.pushing = false;
            this.events.failed(`[live] push: ${detailOf(e)}`);
          }
        },
      )
      .finally(() => {
        this.backlog -= 1;
      });
  }

  // -----------------------------------------------------------------------------------------------
  // Camera
  // -----------------------------------------------------------------------------------------------

  private stopFallback(): void {
    if (this.fallbackTimer !== null) clearInterval(this.fallbackTimer);
    this.fallbackTimer = null;
    if (this.fallbackVideo) this.fallbackVideo.srcObject = null;
    this.fallbackVideo = null;
  }

  /** Window-side frame pump for webviews that cannot transfer tracks. */
  private startFallback(stream: MediaStream): void {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    void video.play();
    this.fallbackVideo = video;
    this.fallbackTimer = window.setInterval(() => {
      if (video.readyState < 2 || video.videoWidth === 0) return;
      let frame: VideoFrame | null = null;
      try {
        frame = new VideoFrame(video, { timestamp: Math.round(nowMs() * 1000) });
        this.send({ type: 'frame', frame }, [frame]);
      } catch (e) {
        // Not transferred: release it here (a no-op for a frame that did move).
        frame?.close();
        this.events.error(`[live] compositor: ${detailOf(e)}`);
      }
    }, 1000 / this.size.fps);
  }

  /**
   * Switches the camera (`null` = off, the worker shows the test picture). A later switch or
   * `dispose` wins over an earlier one still waiting for `getUserMedia`: its stream is stopped.
   */
  async setCamera(deviceId: string | null): Promise<void> {
    const gen = ++this.cameraGen;
    this.stopFallback();
    this.camera?.getTracks().forEach((t) => t.stop());
    this.camera = null;
    if (this.disposed) return;
    this.send({ type: 'cameraOff' });
    if (deviceId === null) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: this.size.width },
        height: { ideal: this.size.height },
        frameRate: { ideal: this.size.fps },
      },
      audio: false,
    });
    if (gen !== this.cameraGen || this.disposed) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.camera = stream;
    const track = stream.getVideoTracks()[0];
    if (!track) throw new DOMException('no video track', 'NotFoundError');
    const clone = track.clone();
    const ok = await new Promise<boolean>((resolve) => {
      if (this.dead) {
        clone.stop();
        return resolve(false);
      }
      this.trackReply = resolve;
      try {
        this.send({ type: 'track', track: clone }, [clone as unknown as Transferable]);
      } catch {
        clone.stop();
        this.trackReply = null;
        resolve(false);
      }
    });
    if (!ok && gen === this.cameraGen && !this.disposed) this.startFallback(stream);
  }

  setMirror(mirror: boolean): void {
    this.send({ type: 'mirror', mirror });
  }

  // -----------------------------------------------------------------------------------------------
  // Microphone
  // -----------------------------------------------------------------------------------------------

  /** Sample rate of the stream's audio (the microphone runs at the same rate). */
  get sampleRate(): number {
    return this.mic?.ctx.sampleRate ?? AUDIO.sampleRate;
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
  // Overlay and encoding
  // -----------------------------------------------------------------------------------------------

  /** Shows a lower third (`null` hides it). Painted here, where the app fonts are loaded. */
  async setLowerThird(lt: LowerThird | null): Promise<void> {
    if (!lt) {
      this.send({ type: 'overlay', bitmap: null });
      return;
    }
    await slideFontsReady();
    const { width, height } = this.size;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2D canvas');
    drawLowerThird(ctx, lt, width, height);
    const bitmap = canvas.transferToImageBitmap();
    this.send({ type: 'overlay', bitmap }, [bitmap]);
  }

  /**
   * Starts encoding; batches go to Rust from now on (the session must be started). Rejects when
   * the worker cannot configure the encoders; nothing is pushed then.
   */
  async startEncoding(video: VideoSettings): Promise<void> {
    if (this.dead) throw new Error(this.dead);
    this.pushing = true;
    this.pushErrors = 0;
    this.pushFailuresInRow = 0;
    this.gate.reset();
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
      this.send({ type: 'start', video, sampleRate: this.sampleRate });
    });
    if (!reply.ok) {
      this.pushing = false;
      throw new Error(reply.error ?? '[live] video encoder: did not start');
    }
  }

  /**
   * Stops encoding and waits until the last batch reached Rust. A worker that does not confirm
   * within `WORKER_REPLY_MS` (an encoder flush that never settles) is ended for good: the engine
   * is disposed and the call rejects; the window then needs a new engine (`closed`).
   */
  async stopEncoding(): Promise<void> {
    const done = this.dead ? Promise.resolve() : new Promise<void>((resolve) => (this.stopped = resolve));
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
    this.cameraGen += 1;
    this.micGen += 1;
    this.pushing = false;
    this.stopFallback();
    this.camera?.getTracks().forEach((t) => t.stop());
    this.camera = null;
    this.mic?.stream.getTracks().forEach((t) => t.stop());
    void this.mic?.ctx.close();
    this.mic = null;
    this.worker.terminate();
    this.startReply?.({ ok: false, error: '[live] compositor: engine closed' });
    this.startReply = null;
    this.trackReply?.(false);
    this.trackReply = null;
    this.stopped?.();
    this.stopped = null;
  }
}
