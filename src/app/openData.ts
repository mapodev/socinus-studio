/**
 * The open data package (ADR 0006) is checked in the background after a start with a new or
 * changed package; until then, and when it is missing or refused, the Bible runs on its own data.
 * When the check is done the Rust side emits `open-data-changed`: panels that read open data
 * (source words, cross references, lexica, study datasets) mount again and load what is there now.
 */
import { useSyncExternalStore } from 'react';
import { onOpenDataChanged } from '../ipc/api';

let epoch = 0;
const listeners = new Set<() => void>();
let started = false;

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (!started) {
    started = true;
    void onOpenDataChanged(() => {
      epoch += 1;
      listeners.forEach((l) => l());
    }).catch(() => (started = false));
  }
  return () => listeners.delete(cb);
}

/** Counts the finished checks of the open data package (0 until the first one). */
export function useOpenDataEpoch(): number {
  return useSyncExternalStore(subscribe, () => epoch);
}

/** Panels that read open data and load again once its check is done. */
export const OPEN_DATA_PANELS: ReadonlySet<string> = new Set([
  'reader', 'lexicon', 'wordstudy', 'context', 'guide', 'timeline', 'atlas', 'synopsis', 'topical', 'quotes', 'home',
]);
