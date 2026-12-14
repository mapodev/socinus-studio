/**
 * Previews of the passages behind a virtualised list (bookmarks, verse lists): only the rows on
 * screen are asked for, at most [`RESOLVE_BATCH`] anchors per `resolveQuotes` call, and only once
 * they rested [`SETTLE_MS`] on screen (fast scrolling sends nothing).
 *
 * An answer is kept whenever it arrives, however far the list was scrolled meanwhile; only a new
 * edition or a new `resetKey` (a new generation) drops answers still on their way. A failed call
 * frees its rows, so they are asked again when they are rendered next. Rows are remembered by id
 * and anchor, so a reordered or extended list keeps the previews it already has.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { userApi, type Anchor, type ResolvedQuote } from '../ipc/api';

/** Anchors per `resolveQuotes` call (the command accepts at most 50). */
export const RESOLVE_BATCH = 50;
/** Rows resting this long on screen are asked for. */
export const SETTLE_MS = 60;

export interface QuoteEntry {
  id: number;
  anchor: Anchor;
}

export interface QuotePreviewOptions<T extends QuoteEntry> {
  /** Any change drops every preview and every answer still on its way (besides the edition). */
  resetKey?: string;
  /** Rows that are asked for at all (default: every row). */
  wants?: (entry: T) => boolean;
  /** Answers that are shown (default: every answer). */
  keeps?: (quote: ResolvedQuote) => boolean;
  /** Called with the error of a failed call of the current generation. */
  onError?: (error: unknown) => void;
}

const entryKey = (e: QuoteEntry) => `${e.id}:${JSON.stringify(e.anchor)}`;

export function useQuotePreviews<T extends QuoteEntry>(
  list: readonly T[],
  range: readonly [number, number],
  defaultVersion: string,
  options: QuotePreviewOptions<T> = {},
): Record<number, ResolvedQuote> {
  const [previews, setPreviews] = useState<Record<number, ResolvedQuote>>({});
  const requested = useRef(new Set<string>());
  const generation = useRef(0);
  const opts = useRef(options);
  opts.current = options;
  const keys = useMemo(() => list.map(entryKey), [list]);
  const resetKey = options.resetKey ?? '';
  useEffect(() => {
    generation.current += 1;
    requested.current = new Set();
    setPreviews({});
  }, [defaultVersion, resetKey]);
  useEffect(() => {
    const { wants } = opts.current;
    const batch: { entry: T; key: string }[] = [];
    for (let i = Math.max(0, range[0]); i < Math.min(range[1], list.length) && batch.length < RESOLVE_BATCH; i++) {
      const entry = list[i]!;
      const key = keys[i]!;
      if (!requested.current.has(key) && (!wants || wants(entry))) batch.push({ entry, key });
    }
    if (batch.length === 0) return;
    const timer = window.setTimeout(() => {
      const gen = generation.current;
      const asked = requested.current;
      for (const b of batch) asked.add(b.key);
      userApi
        .resolveQuotes(
          batch.map((b) => b.entry.anchor),
          defaultVersion,
        )
        .then((qs) => {
          if (generation.current !== gen) return;
          const { keeps } = opts.current;
          setPreviews((prev) => {
            const next = { ...prev };
            batch.forEach((b, i) => {
              const q = qs[i];
              if (q && (!keeps || keeps(q))) next[b.entry.id] = q;
            });
            return next;
          });
        })
        .catch((e: unknown) => {
          if (generation.current !== gen) return;
          for (const b of batch) asked.delete(b.key);
          opts.current.onError?.(e);
        });
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
    // `list` is covered by `keys` (same identity changes); `wants` lives in a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, range, defaultVersion, resetKey]);
  return previews;
}
