/**
 * Bounded hand-over of batches to Rust (`live_push`). Calls run one after another; when Rust falls
 * behind, the number of waiting batches grows. Beyond `PUSH_BACKLOG_MAX` the gate drops batches
 * until the next video key frame (asking the encoder for one), so the stream resumes with a clean
 * picture instead of an ever longer delay. Decoder configurations are never dropped: Rust needs them
 * for every destination that (re)connects.
 */
import { decodeBatch, encodeBatch, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO } from './batch';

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

  reset(): void {
    this.dropping = false;
    this.dropped = 0;
    this.askedWhenLow = false;
  }

  /** Decides about one batch, given how many batches are still waiting for Rust. */
  admit(bytes: Uint8Array, backlog: number): Admitted {
    let requestKey = false;
    if (!this.dropping) {
      if (backlog < PUSH_BACKLOG_MAX) return { bytes, requestKey: false };
      this.dropping = true;
      this.askedWhenLow = false;
      requestKey = true;
    }
    const low = backlog <= PUSH_BACKLOG_MAX / 2;
    if (low && !this.askedWhenLow && !requestKey) {
      // Rust caught up: a fresh key frame ends the gap sooner than the periodic one.
      this.askedWhenLow = true;
      requestKey = true;
    }
    const entries = decodeBatch(bytes);
    const key = entries.findIndex((e) => e.track !== TRACK_AUDIO && (e.flags & FLAG_CONFIG) === 0 && (e.flags & FLAG_KEY) !== 0);
    if (key >= 0 && low) {
      this.dropping = false;
      const kept = entries.filter((e, i) => i >= key || (e.flags & FLAG_CONFIG) !== 0);
      if (key > 0) this.dropped += 1;
      return { bytes: encodeBatch(kept), requestKey };
    }
    this.dropped += 1;
    const configs = entries.filter((e) => (e.flags & FLAG_CONFIG) !== 0);
    return { bytes: configs.length > 0 ? encodeBatch(configs) : null, requestKey };
  }
}
