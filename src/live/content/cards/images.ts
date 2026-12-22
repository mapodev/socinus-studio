/**
 * Pictures of the reference cards (package S7): portraits shipped with the app
 * (`/history/<id>.jpg`) and map snapshots of the media library (`livemedia:`). A card loads its
 * picture while its pages are built (`loadPicture`, async) and paints it from here
 * (`pictureOf`, synchronous: card painters draw synchronously). Pictures are decoded at most
 * `MAX_PICTURE_SIDE` on their longer side (no canvas is larger). At most `MAX_PICTURES` are kept;
 * the one used longest ago is closed first, never one the card on air paints (`holdPictures`).
 */

/** A decoded picture (an `ImageBitmap` in the Live Studio). */
export type Picture = CanvasImageSource & { width: number; height: number; close?: () => void };

export const MAX_PICTURES = 12;
/**
 * Longest side a picture is kept at: the longest side of the largest canvas (1080p, 1920×1080 and
 * 1080×1920). A photo of the media library decoded at full size held tens of megabytes (QA2 Live #5).
 */
export const MAX_PICTURE_SIDE = 1920;

const pictures = new Map<string, Picture>();
const loading = new Map<string, Promise<Picture | null>>();
/** URLs the card on air paints: never closed while it shows. */
let held: ReadonlySet<string> = new Set();

/** Closes the pictures used longest ago beyond `MAX_PICTURES`, skipping held ones. */
function trim(): void {
  for (const [url, picture] of pictures) {
    if (pictures.size <= MAX_PICTURES) return;
    if (held.has(url)) continue;
    pictures.delete(url);
    picture.close?.();
  }
}

/** Keeps a decoded picture under its URL (the oldest is closed beyond `MAX_PICTURES`). */
export function rememberPicture(url: string, picture: Picture): void {
  pictures.delete(url);
  pictures.set(url, picture);
  trim();
}

/**
 * The pictures of the card on air (any of `urls` that is a kept picture): they stay decoded while
 * it shows, so a repaint (a new size, style or page) never loses them (QA2 Live #5). Replaces the
 * previous set; an empty list releases them.
 */
export function holdPictures(urls: Iterable<string>): void {
  held = new Set(urls);
  trim();
}

/** A decoded picture no larger than `MAX_PICTURE_SIDE` (the full one when it is not larger, or cannot be scaled). */
async function decodePicture(blob: Blob): Promise<Picture> {
  const full = (await createImageBitmap(blob)) as Picture;
  const side = Math.max(full.width, full.height);
  if (side <= MAX_PICTURE_SIDE) return full;
  const k = MAX_PICTURE_SIDE / side;
  try {
    const small = (await createImageBitmap(full as ImageBitmap, {
      resizeWidth: Math.max(1, Math.round(full.width * k)),
      resizeHeight: Math.max(1, Math.round(full.height * k)),
      resizeQuality: 'high',
    })) as Picture;
    full.close?.();
    return small;
  } catch {
    return full;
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
        const bitmap = await decodePicture(await res.blob());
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
