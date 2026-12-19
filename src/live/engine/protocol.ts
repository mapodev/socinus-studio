/**
 * Messages between the Live Studio window and its compositor worker (`worker.ts`). Large values
 * (canvas, tracks, frames, bitmaps, sample and batch buffers) are transferred, not copied.
 *
 * v1 (0.4.x, implemented): one fixed scene, camera full frame (`track`/`frame`/`cameraOff`/
 * `mirror`) and a full-frame lower third (`overlay`), one output.
 * v2 (1.0.0, `ToWorkerV2`/`FromWorkerV2`, docs/livestream/PLAN.md "1.0.0 plan"): scenes of any
 * sources on one or more canvas formats, each with its own encoder track. Defined here, implemented
 * by package A; the v1 messages keep working until the window has switched over.
 */
import type { VideoSettings } from '../encode';
import type { Crop, FitMode, Size } from '../scene/transform';

export type ToWorker = ToWorkerV1 | ToWorkerV2;

export type ToWorkerV1 =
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
  /** v2: encoder figures per canvas format id (absent from the v1 worker, which has one output). */
  outputs?: Record<string, OutputStats>;
}

export interface OutputStats {
  encoded: number;
  dropped: number;
  keyFrames: number;
  encodeQueue: number;
}

export type FromWorker = FromWorkerV1 | FromWorkerV2;

export type FromWorkerV1 =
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

// ---------------------------------------------------------------------------------------------
// v2: scene compositor (1.0.0). The window resolves the show (`scene/model.ts`) into what the
// worker draws; the worker knows no scene model, ids or limits beyond these messages.

/** One composed output: a canvas format with its encoder (dual output = two of these). */
export interface WorkerOutput {
  /** Canvas format id (`CanvasFormat.id`); `scene` layers are keyed by it. */
  format: string;
  /** Composition size: text and line widths painted by the worker scale with output/base. */
  base: Size;
  /** Frame size, frame rate, bitrate and codec of this output's encoder. */
  video: VideoSettings;
  /** Video track of the batch format (`assignTracks`: landscape 0, portrait 2, others from 3). */
  track: number;
}

/**
 * Where a source's pictures come from:
 * - `video`: frames from `sourceTrack` (or `sourceFrame` where tracks cannot be transferred):
 *   camera, screen, video file;
 * - `bitmap`: pictures painted in the window and sent with `sourceBitmap` (image, slideshow, text,
 *   verse, slide, quiz), so the app fonts and the content guard stay in the window;
 * - `colour`: drawn by the worker; straight (not premultiplied) RGBA 0..1, optional linear
 *   gradient to `colour2` at `angle` degrees.
 */
export type WorkerSource =
  | { id: string; feed: 'video'; mirror: boolean }
  | { id: string; feed: 'bitmap' }
  | { id: string; feed: 'colour'; colour: Rgba; colour2: Rgba | null; angle: number };

export type Rgba = [number, number, number, number];

/** One drawn scene item, resolved for one format (`layoutFor`, hidden items left out). */
export interface WorkerLayer {
  /** Scene item id: stable across `scene` messages, so per-layer fades can continue. */
  id: string;
  source: string;
  /** Box in fractions of the canvas, rotation clockwise in degrees (`scene/transform.ts`). */
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  crop: Crop;
  fit: FitMode;
  opacity: number;
}

export type ToWorkerV2 =
  /**
   * The outputs to compose (1..n, at most `MAX_ACTIVE_FORMATS`) and which of them the window's
   * canvas (`init`) shows. Sent before `start`; while encoding, a changed list is refused with an
   * `error` (the window stops, sends it and starts again). With outputs set, `start` encodes each
   * output with its own `video` settings and `start.video` is ignored.
   */
  | { type: 'canvas'; outputs: WorkerOutput[]; display: string }
  /** The scene on air: layers per format id, bottom first. Replaces the previous scene. */
  | { type: 'scene'; sceneId: string; layers: Record<string, WorkerLayer[]> }
  /** Declares or updates sources by id (others stay; `sourceRemove` forgets one). */
  | { type: 'sources'; sources: WorkerSource[] }
  /** A video track for a `video` source (transferred clone); the worker answers `sourceTrack`. */
  | { type: 'sourceTrack'; id: string; track: MediaStreamTrack }
  /** Fallback frame of a `video` source (transferred); dropped while a track feeds that source. */
  | { type: 'sourceFrame'; id: string; frame: VideoFrame }
  /**
   * New picture of a `bitmap` source (transferred, the worker closes it); `null` empties it.
   * The change cross-fades over `fadeMs` (0 = cut; the v1 lower third used 250 ms).
   */
  | { type: 'sourceBitmap'; id: string; bitmap: ImageBitmap | null; fadeMs: number }
  /** Stops a source's track or reader, closes its frames and forgets its texture. */
  | { type: 'sourceRemove'; id: string };

export type FromWorkerV2 =
  /** Answer to `sourceTrack`: the worker reads the track (`ok`) or why not (fall back to frames). */
  | { type: 'sourceTrack'; id: string; ok: boolean; error: string | null }
  /** Picture size of a `video` source, sent with its first frame and whenever it changes. */
  | { type: 'sourceSize'; id: string; width: number; height: number };
