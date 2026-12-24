/** Image and slideshow sources (package D): order, timing, transitions, memory and errors. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaItem } from '../../ipc/api';
import type { ImageSource, SlideshowSource } from '../scene/model';
import { imagePainter, pictureOf } from './image';
import { firstState, nextState, prevState, shuffled, slideshowPainter } from './slideshow';
import { env, fakeDecoder, flush, picture, type FakeBitmap } from './testFakes';

const lib = (...items: LiveMediaItem[]) => new Map(items.map((m) => [m.id, m]));

/** Random numbers from a fixed list (then 0). */
const seq =
  (...xs: number[]) =>
  () =>
    xs.shift() ?? 0;

describe('slide order', () => {
  it('shuffles every slide once and never repeats the last one first', () => {
    for (let k = 0; k < 50; k++) {
      const r = Math.random;
      const order = shuffled(5, r, 3);
      expect([...order].sort()).toEqual([0, 1, 2, 3, 4]);
      expect(order[0]).not.toBe(3);
    }
    expect(shuffled(1, Math.random, 0)).toEqual([0]);
  });

  it('goes on, loops, stops at the end, and goes back round', () => {
    const s = firstState(3, false, Math.random);
    expect(s).toEqual({ order: [0, 1, 2], pos: 0 });
    const end = { order: [0, 1, 2], pos: 2 };
    expect(nextState(s, false, false, Math.random)).toEqual({ order: [0, 1, 2], pos: 1 });
    expect(nextState(end, false, false, Math.random)).toBeNull();
    expect(nextState(end, false, true, Math.random)).toEqual({ order: [0, 1, 2], pos: 0 });
    const reshuffled = nextState(end, true, true, seq(0, 0))!;
    expect(reshuffled.pos).toBe(0);
    expect(reshuffled.order[0]).not.toBe(2);
    expect(prevState(s)).toEqual({ order: [0, 1, 2], pos: 2 });
    expect(nextState({ order: [], pos: 0 }, false, true, Math.random)).toBeNull();
  });
});

describe('image painter', () => {
  it('decodes the chosen picture once at the output size; a newer choice wins over a slower decode', async () => {
    const d = fakeDecoder();
    const sent: [FakeBitmap | null, number][] = [];
    const errors: unknown[] = [];
    const p = imagePainter((b, f) => void sent.push([b as unknown as FakeBitmap, f]), { decode: d.decode }, (e) => errors.push(e));
    const media = lib(picture('a'), picture('b'));
    const src = (mediaId: string | null): ImageSource => ({ id: 'i', kind: 'image', name: '', mediaId });
    p.update(src('a'), env({ media, maxSide: 1280 }));
    p.update(src('a'), env({ media, maxSide: 1280 }));
    expect(d.pending.map((x) => [x.item.id, x.maxSide])).toEqual([['a', 1280]]);
    p.update(src('b'), env({ media, maxSide: 1280 }));
    d.resolveAll();
    await flush();
    d.resolveAll();
    await flush();
    expect(sent.map(([b]) => b?.tag)).toEqual(['b']);
    expect(d.decoded.find((b) => b.tag === 'a')!.closed).toBe(true);
    // Deleted from the library or none chosen: empty.
    p.update(src('b'), env({ media: lib(picture('a')), maxSide: 1280 }));
    await flush();
    expect(sent.at(-1)![0]).toBeNull();
    expect(pictureOf(media, null)).toBeNull();
    expect(pictureOf(lib(picture('v', { kind: 'video' })), 'v')).toBeNull();
    expect(errors).toEqual([]);
  });

  it('reports a picture that cannot be decoded and shows nothing', async () => {
    const d = fakeDecoder();
    d.failing.add('a');
    const sent: (FakeBitmap | null)[] = [];
    const errors: string[] = [];
    const p = imagePainter((b) => void sent.push(b as unknown as FakeBitmap), { decode: d.decode }, (_e, m) => errors.push(m.id));
    p.update({ id: 'i', kind: 'image', name: '', mediaId: 'a' }, env({ media: lib(picture('a')) }));
    await flush();
    expect(errors).toEqual(['a']);
    expect(sent).toEqual([null]);
  });
});

