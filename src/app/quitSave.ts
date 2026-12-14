/**
 * Quitting writes the last edits first: Rust holds the quit request and sends `app-will-quit`;
 * each workspace window writes what its editors still hold in their autosave debounce, waits for
 * the saves already running, and answers (`quitReady`). Rust then drains the user-db lane and ends
 * the app (`commands/quitsave.rs`).
 */
import { flushAllAutosaves, settleSaves } from './autosave';
import { inTauri, listenWillQuit, quitReady } from '../ipc/api';

/** Writes every pending edit of this window, then answers, even if a save failed. */
export async function saveForQuit(ready: () => Promise<void> = quitReady): Promise<void> {
  try {
    await flushAllAutosaves();
    await settleSaves();
  } finally {
    await ready().catch(() => undefined);
  }
}

/** Listens for `app-will-quit` in this window; returns the stop function. */
export function startQuitSave(): () => void {
  if (!inTauri()) return () => undefined;
  let alive = true;
  let stop: (() => void) | null = null;
  void listenWillQuit(() => void saveForQuit())
    .then((u) => (alive ? (stop = u) : u()))
    .catch(() => undefined);
  return () => {
    alive = false;
    stop?.();
  };
}
