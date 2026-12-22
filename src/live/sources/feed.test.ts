/**
 * Flow control of the source feed (QA night 2026-12-19): a worker that falls behind must not let
 * the window queue a full-size picture per video frame until its process is killed.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ToWorker } from '../engine/protocol';
import { MAX_IN_FLIGHT, SourceFeed } from './feed';

function bitmap(name: string) {
  return { name, close: vi.fn() } as unknown as ImageBitmap & { name: string; close: ReturnType<typeof vi.fn> };
}

function feed() {
  const sent: ToWorker[] = [];
  const f = new SourceFeed(
    (m) => void sent.push(m),
    () => true,
    () => 30,
    () => undefined,
  );
  const pictures = () => sent.filter((m) => m.type === 'sourceBitmap').map((m) => (m.type === 'sourceBitmap' ? ((m.bitmap as unknown as { name: string } | null)?.name ?? null) : null));
  return { f, sent, pictures };
}

describe('SourceFeed flow control', () => {
  it('keeps at most two pictures of a source on the way and sends only the newest held-back one', () => {
    const { f, pictures } = feed();
    const b = [1, 2, 3, 4, 5].map((i) => bitmap(`b${i}`));
    for (const x of b) f.bitmap('vid', x, 0);
    expect(MAX_IN_FLIGHT).toBe(2);
    expect(pictures()).toEqual(['b1', 'b2']);
    // b3 and b4 were replaced while waiting: closed here, never sent.
    expect(b[2]!.close).toHaveBeenCalledOnce();
    expect(b[3]!.close).toHaveBeenCalledOnce();
    expect(b[4]!.close).not.toHaveBeenCalled();
    f.taken('vid');
    expect(pictures()).toEqual(['b1', 'b2', 'b5']);
    f.taken('vid');
    f.taken('vid');
    expect(pictures()).toEqual(['b1', 'b2', 'b5']);
    f.bitmap('vid', bitmap('b6'), 0);
    expect(pictures()).toEqual(['b1', 'b2', 'b5', 'b6']);
  });

  it('receipts for pictures sent before a reset do not count against the new ones (QA1 #20)', () => {
    const { f, pictures } = feed();
    f.declare([{ id: 'vid', feed: 'bitmap' }]);
    f.bitmap('vid', bitmap('old1'), 0);
    f.bitmap('vid', bitmap('old2'), 0);
    f.reset('vid');
    f.bitmap('vid', bitmap('new1'), 0);
    // The worker answers the two old pictures only now.
    f.taken('vid');
    f.taken('vid');
    // One new picture is still on the way: one more goes, the next one waits.
    f.bitmap('vid', bitmap('new2'), 0);
    f.bitmap('vid', bitmap('new3'), 0);
    expect(pictures()).toEqual(['old1', 'old2', 'new1', 'new2']);
    f.taken('vid');
    expect(pictures()).toEqual(['old1', 'old2', 'new1', 'new2', 'new3']);
    // The same for a forgotten format.
    f.bitmap('vid', bitmap('p1'), 0, 'portrait');
    f.forgetFormat('vid', 'portrait');
    f.bitmap('vid', bitmap('p2'), 0, 'portrait');
    f.bitmap('vid', bitmap('p3'), 0, 'portrait');
    f.taken('vid', 'portrait');
    f.bitmap('vid', bitmap('p4'), 0, 'portrait');
    expect(pictures().slice(5)).toEqual(['p1', 'p2', 'p3']);
  });

  it('counts each source on its own, and an emptied picture still replaces a waiting one', () => {
    const { f, pictures } = feed();
    f.bitmap('a', bitmap('a1'), 0);
    f.bitmap('a', bitmap('a2'), 0);
    const held = bitmap('a3');
    f.bitmap('a', held, 0);
    f.bitmap('b', bitmap('b1'), 0);
    expect(pictures()).toEqual(['a1', 'a2', 'b1']);
    f.bitmap('a', null, 400);
    expect(held.close).toHaveBeenCalledOnce();
    f.taken('a');
    expect(pictures()).toEqual(['a1', 'a2', 'b1', null]);
  });

  it('counts each format of a source on its own: one format never replaces another one waiting (package SW)', () => {
    const { f, sent } = feed();
    f.declare([{ id: 'card', feed: 'bitmap' }]);
    const shown = () => sent.flatMap((m) => (m.type === 'sourceBitmap' ? [`${(m.bitmap as unknown as { name: string }).name}@${m.format ?? '-'}`] : []));
    for (const x of ['w1', 'w2', 'w3']) f.bitmap('card', bitmap(x), 0, 'landscape');
    const tall = bitmap('t3');
    for (const x of [bitmap('t1'), bitmap('t2'), tall]) f.bitmap('card', x, 0, 'portrait');
    // Two of each format on the way; the third of each waits, neither replaced the other.
    expect(shown()).toEqual(['w1@landscape', 'w2@landscape', 't1@portrait', 't2@portrait']);
    expect(tall.close).not.toHaveBeenCalled();
    f.taken('card', 'portrait');
    expect(shown().at(-1)).toBe('t3@portrait');
    f.taken('card', 'landscape');
    expect(shown().at(-1)).toBe('w3@landscape');
    // The newest of a format replaces only its own format's waiting picture.
    const replaced = bitmap('w4');
    const waiting = bitmap('w5');
    f.bitmap('card', replaced, 0, 'landscape');
    f.bitmap('card', waiting, 0, 'landscape');
    expect(replaced.close).toHaveBeenCalledOnce();
    // A receipt without a format (a format-less picture) frees nothing of the formats.
    f.taken('card');
    expect(shown().at(-1)).toBe('w3@landscape');
    // A format no longer painted: its waiting picture is closed, the worker drops that format and its count restarts.
    f.forgetFormat('card', 'landscape');
    expect(waiting.close).toHaveBeenCalledOnce();
    expect(sent.at(-1)).toEqual({ type: 'sourceForget', id: 'card', format: 'landscape' });
    f.bitmap('card', bitmap('w7'), 0, 'landscape');
    expect(shown().at(-1)).toBe('w7@landscape');
    // Nothing is sent for a source the worker does not know.
    const before = sent.length;
    f.forgetFormat('gone', 'portrait');
    expect(sent).toHaveLength(before);
  });

  it('closes a held-back picture when its source goes or the feed is disposed', () => {
    const { f } = feed();
    f.declare([{ id: 'a', feed: 'bitmap' }, { id: 'b', feed: 'bitmap' }]);
    for (const id of ['a', 'b']) {
      f.bitmap(id, bitmap(`${id}1`), 0);
      f.bitmap(id, bitmap(`${id}2`), 0);
    }
    const heldA = bitmap('a3');
    const heldB = bitmap('b3');
    f.bitmap('a', heldA, 0);
    f.bitmap('b', heldB, 0);
    f.declare([{ id: 'b', feed: 'bitmap' }]);
    expect(heldA.close).toHaveBeenCalledOnce();
    f.dispose();
    expect(heldB.close).toHaveBeenCalledOnce();
  });

  it('skips fallback frames while two are on the way', () => {
    vi.useFakeTimers();
    const made: { close: ReturnType<typeof vi.fn> }[] = [];
    vi.stubGlobal(
      'VideoFrame',
      class {
        close = vi.fn();
        constructor() {
          made.push(this);
        }
      },
    );
    const video = { muted: false, playsInline: false, srcObject: null as unknown, readyState: 4, videoWidth: 640, play: () => Promise.resolve() };
    vi.stubGlobal('document', { createElement: () => video });
    vi.stubGlobal('MediaStream', class {});
    vi.stubGlobal('window', { setInterval, clearInterval });
    try {
      const { f, sent } = feed();
      f.pump('cam', {} as MediaStreamTrack);
      vi.advanceTimersByTime(1000);
      const frames = () => sent.filter((m) => m.type === 'sourceFrame').length;
      expect(frames()).toBe(2);
      expect(made).toHaveLength(2);
      f.taken('cam');
      vi.advanceTimersByTime(100);
      expect(frames()).toBe(3);
      f.dispose();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
