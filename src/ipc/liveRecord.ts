/**
 * Recording of the program (`commands/live_record.rs`, `live/record.rs`; docs/livestream/RECORDING.md,
 * package K). Part of the IPC layer; `api.ts` re-exports it. The Live Studio window only.
 *
 * Paths stay in Rust: the folder is chosen in the system dialog Rust opens (or the default
 * `<videos>/Socinus Studio`) and arrives here as a label; finished files arrive as ids that
 * `reveal` shows in Finder / Explorer.
 */
import { invoke } from './invoke';
import type { LiveOutputFormat, LiveOutputRequest } from './live';

/** A file a recording wrote (`live::record::RecordedFile`). */
export interface LiveRecordedFile {
  /** For `liveRecordApi.reveal` (never a path). */
  id: string;
  name: string;
  format: LiveOutputFormat;
  bytes: number;
  durationMs: number;
}

/** Where recordings go (`commands::live_record::RecordInfo`). */
export interface LiveRecordInfo {
  /** The folder as a label (`~/Movies/Socinus Studio`). */
  folder: string;
  folderIsDefault: boolean;
  /** Free bytes of its volume; null when the system does not say. */
  freeBytes: number | null;
  /** Below this a recording does not start (`record::START_MIN_FREE`). */
  startMinBytes: number;
  /** Below this the free space is low (`record::LOW_FREE`). */
  lowBytes: number;
  /** Below this a running recording stops, its files closed (`record::STOP_FREE`). */
  stopBytes: number;
  /** Files recorded since the app started, oldest first. */
  recent: LiveRecordedFile[];
}

export interface LiveRecordStartRequest {
  /** The encoded outputs (`startOutputs` of the show), as for `liveApi.start`. */
  outputs: LiveOutputRequest[];
  audioKbps: number;
  sampleRate: number;
  channels: number;
  /** Formats to record, one file each (one or two of `outputs`). */
  formats: LiveOutputFormat[];
  /** Show name for the file name (Rust cleans it). */
  showName: string;
  /** Minutes east of UTC (`-new Date().getTimezoneOffset()`), only for the date in the file name. */
  utcOffsetMin: number;
}

/** `waiting`: for the first key frame (or one after resuming); `stopped`: ended by itself (`reason`). */
export type LiveRecordState = 'waiting' | 'recording' | 'paused' | 'stopped';
export type LiveRecordStopReason = 'diskFull' | 'writeError';

export interface LiveRecordFileStatus {
  format: LiveOutputFormat;
  /** File being written (null before the first fragment). */
  name: string | null;
  /** Part number: a new part starts when the encoder changes its configuration. */
  part: number;
  bytes: number;
}

/** A running recording (`live::record::RecordStatus`). */
export interface LiveRecordStatus {
  state: LiveRecordState;
  reason: LiveRecordStopReason | null;
  error: string | null;
  /** Recorded media time (pauses left out). */
  elapsedMs: number;
  bytes: number;
  freeBytes: number | null;
  /** Seconds until the stop mark at the current data rate. */
  remainingS: number | null;
  lowDisk: boolean;
  /** Fragments the disk could not take in time (each a gap of about 2 s). */
  droppedFragments: number;
  folder: string;
  files: LiveRecordFileStatus[];
}

export interface LiveRecordResult {
  files: LiveRecordedFile[];
  /** The session ended with the recording (it was not on air). */
  sessionEnded: boolean;
}

export const liveRecordApi = {
  info: () => invoke<LiveRecordInfo>('live_record_info'),
  /** Opens the system folder dialog (Rust); null when cancelled. */
  pickFolder: () => invoke<LiveRecordInfo | null>('live_record_folder_pick'),
  resetFolder: () => invoke<LiveRecordInfo>('live_record_folder_reset'),
  /** Off air a session without destinations starts; then start the encoders with the same outputs. */
  start: (request: LiveRecordStartRequest) => invoke<LiveRecordStatus>('live_record_start', { request }),
  /** Closes the files; a session that is not on air ends with it. */
  stop: () => invoke<LiveRecordResult>('live_record_stop'),
  pause: (paused: boolean) => invoke<void>('live_record_pause', { paused }),
  status: () => invoke<LiveRecordStatus | null>('live_record_status'),
  /** Shows a finished file in Finder / Explorer. */
  reveal: (id: string) => invoke<void>('live_record_reveal', { id }),
};
