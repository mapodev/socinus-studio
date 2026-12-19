/**
 * Saving and loading the show of the Live Studio (1.0.0 package C, docs/livestream/SHOWS.md).
 *
 * - On start the show of the last session is loaded (Rust remembers it) and checked with
 *   `checkShow`; without one (first start, or the last one was written by a newer app or is
 *   damaged) the window's current show is saved as a new one.
 * - Every change of `store.show` is saved `AUTOSAVE_DELAY_MS` after the last change, at the
 *   latest `AUTOSAVE_MAX_WAIT_MS` after the first unsaved one, and when the window is hidden or
 *   closed. Rust checks the show again and writes it through a temporary file (crash-safe).
 * - **The show's canvas formats are the one source of truth for picture sizes, frame rate and
 *   bitrate.** The quality preset of `live.json` (`settings.config.video`, still chosen in the
 *   destination panel until the formats panel of package M replaces it) only seeds a new show
 *   (`createLiveStore`, the migration of 0.4.x settings) and, when changed, is applied to every
 *   format of the show (`withQuality`). When a loaded show matches a preset, the store's preset
 *   follows the show (in memory), so panels that still read the preset agree with it.
 */
import { createAutosave, flushOnHide, trackSave } from '../app/autosave';
import { liveApi, type LiveShowMeta, type LiveVideoPreset } from '../ipc/api';
import { videoSettings } from './encode';
import { checkShow, defaultShow, newId, orientationOf, scaledOutput, type CanvasFormat, type LiveShow } from './scene/model';
import type { LiveShowFile, LiveStore } from './store';

export const AUTOSAVE_DELAY_MS = 1000;
export const AUTOSAVE_MAX_WAIT_MS = 5000;

const PRESETS: readonly LiveVideoPreset[] = ['720p30', '1080p30'];

/** Output size, frame rate and bitrate of `format` under a quality preset (base unchanged). */
function presetOf(format: CanvasFormat, preset: LiveVideoPreset): Pick<CanvasFormat, 'output' | 'fps' | 'videoKbps'> {
  const v = videoSettings(preset, orientationOf(format.base) === 'portrait' ? 'portrait' : 'landscape');
  return { output: scaledOutput(format.base, Math.min(v.width, v.height)), fps: v.fps, videoKbps: v.kbps };
}

/** The quality preset every format of the show matches, or null (custom settings). */
export function qualityOf(show: LiveShow): LiveVideoPreset | null {
  return (
    PRESETS.find((p) =>
      show.formats.every((f) => {
        const t = presetOf(f, p);
        return f.output.w === t.output.w && f.output.h === t.output.h && f.fps === t.fps && f.videoKbps === t.videoKbps;
      }),
    ) ?? null
  );
}

/**
 * The show with a quality preset applied to every format: output size (shorter side 720 or
 * 1080, the base's aspect), frame rate and bitrate. The base (the editor's coordinate system)
 * stays, so layouts and text sizes keep their look. Unchanged shows are returned as they are.
 */
export function withQuality(show: LiveShow, preset: LiveVideoPreset): LiveShow {
  if (qualityOf(show) === preset) return show;
  return { ...show, formats: show.formats.map((f) => ({ ...f, ...presetOf(f, preset) })) };
}

export interface PersistHooks {
  /** A load or save failed (once per run of failures; a success ends the run). */
  failed: (e: unknown) => void;
  /** The last show was written by a newer app: it stays untouched and a new show was started. */
  newerShow?: (meta: LiveShowMeta) => void;
  saved?: (meta: LiveShowMeta) => void;
  /** What `checkShow` repaired in a loaded show (English, for the log). */
  repaired?: (repairs: string[]) => void;
}

export interface ShowPersistence {
  /** Resolves when the show of the last session is loaded (or a new one was started). */
  ready: Promise<void>;
  /** Writes pending changes now. */
  flush: () => Promise<void>;
  /** Switches to a saved show; pending changes of the current one are written first. */
  open: (id: string) => Promise<void>;
  /** Starts a new show from the quality preset, saved at once under `name`. */
  create: (name: string) => Promise<void>;
  /** Saves a copy of the current show under `name` and switches to it. */
  duplicate: (name: string) => Promise<void>;
  rename: (name: string) => Promise<void>;
  /** Deletes a saved show; for the current one the newest other opens (or a new one starts). */
  remove: (id: string) => Promise<void>;
  /** Stops autosaving; pending changes are written (best effort). */
  dispose: () => void;
}

export interface PersistTiming {
  delay: number;
  maxWait: number;
}

