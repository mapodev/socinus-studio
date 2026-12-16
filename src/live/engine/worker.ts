/**
 * Compositor worker of the Live Studio (docs/livestream/PLAN.md §6.2, W2). Owns the frame clock,
 * composes the program picture with WebGL2 on the canvas transferred from the window (camera or
 * test picture, lower third with fade), and while live encodes it with WebCodecs (H.264 + AAC).
 * Encoded chunks leave as one batch per frame tick (`batch.ts`); the window sends them to Rust.
 */
import { BatchBuilder, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO, TRACK_VIDEO_LANDSCAPE } from '../batch';
import { AudioClock, dueFrame, frameDelay, frameTimestampUs, nowMs } from '../clock';
import { MAX_ENCODE_QUEUE, audioEncoderConfig, descriptionBytes, sameBytes, videoEncoderConfig, wantsKeyFrame, AUDIO, type VideoSettings } from '../encode';
import { palettes } from '../../theme/colors';
import { coverUv, fadeAlpha } from './fit';
import { Compositor } from './gl';
import type { EngineStats, FromWorker, ToWorker } from './protocol';

interface Scope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
}
const scope = self as unknown as Scope;
const post = (m: FromWorker, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

const FADE_MS = 250;
const TEST_W = 640;
const TEST_H = 360;

let canvas: OffscreenCanvas | null = null;
let comp: Compositor | null = null;
let width = 1280;
let height = 720;
let fps = 30;
let testLabel = '';

let camera: VideoFrame | null = null;
let cameraDirty = false;
let cameraReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let cameraTrack: MediaStreamTrack | null = null;
let trackInWorker = false;
let mirror = true;

let overlayFrom = 0;
let overlayTo = 0;
let overlayStart = 0;

let origin = nowMs();
let next = 0;
/** Bumped whenever `origin` and `next` restart; a tick that spans a restart discards its frame. */
let clockEpoch = 0;
let encoding: Encoding | null = null;
let microphone = false;

let renderedInSecond = 0;
let statsStart = nowMs();
let peak = 0;
let lastFps = 0;

const testCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(TEST_W, TEST_H) : null;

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

function closeQuietly(encoder: VideoEncoder | AudioEncoder): void {
  try {
    if (encoder.state !== 'closed') encoder.close();
  } catch {
    // Already closed by an error.
  }
}

/** Encoders and their state while live. */
class Encoding {
  readonly batch = new BatchBuilder();
  video: VideoEncoder;
  audio: AudioEncoder;
  readonly audioClock: AudioClock;
  lastKey: number | null = null;
  keyRequested = false;
  encoded = 0;
  dropped = 0;
  keyFrames = 0;
  private videoConfig: Uint8Array | null = null;
  private audioConfig: Uint8Array | null = null;
  private lastAudioMs: number;
  private rateWarned = false;
  private recoveries = 0;
  private over = false;

  constructor(
    readonly settings: VideoSettings,
    readonly sampleRate: number,
    originMs: number,
    /** The encoders cannot go on: the stream must stop. */
    private readonly onFailure: (message: string) => void,
  ) {
    this.audioClock = new AudioClock(sampleRate, originMs);
    this.lastAudioMs = originMs;
    this.video = this.createVideo();
    this.audio = this.createAudio();
  }

  private createVideo(): VideoEncoder {
    const encoder: VideoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (encoder !== this.video) return;
        const desc = descriptionBytes(meta?.decoderConfig?.description);
        if (desc && !sameBytes(this.videoConfig, desc)) {
          this.videoConfig = desc;
          this.batch.add({ track: TRACK_VIDEO_LANDSCAPE, flags: FLAG_CONFIG, tsUs: chunk.timestamp, data: desc });
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.batch.add({ track: TRACK_VIDEO_LANDSCAPE, flags: chunk.type === 'key' ? FLAG_KEY : 0, tsUs: chunk.timestamp, data });
      },
      error: (e) => this.failed(encoder, `[live] video encoder: ${e.message}`),
    });
    encoder.configure(videoEncoderConfig(this.settings));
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
   * An encoder errored or closed while live. It is rebuilt once (video with a key frame and its
   * configuration sent again); a second failure, or a failing rebuild, ends the broadcast.
   */
  private failed(encoder: VideoEncoder | AudioEncoder, message: string): void {
    if (this.over || (encoder !== this.video && encoder !== this.audio)) return;
    if (this.recoveries >= MAX_RECOVERIES) {
      this.giveUp(message);
      return;
    }
    this.recoveries += 1;
    try {
      if (encoder === this.video) {
        closeQuietly(this.video);
        this.videoConfig = null;
        this.video = this.createVideo();
        this.keyRequested = true;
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

  encodeFrame(source: OffscreenCanvas, index: number): void {
    if (this.video.state === 'closed') {
      this.failed(this.video, '[live] video encoder: closed');
      return;
    }
    if (this.video.state !== 'configured') return;
    if (this.video.encodeQueueSize > MAX_ENCODE_QUEUE) {
      this.dropped += 1;
      return;
    }
    const key = wantsKeyFrame(index, this.settings.fps, this.lastKey, this.keyRequested);
    const frame = new VideoFrame(source, { timestamp: frameTimestampUs(index, this.settings.fps), duration: Math.round(1_000_000 / this.settings.fps) });
    try {
      this.video.encode(frame, { keyFrame: key });
    } finally {
      frame.close();
    }
    if (key) {
      this.lastKey = index;
      this.keyRequested = false;
      this.keyFrames += 1;
    }
    this.encoded += 1;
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
    closeQuietly(this.video);
    closeQuietly(this.audio);
  }

  async finish(): Promise<void> {
    this.over = true;
    try {
      if (this.video.state === 'configured') await this.video.flush();
      if (this.audio.state === 'configured') await this.audio.flush();
    } finally {
      this.takeBatch();
      closeQuietly(this.video);
      closeQuietly(this.audio);
    }
  }
}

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
  const pad = (n: number) => String(n).padStart(2, '0');
  ctx.font = '500 24px ui-monospace, monospace';
  ctx.fillStyle = c.reference;
  ctx.fillText(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}  #${index}`, TEST_W / 2, TEST_H / 2 + 34);
  void comp.upload('test', testCanvas!);
}

async function render(index: number, now: number): Promise<void> {
  if (!comp) return;
  comp.clear(0, 0, 0);
  let cam = camera;
  if (cam && cameraDirty) {
    cameraDirty = false;
    await comp.upload('camera', cam);
    // Switched off (closed) or replaced while uploading: draw what is current now.
    cam = camera;
  }
  if (cam) {
    comp.draw('camera', 1, coverUv(cam.displayWidth, cam.displayHeight, width, height, mirror));
  } else {
    drawTestPicture(index);
    comp.draw('test');
  }
  comp.draw('overlay', fadeAlpha(overlayFrom, overlayTo, overlayStart, FADE_MS, now));
}

async function tick(): Promise<void> {
  const epoch = clockEpoch;
  const due = dueFrame(nowMs(), origin, fps, next);
  const now = nowMs();
  try {
    await render(due.index, now);
    // The clock restarted (Go live) during the render: this frame belongs to the old clock and
    // is neither encoded nor allowed to move `next` (that would stall the new clock).
    if (epoch === clockEpoch && encoding && canvas) {
      encoding.dropped += due.skipped;
      encoding.encodeFrame(canvas, due.index);
      if (microphone) encoding?.fillMicrophoneGap(now);
      else encoding?.encodeSilence(now);
      encoding?.takeBatch();
    }
  } catch (e) {
    post({ type: 'error', message: `[live] compositor: ${messageOf(e)}` });
  }
  renderedInSecond += 1;
  if (now - statsStart >= 1000) sendStats(now);
  if (epoch === clockEpoch) next = due.index + 1;
  setTimeout(() => void tick(), frameDelay(nowMs(), origin, fps, next));
}

function sendStats(now: number): void {
  lastFps = Math.round((renderedInSecond * 1000) / (now - statsStart));
  const stats: EngineStats = {
    fps: lastFps,
    encoding: encoding !== null,
    encoded: encoding?.encoded ?? 0,
    dropped: encoding?.dropped ?? 0,
    keyFrames: encoding?.keyFrames ?? 0,
    encodeQueue: encoding?.video.encodeQueueSize ?? 0,
    levelDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity,
    trackInWorker,
  };
  post({ type: 'stats', stats });
  renderedInSecond = 0;
  statsStart = now;
  peak = 0;
}

function closeCamera(): void {
  void cameraReader?.cancel().catch(() => undefined);
  cameraReader = null;
  cameraTrack?.stop();
  cameraTrack = null;
  camera?.close();
  camera = null;
  trackInWorker = false;
  comp?.forget('camera');
}

async function readTrack(track: MediaStreamTrack): Promise<void> {
  closeCamera();
  if (typeof MediaStreamTrackProcessor !== 'function') {
    track.stop();
    post({ type: 'track', ok: false, error: 'MediaStreamTrackProcessor missing' });
    return;
  }
  let reader: ReadableStreamDefaultReader<VideoFrame>;
  try {
    reader = new MediaStreamTrackProcessor<VideoFrame>({ track }).readable.getReader();
  } catch (e) {
    track.stop();
    post({ type: 'track', ok: false, error: e instanceof Error ? e.message : String(e) });
    return;
  }
  cameraTrack = track;
  cameraReader = reader;
  trackInWorker = true;
  post({ type: 'track', ok: true, error: null });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || cameraReader !== reader) {
        value?.close();
        break;
      }
      camera?.close();
      camera = value;
      cameraDirty = true;
    }
  } catch {
    // The track ended or was replaced.
  }
}

