/**
 * Messages between the Live Studio window and its compositor worker (`worker.ts`). Large values
 * (canvas, tracks, frames, bitmaps, sample and batch buffers) are transferred, not copied.
 *
 * Engine messages (`ToWorkerEngine`/`FromWorkerEngine`): the window's canvas and frame clock,
 * microphone samples, encoding start/stop. Scene messages (`ToWorkerV2`/`FromWorkerV2`, 1.0.0,
 * docs/livestream/PLAN.md "1.0.0 plan"): scenes of any sources on one or more canvas formats, each
 * with its own encoder track. The fixed 0.4.x scene (protocol v1: camera full frame and a lower
 * third) is gone; the window feeds its camera and lower third as sources (`sources/feed.ts`).
 */
import type { VideoSettings } from '../encode';
import type { SlideDirection } from '../scene/model';
import type { Crop, FitMode, Size } from '../scene/transform';

export type ToWorker = ToWorkerEngine | ToWorkerV2;

export type ToWorkerEngine =
  /**
   * The preview/program canvas (transferred from the window), its first size and the frame clock;
   * `canvas` (v2) then sets the outputs, the size and the clock. `testLabel` is painted on the
   * picture shown for a video source without a signal yet.
   */
  | { type: 'init'; canvas: OffscreenCanvas; width: number; height: number; fps: number; testLabel: string }
  /** Microphone samples, one Float32Array per channel (transferred). */
  | { type: 'audio'; channels: Float32Array[]; sampleRate: number; arrivalMs: number }
  /** Microphone on or off (off: the worker encodes silence so the stream keeps its audio track). */
  | { type: 'microphone'; on: boolean }
  /**
   * Start encoding; the clock restarts at 0. The worker answers `started`. `video` is used only
   * while no `canvas` message has set outputs (one output, track 0).
   */
  | { type: 'start'; video: VideoSettings; sampleRate: number }
  /** Stop encoding; the worker flushes, sends the last batch and answers `stopped`. */
  | { type: 'stop' }
  /** Key frame on every output (a destination reconnected). */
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
  /**
   * Every video source with a picture reaches the worker through its transferred track (false:
   * one is fed frame by frame by the window's fallback).
   */
  trackInWorker: boolean;
  /** Encoder figures per canvas format id (the totals above add them up). */
  outputs?: Record<string, OutputStats>;
  /** Average milliseconds per frame tick in the last second: uploads, composing, encoder hand-over. */
  frameMs?: number;
  /** Slowest frame tick in the last second, in milliseconds. */
  frameMsMax?: number;
  /** Frame ticks of the last second that drew a transition (package I), with their times; absent without one. */
  transition?: { frames: number; frameMs: number; frameMsMax: number };
}

export interface OutputStats {
  encoded: number;
  dropped: number;
  keyFrames: number;
  encodeQueue: number;
  /** Frame size encoded now (smaller than the output's own after the lag fallback reduced it). */
  width?: number;
  height?: number;
  /** `reduced`/`stopped`: the lag fallback stepped in (`degraded`). */
  state?: 'ok' | 'reduced' | 'stopped';
}

export type FromWorker = FromWorkerEngine | FromWorkerV2;

export type FromWorkerEngine =
  | { type: 'ready'; webgl2: boolean }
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
  /** The GPU context of the compositor was lost (GPU process restarted, GPU switched): nothing draws any more; the window replaces the engine. */
  | { type: 'lost'; message: string }
  /**
   * The encoders could not keep up, so the secondary output was reduced (to `width`×`height`) or
   * stopped; the stream goes on (docs/livestream/PLAN.md §12.2 "M acceptance").
   */
  | {
      type: 'degraded';
      format: string;
      action: 'reduced' | 'stopped';
      width: number;
      height: number;
      /** Why (package I): the lag fallback (missing = `lag`), or the output's encoder failed again after its rebuild. */
      reason?: 'lag' | 'failed';
    }
  /** Answer to `resumeOutput`: the stopped output is encoded again (from a key frame), or why not. */
  | { type: 'resumed'; format: string; ok: boolean; error: string | null }
  | { type: 'error'; message: string };

// ---------------------------------------------------------------------------------------------
// Scene compositor (1.0.0). The window resolves the show (`scene/model.ts`) into what the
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
  /**
   * False: drawn for the preview only, never encoded (a format that is off, opened in the canvas
   * editor). Missing = encoded.
   */
  encode?: boolean;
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
  /**
   * `mirror`: mirrored in the operator's views only (the window's canvas, the studio-mode preview
   * and program view); `mirrorOutput`: also in every encoded output (stream and recording).
   */
  | { id: string; feed: 'video'; mirror: boolean; mirrorOutput?: true }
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

