/**
 * Typed calls of the Live Studio (`commands/live.rs`, docs/livestream/PLAN.md §6.2; shows and
 * media library `commands/live_show.rs`, docs/livestream/SHOWS.md). Part of the
 * IPC layer; `api.ts` re-exports it. The Live Studio window may call only these, `listVersions`
 * and `getChapter` (allowlist `commands::WINDOW_COMMANDS`); workspace windows call `open`.
 *
 * Stream keys go one way: `keySet` stores them in the keychain; no call returns them.
 */
import { convertFileSrc } from '@tauri-apps/api/core';
import { invoke } from './invoke';
import { emitToWindow } from './windows';

/** Platform presets of a destination (`live::config::Preset`; data in `src/live/platforms.ts`). */
export type LivePreset = 'youtube' | 'youtubeShorts' | 'tiktok' | 'twitch' | 'facebook' | 'instagram' | 'kick' | 'linkedin' | 'x' | 'custom';
/**
 * Canvas format id an output carries and destinations are routed by (`CanvasFormat.id`,
 * `[a-z0-9-]{1,32}`; well-known `landscape`, `portrait`, `square`).
 */
export type LiveOutputFormat = string;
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
  /** Video track of the batch format (`assignTracks`; never 1, the audio track). */
  track: number;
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

/** `stopped`: gave up (the error stays); `off`: turned off while the others stay live. */
export type LiveDestState = 'connecting' | 'live' | 'reconnecting' | 'stopped' | 'off';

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
  /** Video bitrate of each output, by canvas format id (`live::session::OutputRate`, package P). */
  outputs?: LiveOutputRate[];
}

export interface LiveOutputRate {
  format: string;
  kbps: number;
}

export interface LiveQuote {
  text: string;
  workTitle: string;
  author: string | null;
  lang: string;
  truncated: boolean;
}

/**
 * A dispute dossier on air (`live_dossier`, owner decision O9): the free index fields and, with the
 * dossier package, a short excerpt of the answer, counted by the guard when it is fetched.
 */
