/**
 * Audio mixer of the Live Studio (1.0.0 package H), the part saved with the show (`show.audio`):
 * input channels with fader, mute, monitoring, gain, pan, sync offset and an ordered filter chain
 * (noise suppression, noise gate, compressor, limiter, gain, 3-band EQ) like OBS, and the master
 * bus with its limiter.
 *
 * - **Channels** are audio devices (microphones, interfaces; several), the sound of a show source
 *   (a video file or a screen capture offers it, `inputs.ts`), a music file of the media library
 *   or a test tone (reference level for checking meters and the stream).
 * - A show without `audio` uses `DEFAULT_MIX` (the default microphone, as in 0.4.x); the first
 *   mixer edit writes the whole mix. A source that offers sound but has no channel yet gets one
 *   with default settings in the window only (`implicitChannel`), saved once it is edited.
 * - `cleanAudioMix` validates and repairs a mix from disk or IPC for `checkShow`; the Rust port is
 *   `src-tauri/src/live/show.rs` (`clean_audio`), checked against `check-show.cases.json`.
 *
 * Pure: no DOM, no Web Audio.
 */
import { validId } from '../scene/model';

/** Fader and master levels at or below this are silence (−∞ in the UI). */
export const SILENT_DB = -100;
/** Highest fader level (OBS allows no boost on the fader; the gain filter goes further). */
export const MAX_FADER_DB = 10;
export const MAX_CHANNELS = 16;
export const MAX_FILTERS = 12;
/** Longest sync offset (audio delayed against the picture for lip sync). */
export const MAX_SYNC_MS = 2000;
const MAX_NAME = 80;
const MAX_DEVICE_ID = 256;

export type ChannelKind = 'device' | 'source' | 'media' | 'tone';
export const CHANNEL_KINDS: readonly ChannelKind[] = ['device', 'source', 'media', 'tone'];

/** OBS's audio monitoring: off, monitor only (the stream does not get it), monitor and output. */
export type MonitorMode = 'off' | 'monitor' | 'both';
export const MONITOR_MODES: readonly MonitorMode[] = ['off', 'monitor', 'both'];

/**
 * Filter kinds and their parameters `[min, max, default]`. One table for the model, the cleaning
 * (TS and Rust), the worklet and the settings view. Defaults follow OBS's filters.
 */
export const FILTER_PARAMS = {
  suppress: {},
  gate: { openDb: [-96, 0, -26], closeDb: [-96, 0, -32], attackMs: [0, 500, 25], holdMs: [0, 1000, 200], releaseMs: [0, 2000, 150] },
  compressor: { ratio: [1, 32, 10], thresholdDb: [-60, 0, -18], attackMs: [0, 500, 6], releaseMs: [1, 1000, 60], outputDb: [-32, 32, 0] },
  limiter: { thresholdDb: [-60, 0, -6], releaseMs: [1, 1000, 60] },
  gain: { gainDb: [-30, 30, 0] },
  eq: { lowDb: [-20, 20, 0], midDb: [-20, 20, 0], highDb: [-20, 20, 0] },
} as const satisfies Record<string, Record<string, readonly [number, number, number]>>;

type ParamTable = typeof FILTER_PARAMS;
export type FilterKind = keyof ParamTable;
export const FILTER_KINDS = Object.keys(FILTER_PARAMS) as FilterKind[];

export type FilterOf<K extends FilterKind> = { id: string; kind: K; on: boolean } & { -readonly [P in keyof ParamTable[K]]: number };
export type AudioFilter = { [K in FilterKind]: FilterOf<K> }[FilterKind];

/** Parameter names of a filter kind, in table order. */
export function filterParams(kind: FilterKind): string[] {
  return Object.keys(FILTER_PARAMS[kind]);
}

/** `[min, max, default]` of a filter parameter. */
export function paramRange(kind: FilterKind, param: string): readonly [number, number, number] {
  return (FILTER_PARAMS[kind] as Record<string, readonly [number, number, number]>)[param]!;
}

interface ChannelBase<K extends ChannelKind> {
  id: string;
  kind: K;
  /** '' = a translated default (device label, source name, file name, "Test tone"). */
  name: string;
  /** Fader in dB (`SILENT_DB` = −∞ … `MAX_FADER_DB`). */
  volumeDb: number;
  /** Input gain before the filters, dB. */
  gainDb: number;
  muted: boolean;
  monitor: MonitorMode;
  /** Balance −1 (left) … 1 (right). */
  pan: number;
  /** Mixed down to mono (both sides the same). */
  mono: boolean;
  /** Audio delayed by this much against the picture, ms. */
  syncMs: number;
  filters: AudioFilter[];
}

/** An audio input device; `deviceId` '' = the system default. */
export interface DeviceChannel extends ChannelBase<'device'> {
  deviceId: string;
  /** The system's voice processing (echo cancellation, noise suppression, auto gain) on capture. */
  processing: boolean;
}

/** The sound a show source offers (video file, screen capture). */
export interface SourceChannel extends ChannelBase<'source'> {
  sourceId: string;
}

