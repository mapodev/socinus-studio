import { describe, expect, it } from 'vitest';
import { BatchBuilder, MAX_BATCH_ENTRIES, splitEntries, decodeBatch, encodeBatch, ENTRY_HEADER, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO, TRACK_VIDEO_LANDSCAPE } from './batch';

describe('batch format', () => {
  it('writes the byte layout Rust parses (little endian)', () => {
    const bytes = encodeBatch([{ track: TRACK_VIDEO_LANDSCAPE, flags: FLAG_KEY, tsUs: 0x0102_0304_05, data: new Uint8Array([0xaa, 0xbb]) }]);
    expect(Array.from(bytes)).toEqual([0, 1, 0x05, 0x04, 0x03, 0x02, 0x01, 0, 0, 0, 2, 0, 0, 0, 0xaa, 0xbb]);
    expect(bytes.byteLength).toBe(ENTRY_HEADER + 2);
  });

  it('round-trips several entries and rounds timestamps to whole microseconds', () => {
    const entries = [
      { track: TRACK_VIDEO_LANDSCAPE, flags: FLAG_CONFIG, tsUs: 33_333.4, data: new Uint8Array([1, 100, 0, 31]) },
      { track: TRACK_AUDIO, flags: 0, tsUs: 21_333, data: new Uint8Array(300).fill(7) },
    ];
    const back = decodeBatch(encodeBatch(entries));
    expect(back.map((e) => [e.track, e.flags, e.tsUs, e.data.byteLength])).toEqual([
      [0, 2, 33_333, 4],
      [1, 0, 21_333, 300],
    ]);
    expect(Array.from(back[0]!.data)).toEqual([1, 100, 0, 31]);
  });

  it('never writes negative timestamps or empty entries', () => {
    expect(decodeBatch(encodeBatch([{ track: 1, flags: 0, tsUs: -5, data: new Uint8Array([1]) }]))[0]!.tsUs).toBe(0);
    expect(() => encodeBatch([{ track: 1, flags: 0, tsUs: 0, data: new Uint8Array() }])).toThrow();
  });

  it('refuses truncated input', () => {
    const bytes = encodeBatch([{ track: 0, flags: 0, tsUs: 1, data: new Uint8Array([1, 2, 3]) }]);
    expect(() => decodeBatch(bytes.subarray(0, bytes.byteLength - 1))).toThrow();
    expect(() => decodeBatch(bytes.subarray(0, 5))).toThrow();
  });

  it('the builder hands out one batch per tick and starts afresh', () => {
    const b = new BatchBuilder();
    expect(b.take()).toBeNull();
    b.add({ track: 0, flags: FLAG_KEY, tsUs: 0, data: new Uint8Array([9]) });
    b.add({ track: 1, flags: 0, tsUs: 10, data: new Uint8Array([8, 8]) });
    expect(b.size).toBe(2 * ENTRY_HEADER + 3);
    const batch = b.take()!;
    expect(decodeBatch(batch)).toHaveLength(2);
    expect(b.size).toBe(0);
    expect(b.take()).toBeNull();
  });

  it('splits a tick at the limits Rust takes, in order (QA1 #11)', () => {
    const b = new BatchBuilder();
    for (let i = 0; i < MAX_BATCH_ENTRIES + 5; i++) b.add({ track: 1, flags: 0, tsUs: i, data: new Uint8Array([i & 0xff]) });
    const parts = b.takeParts();
    expect(parts.map((p) => decodeBatch(p).length)).toEqual([MAX_BATCH_ENTRIES, 5]);
    expect(decodeBatch(parts[1]!)[0]!.tsUs).toBe(MAX_BATCH_ENTRIES);
    expect(b.takeParts()).toEqual([]);
    // By bytes: two entries of 600 bytes do not fit into 1000.
    const big = (tsUs: number) => ({ track: 0, flags: 0, tsUs, data: new Uint8Array(600) });
    expect(splitEntries([big(0), big(1), big(2)], 10, 1000).map((r) => r.map((e) => e.tsUs))).toEqual([[0], [1], [2]]);
    expect(splitEntries([], 10, 1000)).toEqual([]);
  });
});