export interface LiveDossier {
  id: string;
  lang: string;
  label: string;
  title: string;
  question: string;
  canonFrom: number;
  canonTo: number;
  /** null without the dossier package. */
  excerpt: string | null;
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
/**
 * Event to the Live Studio: the user wants to close it while on air. Answer at once with
 * `closeAck` (else Rust takes the page for hung and closes it), then confirm, flush and `close`.
 * Payload `true`: the user already chose to end the session (a program update), nothing to confirm.
 */
export const LIVE_CLOSE_REQUESTED = 'live:close-requested';
/** Event to the Live Studio: the app quits while a session runs; flush the encoders, then `quitReady`. */
export const LIVE_QUIT_REQUESTED = 'live:quit-requested';
/** Event to the Live Studio: the run sheet moved to a cue (`LiveRunCue`); logged while on air. */
export const LIVE_RUN_CUE = 'live:run-cue';
/** Label of the Live Studio window (`live::WINDOW_LABEL`). */
export const LIVE_WINDOW = 'live';

/**
 * A cue of the run sheet (FEATURES A5): its label for the session log's time mark ('' when the run
 * clock is not started), and the document and cue it belongs to (`group.docId`/`group.cueId` of
 * the Live run sheet's entries, package S4), which "Follow the sermon" makes next.
 */
export interface LiveRunCue {
  label: string;
  docId?: string;
  cueId?: string;
}

/** A saved show (`live::show::ShowMeta`). */
/** A show read from a file (`live::show::ImportedShow`). */
export interface LiveShowImported {
  name: string;
  show: unknown;
  repairs: string[];
}

export interface LiveShowMeta {
  id: string;
  name: string;
  /** Milliseconds since 1970. */
  updatedAt: number;
  scenes: number;
  /** Written by a newer app: listed, never loaded, saved or renamed here. */
  readOnly: boolean;
}

/** A loaded show: `show` is unchecked JSON for `checkShow`; null when `readOnly`. */
export interface LiveShowLoaded extends LiveShowMeta {
  show: unknown;
  /** What Rust repaired while loading (English, for the log). */
  repairs: string[];
}

/** `lut`: a `.cube` colour lookup table of the LUT video filter (package O). */
export type LiveMediaKind = 'image' | 'video' | 'audio' | 'lut';

/** An item of the media library (`live::media::MediaItem`): ids and metadata, never a path. */
export interface LiveMediaItem {
  /** SHA-256 of the content; the URL comes from `liveMediaUrl`. */
  id: string;
  kind: LiveMediaKind;
  /** File type from the content (`png`, `mp4` …). */
  format: string;
  /** File name it was imported from. */
  name: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  addedAt: number;
  /** Format of the thumbnail (images); null without one. */
  thumb: string | null;
}

export interface LiveMediaLibrary {
  /** Newest first. */
  items: LiveMediaItem[];
  totalBytes: number;
  maxBytes: number;
  maxItems: number;
}

export type LiveMediaFailure = 'unsupported' | 'tooLarge' | 'libraryFull' | 'tooMany' | 'unreadable' | 'damaged';

export interface LiveMediaImport {
  added: LiveMediaItem[];
  /** Picked files already in the library (same content). */
  existing: LiveMediaItem[];
  /** `limit`: bytes for `tooLarge`/`libraryFull`, items for `tooMany`. */
  failed: { name: string; reason: LiveMediaFailure; limit: number | null }[];
}

export interface LiveMediaDelete {
  deleted: boolean;
  /** Saved shows that use the item (it stays unless forced). */
  usedBy: { id: string; name: string }[];
}

/** Scheme of the media protocol (`live::media::SCHEME`; allowed in the CSP). */
const MEDIA_SCHEME = 'livemedia';

/**
 * URL of a media item (or of its thumbnail) for the Live Studio window only; other windows get
 * 403. Serves byte ranges (video) and CORS for the app's own origin, so `fetch` from a worker and
 * `<img crossorigin="anonymous">`/`<video crossorigin="anonymous">` stay usable on a canvas.
 */
export function liveMediaUrl(id: string, thumb = false): string {
  return convertFileSrc(thumb ? `${id}.thumb` : id, MEDIA_SCHEME);
}

export const liveApi = {
  /** Opens or focuses the Live Studio; with `cue` the verses go on its lower third. */
  open: (cue: LiveCue | null) => invoke<void>('live_open', { cue }),
  takeCue: () => invoke<LiveCue | null>('live_take_cue'),
  settings: () => invoke<LiveSettings>('live_settings'),
  /** Saves the destinations; while live, destinations turned on or off start or stop at once. */
  setSettings: (config: LiveConfig) => invoke<LiveSettings>('live_settings_set', { config }),
  /** Stores the stream key in the OS keychain (write-only); while live, its destination reconnects with it. */
  keySet: (destination: string, key: string) => invoke<void>('live_key_set', { destination, key }),
  keyDelete: (destination: string) => invoke<void>('live_key_delete', { destination }),
  start: (request: LiveStartRequest) => invoke<void>('live_start', { request }),
  /** One batch of encoded chunks (format of `src/live/batch.ts`) as a raw body. */
  push: (batch: Uint8Array) => invoke<void>('live_push', batch),
  stop: () => invoke<void>('live_stop'),
  /** Stops the stream (bounded) and closes the Live Studio without asking again. */
  close: () => invoke<void>('live_close'),
  /** Answers `LIVE_CLOSE_REQUESTED` at once: the page is alive, the close waits for the user. */
  closeAck: () => invoke<void>('live_close_ack'),
  /** After `LIVE_QUIT_REQUESTED`: the last batches are handed over, the app may quit. */
  quitReady: () => invoke<void>('live_quit_ready'),
  status: () => invoke<LiveSessionStatus | null>('live_status'),
  /** Tells an open Live Studio the run sheet's current cue (nothing happens when it is closed). */
  runCue: (label: string, link?: { docId: string; cueId: string }) => emitToWindow(LIVE_WINDOW, LIVE_RUN_CUE, { label, ...link } satisfies LiveRunCue),
  /** A work quote through the export rule (`ExportKind::Stream`). */
  quote: (workId: number, blockId: number, start: number | null, end: number | null) =>
    invoke<LiveQuote>('live_quote', { workId, blockId, start, end }),
  /** A dispute dossier with a short excerpt of its answer through the guard (`live_dossier`). */
  dossier: (id: string, lang: string) => invoke<LiveDossier>('live_dossier', { id, lang }),
  /** Saved shows, newest first. */
  showList: () => invoke<LiveShowMeta[]>('live_show_list'),
  /** A saved show; `null` id = the one opened last (null when there is none yet). */
  showLoad: (id: string | null) => invoke<LiveShowLoaded | null>('live_show_load', { id }),
  /** Saves (Rust checks it like `checkShow`); `name` null keeps the saved name. */
  showSave: (id: string, show: unknown, name: string | null = null) => invoke<LiveShowMeta>('live_show_save', { id, name, show }),
  showRename: (id: string, name: string) => invoke<LiveShowMeta>('live_show_rename', { id, name }),
  showDelete: (id: string) => invoke<void>('live_show_delete', { id }),
  /** Writes the show to a file chosen in the system dialog (Rust); false when cancelled (package N). */
  showExport: (name: string, show: unknown) => invoke<boolean>('live_show_export', { name, show }),
  /** Reads a show from a file chosen in the system dialog (Rust), checked; null when cancelled. */
  showImport: () => invoke<LiveShowImported | null>('live_show_import'),
  mediaList: () => invoke<LiveMediaLibrary>('live_media_list'),
  /** Opens the system file dialog (Rust) and imports the picked files; cancelled = nothing added. */
  mediaImport: (kind: LiveMediaKind | null = null) => invoke<LiveMediaImport>('live_media_import', { kind }),
  /** Refused (`deleted: false`) while saved shows use the item, unless `force`. */
  mediaDelete: (id: string, force = false) => invoke<LiveMediaDelete>('live_media_delete', { id, force }),
};

/**
 * Event to every window (`live::watchdog`): the session ended without the Live Studio — its page
 * reloaded (or its web content restarted), or it sent no frames for 10 s. Rust stopped stream and
 * recording; the payload says why.
 */
export const LIVE_SESSION_ENDED = 'live://session-ended';
export type LiveEndReason = 'reload' | 'no-frames';
export interface LiveSessionEnded {
  reason: LiveEndReason;
}

/** Subscribes to `LIVE_SESSION_ENDED`; resolves to the unsubscribe function. */
export async function onLiveSessionEnded(cb: (e: LiveSessionEnded) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<LiveSessionEnded>(LIVE_SESSION_ENDED, (e) => cb(e.payload));
}

/** Live Studio only: why the last session ended while its page loaded (once; `live_take_ended`). */
export const takeLiveSessionEnded = () => invoke<LiveSessionEnded | null>('live_take_ended');
