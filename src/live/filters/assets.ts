/**
 * Files of the video filters in the Live Studio window (1.0.0 package O): the LUT tables and mask
 * pictures that switched-on filters of the show use, read from the media library and handed to the
 * current engine once (`filterLut`, `filterImage`). A new engine (another canvas, a replaced
 * worker) gets them again; files no filter uses any more are taken back from the worker.
 *
 * A LUT is parsed once (`lut.ts`) and kept while it is used (its bytes are copied for each engine);
 * a mask picture is decoded for each engine (bitmaps move to the worker). A file that cannot be read
 * is reported once and tried again when the media library changes.
 */
import { liveMediaUrl, type LiveMediaItem } from '../../ipc/api';
import { browserDeps } from '../sources/pictures';
import type { LiveStore } from '../store';
import { MAX_FILTER_SIDE } from '../engine/filters';
import { lutTexture, parseCube } from './lut';
import { filterMediaIds } from './model';

export interface FilterAssetDeps {
  /** The 3D texture of LUT file `id` of the media library. */
  lut: (id: string) => Promise<{ size: number; data: Uint8Array }>;
  /** The picture of a mask file, at most `maxSide` pixels on its longer side. */
  image: (item: LiveMediaItem, maxSide: number) => Promise<ImageBitmap>;
}

/** What takes the files (the engine). */
export interface FilterAssetSink {
  filterLut: (id: string, size: number, data: Uint8Array | null) => void;
  filterImage: (id: string, bitmap: ImageBitmap | null) => void;
}

export function browserFilterDeps(): FilterAssetDeps {
  return {
    lut: async (id) => {
      const res = await fetch(liveMediaUrl(id));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return lutTexture(parseCube(await res.text()));
    },
    image: (item, maxSide) => browserDeps().decode(item, maxSide),
  };
}

/** Why a file of a filter is missing; `id` is its media id. */
export type FilterAssetError = (e: unknown, id: string) => void;

export interface FilterAssets {
  dispose: () => void;
}

/** Keeps the current engine supplied with the files of the show's filters until disposed. */
export function startFilterAssets(store: LiveStore, onError: FilterAssetError, deps: FilterAssetDeps = browserFilterDeps()): FilterAssets {
  let engine: FilterAssetSink | null = null;
  let disposed = false;
  /** Files sent to (or on their way to) `engine`. */
  const sentLuts = new Set<string>();
  const sentMasks = new Set<string>();
  /** Parsed LUTs while some filter uses them. */
  const luts = new Map<string, Promise<{ size: number; data: Uint8Array }>>();
  /** Files that failed: not tried again until the media library changes. */
  const failed = new Set<string>();

  const fail = (e: unknown, id: string) => {
    if (failed.has(id)) return;
    failed.add(id);
    onError(e, id);
  };

  const sync = () => {
    const s = store.getState();
    const next = (s.engine as FilterAssetSink | null) ?? null;
    if (next !== engine) {
      // A new worker holds no files yet.
      engine = next;
      sentLuts.clear();
      sentMasks.clear();
    }
    const { luts: wantedLuts, masks: wantedMasks } = filterMediaIds(s.show);
    for (const id of [...luts.keys()]) if (!wantedLuts.has(id)) luts.delete(id);
    if (!engine) return;
    const to = engine;
    for (const id of [...sentLuts]) {
      if (wantedLuts.has(id)) continue;
      sentLuts.delete(id);
      to.filterLut(id, 0, null);
    }
    for (const id of [...sentMasks]) {
      if (wantedMasks.has(id)) continue;
      sentMasks.delete(id);
      to.filterImage(id, null);
    }
    for (const id of wantedLuts) {
      if (sentLuts.has(id) || failed.has(id)) continue;
      sentLuts.add(id);
      let table = luts.get(id);
      if (!table) {
        table = deps.lut(id);
        luts.set(id, table);
      }
      table.then(
        (t) => {
          if (disposed || engine !== to || !sentLuts.has(id)) return;
          to.filterLut(id, t.size, t.data.slice());
        },
        (e: unknown) => {
          luts.delete(id);
          sentLuts.delete(id);
          if (!disposed) fail(e, id);
        },
      );
    }
    const items = s.media?.items;
    // Masks need the library's metadata (size): they wait for the list.
    if (!items) return;
    for (const id of wantedMasks) {
      if (sentMasks.has(id) || failed.has(id)) continue;
      const item = items.find((m) => m.id === id && m.kind === 'image');
      if (!item) {
        fail(new Error('not in the media library'), id);
        continue;
      }
      sentMasks.add(id);
      deps.image(item, MAX_FILTER_SIDE).then(
        (bitmap) => {
          if (disposed || engine !== to || !sentMasks.has(id)) return void bitmap.close();
          to.filterImage(id, bitmap);
        },
        (e: unknown) => {
          sentMasks.delete(id);
          if (!disposed) fail(e, id);
        },
      );
    }
  };

  const unsubscribe = store.subscribe((s, prev) => {
    if (s.media !== prev.media) failed.clear();
    if (s.show.sources !== prev.show.sources || s.engine !== prev.engine || s.engineGen !== prev.engineGen || s.media !== prev.media) sync();
  });
  sync();
  return {
    dispose: () => {
      disposed = true;
      unsubscribe();
      luts.clear();
    },
  };
}
