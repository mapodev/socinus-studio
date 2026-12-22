import { describe, expect, it } from 'vitest';
import { BacklogGate, PUSH_BACKLOG_MAX } from './backlog';
import { decodeBatch, encodeBatch, FLAG_CONFIG, FLAG_KEY, TRACK_AUDIO, TRACK_VIDEO_LANDSCAPE, TRACK_VIDEO_PORTRAIT, type BatchEntry } from './batch';

const e = (track: number, flags: number, tsUs: number): BatchEntry => ({ track, flags, tsUs, data: new Uint8Array([tsUs & 0xff, 1]) });
const batch = (...entries: BatchEntry[]) => encodeBatch(entries);
const delta = (ts: number) => batch(e(TRACK_VIDEO_LANDSCAPE, 0, ts), e(TRACK_AUDIO, 0, ts + 1));
const kinds = (bytes: Uint8Array | null) => (bytes ? decodeBatch(bytes).map((x) => `${x.track}:${x.flags}`) : null);

describe('push backlog gate', () => {
  it('passes everything while the backlog is below the cap', () => {
    const gate = new BacklogGate();
    const b = delta(1);
    expect(gate.admit(b, PUSH_BACKLOG_MAX - 1)).toEqual({ bytes: b, requestKey: false });
    expect(gate.dropped).toBe(0);
  });

  it('beyond the cap drops until a key frame, keeps configurations and asks for a key frame', () => {
    const gate = new BacklogGate();
    const first = gate.admit(delta(1), PUSH_BACKLOG_MAX);
    expect(first).toEqual({ bytes: null, requestKey: true });
    expect(gate.dropping).toBe(true);
    // A configuration survives even while dropping.
    const cfg = gate.admit(batch(e(TRACK_AUDIO, FLAG_CONFIG, 2), e(TRACK_AUDIO, 0, 2)), PUSH_BACKLOG_MAX);
    expect(kinds(cfg.bytes)).toEqual([`${TRACK_AUDIO}:${FLAG_CONFIG}`]);
    expect(cfg.requestKey).toBe(false);
    // A key frame while still far behind does not end the gap.
    expect(gate.admit(batch(e(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 3)), PUSH_BACKLOG_MAX).bytes).toBeNull();
    // Caught up: one more key frame request, then the next key frame resumes the stream.
    expect(gate.admit(delta(4), 10)).toEqual({ bytes: null, requestKey: true });
    const resume = gate.admit(batch(e(TRACK_AUDIO, 0, 5), e(TRACK_VIDEO_LANDSCAPE, FLAG_CONFIG, 6), e(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 6), e(TRACK_AUDIO, 0, 7)), 10);
    expect(kinds(resume.bytes)).toEqual([`${TRACK_VIDEO_LANDSCAPE}:${FLAG_CONFIG}`, `${TRACK_VIDEO_LANDSCAPE}:${FLAG_KEY}`, `${TRACK_AUDIO}:0`]);
    expect(resume.requestKey).toBe(false);
    expect(gate.dropping).toBe(false);
    expect(gate.dropped).toBe(5);
    const after = delta(8);
    expect(gate.admit(after, 10).bytes).toBe(after);
    gate.reset();
    expect(gate.dropped).toBe(0);
  });

  it('after a drop each video track resumes at its own key frame, not at the first one of any track (QA1 #7)', () => {
    const gate = new BacklogGate();
    // Both outputs run: 16:9 on track 0, 9:16 on track 2.
    gate.admit(batch(e(TRACK_VIDEO_LANDSCAPE, 0, 1), e(TRACK_VIDEO_PORTRAIT, 0, 1)), 10);
    expect(gate.admit(delta(2), PUSH_BACKLOG_MAX).bytes).toBeNull();
    // Caught up: the 16:9 key frame comes first; the 9:16 track's delta frames must still wait.
    gate.admit(delta(3), 10);
    const first = gate.admit(batch(e(TRACK_VIDEO_LANDSCAPE, FLAG_KEY, 4), e(TRACK_VIDEO_PORTRAIT, 0, 4), e(TRACK_AUDIO, 0, 4)), 10);
    expect(kinds(first.bytes)).toEqual([`${TRACK_VIDEO_LANDSCAPE}:${FLAG_KEY}`, `${TRACK_AUDIO}:0`]);
    expect(gate.dropping).toBe(false);
    const between = gate.admit(batch(e(TRACK_VIDEO_LANDSCAPE, 0, 5), e(TRACK_VIDEO_PORTRAIT, 0, 5)), 10);
    expect(kinds(between.bytes)).toEqual([`${TRACK_VIDEO_LANDSCAPE}:0`]);
    // Its own key frame (with its configuration) resumes the 9:16 track.
    const own = gate.admit(batch(e(TRACK_VIDEO_PORTRAIT, FLAG_CONFIG, 6), e(TRACK_VIDEO_PORTRAIT, FLAG_KEY, 6), e(TRACK_VIDEO_LANDSCAPE, 0, 6)), 10);
    expect(kinds(own.bytes)).toEqual([`${TRACK_VIDEO_PORTRAIT}:${FLAG_CONFIG}`, `${TRACK_VIDEO_PORTRAIT}:${FLAG_KEY}`, `${TRACK_VIDEO_LANDSCAPE}:0`]);
    const after = batch(e(TRACK_VIDEO_LANDSCAPE, 0, 7), e(TRACK_VIDEO_PORTRAIT, 0, 7));
    expect(gate.admit(after, 10).bytes).toBe(after);
  });
});
