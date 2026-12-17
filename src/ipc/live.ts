/**
 * Typed calls of the Live Studio (`commands/live.rs`, docs/livestream/PLAN.md §6.2). Part of the
 * IPC layer; `api.ts` re-exports it. The Live Studio window may call only these, `listVersions`
 * and `getChapter` (allowlist `commands::WINDOW_COMMANDS`); workspace windows call `open`.
 *
 * Stream keys go one way: `keySet` stores them in the keychain; no call returns them.
 */
import { invoke } from './invoke';
import { emitToWindow } from './windows';

export type LivePreset = 'youtube' | 'tiktok' | 'custom';
export type LiveOutputFormat = 'landscape' | 'portrait';
export type LiveVideoPreset = '720p30' | '1080p30';

export interface LiveDestination {
  id: string;
  name: string;
  preset: LivePreset;
  /** `rtmp://` or `rtmps://` URL without the key. */
  server: string;
  output: LiveOutputFormat;
  enabled: boolean;
}

export interface LiveConfig {
  destinations: LiveDestination[];
  video: LiveVideoPreset;
}

export interface LivePlatform {
  supported: boolean;
  reason: 'macosTooOld' | 'linux' | null;
  os: string;
  version: string;
}

export interface LiveSettings {
  config: LiveConfig;
  /** Destination ids with a stored key. */
  keys: string[];
  presets: { preset: LivePreset; server: string }[];
  platform: LivePlatform;
  /** Destinations whose stream key was pasted into the server URL and moved to the keychain. */
  movedKeys: string[];
}

/** Verses sent from a workspace window ("Show on stream"). */
export interface LiveCue {
  version: string;
  canonIds: number[];
}

export interface LiveOutputRequest {
  format: LiveOutputFormat;
  width: number;
  height: number;
  fps: number;
  videoKbps: number;
}

export interface LiveStartRequest {
  outputs: LiveOutputRequest[];
  audioKbps: number;
  sampleRate: number;
  channels: number;
  destinations: string[];
}

export type LiveDestState = 'connecting' | 'live' | 'reconnecting' | 'stopped';

export interface LiveDestStatus {
  id: string;
  state: LiveDestState;
  error: string | null;
  kbps: number;
  bytesSent: number;
  queueMs: number;
  dropped: number;
  reconnects: number;
  uptimeS: number;
}

export interface LiveSessionStatus {
  uptimeS: number;
  videoFrames: number;
  audioFrames: number;
  inputKbps: number;
  destinations: LiveDestStatus[];
}

export interface LiveQuote {
  text: string;
  workTitle: string;
  author: string | null;
  lang: string;
  truncated: boolean;
}

/** Event to the Live Studio with a `LiveCue`. */
export const LIVE_CUE = 'live:cue';
/**
 * Event to the Live Studio with the lower third of a running Bible quiz (`LowerThird` of
 * `src/live/overlay.ts`, or null to take it off); sent from a workspace window ("show on stream").
 */
export const LIVE_QUIZ = 'live:quiz';
/** Event to the Live Studio: a destination (re)connected and waits for a key frame. */
export const LIVE_KEYFRAME = 'live:keyframe';
/** Event to the Live Studio: the user wants to close it while on air (confirm, then `close`). */
export const LIVE_CLOSE_REQUESTED = 'live:close-requested';
/** Event to the Live Studio: the run sheet moved to a cue (`LiveRunCue`); logged while on air. */
export const LIVE_RUN_CUE = 'live:run-cue';
/** Label of the Live Studio window (`live::WINDOW_LABEL`). */
export const LIVE_WINDOW = 'live';

/** A cue of the run sheet (FEATURES A5): only its label, for the session log's time mark. */
export interface LiveRunCue {
  label: string;
}

export const liveApi = {
  /** Opens or focuses the Live Studio; with `cue` the verses go on its lower third. */
  open: (cue: LiveCue | null) => invoke<void>('live_open', { cue }),
  takeCue: () => invoke<LiveCue | null>('live_take_cue'),
  settings: () => invoke<LiveSettings>('live_settings'),
  setSettings: (config: LiveConfig) => invoke<LiveSettings>('live_settings_set', { config }),
  /** Stores the stream key in the OS keychain (write-only). */
  keySet: (destination: string, key: string) => invoke<void>('live_key_set', { destination, key }),
  keyDelete: (destination: string) => invoke<void>('live_key_delete', { destination }),
  start: (request: LiveStartRequest) => invoke<void>('live_start', { request }),
  /** One batch of encoded chunks (format of `src/live/batch.ts`) as a raw body. */
  push: (batch: Uint8Array) => invoke<void>('live_push', batch),
  stop: () => invoke<void>('live_stop'),
  /** Stops the stream (bounded) and closes the Live Studio without asking again. */
  close: () => invoke<void>('live_close'),
  status: () => invoke<LiveSessionStatus | null>('live_status'),
  /** Tells an open Live Studio the run sheet's current cue (nothing happens when it is closed). */
  runCue: (label: string) => emitToWindow(LIVE_WINDOW, LIVE_RUN_CUE, { label } satisfies LiveRunCue),
  /** A work quote through the export rule (`ExportKind::Stream`). */
  quote: (workId: number, blockId: number, start: number | null, end: number | null) =>
    invoke<LiveQuote>('live_quote', { workId, blockId, start, end }),
};
