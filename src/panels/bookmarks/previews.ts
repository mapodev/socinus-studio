/**
 * Previews of free Bible text for the bookmark rows on screen, at most [`RESOLVE_BATCH`] per call.
 * An answer is kept whenever it arrives, however far the list was scrolled meanwhile; only a new
 * edition (a new generation) drops answers still on their way. A failed call frees its rows, so
 * they are asked again when they are rendered next.
 */
import { useEffect, useRef, useState } from 'react';
import { userApi, type ResolvedQuote, type VersionInfo } from '../../ipc/api';
import type { BookmarkEntry } from '../../ipc/bookmarks';
import { previewable } from './nav';

/** Anchors per `resolveQuotes` call (the command accepts at most 50). */
export const RESOLVE_BATCH = 50;
/** Rows resting this long on screen are asked for (fast scrolling sends nothing). */
const SETTLE_MS = 60;

export function useBookmarkPreviews(list: readonly BookmarkEntry[], range: readonly [number, number], defaultVersion: string, versions: readonly VersionInfo[]): Record<number, ResolvedQuote> {
  const [previews, setPreviews] = useState<Record<number, ResolvedQuote>>({});
  const requested = useRef(new Set<number>());
  const generation = useRef(0);
  const listKey = list.map((b) => `${b.id}:${b.anchor.type === 'bible' ? `${b.anchor.canonFrom}-${b.anchor.canonTo}-${b.anchor.version ?? ''}` : ''}`).join(',');
  useEffect(() => {
    generation.current += 1;
    requested.current = new Set();
    setPreviews({});
  }, [defaultVersion, versions]);
  useEffect(() => {
    const batch = list
      .slice(range[0], range[1])
      .filter((b) => !requested.current.has(b.id) && previewable(b.anchor, defaultVersion, versions))
      .slice(0, RESOLVE_BATCH);
    if (batch.length === 0) return;
    const timer = window.setTimeout(() => {
      const gen = generation.current;
      for (const b of batch) requested.current.add(b.id);
      userApi
        .resolveQuotes(
          batch.map((b) => b.anchor),
          defaultVersion,
        )
        .then((qs) => {
          if (generation.current !== gen) return;
          setPreviews((prev) => {
            const next = { ...prev };
            batch.forEach((b, i) => {
              const q = qs[i];
              if (q && !q.error && !q.protected) next[b.id] = q;
            });
            return next;
          });
        })
        .catch(() => {
          if (generation.current !== gen) return;
          for (const b of batch) requested.current.delete(b.id);
        });
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, range, defaultVersion, versions]);
  return previews;
}
