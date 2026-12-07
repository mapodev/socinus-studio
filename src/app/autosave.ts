/**
 * Autosave timing for editors (FEATURES 0.7: killing the app during a note edit loses ≤ 1 s of
 * typing). A save runs `DELAY_MS` after the last change, but never later than `MAX_WAIT_MS` after
 * the first unsaved change, so continuous typing is still written every `MAX_WAIT_MS`. Pending
 * edits are also written when the window is hidden or closed (best effort).
 *
 * `MAX_WAIT_MS` stays below one second on purpose: the save itself (IPC + one SQLite commit,
 * `user::safety`) takes a few milliseconds and must fit into the budget too.
 */

export const DELAY_MS = 500;
export const MAX_WAIT_MS = 800;

export interface Autosave {
  /** Marks the content as changed and schedules a save. */
  touch: () => void;
  /** Writes pending changes now (resolves when written). */
  flush: () => Promise<void>;
  /** Drops pending changes without writing (e.g. the document was deleted). */
  cancel: () => void;
  /** Whether a change is waiting to be written. */
  pending: () => boolean;
}

interface Timers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  now: () => number;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export function createAutosave(save: () => Promise<void> | void, timers: Timers = realTimers, delay = DELAY_MS, maxWait = MAX_WAIT_MS): Autosave {
  let handle: unknown = null;
  let firstChange: number | null = null;
  let running: Promise<void> | null = null;

  const clear = () => {
    if (handle != null) timers.clear(handle);
    handle = null;
  };

  /**
   * Starts the save at once (synchronously, so it still sees the state of the moment, e.g. before
   * an editor switches documents). Saves never overlap: during a running save the next one starts
   * when it is done.
   */
  const flush = (): Promise<void> => {
    clear();
    if (firstChange == null) return running ?? Promise.resolve();
    firstChange = null;
    const prev = running;
    const run: Promise<void> = prev ? prev.catch(() => undefined).then(() => save()) : new Promise<void>((resolve) => resolve(save()));
    const tracked = run.finally(() => {
      if (running === tracked) running = null;
    });
    running = tracked;
    return tracked;
  };

  const touch = () => {
    const now = timers.now();
    if (firstChange == null) firstChange = now;
    clear();
    const wait = Math.max(0, Math.min(delay, firstChange + maxWait - now));
    handle = timers.set(() => void flush().catch(() => undefined), wait);
  };

  const cancel = () => {
    clear();
    firstChange = null;
  };

  return { touch, flush, cancel, pending: () => firstChange != null };
}

/**
 * Writes pending edits when the window is hidden (app switch, minimise, quit on macOS) or the page
 * is unloaded. Returns the function that removes the listeners.
 */
export function flushOnHide(autosave: Pick<Autosave, 'flush' | 'pending'>): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  const onHide = () => {
    if (autosave.pending()) void autosave.flush().catch(() => undefined);
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') onHide();
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onHide);
  window.addEventListener('beforeunload', onHide);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('beforeunload', onHide);
  };
}