function levelOf(channels: Float32Array[]): void {
  for (const ch of channels) for (let i = 0; i < ch.length; i += 4) peak = Math.max(peak, Math.abs(ch[i]!));
}

/** Bumped by `stop`: a start still checking the encoder configuration is then abandoned. */
let startToken = 0;

/** The encoders gave up while live (`Encoding.giveUp`): no more batches; the window stops the stream. */
function encodingFailed(message: string): void {
  encoding = null;
  post({ type: 'failed', message });
}

async function startEncoding(video: VideoSettings, sampleRate: number): Promise<void> {
  if (encoding) {
    post({ type: 'started', ok: false, error: '[live] settings: already live' });
    return;
  }
  const token = ++startToken;
  try {
    const audioConfig = { ...audioEncoderConfig(), sampleRate };
    const [v, a] = await Promise.all([VideoEncoder.isConfigSupported(videoEncoderConfig(video)), AudioEncoder.isConfigSupported(audioConfig)]);
    if (!v.supported) throw new Error(`[live] video unsupported: ${video.codec} ${video.width}×${video.height}`);
    if (!a.supported) throw new Error(`[live] audio unsupported: ${audioConfig.codec} ${sampleRate} Hz`);
    if (token !== startToken || encoding) throw new Error('[live] settings: start cancelled');
    origin = nowMs();
    next = 0;
    clockEpoch += 1;
    encoding = new Encoding(video, sampleRate, origin, encodingFailed);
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
      width = m.width;
      height = m.height;
      fps = m.fps;
      testLabel = m.testLabel;
      canvas.width = width;
      canvas.height = height;
      let webgl2 = true;
      try {
        comp = new Compositor(canvas);
      } catch (err) {
        webgl2 = false;
        post({ type: 'error', message: `[live] compositor: ${messageOf(err)}` });
      }
      post({ type: 'ready', webgl2 });
      origin = nowMs();
      next = 0;
      clockEpoch += 1;
      void tick();
      break;
    }
    case 'track':
      void readTrack(m.track);
      break;
    case 'frame':
      if (cameraReader) {
        m.frame.close();
        break;
      }
      camera?.close();
      camera = m.frame;
      cameraDirty = true;
      break;
    case 'cameraOff':
      closeCamera();
      break;
    case 'mirror':
      mirror = m.mirror;
      break;
    case 'overlay': {
      const now = nowMs();
      const current = fadeAlpha(overlayFrom, overlayTo, overlayStart, FADE_MS, now);
      if (m.bitmap && comp) {
        void comp.upload('overlay', m.bitmap).finally(() => m.bitmap?.close());
      } else {
        m.bitmap?.close();
      }
      overlayFrom = current;
      overlayTo = m.bitmap ? 1 : 0;
      overlayStart = now;
      break;
    }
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
      if (encoding) encoding.keyRequested = true;
      break;
  }
};