/** A music or sound file of the media library. */
export interface MediaChannel extends ChannelBase<'media'> {
  mediaId: string | null;
  loop: boolean;
}

/** A sine reference tone (`levelDb` = its peak in dBFS before the fader). */
export interface ToneChannel extends ChannelBase<'tone'> {
  frequency: number;
  levelDb: number;
}

export type AudioChannel = DeviceChannel | SourceChannel | MediaChannel | ToneChannel;

export interface MasterBus {
  volumeDb: number;
  /** Limiter on the program mix (on by default: nothing clips on air). */
  limiter: boolean;
  /** Its ceiling in dBFS. */
  limitDb: number;
  /** Level of the monitor (headphones). */
  monitorDb: number;
}

export interface AudioMix {
  channels: AudioChannel[];
  master: MasterBus;
}

export const DEFAULT_MASTER: MasterBus = { volumeDb: 0, limiter: true, limitDb: -1, monitorDb: 0 };

const strip = { name: '', volumeDb: 0, gainDb: 0, muted: false, monitor: 'off' as MonitorMode, pan: 0, mono: false, syncMs: 0 };

export function newDeviceChannel(id: string, deviceId = ''): DeviceChannel {
  return { id, kind: 'device', ...strip, filters: [], deviceId, processing: true };
}

export function newSourceChannel(id: string, sourceId: string): SourceChannel {
  return { id, kind: 'source', ...strip, filters: [], sourceId };
}

export function newMediaChannel(id: string, mediaId: string | null): MediaChannel {
  return { id, kind: 'media', ...strip, filters: [], mediaId, loop: true };
}

export function newToneChannel(id: string, frequency = 1000, levelDb = -18): ToneChannel {
  return { id, kind: 'tone', ...strip, filters: [], frequency, levelDb };
}

/** The mix of a show that has none saved: the default microphone, as before the mixer. */
export const DEFAULT_MIX: AudioMix = { channels: [newDeviceChannel('mic-1')], master: DEFAULT_MASTER };

/** The mix a show uses. */
export function mixOf(show: { audio?: AudioMix }): AudioMix {
  return show.audio ?? DEFAULT_MIX;
}

/** Id of the window-only channel of a source without a saved one. */
export function implicitChannelId(sourceId: string): string {
  return `src-${sourceId}`.slice(0, 64);
}

/** The saved channel of `sourceId`, or a default one for the window (not saved until edited). */
export function channelOfSource(mix: AudioMix, sourceId: string): { channel: SourceChannel; saved: boolean } {
  const saved = mix.channels.find((c): c is SourceChannel => c.kind === 'source' && c.sourceId === sourceId);
  return saved ? { channel: saved, saved: true } : { channel: newSourceChannel(implicitChannelId(sourceId), sourceId), saved: false };
}

/** A filter with its default parameters. */
export function newFilter<K extends FilterKind>(kind: K, id: string): FilterOf<K> {
  const f: Record<string, unknown> = { id, kind, on: true };
  for (const [p, [, , def]] of Object.entries(FILTER_PARAMS[kind] as Record<string, readonly [number, number, number]>)) f[p] = def;
  return f as FilterOf<K>;
}

/** OBS-style chain for a speaking voice: suppression, gate, compressor, limiter. */
export function voiceChain(newId: () => string): AudioFilter[] {
  return [newFilter('suppress', newId()), newFilter('gate', newId()), newFilter('compressor', newId()), newFilter('limiter', newId())];
}

// ---------------------------------------------------------------------------------------------
// Levels.

/** Linear gain of a level in dB (`SILENT_DB` and below: 0). */
export function dbToGain(db: number): number {
  return db <= SILENT_DB ? 0 : Math.pow(10, db / 20);
}

/** Level in dB of a linear amplitude (0: −Infinity). */
export function gainToDb(gain: number): number {
  return gain > 0 ? 20 * Math.log10(gain) : -Infinity;
}

/**
 * Fader taper: slider position 0…1 to dB, piecewise linear in dB so the useful range gets most of
 * the travel (0 = −∞, 0.05 = −60, 0.35 = −30, 0.65 = −10, 0.85 = 0, 1 = +10 dB).
 */
const TAPER: readonly (readonly [number, number])[] = [
  [0.05, -60],
  [0.35, -30],
  [0.65, -10],
  [0.85, 0],
  [1, MAX_FADER_DB],
];

export function faderToDb(pos: number): number {
  const p = Math.min(1, Math.max(0, pos));
  if (p < TAPER[0]![0]) return SILENT_DB;
  for (let i = 1; i < TAPER.length; i++) {
    const [p1, d1] = TAPER[i]!;
    const [p0, d0] = TAPER[i - 1]!;
    if (p <= p1) return d0 + ((p - p0) / (p1 - p0)) * (d1 - d0);
  }
  return MAX_FADER_DB;
}

export function dbToFader(db: number): number {
  if (db <= -60) return db <= SILENT_DB ? 0 : TAPER[0]![0];
  for (let i = 1; i < TAPER.length; i++) {
    const [p1, d1] = TAPER[i]!;
    const [p0, d0] = TAPER[i - 1]!;
    if (db <= d1) return p0 + ((db - d0) / (d1 - d0)) * (p1 - p0);
  }
  return 1;
}

