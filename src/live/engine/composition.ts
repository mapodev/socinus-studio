/**
 * The show (`scene/model.ts`) resolved into what the compositor worker draws and encodes (pure, no
 * DOM): outputs, sources, the program scene's layers, and which sources the camera picker and the
 * verse box feed. `LiveEngine.setComposition` sends it; `PreviewPanel` derives it from the store.
 */
import type { LiveVideoPreset } from '../../ipc/api';
import { videoSettings, type VideoSettings } from '../encode';
import { activeFormats, assignTracks, workerLayers, type CanvasFormat, type LiveShow } from '../scene/model';
import { workerSourceOf } from '../sources/feed';
import type { WorkerLayer, WorkerOutput, WorkerSource } from './protocol';

/** What the compositor draws and encodes, resolved from the show (`compositionOf`). */
export interface Composition {
  /** Composed and encoded outputs; the first is shown in the window. */
  outputs: WorkerOutput[];
  display: string;
  sources: WorkerSource[];
  sceneId: string;
  /** The program scene's layers per format id, bottom first. */
  layers: Record<string, WorkerLayer[]>;
  /** The source the camera picker feeds (`setCamera`, `setMirror`): the show's first camera. */
  camera: string | null;
  /** The source the verse box feeds (`setLowerThird`): the show's first lower-third verse source. */
  lowerThird: string | null;
}

/** H.264 profile and level for a frame size and rate (Main 3.1 up to 720p30, as the presets of `encode.ts`). */
export function codecFor(width: number, height: number, fps: number): string {
  const frame = Math.ceil(width / 16) * Math.ceil(height / 16);
  const rate = frame * fps;
  if (frame <= 3600 && rate <= 108_000) return 'avc1.4d401f';
  if (frame <= 8192 && rate <= 245_760) return 'avc1.640028';
  if (frame <= 8704 && rate <= 522_240) return 'avc1.64002a';
  return 'avc1.640033';
}

/**
 * Encoder settings of a canvas format. Until the formats panel (package M), the quality preset of
 * the destination panel sets size, rate and bitrate of the 16:9 and 9:16 formats, so the stream
 * Rust is told about (`broadcast.ts`) and the encoded picture agree.
 */
export function formatVideo(format: CanvasFormat, preset: LiveVideoPreset): VideoSettings {
  if (format.id === 'landscape' || format.id === 'portrait') return videoSettings(preset, format.id);
  const { w, h } = format.output;
  return { width: w, height: h, fps: format.fps, kbps: format.videoKbps, codec: codecFor(w, h, format.fps) };
}

/** The format shown in the window and encoded: the first active one (one output until package M). */
function displayFormat(show: LiveShow): CanvasFormat {
  return activeFormats(show)[0] ?? show.formats[0]!;
}

/** Frame size and rate of the displayed output (a new value needs a new engine, `PreviewPanel`). */
export function displayVideo(show: LiveShow, preset: LiveVideoPreset): VideoSettings {
  return formatVideo(displayFormat(show), preset);
}

/** The show as the compositor draws it: the displayed format as the one output, its sources and the program scene. */
export function compositionOf(show: LiveShow, preset: LiveVideoPreset): Composition {
  const format = displayFormat(show);
  const tracks = assignTracks(show.formats);
  const scene = show.scenes.find((s) => s.id === show.programSceneId) ?? show.scenes[0];
  return {
    outputs: [{ format: format.id, base: format.base, video: formatVideo(format, preset), track: tracks.get(format.id) ?? 0 }],
    display: format.id,
    sources: show.sources.map(workerSourceOf),
    sceneId: scene?.id ?? '',
    layers: scene ? workerLayers(show, scene) : {},
    camera: show.sources.find((s) => s.kind === 'camera')?.id ?? null,
    lowerThird: show.sources.find((s) => s.kind === 'verse' && s.layout === 'lowerThird')?.id ?? null,
  };
}

