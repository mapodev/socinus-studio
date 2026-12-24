/**
 * Slideshow sources of the Live Studio (1.0.0 package D): pictures of the media library one after
 * the other, every `intervalS` seconds while the slideshow's scene is on air, in order or shuffled
 * (a new order every round, never the same picture twice in a row), faded or cut, once or looped.
 *
 * Memory: only the picture on air is in the compositor, and at most one more (the next) is decoded
 * here ahead of time, whatever the number of slides (`MAX_MEDIA_IDS`). Pictures removed from the
 * library are skipped.
 */
import type { LiveMediaItem } from '../../ipc/api';
import type { SlideshowSource } from '../scene/model';
import { pictureOf } from './image';
import { serial, type PaintDeps, type Painter, type PaintEnv, type Sink } from './paint';

/** Random order of `n` slides; with `avoidFirst` (the slide just shown) it never comes first when n > 1. */
export function shuffled(n: number, random: () => number, avoidFirst: number | null = null): number[] {
  const out = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  if (avoidFirst !== null && n > 1 && out[0] === avoidFirst) [out[0], out[1]] = [out[1]!, out[0]!];
  return out;
}

/** Position and play order of a slideshow (pure: `next` and `prev` return new states). */
export interface SlideState {
  /** Indexes into the slide list, in play order. */
  order: number[];
  /** Position in `order` of the slide shown. */
  pos: number;
}

export function firstState(n: number, shuffle: boolean, random: () => number): SlideState {
  return { order: shuffle ? shuffled(n, random) : Array.from({ length: n }, (_, i) => i), pos: 0 };
}

/** The state one slide on, or null at the end of a slideshow that does not loop. */
export function nextState(s: SlideState, shuffle: boolean, loop: boolean, random: () => number): SlideState | null {
  if (s.order.length === 0) return null;
  if (s.pos + 1 < s.order.length) return { order: s.order, pos: s.pos + 1 };
  if (!loop) return null;
  return shuffle ? { order: shuffled(s.order.length, random, s.order[s.pos]!), pos: 0 } : { order: s.order, pos: 0 };
}

/** The state one slide back (wraps around to the end of the round). */
export function prevState(s: SlideState): SlideState {
  if (s.order.length === 0) return s;
  return { order: s.order, pos: (s.pos - 1 + s.order.length) % s.order.length };
}

export interface SlideshowPainter extends Painter<SlideshowSource> {
  /** Next or previous picture now (the interval starts again). */
  step(delta: 1 | -1): void;
}

interface Want {
  slides: LiveMediaItem[];
  source: SlideshowSource;
  maxSide: number;
  onAir: boolean;
}