/** A program change that is not a cut (package I): how long it takes and, for a slide, where both scenes move. */
export interface WorkerTransition {
  kind: 'fade' | 'slide';
  ms: number;
  direction: SlideDirection;
}

/** The preview scene of studio mode (package I): layers per format id; the worker draws the displayed one. */
export interface WorkerPreview {
  sceneId: string;
  layers: Record<string, WorkerLayer[]>;
}

export type ToWorkerV2 =
  /**
   * The outputs to compose (encoded ones: 1..n, at most `MAX_ACTIVE_FORMATS`; plus preview-only
   * ones) and which of them the window's canvas (`init`) shows. Sent before `start`; while
   * encoding, a change of the encoded outputs is refused with an `error` (the window stops, sends
   * it and starts again), while the preview-only outputs and `display` may change at any time.
   * With outputs set, `start` encodes each encoded output with its own `video` settings and
   * `start.video` is ignored.
   */
  | { type: 'canvas'; outputs: WorkerOutput[]; display: string }
  /**
   * The scene on air: layers per format id, bottom first. Replaces the previous scene. With
   * `transition` and another `sceneId` than before, the previous scene goes over into this one on
   * every output (a transition still running ends first); without one it is a cut. The same
   * `sceneId` again (an edit) never starts one.
   */
  | { type: 'scene'; sceneId: string; layers: Record<string, WorkerLayer[]>; transition?: WorkerTransition }
  /**
   * Studio mode (package I): the preview scene, drawn for the operator only (never encoded); the
   * window's canvas (`init`) shows it, and the program goes to the `programView` canvas. `null`
   * ends studio mode: the window's canvas shows the program again.
   */
  | { type: 'preview'; preview: WorkerPreview | null }
  /** A second canvas of the window (transferred) that shows the program of the displayed format in studio mode; null drops it. */
  | { type: 'programView'; canvas: OffscreenCanvas | null }
  /** Encodes an output again that the lag fallback or a failed encoder stopped (key frame first); answered by `resumed`. */
  | { type: 'resumeOutput'; format: string }
  /** Debug builds only (QA): the encoder of output `format` reports an error, as a failing encoder would. */
  | { type: 'qaFailOutput'; format: string }
  /** Debug builds only (QA hook): the compositor loses its GPU context (`WEBGL_lose_context`). */
  | { type: 'qaLoseContext' }
  /**
   * The window drew a frame (`requestAnimationFrame`): the worker may present one more picture on
   * the window's canvases. Ties the presents to what the window's UI process takes in.
   */
  | { type: 'presentToken' }
  /** Declares or updates sources by id (others stay; `sourceRemove` forgets one). */
  | { type: 'sources'; sources: WorkerSource[] }
  /** A video track for a `video` source (transferred clone); the worker answers `sourceTrack`. */
  | { type: 'sourceTrack'; id: string; track: MediaStreamTrack }
  /** Fallback frame of a `video` source (transferred); dropped while a track feeds that source. */
  | { type: 'sourceFrame'; id: string; frame: VideoFrame }
  /**
   * New picture of a `bitmap` source (transferred, the worker closes it); `null` empties it.
   * The change cross-fades over `fadeMs` (0 = cut; the v1 lower third used 250 ms).
   *
   * With `format` (package SW) the picture is painted for that output format only: the worker
   * keeps one picture per source and format and draws an output with the picture of its own
   * format; an output whose format has none takes the picture without a format, else the first
   * format's (shown fitted, as before SW). Each format fades on its own.
   */
  | { type: 'sourceBitmap'; id: string; bitmap: ImageBitmap | null; fadeMs: number; format?: string }
  /** The window no longer paints `format` for source `id`: the worker drops that picture (package SW). */
  | { type: 'sourceForget'; id: string; format: string }
  /** Stops a source's track or reader, closes its frames and forgets its texture. */
  | { type: 'sourceRemove'; id: string };

export type FromWorkerV2 =
  /** Answer to `sourceTrack`: the worker reads the track (`ok`) or why not (fall back to frames). */
  | { type: 'sourceTrack'; id: string; ok: boolean; error: string | null }
  /** Picture size of a `video` source, sent with its first frame and whenever it changes. */
  | { type: 'sourceSize'; id: string; width: number; height: number }
  /**
   * Receipt for one `sourceFrame` or `sourceBitmap` (used or dropped): the window's flow control,
   * per source and format (`format` of the `sourceBitmap`, missing for one without).
   */
  | { type: 'sourceTaken'; id: string; format?: string };
