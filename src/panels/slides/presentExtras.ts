/**
 * Entries other modules add to the presentation menu (e.g. "Open in new session"), shown below a
 * line. Kept apart from `PresentMenu` so registering them does not load the menu at start.
 */
import type { PresentContext } from './PresentMenu';

export interface ExtraEntry {
  label: string;
  run: () => void;
}

const extraSources: ((ctx: PresentContext) => ExtraEntry[])[] = [];

/** Adds entries to the menu for every context (the function returns none where it has nothing). */
export function registerPresentExtras(fn: (ctx: PresentContext) => ExtraEntry[]): void {
  extraSources.push(fn);
}

export function extrasFor(ctx: PresentContext): ExtraEntry[] {
  return extraSources.flatMap((fn) => {
    try {
      return fn(ctx);
    } catch {
      return [];
    }
  });
}
