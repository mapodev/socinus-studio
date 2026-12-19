/**
 * The show (`scene/model.ts`) resolved into what the compositor worker draws and encodes (pure, no
 * DOM): outputs, sources, the program scene's layers, and which sources the camera picker and the
 * verse box feed. `LiveEngine.setComposition` sends it; `PreviewPanel` derives it from the store.
 *
 * Outputs: every active canvas format is encoded (dual output, package M); the format open in the
 * canvas editor is the one the preview shows, and when it is off it is drawn for the preview only.
 *
 * Studio mode (package I): the preview scene's layers for that format go along (drawn for the
 * operator only), and the take that put the program scene on air says how it goes over.
 */
import type { LiveOutputRequest } from '../../ipc/api';
import type { VideoSettings } from '../encode';
import { activeFormats, assignTracks, studioOf, workerLayers, type CanvasFormat, type LiveShow, type Scene, type Transition } from '../scene/model';
import { workerSourceOf } from '../sources/feed';
import { codecFor } from './outputs';
import type { WorkerLayer, WorkerOutput, WorkerPreview, WorkerSource, WorkerTransition } from './protocol';

/** A program change made by the studio (`studio.ts` `takeScene`): which scene, how, and a number per take. */
export interface Take {
  sceneId: string;
  transition: Transition;
  seq: number;
}

export { codecFor };

/** What the compositor draws and encodes, resolved from the show (`compositionOf`). */
export interface Composition {
  /** Composed outputs: the encoded ones (active formats, show order), then a preview-only one. */
  outputs: WorkerOutput[];
  /** The output the window's canvas shows. */
  display: string;
  sources: WorkerSource[];
  sceneId: string;
  /** The program scene's layers per format id, bottom first. */
  layers: Record<string, WorkerLayer[]>;
  /** The source the camera picker feeds (`setCamera`, `setMirror`): the show's first camera. */
  camera: string | null;
  /** Studio mode: the preview scene's layers for the displayed format; null = off (package I). */
  preview: WorkerPreview | null;
  /**
   * How the program goes over to `sceneId` when the engine had another scene before: the take that
   * put it on air (fade or slide, with its number so it plays once); null = a cut.
   */
  transition: (WorkerTransition & { seq: number }) | null;
}

/** Encoder settings of a canvas format: its output size, frame rate and bitrate. */
export function formatVideo(format: CanvasFormat): VideoSettings {
  const { w, h } = format.output;
  return { width: w, height: h, fps: format.fps, kbps: format.videoKbps, codec: codecFor(w, h, format.fps) };
}

/** The format the preview shows: the one open in the canvas editor (or the first). */
export function displayFormat(show: LiveShow, editorFormatId: string): CanvasFormat {
  return show.formats.find((f) => f.id === editorFormatId) ?? show.formats[0]!;
}

/** The primary output: the first active format. The camera opens at its size. */
export function primaryVideo(show: LiveShow): VideoSettings {
  return formatVideo(activeFormats(show)[0] ?? show.formats[0]!);
}

/** The encoded outputs of the show: every active format with its batch track. */
export function encodedOutputs(show: LiveShow): WorkerOutput[] {
  const tracks = assignTracks(show.formats);
  return activeFormats(show).map((f) => ({ format: f.id, base: f.base, video: formatVideo(f), track: tracks.get(f.id) ?? 0 }));
}

/** What Rust is told about the encoded outputs when going live (`liveApi.start`). */
export function startOutputs(show: LiveShow): LiveOutputRequest[] {
  return encodedOutputs(show).map((o) => ({ format: o.format, track: o.track, width: o.video.width, height: o.video.height, fps: o.video.fps, videoKbps: o.video.kbps }));
}

/**
 * The show as the compositor draws it: the active formats as encoded outputs and, when the format
 * open in the editor (`editorFormatId`) is off, that one for the preview only; its sources and the
 * program scene.
 */
export function compositionOf(show: LiveShow, editorFormatId: string, take: Take | null = null): Composition {
  const shown = displayFormat(show, editorFormatId);
  const scene = show.scenes.find((s) => s.id === show.programSceneId) ?? show.scenes[0];
  const outputs = encodedOutputs(show);
  const layers = scene ? workerLayers(show, scene) : {};
  // The displayed format as if it were on (its layers derived from the other formats alike).
  const on = shown.active ? show : { ...show, formats: show.formats.map((f) => (f.id === shown.id ? { ...f, active: true } : f)) };
  if (!shown.active) {
    // Track -1: never encoded.
    outputs.push({ format: shown.id, base: shown.base, video: formatVideo(shown), track: -1, encode: false });
    layers[shown.id] = scene ? (workerLayers(on, scene)[shown.id] ?? []) : [];
  }
  const studio = studioOf(show);
  const previewScene: Scene | undefined = studio.on ? show.scenes.find((s) => s.id === studio.previewSceneId) : undefined;
  const t = take?.transition;
  return {
    outputs,
    display: shown.id,
    sources: show.sources.map(workerSourceOf),
    sceneId: scene?.id ?? '',
    layers,
    camera: show.sources.find((s) => s.kind === 'camera')?.id ?? null,
    preview: previewScene ? { sceneId: previewScene.id, layers: { [shown.id]: workerLayers(on, previewScene)[shown.id] ?? [] } } : null,
    transition: take && t && t.kind !== 'cut' && scene && take.sceneId === scene.id ? { kind: t.kind, ms: t.ms, direction: t.direction, seq: take.seq } : null,
  };
}
