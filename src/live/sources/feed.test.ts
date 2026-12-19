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
