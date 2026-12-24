/**
 * Work quotes on air (docs/livestream/PLAN.md §13.4, package S3): a quote entry holds only its
 * reference; its text comes through the guard (`live_quote`, `ExportKind::Stream`) when it is
 * taken. The grant is kept in the Live Studio window's memory per reference, so paging, a re-take
 * or a recording does not charge again. Never written anywhere: not into the show, the run sheet,
 * the bridge state, a log, `localStorage` or a session-log mark.
 */
import { liveApi, type LiveDossier, type LiveQuote } from '../../ipc/api';
import type { QuoteRef } from './cards';

/** References kept per window; the oldest grant is forgotten first (a re-take of it charges again). */
export const MAX_CACHED_QUOTES = 64;

export type QuoteFetch = (workId: number, blockId: number, start: number | null, end: number | null) => Promise<LiveQuote>;

export interface QuoteCache {
  /** The quote of a reference: charged once per window session, then from memory. */
  get: (ref: QuoteRef) => Promise<LiveQuote>;
  /** Forgets every grant (the window closes). */
  clear: () => void;
}

const keyOf = (r: QuoteRef) => `${r.workId}:${r.blockId}:${r.start ?? ''}:${r.end ?? ''}`;

export function quoteCache(fetch: QuoteFetch = liveApi.quote, max = MAX_CACHED_QUOTES): QuoteCache {
  const grants = new Map<string, Promise<LiveQuote>>();
  return {
    get(ref) {
      const key = keyOf(ref);
      const known = grants.get(key);
      if (known) {
        // Most recently used last.
        grants.delete(key);
        grants.set(key, known);
        return known;
      }
      const p = fetch(ref.workId, ref.blockId, ref.start, ref.end);
      grants.set(key, p);
      // A refusal is not kept: the next take asks the guard again.
      p.catch(() => grants.get(key) === p && grants.delete(key));
      while (grants.size > max) grants.delete(grants.keys().next().value as string);
      return p;
    },
    clear() {
      grants.clear();
    },
  };
}

const windowQuotes = new WeakMap<object, QuoteCache>();

/**
 * The quote cache of a Live Studio window, shared by the run sheet's takes and the slide source
 * (package S5), so a quote slide shown both ways charges the guard once. `make` builds it the first
 * time (tests pass one with their own fetch).
 */
export function quoteCacheOf(live: object, make: () => QuoteCache = () => quoteCache()): QuoteCache {
  let cache = windowQuotes.get(live);
  if (!cache) windowQuotes.set(live, (cache = make()));
  return cache;
}

/** Dossiers kept per window (the oldest grant is forgotten first). */
export const MAX_CACHED_DOSSIERS = 32;

export type DossierFetch = (id: string, lang: string) => Promise<LiveDossier>;

export interface DossierCache {
  /** A dossier with its excerpt: charged once per window session and language, then from memory. */
  get: (id: string, lang: string) => Promise<LiveDossier>;
  clear: () => void;
}

/**
 * Dossier excerpts on air (owner decision O9, package S4), kept like quote grants: in the window's
 * memory only, a refusal not kept, never written anywhere.
 */
export function dossierCache(fetch: DossierFetch = liveApi.dossier, max = MAX_CACHED_DOSSIERS): DossierCache {
  const grants = new Map<string, Promise<LiveDossier>>();
  return {
    get(id, lang) {
      const key = `${id}\u001f${lang}`;
      const known = grants.get(key);
      if (known) {
        grants.delete(key);
        grants.set(key, known);
        return known;
      }
      const p = fetch(id, lang);
      grants.set(key, p);
      p.catch(() => grants.get(key) === p && grants.delete(key));
      while (grants.size > max) grants.delete(grants.keys().next().value as string);
      return p;
    },
    clear() {
      grants.clear();
    },
  };
}
