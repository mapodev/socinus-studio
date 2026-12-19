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
  /**
   * The save that just ran did not write (an error other than "busy"): the edit stays pending,
   * so a reload does not replace it and the next change, a flush (closing, quitting, app undo) or
   * the window hiding tries again. No timer: a save that keeps failing is not retried in a loop.
   */
  failed: () => void;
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

  const failed = () => {
    if (firstChange == null) firstChange = timers.now();
  };

  return { touch, flush, cancel, pending: () => firstChange != null, failed };
}

/** How long after a save finished its `user-data-changed` echo is still expected. */
export const ECHO_MS = 1000;

export interface OwnEcho {
  /** A save of this editor starts (it will announce one change of its area). */
  start: () => void;
  /** The save finished; a failed one announces nothing. */
  done: (ok: boolean) => void;
  /** Whether a change event is the echo of an own save (consumes it); else the editor reloads. */
  isEcho: () => boolean;
}

/**
 * `user-data-changed` names only the area, so an editor cannot tell the echo of its own save from
 * a change elsewhere. Each own save swallows one event while it runs and up to `windowMs` after it
 * finished; every other event reloads as before. (A change elsewhere that lands exactly in that
 * window is missed by the reload, but the next save is written on top of the old `updatedAt` and
 * therefore becomes a conflict copy: nothing is overwritten.)
 */
export function createOwnEcho(now: () => number = () => Date.now(), windowMs = ECHO_MS): OwnEcho {
  let expected = 0;
  let running = 0;
  let until = 0;
  return {
    start: () => {
      expected += 1;
      running += 1;
    },
    done: (ok) => {
      running = Math.max(0, running - 1);
      if (!ok) expected = Math.max(0, expected - 1);
      until = now() + windowMs;
    },
    isEcho: () => {
      if (expected === 0) return false;
      if (running === 0 && now() > until) {
        expected = 0;
        return false;
      }
      expected -= 1;
      return true;
    },
  };
}

/** Autosaves of the mounted editors (registered by `flushOnHide`). */
const live = new Set<Pick<Autosave, 'flush' | 'pending'>>();

/**
 * Writes every pending edit now. App undo runs it first, so the last burst of typing becomes its
 * own entry ("Edit “Romans notes”") and is undone before anything older.
 */
export async function flushAllAutosaves(): Promise<void> {
  // `flush` also waits for a save that is already running.
  await Promise.all([...live].map((a) => a.flush().catch(() => undefined)));
}

const inFlight = new Set<Promise<unknown>>();

/** Registers a running save so `settleSaves` can wait for it (before an update ends the app). */
export function trackSave<T>(save: Promise<T>): Promise<T> {
  const settled = save.then(
    () => undefined,
    () => undefined,
  );
  inFlight.add(settled);
  void settled.then(() => inFlight.delete(settled));
  return save;
}

/** Resolves when every save tracked so far has finished (successfully or not). */
export async function settleSaves(): Promise<void> {
  while (inFlight.size > 0) await Promise.all([...inFlight]);
}

/**
 * Writes pending edits when the window is hidden (app switch, minimise, quit on macOS) or the page
 * is unloaded. Registers the autosave for `flushAllAutosaves`. Returns the function that removes
 * the listeners.
 */
export function flushOnHide(autosave: Pick<Autosave, 'flush' | 'pending'>): () => void {
  live.add(autosave);
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => void live.delete(autosave);
  const onHide = () => {
    if (autosave.pending()) void trackSave(autosave.flush()).catch(() => undefined);
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') onHide();
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onHide);
  window.addEventListener('beforeunload', onHide);
  return () => {
    live.delete(autosave);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('beforeunload', onHide);
  };
}
