/**
 * Video filters of the Live Studio (1.0.0 package O), the part saved with the show: an ordered
 * list per source (`Source.filters`), like OBS's effect filters. Each filter has an id, a kind, an
 * on/off switch, the numbers of `VIDEO_FILTER_PARAMS` and the few fields of its kind (key colour,
 * media id, mode, loop).
 *
 * - **Chroma key** and **colour key** cut a colour out (OBS's similarity, smoothness and spill,
 *   1–1000); **colour correction** (gamma, contrast, brightness, saturation, hue, opacity in OBS's
 *   ranges); **LUT** (a `.cube` file of the media library) with an amount; **sharpen**; **blur**
 *   (radius in source pixels); **image mask/blend** (a picture of the media library as alpha mask,
 *   luma mask or multiply/add/subtract blend); **scroll** (pixels per second, looped or once).
 * - The worker applies the filters in list order to the source's picture, once per new picture and
 *   for every output format (`engine/filters.ts`); `maths.ts` turns them into what it needs.
 * - `cleanVideoFilters` validates and repairs a list from disk or IPC for `checkShow`; the Rust port
 *   is `src-tauri/src/live/show.rs` (`clean_video_filters`), checked against
 *   `check-show.cases.json`. A source without filters has no `filters` field (older shows keep
 *   their shape).
 *
 * Pure: no DOM, no WebGL.
 */
import type { MaskMode } from '../engine/protocol';
import { validColour, validId, type LiveShow, type Source } from '../scene/model';

export type { MaskMode };

/** Filters per source, at most. */
export const MAX_VIDEO_FILTERS = 16;

/**
 * Filter kinds (in menu order) and their numbers `[min, max, default]`. One table for the model, the
 * cleaning (TS and Rust), the conversion for the worker and the properties view. Ranges and
 * defaults follow OBS's filters; blur and scroll speeds are in source pixels.
 */
export const VIDEO_FILTER_PARAMS = {
  correction: { gamma: [-3, 3, 0], contrast: [-4, 4, 0], brightness: [-1, 1, 0], saturation: [-1, 5, 0], hue: [-180, 180, 0], opacity: [0, 1, 1] },
  chromaKey: { similarity: [1, 1000, 400], smoothness: [1, 1000, 80], spill: [1, 1000, 100] },
  colourKey: { similarity: [1, 1000, 80], smoothness: [1, 1000, 50] },
  lut: { amount: [0, 1, 1] },
  sharpen: { amount: [0, 1, 0.08] },
  blur: { radius: [0, 64, 8] },
  mask: { opacity: [0, 1, 1] },
  scroll: { speedX: [-500, 500, 100], speedY: [-500, 500, 0] },
} as const satisfies Record<string, Record<string, readonly [number, number, number]>>;

type ParamTable = typeof VIDEO_FILTER_PARAMS;
export type VideoFilterKind = keyof ParamTable;
export const VIDEO_FILTER_KINDS = Object.keys(VIDEO_FILTER_PARAMS) as VideoFilterKind[];

/** How a mask picture acts: its alpha or its brightness cut the source out, or it is blended over it. */
export const MASK_MODES: readonly MaskMode[] = ['alpha', 'luma', 'multiply', 'add', 'subtract'];

/** Default key colour of the keys (OBS's green). */
export const DEFAULT_KEY_COLOUR = '#00ff00';

/** Fields of a kind besides its numbers. */
interface KindFields {
  correction: object;
  chromaKey: { keyColour: string };
  colourKey: { keyColour: string };
  lut: { mediaId: string | null };
  sharpen: object;
  blur: object;
  /** `stretch`: the picture covers the source; otherwise it keeps its aspect, centred and fitted inside. */
  mask: { mediaId: string | null; mode: MaskMode; stretch: boolean };
  /** `loop`: the picture repeats; otherwise it moves out once and leaves the area empty. */
  scroll: { loop: boolean };
}

export type VideoFilterOf<K extends VideoFilterKind> = { id: string; kind: K; on: boolean } & { -readonly [P in keyof ParamTable[K]]: number } & KindFields[K];
export type VideoFilter = { [K in VideoFilterKind]: VideoFilterOf<K> }[VideoFilterKind];

