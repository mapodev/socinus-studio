/**
 * Words the user looked up (FEATURES N13, deck source "Words looked up"): every word that stays
 * focused in a link group for a moment (word study, lexicon, a click in the reader) is recorded in
 * user.db (`trainer_lookup`, newest 500 kept; not an undo step, like the history).
 */
import { inTauri, trainerApi } from '../../ipc/api';
import { useLinks, type WordFocus } from '../../app/store';

const key = (w: WordFocus | null) => (w ? `${w.testament}:${w.strong}` : '');

/** Starts recording; returns the unsubscribe function. */
export function startLookupRecorder(delayMs = 1500): () => void {
  if (!inTauri()) return () => undefined;
  let timer: number | undefined;
  let last = '';
  const unsub = useLinks.subscribe((s, prev) => {
    const changed = (['A', 'B', 'C'] as const).map((g) => s.word[g]).find((w, i) => key(w) !== key(prev.word[(['A', 'B', 'C'] as const)[i]!]) && w);
    if (!changed || changed.strong <= 0 || key(changed) === last) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      last = key(changed);
      void trainerApi.lookupAdd(changed.testament, changed.strong).catch(() => undefined);
    }, delayMs);
  });
  return () => {
    window.clearTimeout(timer);
    unsub();
  };
}