// ---------------------------------------------------------------------------------------------
// Validation and repair (part of `checkShow`; the Rust port must agree, see the module comment).

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? Array.from(v).slice(0, max).join('') : '');
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const oneOf = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);

/** Keeps the first entry per id, at most `max`; logs what was dropped (like `uniqueList` of the show). */
function uniqueList<T extends { id: string }>(raw: unknown, clean: (v: unknown, at: string) => T | null, max: number, repairs: string[], at: string): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) {
    if (raw !== undefined) repairs.push(`${at}: not a list`);
    return out;
  }
  raw.forEach((v, i) => {
    const item = clean(v, `${at}[${i}]`);
    if (!item) return void repairs.push(`${at}[${i}]: dropped`);
    if (seen.has(item.id)) return void repairs.push(`${at}[${i}]: duplicate id dropped`);
    if (out.length >= max) return void repairs.push(`${at}[${i}]: over the limit of ${max}`);
    seen.add(item.id);
    out.push(item);
  });
  return out;
}

function cleanFilter(v: unknown): AudioFilter | null {
  if (!isObj(v) || !validId(v.id) || !FILTER_KINDS.includes(v.kind as FilterKind)) return null;
  const kind = v.kind as FilterKind;
  const f: Record<string, unknown> = { id: v.id, kind, on: bool(v.on, true) };
  for (const [p, [lo, hi, def]] of Object.entries(FILTER_PARAMS[kind] as Record<string, readonly [number, number, number]>)) f[p] = num(v[p], lo, hi, def);
  // A gate closes at or below the level it opens at.
  if (kind === 'gate' && (f.closeDb as number) > (f.openDb as number)) f.closeDb = f.openDb;
  return f as AudioFilter;
}

function cleanChannel(v: unknown, sourceIds: ReadonlySet<string>, repairs: string[], at: string): AudioChannel | null {
  if (!isObj(v) || !validId(v.id) || !CHANNEL_KINDS.includes(v.kind as ChannelKind)) return null;
  const base = {
    id: v.id,
    name: text(v.name, MAX_NAME),
    volumeDb: num(v.volumeDb, SILENT_DB, MAX_FADER_DB, 0),
    gainDb: num(v.gainDb, -20, 30, 0),
    muted: bool(v.muted, false),
    monitor: oneOf(v.monitor, MONITOR_MODES, 'off'),
    pan: num(v.pan, -1, 1, 0),
    mono: bool(v.mono, false),
    syncMs: Math.round(num(v.syncMs, 0, MAX_SYNC_MS, 0)),
    filters: uniqueList(v.filters, cleanFilter, MAX_FILTERS, repairs, `${at}.filters`),
  };
  switch (v.kind as ChannelKind) {
    case 'device':
      return { ...base, kind: 'device', deviceId: text(v.deviceId, MAX_DEVICE_ID), processing: bool(v.processing, true) };
    case 'source':
      // The sound of a source that is no longer in the show goes with it.
      return validId(v.sourceId) && sourceIds.has(v.sourceId) ? { ...base, kind: 'source', sourceId: v.sourceId } : null;
    case 'media':
      return { ...base, kind: 'media', mediaId: validId(v.mediaId) ? v.mediaId : null, loop: bool(v.loop, true) };
    case 'tone':
      return { ...base, kind: 'tone', frequency: Math.round(num(v.frequency, 20, 20_000, 1000)), levelDb: num(v.levelDb, -60, 0, -18) };
  }
}

/**
 * Validates `show.audio` (`raw` must not be undefined; a show without it keeps none). Not an
 * object: null (the default mix is used). Channels: unknown or broken ones dropped, at most one
 * channel per source, numbers clamped, limits enforced; `repairs` lists what changed.
 */
export function cleanAudioMix(raw: unknown, sourceIds: ReadonlySet<string>, repairs: string[]): AudioMix | null {
  if (!isObj(raw)) {
    repairs.push('audio: not an object, dropped');
    return null;
  }
  const listed = uniqueList(raw.channels, (c, at) => cleanChannel(c, sourceIds, repairs, at), MAX_CHANNELS, repairs, 'audio.channels');
  const channels: AudioChannel[] = [];
  const bySource = new Set<string>();
  for (const c of listed) {
    if (c.kind === 'source') {
      if (bySource.has(c.sourceId)) {
        repairs.push(`audio.channels.${c.id}: second channel of source ${c.sourceId} dropped`);
        continue;
      }
      bySource.add(c.sourceId);
    }
    channels.push(c);
  }
  const m = isObj(raw.master) ? raw.master : {};
  const master: MasterBus = {
    volumeDb: num(m.volumeDb, SILENT_DB, MAX_FADER_DB, 0),
    limiter: bool(m.limiter, true),
    limitDb: num(m.limitDb, -20, 0, -1),
    monitorDb: num(m.monitorDb, SILENT_DB, MAX_FADER_DB, 0),
  };
  return { channels, master };
}
