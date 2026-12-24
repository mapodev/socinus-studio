/**
 * Bridge for studio content on air (`commands/live_bridge.rs`, `live/bridge.rs`;
 * docs/livestream/PLAN.md §13.3 "Channels (S1)", ADR 0013). Part of the IPC layer; `api.ts`
 * re-exports it. The Live Studio cannot emit events, so both directions go through Rust:
 *
 * - **Workspace → Live**: `liveBridgeApi.send(message, open)` (workspace windows only). Rust checks
 *   size, depth and quote references, drops `text` from quote and protected objects, numbers the
 *   message and keeps it until it is acknowledged (at most 16, for at most 60 s, the oldest dropped
 *   first). It reaches the Live Studio as the event `LIVE_ITEM` and through `takePending`.
 * - **Live → Workspace**: `liveBridgeApi.publish(state)` (the Live Studio only). Rust cuts labels,
 *   keeps the last state for `liveBridgeApi.state()` and relays it to every workspace window as
 *   `LIVE_STATE` (at most 10 per second; the last state of a burst always arrives; null when the
 *   Live Studio closed).
 * - **Pictures**: `liveBridgeApi.mediaPut(bytes, name)` (workspace windows only): a PNG or JPEG of
 *   at most 16 MB into the media library; the item's id goes into a run entry.
 *
 * Receiver contract (Live Studio, package S3): listen to `LIVE_ITEM` first and hold the events,
 * then `takePending(applied)`, then apply everything in `seq` order, skipping `seq <= applied`.
 * A `seq` greater than `applied + 1` means a gap (sent while the window was loading, or a `slide`
 * frame replaced by a newer one): take the pending messages again. Acknowledge with `ack: applied` in the next `publish`.
 */
import { invoke } from './invoke';
import type { LiveMediaItem } from './live';

/** Event to the Live Studio with a `LiveBridgeItem` (`commands::live_bridge::EV_ITEM`). */
export const LIVE_ITEM = 'live:item';
/** Event to every workspace window with a `LiveBridgeState`, or null when the Live Studio closed. */
export const LIVE_STATE = 'live:state';

/** Bounds Rust applies (`live::bridge`, `live::media::MAX_PUT_BYTES`). */
export const LIVE_BRIDGE_LIMITS = {
  /** Serialized JSON of one message. */
  messageBytes: 1024 * 1024,
  /** Nesting of arrays and objects; the message itself is level 1. */
  depth: 8,
  /** Objects of kind `quote` in one message. */
  quoteRefs: 40,
  /** Unacknowledged messages kept (count, bytes, time); beyond them the oldest are dropped. */
  pending: 16,
  pendingBytes: 4 * 1024 * 1024,
  pendingMs: 60_000,
  sendsPerSecond: 30,
  /** Serialized JSON of one state, after cutting. */
  stateBytes: 64 * 1024,
  /** Labels and group titles of the state are cut to this many characters. */
  labelChars: 120,
  /** Entry ids, document and cue ids of the state. */
  idChars: 64,
  statesPerSecond: 10,
  mediaBytes: 16 * 1024 * 1024,
  /** Longest side of a put picture (pixels). */
  mediaSide: 8192,
  mediaPerMinute: 10,
  mediaPerHour: 60,
} as const;

/** What a message does with its run entries: on air now, at the end of the run sheet, or next. */
export type LiveVerb = 'show' | 'queue' | 'next';
/** Run-sheet controls from a workspace window (palette, "On air" dock, clicker). */
export type LiveControl = 'next' | 'prev' | 'take' | 'clear';

/** The envelope every run entry shares (`RunItem` of `src/live/scene/model.ts`; checked in the Live Studio). */
export interface LiveEntryEnvelope {
  id: string;
  kind: string;
  [field: string]: unknown;
}

/**
 * A message of a workspace window. The Live Studio checks entries with the show's cleaners;
 * Rust only bounds the message. `slide`: the presented slide (follow mode), quote text emptied.
 */
export type LiveMessage<E extends LiveEntryEnvelope = LiveEntryEnvelope, S = unknown> =
  | { type: 'items'; verb: LiveVerb; entries: E[] }
  | { type: 'control'; action: LiveControl }
  | { type: 'slide'; deckId: string | null; index: number; count: number; design: { style: string; theme?: string; format: string }; slide: S | null };

/** A message as the Live Studio receives it. */
export interface LiveBridgeItem<M = LiveMessage> {
  seq: number;
  message: M;
}

/** Answer of `send`. */
export interface LiveSent {
  seq: number;
  /** The Live Studio exists (it may still be loading; it takes the message at start then). */
  windowOpen: boolean;
}

/** The document and cue an entry was built from. */
export interface LiveStateGroup {
  docId: string;
  cueId: string;
  title: string;
  plannedS: number | null;
}

export interface LiveStateEntry {
  id: string;
  kind: string;
  label: string;
  group: LiveStateGroup | null;
}

/** The Live Studio's run-sheet state: labels only (Rust drops other fields). */
export interface LiveBridgeState {
  /** `off`, `starting`, `live` or `stopping` (`Phase` of `src/live/store.ts`). */
  phase: string;
  /** Last applied sequence number: acknowledges every message up to it. */
  ack: number;
  /** Id of the entry on air. */
  onAir: string | null;
  /** Id of the entry next in line. */
  next: string | null;
  entries: LiveStateEntry[];
}

/** Guard counters for acceptance checks (debug builds only). */
export interface QaGuardUnits {
  export: number;
  dossier: number;
  dossierExport: number;
}

export const liveBridgeApi = {
  /** Workspace → Live. `open`: opens a closed Live Studio first. */
  send: (message: LiveMessage, open = false) => invoke<LiveSent>('live_send', { message, open }),
  /** Live Studio: the unacknowledged messages after `after` (its last applied `seq`), oldest first. */
  takePending: (after = 0) => invoke<LiveBridgeItem[]>('live_take_pending', { after }),
  /** Live Studio: its state for the workspace windows; `ack` acknowledges messages. */
  publish: (state: LiveBridgeState) => invoke<void>('live_publish', { state }),
  /** Workspace: the Live Studio's last state; null when it is closed or has not published yet. */
  state: () => invoke<LiveBridgeState | null>('live_state'),
  /** Workspace: a PNG or JPEG into the media library (stored once); refused pictures reject with the reason. */
  mediaPut: (bytes: Uint8Array, name = '') => invoke<LiveMediaItem>('live_media_put', bytes, { headers: { 'x-media-name': encodeURIComponent(name) } }),
  /** Debug builds: guard counters (`qa_guard_units`). */
  qaGuardUnits: () => invoke<QaGuardUnits>('qa_guard_units'),
};