/** Loads the last show into `store` and keeps saving it (see the file comment). */
export function startShowPersistence(store: LiveStore, hooks: PersistHooks, timing: PersistTiming = { delay: AUTOSAVE_DELAY_MS, maxWait: AUTOSAVE_MAX_WAIT_MS }): ShowPersistence {
  let disposed = false;
  /** Set while the show is replaced from disk: that is no change to save. */
  let applying = false;
  let failing = false;

  const failed = (e: unknown) => {
    if (failing || disposed) return;
    failing = true;
    hooks.failed(e);
  };
  const succeeded = () => {
    failing = false;
  };

  const autosave = createAutosave(
    async () => {
      const { showFile, show } = store.getState();
      if (!showFile) return;
      try {
        const meta = await liveApi.showSave(showFile.id, show);
        succeeded();
        hooks.saved?.(meta);
      } catch (e) {
        failed(e);
        throw e;
      }
    },
    undefined,
    timing.delay,
    timing.maxWait,
  );
  const stopHideFlush = flushOnHide(autosave);

  /** Puts a show from disk into the store; the preset follows a show that matches one. */
  const apply = (show: LiveShow, file: LiveShowFile) => {
    applying = true;
    try {
      const { settings } = store.getState();
      const quality = qualityOf(show);
      const follow = quality !== null && quality !== settings.config.video;
      store.setState({ show, showFile: file, ...(follow ? { settings: { ...settings, config: { ...settings.config, video: quality } } } : {}) });
    } finally {
      applying = false;
    }
  };

  const unsubscribe = store.subscribe((s, prev) => {
    if (s.settings.config.video !== prev.settings.config.video) {
      const next = withQuality(s.show, s.settings.config.video);
      // Re-enters this listener with the new show, which schedules the save.
      if (next !== s.show) return store.setState({ show: next });
    }
    if (s.show !== prev.show && s.showFile && !applying) autosave.touch();
  });

  /** Saves `show` as a new show and makes it the current one. */
  const startNew = async (show: LiveShow, name: string) => {
    const id = newId();
    const meta = await liveApi.showSave(id, show, name);
    if (disposed) return;
    succeeded();
    apply(show, { id, name: meta.name });
  };

  const freshShow = (): LiveShow => {
    const preset = store.getState().settings.config.video;
    return defaultShow(videoSettings(preset), videoSettings(preset, 'portrait'));
  };

  /** Loads a saved show; false when it is read-only (newer app) or no show at all. */
  const load = async (id: string | null): Promise<boolean> => {
    const loaded = await liveApi.showLoad(id);
    if (disposed || !loaded) return false;
    if (loaded.readOnly) {
      hooks.newerShow?.(loaded);
      return false;
    }
    const checked = checkShow(loaded.show);
    if (!checked.ok) {
      if (checked.reason === 'newerSchema') hooks.newerShow?.(loaded);
      else failed(new Error('[live] show: damaged file: not a show'));
      return false;
    }
    const repairs = [...loaded.repairs, ...checked.repairs];
    if (repairs.length > 0) hooks.repaired?.(repairs);
    apply(checked.show, { id: loaded.id, name: loaded.name });
    return true;
  };

  // One step at a time: a second click waits for the first.
  let queue: Promise<void> = Promise.resolve();
  const step = (run: () => Promise<void>): Promise<void> => {
    const next = queue.then(async () => {
      if (disposed) return;
      try {
        await run();
      } catch (e) {
        failed(e);
      }
    });
    queue = next;
    return next;
  };

  const ready = step(async () => {
    let opened = false;
    try {
      opened = await load(null);
    } catch (e) {
      // A damaged last show stays on disk; this session starts a new one.
      failed(e);
    }
    // First start (the migration of 0.4.x settings: the default show from the preset of
    // `live.json`), or the last show cannot be used: the window's show becomes a new one.
    if (!opened && !disposed) await startNew(store.getState().show, '');
  });

  return {
    ready,
    flush: () => autosave.flush().catch(() => undefined),
    open: (id) =>
      step(async () => {
        await autosave.flush().catch(() => undefined);
        await load(id);
      }),
    create: (name) =>
      step(async () => {
        await autosave.flush().catch(() => undefined);
        await startNew(freshShow(), name);
      }),
    duplicate: (name) =>
      step(async () => {
        await autosave.flush().catch(() => undefined);
        await startNew(store.getState().show, name);
      }),
    rename: (name) =>
      step(async () => {
        const file = store.getState().showFile;
        if (!file) return;
        const meta = await liveApi.showRename(file.id, name);
        if (store.getState().showFile?.id === file.id) store.setState({ showFile: { id: file.id, name: meta.name } });
      }),
    remove: (id) =>
      step(async () => {
        const current = store.getState().showFile?.id === id;
        if (current) autosave.cancel();
        await liveApi.showDelete(id);
        if (!current) return;
        const next = (await liveApi.showList()).find((m) => m.id !== id && !m.readOnly);
        if (!(next && (await load(next.id)))) await startNew(freshShow(), '');
      }),
    dispose: () => {
      if (disposed) return;
      unsubscribe();
      stopHideFlush();
      if (autosave.pending()) void trackSave(autosave.flush()).catch(() => undefined);
      disposed = true;
    },
  };
}

/** Lists the media library into the store. */
export async function loadMedia(store: LiveStore): Promise<void> {
  store.setState({ media: await liveApi.mediaList() });
}
