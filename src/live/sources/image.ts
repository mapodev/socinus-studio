/**
 * Image sources of the Live Studio (1.0.0 package D): one picture of the media library, decoded in
 * the window (`livemedia:` protocol) at most at the largest active output side and sent to the
 * compositor once. How it sits in its box (fit, fill, stretch) is the item's layout.
 */
import type { LiveMediaItem } from '../../ipc/api';
import type { ImageSource } from '../scene/model';
import { serial, type PaintDeps, type Painter, type PaintEnv, type Sink } from './paint';

/** The library's picture behind `id`, or null (none chosen, deleted, or not a picture). */
export function pictureOf(media: ReadonlyMap<string, LiveMediaItem>, id: string | null): LiveMediaItem | null {
  const item = id ? media.get(id) : undefined;
  return item?.kind === 'image' ? item : null;
}

export function imagePainter(sink: Sink, deps: Pick<PaintDeps, 'decode'>, onError: (e: unknown, media: LiveMediaItem) => void): Painter<ImageSource> {
  let key = '';
  let want: { item: LiveMediaItem | null; maxSide: number } = { item: null, maxSide: 0 };
  let disposed = false;
  /** Bumped by every request: a decode that a newer request overtook is dropped. */
  let seq = 0;

  const paint = serial(async () => {
    const mine = seq;
    const { item, maxSide } = want;
    if (!item) return sink(null, 0);
    try {
      const bitmap = await deps.decode(item, maxSide);
      if (disposed || mine !== seq) return bitmap.close();
      sink(bitmap, 0);
    } catch (e) {
      if (!disposed && mine === seq) {
        sink(null, 0);
        onError(e, item);
      }
    }
  });

  const run = () => {
    seq += 1;
    paint();
  };

  return {
    update(source: ImageSource, env: PaintEnv) {
      const item = pictureOf(env.media, source.mediaId);
      const next = `${item?.id ?? ''}|${env.maxSide}`;
      want = { item, maxSide: env.maxSide };
      if (next === key) return;
      key = next;
      run();
    },
    repaint: run,
    dispose() {
      disposed = true;
      seq += 1;
    },
  };
}