/** Number names of a filter kind, in table order. */
export function videoFilterParams(kind: VideoFilterKind): string[] {
  return Object.keys(VIDEO_FILTER_PARAMS[kind]);
}

/** `[min, max, default]` of a filter number. */
export function videoParamRange(kind: VideoFilterKind, param: string): readonly [number, number, number] {
  return (VIDEO_FILTER_PARAMS[kind] as Record<string, readonly [number, number, number]>)[param]!;
}

/** A new filter of `kind` with its defaults (on). */
export function newVideoFilter(kind: VideoFilterKind, id: string): VideoFilter {
  const f: Record<string, unknown> = { id, kind, on: true };
  for (const [p, [, , def]] of Object.entries(VIDEO_FILTER_PARAMS[kind] as Record<string, readonly [number, number, number]>)) f[p] = def;
  Object.assign(f, kindDefaults(kind));
  return f as VideoFilter;
}

function kindDefaults(kind: VideoFilterKind): Record<string, unknown> {
  switch (kind) {
    case 'chromaKey':
    case 'colourKey':
      return { keyColour: DEFAULT_KEY_COLOUR };
    case 'lut':
      return { mediaId: null };
    case 'mask':
      return { mediaId: null, mode: 'alpha', stretch: false };
    case 'scroll':
      return { loop: true };
    default:
      return {};
  }
}

/** The filters of a source (none when it has no list). */
export function filtersOf(source: Source): VideoFilter[] {
  return source.filters ?? [];
}

/** Whether a filter changes the picture: switched on, and a LUT or mask with its file chosen. */
export function filterActive(f: VideoFilter): boolean {
  if (!f.on) return false;
  if (f.kind === 'lut' || f.kind === 'mask') return f.mediaId !== null;
  return true;
}

/** Whether any filter of the source changes its picture. */
export function hasActiveFilters(source: Source): boolean {
  return filtersOf(source).some(filterActive);
}

/** Media ids the switched-on LUT and mask filters of the show use. */
export function filterMediaIds(show: LiveShow): { luts: Set<string>; masks: Set<string> } {
  const luts = new Set<string>();
  const masks = new Set<string>();
  for (const s of show.sources) {
    for (const f of filtersOf(s)) {
      if (!filterActive(f)) continue;
      if (f.kind === 'lut' && f.mediaId) luts.add(f.mediaId);
      else if (f.kind === 'mask' && f.mediaId) masks.add(f.mediaId);
    }
  }
  return { luts, masks };
}

// ---------------------------------------------------------------------------------------------
// Edits (pure; the panel commits them through the editor, so each is an undo step).

/** `show` with source `sourceId`'s filters replaced by `fn`'s list (an empty list drops the field). */
function withSourceFilters(show: LiveShow, sourceId: string, fn: (list: VideoFilter[]) => VideoFilter[]): LiveShow {
  const i = show.sources.findIndex((s) => s.id === sourceId);
  if (i < 0) return show;
  const source = show.sources[i]!;
  const before = filtersOf(source);
  const list = fn(before);
  if (list === before) return show;
  const { filters: _old, ...rest } = source;
  const sources = show.sources.slice();
  sources[i] = (list.length > 0 ? { ...rest, filters: list } : rest) as Source;
  return { ...show, sources };
}

/** Adds `filter` at the end of the source's list (unchanged at `MAX_VIDEO_FILTERS`). */
export function addVideoFilter(show: LiveShow, sourceId: string, filter: VideoFilter): LiveShow {
  return withSourceFilters(show, sourceId, (list) => (list.length >= MAX_VIDEO_FILTERS || list.some((f) => f.id === filter.id) ? list : [...list, filter]));
}

