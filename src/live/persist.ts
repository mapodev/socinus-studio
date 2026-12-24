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
 *   bitrate**; the formats panel (`ui/FormatsPanel.tsx`) edits them. The quality preset of
 *   `live.json` (`settings.config.video`) only seeds a new show (`createLiveStore`, the migration
 *   of 0.4.x settings, and "New" in the scene collection panel).
 */
import { createAutosave, flushOnHide, trackSave } from '../app/autosave';
import { liveApi, type LiveShowMeta } from '../ipc/api';
import { videoSettings } from './encode';
import { checkShow, defaultShow, newId, type LiveShow } from './scene/model';
import type { LiveShowFile, LiveStore } from './store';

export const AUTOSAVE_DELAY_MS = 1000;
export const AUTOSAVE_MAX_WAIT_MS = 5000;

export interface PersistHooks {
  /** A load or save failed (once per run of failures; a success ends the run). */
  failed: (e: unknown) => void;
  /** The last show was written by a newer app: it stays untouched and a new show was started. */
  newerShow?: (meta: LiveShowMeta) => void;
  saved?: (meta: LiveShowMeta) => void;
  /**
   * The current show has changes that could not be saved and another one is about to open: true =
   * open it and lose them. Without this hook the current show stays.
   */
  loseChanges?: () => Promise<boolean>;
  /** What `checkShow` repaired in a loaded show (English, for the log). */
  repaired?: (repairs: string[]) => void;
}

export interface ShowPersistence {
  /** Resolves when the show of the last session is loaded (or a new one was started). */
  ready: Promise<void>;
  /** Writes pending changes now. */
  flush: () => Promise<void>;
  /** Switches to a saved show; pending changes of the current one are written first (`loseChanges` when they cannot be). */
  open: (id: string) => Promise<void>;
  /** Starts a new show (from the quality preset, or `show`, e.g. a template), saved at once under `name`. */
  create: (name: string, show?: LiveShow) => Promise<void>;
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
        // Still unsaved: closing, hiding, switching and the next change try again.
        autosave.failed();
        failed(e);
        throw e;
      }
    },
    undefined,
    timing.delay,
    timing.maxWait,
  );
  const stopHideFlush = flushOnHide(autosave);

  /** Puts a show from disk into the store. */
  const apply = (show: LiveShow, file: LiveShowFile) => {
    applying = true;
    try {
      store.setState({ show, showFile: file });
    } finally {
      applying = false;
    }
  };

  const unsubscribe = store.subscribe((s, prev) => {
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

  /** Before another show replaces the current one: its changes are written, or the user gives them up. */
  const mayReplace = async (): Promise<boolean> => {
    try {
      await autosave.flush();
      return true;
    } catch {
      if (!(await hooks.loseChanges?.())) return false;
      autosave.cancel();
      return true;
    }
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
  let steps = 0;
  const step = (run: () => Promise<void>): Promise<void> => {
    steps++;
    store.setState({ showLoading: true });
    const next = queue.then(async () => {
      if (disposed) return;
      try {
        await run();
      } catch (e) {
        failed(e);
      } finally {
        // A disposed persistence leaves the flag to the one that follows it.
        if (--steps === 0 && !disposed) store.setState({ showLoading: false });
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
        if (await mayReplace()) await load(id);
      }),
    create: (name, show) =>
      step(async () => {
        if (await mayReplace()) await startNew(show ?? freshShow(), name);
      }),
    duplicate: (name) =>
      step(async () => {
        // The copy takes the changes along, also those that could not be saved.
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
