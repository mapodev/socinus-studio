/**
 * Feature sources of the one box (PLAN-1.0.0 §4.2 PT1): works and their sections, dispute
 * dossiers, topic paths, reading plans, persons and places, audiobooks and their chapters (AB3).
 * Each module loads on the first query that reaches it, so its data (topic paths, persons) stays out of the start chunk
 * (`startChunk.lint.test.ts`), and its items are there from that first query on.
 */
import { registerPaletteSource, type PaletteItem, type PaletteSource } from './sources';

type Loaded = { default: (query: string, signal?: AbortSignal) => PaletteItem[] | Promise<PaletteItem[]> };

/** A source whose module is imported on first use (a failed import is retried on the next query). */
export function lazySource(load: () => Promise<Loaded>): PaletteSource {
  let mod: Promise<Loaded> | null = null;
  return async (query, signal) => {
    if (query.trim().length < 2) return [];
    mod ??= load().catch((e: unknown) => {
      mod = null;
      throw e;
    });
    const source = (await mod).default;
    if (signal?.aborted) return [];
    return source(query, signal);
  };
}

export const FEATURE_SOURCES: readonly PaletteSource[] = [
  lazySource(() => import('../../panels/library/palette')),
  lazySource(() => import('../../panels/dossier/palette')),
  lazySource(() => import('../../panels/topics/palette')),
  lazySource(() => import('../../panels/plans/palette')),
  lazySource(() => import('../../panels/persons/palette')),
  lazySource(() => import('../../panels/audiobooks/palette')),
];

for (const source of FEATURE_SOURCES) registerPaletteSource(source);