export function slideshowPainter(sink: Sink, deps: Pick<PaintDeps, 'decode' | 'random'>, onError: (e: unknown, media: LiveMediaItem) => void): SlideshowPainter {
  let want: Want | null = null;
  let listKey = '';
  let state: SlideState = { order: [], pos: 0 };
  /** The state after `state` (drawn once, so the picture decoded ahead is the one that comes). */
  let upcoming: SlideState | null | undefined;
  /** Media id on air ('' = nothing). */
  let shown = '';
  /** Fade of the next picture sent (0 for the first one). */
  let fade = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerKey = '';
  /** The next picture, decoded ahead of time. */
  let ahead: { id: string; maxSide: number; bitmap: Promise<ImageBitmap | null> } | null = null;
  let disposed = false;
  let seq = 0;

  const slideAt = (s: SlideState | null | undefined): LiveMediaItem | null => (want && s ? (want.slides[s.order[s.pos] ?? -1] ?? null) : null);
  const setState = (s: SlideState) => {
    state = s;
    upcoming = undefined;
  };
  const peek = (): SlideState | null => {
    if (upcoming === undefined) upcoming = want ? nextState(state, want.source.order === 'shuffle', want.source.loop, deps.random) : null;
    return upcoming;
  };

  const decode = (item: LiveMediaItem, maxSide: number): Promise<ImageBitmap | null> =>
    deps.decode(item, maxSide).catch((e: unknown) => {
      if (!disposed) onError(e, item);
      return null;
    });

  const dropAhead = () => {
    void ahead?.bitmap.then((b) => b?.close());
    ahead = null;
  };

  /** Decodes the coming picture ahead of time while on air (none at the end of a slideshow that stops there). */
  const prefetch = () => {
    if (!want?.onAir) return;
    const item = slideAt(peek());
    if (!item || item.id === shown || (ahead?.id === item.id && ahead.maxSide === want.maxSide)) return;
    dropAhead();
    ahead = { id: item.id, maxSide: want.maxSide, bitmap: decode(item, want.maxSide) };
  };

  const draw = serial(async () => {
    const mine = seq;
    const item = slideAt(state);
    const maxSide = want?.maxSide ?? 0;
    if (!item) {
      shown = '';
      return sink(null, 0);
    }
    let bitmap: ImageBitmap | null;
    if (ahead?.id === item.id && ahead.maxSide === maxSide) {
      const p = ahead.bitmap;
      ahead = null;
      bitmap = await p;
    } else {
      bitmap = await decode(item, maxSide);
    }
    if (disposed || mine !== seq) return void bitmap?.close();
    shown = item.id;
    sink(bitmap, fade);
    fade = want?.source.transition === 'fade' ? want.source.transitionMs : 0;
    prefetch();
  });

  /** Paints the current slide; a paint still decoding an older one drops its picture. */
  const paint = () => {
    seq += 1;
    draw();
  };

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    timerKey = '';
  };

  /** Arms the interval while on air with a picture to go to; `restart` starts it over. */
  const arm = (restart: boolean) => {
    const w = want;
    const key = w && w.onAir && w.slides.length > 1 && peek() ? String(w.source.intervalS) : '';
    if (!restart && key === timerKey) return;
    stopTimer();
    if (!key || !w) return;
    timerKey = key;
    timer = setTimeout(() => {
      timer = null;
      timerKey = '';
      const next = peek();
      if (next) go(next);
    }, w.source.intervalS * 1000);
  };

  const go = (next: SlideState) => {
    setState(next);
    paint();
    arm(true);
  };

  return {
    update(source: SlideshowSource, env: PaintEnv) {
      const slides = source.mediaIds.map((id) => pictureOf(env.media, id)).filter((x): x is LiveMediaItem => x !== null);
      const nextListKey = `${slides.map((s) => s.id).join(',')}|${source.order}`;
      const before = want;
      want = { slides, source, maxSide: env.maxSide, onAir: env.onAir };
      if (!before || before.source.loop !== source.loop) upcoming = undefined;
      if (nextListKey !== listKey) {
        // A new list or order: the picture on air stays where it is still in the list.
        listKey = nextListKey;
        const first = firstState(slides.length, source.order === 'shuffle', deps.random);
        const keep = first.order.indexOf(slides.findIndex((s) => s.id === shown));
        setState(keep >= 0 ? { order: first.order, pos: keep } : first);
        dropAhead();
        if (!before || slideAt(state)?.id !== shown) paint();
        else prefetch();
      } else if (before && before.maxSide !== env.maxSide) {
        dropAhead();
        paint();
      } else if (before && !before.onAir && env.onAir) {
        prefetch();
      }
      arm(false);
    },
    repaint() {
      shown = '';
      fade = 0;
      paint();
    },
    step(delta) {
      if (!want || disposed || want.slides.length === 0) return;
      // By hand the slideshow goes round even when it does not loop.
      const next = delta > 0 ? (peek() ?? { order: state.order, pos: 0 }) : prevState(state);
      go(next);
    },
    dispose() {
      disposed = true;
      seq += 1;
      stopTimer();
      dropAhead();
      want = null;
    },
  };
}
