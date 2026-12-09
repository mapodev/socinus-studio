/**
 * Multilingual passage lookup (F11; `src-tauri/src/commands/lookup.rs`): the book names of all
 * installed editions and imported Bibles for the one box, and verses of one edition at canon
 * positions (search hits and typed references shown in another edition).
 */
import { invoke } from '@tauri-apps/api/core';
import type { MappedVerse } from './reader';
import { setNativeBookNames, type NativeBookName } from '../core/bibleref/nativeNames';

export interface LookupBookName extends NativeBookName {
  lang: string;
}

export const lookupApi = {
  bookNames: () => invoke<LookupBookName[]>('lookup_book_names'),
  /** At most 60 spans and 60 verses per call; a protected edition is charged to the read guard. */
  verses: (version: string, spans: [number, number][]) => invoke<MappedVerse[]>('lookup_verses', { version, spans }),
};

/** Remembered lookups (in flight or done); the oldest goes first. */
const VERSE_CACHE_MAX = 200;
const verseCache = new Map<string, Promise<MappedVerse[]>>();

/**
 * `lookupApi.verses`, once per edition and spans: a re-render, a cancelled effect or a repeated
 * query reuses the request in flight or its result instead of fetching (and charging the read
 * guard for a protected edition) again. Failed lookups are forgotten.
 */
export function cachedVerses(version: string, spans: [number, number][]): Promise<MappedVerse[]> {
  const key = `${version}|${spans.map(([a, b]) => `${a}-${b}`).join(',')}`;
  const known = verseCache.get(key);
  if (known) return known;
  const promise = lookupApi.verses(version, spans);
  promise.catch(() => verseCache.delete(key));
  verseCache.set(key, promise);
  if (verseCache.size > VERSE_CACHE_MAX) verseCache.delete(verseCache.keys().next().value!);
  return promise;
}

const REFRESH_MS = 30_000;
let loaded: { at: number; promise: Promise<void> } | null = null;

/**
 * Loads the native book names into the parser (`nativeNames.ts`) once, and again after
 * `REFRESH_MS` (a module may have been imported meanwhile). Never throws.
 */
export function ensureNativeBookNames(now = Date.now()): Promise<void> {
  if (loaded && now - loaded.at < REFRESH_MS) return loaded.promise;
  const promise = lookupApi
    .bookNames()
    .then((rows) => setNativeBookNames(rows))
    .catch(() => undefined);
  loaded = { at: now, promise };
  return promise;
}
