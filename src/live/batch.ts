/**
 * Batch format of encoded chunks from the compositor worker to Rust (`live_push`,
 * `src-tauri/src/live/session.rs::parse_batch`): per entry
 * `[track u8, flags u8, ts_us i64 LE, len u32 LE, bytes…]`, entries back to back.
 *
 * Tracks: 0 = video 16:9, 1 = audio, 2 = video 9:16 (dual output). Flags: 1 = key frame,
 * 2 = decoder configuration (avcC / AAC description) instead of a frame.
 */

export const TRACK_VIDEO_LANDSCAPE = 0;
export const TRACK_AUDIO = 1;
export const TRACK_VIDEO_PORTRAIT = 2;
export const FLAG_KEY = 1;
export const FLAG_CONFIG = 2;
export const ENTRY_HEADER = 14;
/** Rust refuses batches above this size or with more entries (`session.rs` `parse_batch`); batches are split before. */
export const MAX_BATCH_BYTES = 16 * 1024 * 1024;
export const MAX_BATCH_ENTRIES = 2048;

export interface BatchEntry {
  track: number;
  flags: number;
  /** Microseconds on the session clock (≥ 0). */
  tsUs: number;
  data: Uint8Array;
}

/** Writes entries into one buffer. */
export function encodeBatch(entries: readonly BatchEntry[]): Uint8Array {
  const size = entries.reduce((n, e) => n + ENTRY_HEADER + e.data.byteLength, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let pos = 0;
  for (const e of entries) {
    if (e.data.byteLength === 0) throw new RangeError('empty batch entry');
    view.setUint8(pos, e.track);
    view.setUint8(pos + 1, e.flags);
    view.setBigInt64(pos + 2, BigInt(Math.max(0, Math.round(e.tsUs))), true);
    view.setUint32(pos + 10, e.data.byteLength, true);
    out.set(e.data, pos + ENTRY_HEADER);
    pos += ENTRY_HEADER + e.data.byteLength;
  }
  return out;
}

/** Reads a batch (tests and the dev check); throws on truncated input. */
export function decodeBatch(bytes: Uint8Array): BatchEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: BatchEntry[] = [];
  let pos = 0;
  while (pos < bytes.byteLength) {
    if (pos + ENTRY_HEADER > bytes.byteLength) throw new RangeError('batch entry header truncated');
    const len = view.getUint32(pos + 10, true);
    const start = pos + ENTRY_HEADER;
    if (start + len > bytes.byteLength) throw new RangeError('batch entry data truncated');
    out.push({
      track: view.getUint8(pos),
      flags: view.getUint8(pos + 1),
      tsUs: Number(view.getBigInt64(pos + 2, true)),
      data: bytes.subarray(start, start + len),
    });
    pos = start + len;
  }
  return out;
}

/**
 * `entries` in order, cut into runs Rust takes (at most `maxEntries` entries and `maxBytes` bytes
 * each; an entry larger than that alone goes in a run of its own). One run when they fit.
 */
export function splitEntries(entries: readonly BatchEntry[], maxEntries = MAX_BATCH_ENTRIES, maxBytes = MAX_BATCH_BYTES): BatchEntry[][] {
  const runs: BatchEntry[][] = [];
  let run: BatchEntry[] = [];
  let bytes = 0;
  for (const e of entries) {
    const size = ENTRY_HEADER + e.data.byteLength;
    if (run.length > 0 && (run.length >= maxEntries || bytes + size > maxBytes)) {
      runs.push(run);
      run = [];
      bytes = 0;
    }
    run.push(e);
    bytes += size;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/** Collects the entries of one frame tick; `take` hands out the encoded batch. */
export class BatchBuilder {
  private entries: BatchEntry[] = [];
  private bytes = 0;

  add(entry: BatchEntry): void {
    this.entries.push(entry);
    this.bytes += ENTRY_HEADER + entry.data.byteLength;
  }

  get size(): number {
    return this.bytes;
  }

  /**
   * The batches so far, split at the limits Rust takes (QA1 #11: a tick after a long stall, or the
   * flush at the end, can hold more than one batch's worth); empty when there is nothing.
   */
  takeParts(): Uint8Array[] {
    if (this.entries.length === 0) return [];
    const parts = splitEntries(this.entries).map(encodeBatch);
    this.entries = [];
    this.bytes = 0;
    return parts;
  }

  /** The batch so far (or `null` when empty), and a fresh start. */
  take(): Uint8Array | null {
    if (this.entries.length === 0) return null;
    const batch = encodeBatch(this.entries);
    this.entries = [];
    this.bytes = 0;
    return batch;
  }
}