describe('slideshow painter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const show = (patch: Partial<SlideshowSource> = {}): SlideshowSource => ({
    id: 's',
    kind: 'slideshow',
    name: '',
    mediaIds: ['a', 'b', 'c'],
    intervalS: 5,
    loop: true,
    order: 'sequence',
    transition: 'fade',
    transitionMs: 700,
    ...patch,
  });
  const media = lib(picture('a'), picture('b'), picture('c'));

  function setup() {
    const d = fakeDecoder();
    const sent: { tag: string | null; fade: number }[] = [];
    const errors: string[] = [];
    const p = slideshowPainter((b, fade) => void sent.push({ tag: (b as unknown as FakeBitmap | null)?.tag ?? null, fade }), { decode: d.decode, random: () => 0.5 }, (_e, m) => errors.push(m.id));
    /** Lets decodes answer and painting finish. */
    const settle = async () => {
      for (let i = 0; i < 4; i++) {
        d.resolveAll();
        await flush();
      }
    };
    return { d, sent, errors, p, settle };
  }

  it('shows the first picture at once, then one every interval while on air, faded after the first', async () => {
    const { sent, p, settle } = setup();
    p.update(show(), env({ media }));
    await settle();
    expect(sent).toEqual([{ tag: 'a', fade: 0 }]);
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(sent.map((s) => s.tag)).toEqual(['a', 'b', 'c', 'a']);
    expect(sent.slice(1).every((s) => s.fade === 700)).toBe(true);
  });

  it('decodes at most one picture ahead and only on air', async () => {
    const { d, p, settle } = setup();
    p.update(show(), env({ media, onAir: false }));
    await settle();
    expect(d.decoded.map((b) => b.tag)).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(d.pending).toHaveLength(0);
    p.update(show(), env({ media, onAir: true }));
    await flush();
    expect(d.pending.map((x) => x.item.id)).toEqual(['b']);
  });

  it('stops at the last picture without loop, cuts with the cut transition, skips deleted pictures', async () => {
    const { sent, p, settle } = setup();
    p.update(show({ loop: false, transition: 'cut', mediaIds: ['a', 'gone', 'b'] }), env({ media }));
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    await vi.advanceTimersByTimeAsync(20_000);
    await settle();
    expect(sent).toEqual([
      { tag: 'a', fade: 0 },
      { tag: 'b', fade: 0 },
    ]);
  });

  it('steps by hand (also round from the end) and restarts the interval', async () => {
    const { sent, p, settle } = setup();
    p.update(show({ loop: false, mediaIds: ['a', 'b'] }), env({ media }));
    await settle();
    p.step(1);
    await settle();
    p.step(1);
    await settle();
    p.step(-1);
    await settle();
    expect(sent.map((s) => s.tag)).toEqual(['a', 'b', 'a', 'b']);
  });

  it('keeps the picture on air when the list changes around it, and empties when none is left', async () => {
    const { sent, p, settle } = setup();
    p.update(show(), env({ media }));
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(sent.at(-1)!.tag).toBe('b');
    p.update(show({ mediaIds: ['c', 'b'] }), env({ media }));
    await settle();
    expect(sent.at(-1)!.tag).toBe('b');
    p.update(show({ mediaIds: [] }), env({ media }));
    await settle();
    expect(sent.at(-1)!.tag).toBeNull();
  });

  it('shows each picture of a shuffled round once', async () => {
    const { sent, p, settle } = setup();
    p.update(show({ order: 'shuffle', mediaIds: ['a', 'b', 'c'] }), env({ media }));
    await settle();
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(5000);
      await settle();
    }
    expect(new Set(sent.map((s) => s.tag))).toEqual(new Set(['a', 'b', 'c']));
  });

  it('reports a broken picture and stops its timer on dispose', async () => {
    const { d, sent, errors, p, settle } = setup();
    d.failing.add('b');
    p.update(show({ mediaIds: ['a', 'b'] }), env({ media }));
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(errors).toContain('b');
    p.dispose();
    const n = sent.length;
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(sent.length).toBe(n);
  });
});
