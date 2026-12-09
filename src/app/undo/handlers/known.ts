/** Registered panel kinds: restored panels and layouts keep only these (as on start). */
import { PANELS } from '../../../panels/registry';

let known: ReadonlySet<string> | null = null;

export function knownPanels(): ReadonlySet<string> {
  known ??= new Set(PANELS.map((p) => p.id));
  return known;
}
