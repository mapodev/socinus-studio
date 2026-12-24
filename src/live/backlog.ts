/**
 * Bounded hand-over of batches to Rust (`live_push`). Calls run one after another; when Rust falls
 * behind, the number of waiting batches grows. Beyond `PUSH_BACKLOG_MAX` the gate drops batches
 * until the next video key frame (asking the encoder for one), so the stream resumes with a clean
 * picture instead of an ever longer delay. Decoder configurations are never dropped: Rust needs them
 * for every destination that (re)connects.
 */
import { decodeBatch, encodeBatch, ENTRY_HEADER, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO, type BatchEntry } from './batch';

/** Batches waiting beyond this are shown as a warning in the health line. */
export const PUSH_BACKLOG_WARN = 30;
/** Batches waiting beyond this (about 3 s at 30 fps) start the drop-to-key-frame mode. */
export const PUSH_BACKLOG_MAX = 90;

export interface Admitted {
  /** What to push (`null`: nothing). */
  bytes: Uint8Array | null;
  /** Ask the encoder for a key frame now. */
  requestKey: boolean;
}

export class BacklogGate {
  /** Dropping until a key frame arrives with the backlog down to half the cap. */
  dropping = false;
  /** Batches dropped (fully or down to their configurations) since `reset`. */
  dropped = 0;
  private askedWhenLow = false;
  /** Video tracks seen since `reset`. */
  private readonly tracks = new Set<number>();
  /**
   * Video tracks whose frames are still held back after a drop until their own key frame (QA1 #7:
   * the first key frame of one track resumed every track, so the 9:16 output sent frames without
   * their reference picture for up to two seconds).
   */
  private readonly waiting = new Set<number>();

  reset(): void {
    this.dropping = false;
    this.dropped = 0;
    this.askedWhenLow = false;
    this.tracks.clear();
    this.waiting.clear();
  }

  /**
   * The worker stopped encoding `track` (its output halted): no key frame of it will come, so it
   * waits for none. Kept waiting, every later batch was decoded and copied for the rest of the
   * session (QA2 Live #4). A resumed output starts at a key frame and is seen again with it.
   */
  forget(track: number): void {
    this.tracks.delete(track);
    this.waiting.delete(track);
  }

  /** Decides about one batch, given how many batches are still waiting for Rust. */
  admit(bytes: Uint8Array, backlog: number): Admitted {
    let requestKey = false;
    if (!this.dropping) {
      if (backlog < PUSH_BACKLOG_MAX) {
        if (this.waiting.size === 0) {
          noteVideoTracks(bytes, this.tracks);
          return { bytes, requestKey: false };
        }
        return { bytes: this.release(decodeBatch(bytes)), requestKey: false };
      }
      this.dropping = true;
      this.askedWhenLow = false;
      requestKey = true;
      noteVideoTracks(bytes, this.tracks);
      for (const t of this.tracks) this.waiting.add(t);
    }
    const low = backlog <= PUSH_BACKLOG_MAX / 2;
    if (low && !this.askedWhenLow && !requestKey) {
      // Rust caught up: a fresh key frame ends the gap sooner than the periodic one.
      this.askedWhenLow = true;
      requestKey = true;
    }
    const entries = decodeBatch(bytes);
    for (const e of entries) if (e.track !== TRACK_AUDIO) this.tracks.add(e.track);
    const key = entries.findIndex(isVideoKey);
    if (key >= 0 && low) {
      this.dropping = false;
      // Audio goes on from the first key frame; each video track from its own.
      const kept = this.release(entries.filter((e, i) => i >= key || (e.flags & FLAG_CONFIG) !== 0));
      if (key > 0) this.dropped += 1;
      return { bytes: kept, requestKey };
    }
    this.dropped += 1;
    const configs = entries.filter((e) => (e.flags & FLAG_CONFIG) !== 0);
    return { bytes: configs.length > 0 ? encodeBatch(configs) : null, requestKey };
  }

  /** `entries` without the frames of tracks still waiting for their key frame (a key frame ends the wait of its track). */
  private release(entries: BatchEntry[]): Uint8Array | null {
    const kept = entries.filter((e) => {
      if (e.track === TRACK_AUDIO || (e.flags & FLAG_CONFIG) !== 0 || !this.waiting.has(e.track)) return true;
      if ((e.flags & FLAG_KEY) === 0) return false;
      this.waiting.delete(e.track);
      return true;
    });
    return kept.length > 0 ? encodeBatch(kept) : null;
  }
}

const isVideoKey = (e: BatchEntry) => e.track !== TRACK_AUDIO && (e.flags & FLAG_CONFIG) === 0 && (e.flags & FLAG_KEY) !== 0;

/** Adds the video tracks of a batch to `into` (reads only the entry headers: no copy per batch). */
function noteVideoTracks(bytes: Uint8Array, into: Set<number>): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = 0; pos + ENTRY_HEADER <= bytes.byteLength; pos += ENTRY_HEADER + view.getUint32(pos + 10, true)) {
    const track = view.getUint8(pos);
    if (track !== TRACK_AUDIO) into.add(track);
  }
}
