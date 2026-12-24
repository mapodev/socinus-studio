/**
 * Changes of the saved live settings of a studio (`LiveState.settings`), one after another. Each is
 * made from the settings the one before left, so two quick ones (a server typed, then a click on
 * the next control) never write each other's old values back, and an earlier answer never replaces
 * a later one. Stream keys go the same way: a key is bound to the server saved before it.
 */
import { liveApi, type LiveConfig, type LiveSettings } from '../ipc/api';
import type { LiveStore } from './store';

const last = new WeakMap<LiveStore, Promise<unknown>>();

/** Runs `run` when the changes before it are done (a failed one does not hold back the next). */
export function inOrder<T>(store: LiveStore, run: () => Promise<T>): Promise<T> {
  const next = (last.get(store) ?? Promise.resolve()).then(run);
  last.set(
    store,
    next.catch(() => undefined),
  );
  return next;
}

/** Saves `change` of the settings as they are by then; the same object back = nothing to save. */
export function changeConfig(store: LiveStore, change: (config: LiveConfig) => LiveConfig): Promise<LiveSettings> {
  return inOrder(store, async () => {
    const { settings } = store.getState();
    const next = change(settings.config);
    if (next === settings.config) return settings;
    const saved = await liveApi.setSettings(next);
    store.setState({ settings: saved });
    return saved;
  });
}
