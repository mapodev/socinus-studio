/**
 * Quitting writes the last edits first: Rust holds the quit request and sends `app-will-quit`;
 * each workspace window writes what its editors still hold in their autosave debounce, waits for
 * the saves already running, and answers (`quitReady`). Rust then drains the user-db lane and ends
 * the app (`commands/quitsave.rs`). Closing one window runs the same save for that window
 * (`window-will-close`).
 */
import { flushAllAutosaves, settleSaves } from './autosave';
import { inTauri, listenHere, listenWillQuit, quitReady } from '../ipc/api';

/** Synchronous writers of lazily loaded modules (e.g. the slides' localStorage debounce). */
const quitFlushes = new Set<() => void>();

/**
 * Registers a writer the quit-save round runs first. Lazily loaded modules register themselves, so
 * this module needs no static import of them (they stay out of the start chunk).
 */
export function addQuitFlush(flush: () => void): () => void {
  quitFlushes.add(flush);
  return () => void quitFlushes.delete(flush);
}

/** Writes every pending edit of this window, then answers, even if a save failed. */
export async function saveForQuit(ready: () => Promise<void> = quitReady): Promise<void> {
  try {
    // Fields that save when left (verse list notes, chain member notes, heading names) get their
    // blur now: quitting or closing the window does not move the focus first.
    leaveFocusedField();
    for (const flush of quitFlushes) {
      try {
        flush();
      } catch {
        // one failed writer must not keep the others (or the answer) from running
      }
    }
    await flushAllAutosaves();
    await settleSaves();
  } finally {
    await ready().catch(() => undefined);
  }
}

function leaveFocusedField(): void {
  if (typeof document === 'undefined') return;
  const el = document.activeElement;
  if (el instanceof HTMLElement && el !== document.body) {
    try {
      el.blur();
    } catch {
      // a failing blur handler must not stop the quit round
    }
  }
}

/** Sent to this window alone before it closes (`quitsave::save_window_then` in Rust). */
export const WILL_CLOSE_EVENT = 'window-will-close';

/**
 * Listens for `app-will-quit` and for `window-will-close` (this window is closing: the page goes
 * with it) in this window; both write the pending edits and answer. Returns the stop function.
 */
export function startQuitSave(): () => void {
  if (!inTauri()) return () => undefined;
  let alive = true;
  const stops: (() => void)[] = [];
  const keep = (u: () => void) => (alive ? void stops.push(u) : u());
  void listenWillQuit(() => void saveForQuit())
    .then(keep)
    .catch(() => undefined);
  void listenHere(WILL_CLOSE_EVENT, () => void saveForQuit())
    .then(keep)
    .catch(() => undefined);
  return () => {
    alive = false;
    for (const stop of stops.splice(0)) stop();
  };
}
