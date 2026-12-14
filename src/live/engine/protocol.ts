/**
 * Messages between the Live Studio window and its compositor worker (`worker.ts`). Large values
 * (canvas, tracks, frames, bitmaps, sample and batch buffers) are transferred, not copied.
 */
import type { VideoSettings } from '../encode';

export type ToWorker =
  /** The preview/program canvas (transferred from the window) and the frame clock. */
  | { type: 'init'; canvas: OffscreenCanvas; width: number; height: number; fps: number; testLabel: string }
  /** A camera track (transferred clone); the worker answers `track`. */
  | { type: 'track'; track: MediaStreamTrack }
  /** Fallback when tracks cannot be transferred: one camera frame (transferred). */
  | { type: 'frame'; frame: VideoFrame }
  | { type: 'cameraOff' }
  | { type: 'mirror'; mirror: boolean }
  /** Lower third as a full-frame bitmap (`null` hides it with a fade). */
  | { type: 'overlay'; bitmap: ImageBitmap | null }
  /** Microphone samples, one Float32Array per channel (transferred). */
  | { type: 'audio'; channels: Float32Array[]; sampleRate: number; arrivalMs: number }
  /** Microphone on or off (off: the worker encodes silence so the stream keeps its audio track). */
  | { type: 'microphone'; on: boolean }
  /** Start encoding; the clock restarts at 0. The worker answers `started`. */
  | { type: 'start'; video: VideoSettings; sampleRate: number }
  /** Stop encoding; the worker flushes, sends the last batch and answers `stopped`. */
  | { type: 'stop' }
  | { type: 'keyframe' };

export interface EngineStats {
  /** Frames rendered per second (preview and program). */
  fps: number;
  encoding: boolean;
  /** Frames encoded since start. */
  encoded: number;
  /** Frames skipped by the clock or by a full encoder queue since start. */
  dropped: number;
  keyFrames: number;
  encodeQueue: number;
  /** Microphone peak of the last second in dBFS (-Infinity when silent or off). */
  levelDb: number;
  /** The camera reaches the worker through the transferred track (false: window fallback). */
  trackInWorker: boolean;
}

export type FromWorker =
  | { type: 'ready'; webgl2: boolean }
  | { type: 'track'; ok: boolean; error: string | null }
  /** One batch (format of `batch.ts`, transferred buffer). */
  | { type: 'batch'; bytes: ArrayBuffer }
  | { type: 'stats'; stats: EngineStats }
  | { type: 'stopped' }
  /** Answer to `start`: encoders configured (`ok`) or why not. */
  | { type: 'started'; ok: boolean; error: string | null }
  /** An encoder failed while live and was rebuilt (the stream goes on after a key frame). */
  | { type: 'recovered'; message: string }
  /** The encoders failed for good while live: encoding stopped, the stream must stop. */
  | { type: 'failed'; message: string }
  | { type: 'error'; message: string };