/** Changes fields of one filter (numbers clamped to their range; id and kind stay). */
export function patchVideoFilter(show: LiveShow, sourceId: string, filterId: string, patch: Record<string, unknown>): LiveShow {
  return withSourceFilters(show, sourceId, (list) => {
    const i = list.findIndex((f) => f.id === filterId);
    if (i < 0) return list;
    const f = list[i]!;
    const next: Record<string, unknown> = { ...f };
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'id' || k === 'kind' || !(k in f)) continue;
      const range = (VIDEO_FILTER_PARAMS[f.kind] as Record<string, readonly [number, number, number]>)[k];
      const value = range && typeof v === 'number' ? Math.min(range[1], Math.max(range[0], v)) : v;
      if (next[k] === value) continue;
      next[k] = value;
      changed = true;
    }
    if (!changed) return list;
    const out = list.slice();
    out[i] = next as VideoFilter;
    return out;
  });
}

/** Moves a filter `delta` places (negative: earlier, applied before the others). */
export function moveVideoFilter(show: LiveShow, sourceId: string, filterId: string, delta: number): LiveShow {
  return withSourceFilters(show, sourceId, (list) => {
    const i = list.findIndex((f) => f.id === filterId);
    const to = Math.min(list.length - 1, Math.max(0, i + delta));
    if (i < 0 || to === i) return list;
    const out = list.slice();
    const [f] = out.splice(i, 1);
    out.splice(to, 0, f!);
    return out;
  });
}

export function removeVideoFilter(show: LiveShow, sourceId: string, filterId: string): LiveShow {
  return withSourceFilters(show, sourceId, (list) => (list.some((f) => f.id === filterId) ? list.filter((f) => f.id !== filterId) : list));
}

// ---------------------------------------------------------------------------------------------
// Validation and repair (part of `checkShow`; the Rust port must agree, see the module comment).

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const oneOf = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);
const colour = (v: unknown, fallback: string): string => (typeof v === 'string' && validColour(v.toLowerCase()) ? v.toLowerCase() : fallback);

/** Keeps the first entry per id, at most `max`; logs what was dropped (like `uniqueList` of the show). */
function uniqueList<T extends { id: string }>(raw: unknown, clean: (v: unknown) => T | null, max: number, repairs: string[], at: string): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) {
    if (raw !== undefined) repairs.push(`${at}: not a list`);
    return out;
  }
  raw.forEach((v, i) => {
    const item = clean(v);
    if (!item) return void repairs.push(`${at}[${i}]: dropped`);
    if (seen.has(item.id)) return void repairs.push(`${at}[${i}]: duplicate id dropped`);
    if (out.length >= max) return void repairs.push(`${at}[${i}]: over the limit of ${max}`);
    seen.add(item.id);
    out.push(item);
  });
  return out;
}

function cleanVideoFilter(v: unknown): VideoFilter | null {
  if (!isObj(v) || !validId(v.id) || !VIDEO_FILTER_KINDS.includes(v.kind as VideoFilterKind)) return null;
  const kind = v.kind as VideoFilterKind;
  const f: Record<string, unknown> = { id: v.id, kind, on: bool(v.on, true) };
  for (const [p, [lo, hi, def]] of Object.entries(VIDEO_FILTER_PARAMS[kind] as Record<string, readonly [number, number, number]>)) f[p] = num(v[p], lo, hi, def);
  switch (kind) {
    case 'chromaKey':
    case 'colourKey':
      f.keyColour = colour(v.keyColour, DEFAULT_KEY_COLOUR);
      break;
    case 'lut':
      f.mediaId = validId(v.mediaId) ? v.mediaId : null;
      break;
    case 'mask':
      f.mediaId = validId(v.mediaId) ? v.mediaId : null;
      f.mode = oneOf(v.mode, MASK_MODES, 'alpha');
      f.stretch = bool(v.stretch, false);
      break;
    case 'scroll':
      f.loop = bool(v.loop, true);
      break;
    default:
      break;
  }
  return f as VideoFilter;
}

/**
 * Validates a source's `filters` (`raw` from disk or IPC; undefined = none): unknown or broken
 * filters dropped, numbers clamped, at most `MAX_VIDEO_FILTERS`; `repairs` lists what changed.
 */
export function cleanVideoFilters(raw: unknown, repairs: string[], at: string): VideoFilter[] {
  return uniqueList(raw, cleanVideoFilter, MAX_VIDEO_FILTERS, repairs, at);
}
