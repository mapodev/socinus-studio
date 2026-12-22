/**
 * Pictures of the reference cards (package S7): portraits shipped with the app
 * (`/history/<id>.jpg`) and map snapshots of the media library (`livemedia:`). A card loads its
 * picture while its pages are built (`loadPicture`, async) and paints it from here
 * (`pictureOf`, synchronous: card painters draw synchronously). At most `MAX_PICTURES` are kept;
 * the one used longest ago is closed first, and a card whose picture is gone paints without it.
 */

/** A decoded picture (an `ImageBitmap` in the Live Studio). */
export type Picture = CanvasImageSource & { width: number; height: number; close?: () => void };

export const MAX_PICTURES = 12;

const pictures = new Map<string, Picture>();
const loading = new Map<string, Promise<Picture | null>>();

/** Keeps a decoded picture under its URL (the oldest is closed beyond `MAX_PICTURES`). */
export function rememberPicture(url: string, picture: Picture): void {
  pictures.delete(url);
  pictures.set(url, picture);
  while (pictures.size > MAX_PICTURES) {
    const [oldest, old] = pictures.entries().next().value as [string, Picture];
    pictures.delete(oldest);
    old.close?.();
  }
}

/** The picture of a URL, decoded once (null when it cannot be loaded). */
export function loadPicture(url: string): Promise<Picture | null> {
  const have = pictures.get(url);
  if (have) {
    rememberPicture(url, have);
    return Promise.resolve(have);
  }
  let pending = loading.get(url);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const bitmap = (await createImageBitmap(await res.blob())) as Picture;
        rememberPicture(url, bitmap);
        return bitmap;
      } catch {
        return null;
      } finally {
        loading.delete(url);
      }
    })();
    loading.set(url, pending);
  }
  return pending;
}

/** The decoded picture of a URL for painting, or null. */
export const pictureOf = (url: string | null): Picture | null => (url ? (pictures.get(url) ?? null) : null);

/** Scale and offset that make a picture cover a box (`anchorY`: 0 top, 0.5 centre). */
export function coverOf(pic: { width: number; height: number }, box: { x: number; y: number; w: number; h: number }, anchorY = 0.5) {
  const k = Math.max(box.w / Math.max(1, pic.width), box.h / Math.max(1, pic.height));
  const w = pic.width * k;
  const h = pic.height * k;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) * anchorY, w, h };
}

/** Scale and offset that fit a whole picture into a box, centred. */
export function containOf(pic: { width: number; height: number }, box: { x: number; y: number; w: number; h: number }) {
  const k = Math.min(box.w / Math.max(1, pic.width), box.h / Math.max(1, pic.height));
  const w = pic.width * k;
  const h = pic.height * k;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}
