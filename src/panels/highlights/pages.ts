/**
 * Pages of the highlights list (V030-PLAN F2): the first page for a new filter, one further page per
 * `loadMore` (appended, earlier pages are not fetched again) and, after `user-data-changed`, one
 * reload of as many rows as were loaded: coalesced over a burst of changes, and in a hidden dock tab
 * only once it is shown again (`useChangeReload`). A newer load stops older ones between pages
 * (generation counter), and `loadMore` does nothing while a load runs or everything is loaded.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { HIGHLIGHTS_PAGE, highlightsApi, type HighlightFilter, type HighlightRow } from '../../ipc/highlights';
import { LIST_DELAY_MS, useChangeReload } from '../../app/userData';

export interface HighlightPages {
  rows: HighlightRow[];
  /** All highlights matching the filter; `null` before the first page. */
  total: number | null;
  error: unknown;
  /** Loads the next page (stable identity, safe to call repeatedly). */
  loadMore: () => void;
}

interface Data {
  rows: HighlightRow[];
  total: number | null;
  error: unknown;
}

/** `visible`: false while the panel sits in a hidden dock tab (changes then wait until it is shown). */
export function useHighlightPages(filter: HighlightFilter, enabled: boolean, visible = true): HighlightPages {
  const key = JSON.stringify(filter);
  // The data lives in a ref (read synchronously by `loadMore`); `publish` re-renders.
  const data = useRef<Data>({ rows: [], total: null, error: null });
  const [, setVersion] = useState(0);
  const publish = useCallback((next: Data) => {
    data.current = next;
    setVersion((n) => n + 1);
  }, []);
  const gen = useRef(0);
  const loading = useRef(false);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  /** Loads from the start until at least `want` rows (whole pages) or the end. */
  const reload = useCallback(
    (want: number) => {
      const my = ++gen.current;
      loading.current = true;
      const f = filterRef.current;
      (async () => {
        const rows: HighlightRow[] = [];
        let total = 0;
        do {
          const page = await highlightsApi.list(f, rows.length, HIGHLIGHTS_PAGE);
          if (gen.current !== my) return;
          total = page.total;
          rows.push(...page.items);
          if (page.items.length === 0) break;
        } while (rows.length < want && rows.length < total);
        loading.current = false;
        publish({ rows, total, error: null });
      })().catch((error: unknown) => {
        if (gen.current !== my) return;
        loading.current = false;
        publish({ ...data.current, error });
      });
    },
    [publish],
  );

  const markFresh = useChangeReload(
    ['highlights'],
    () => {
      if (enabled) reload(Math.max(HIGHLIGHTS_PAGE, data.current.rows.length));
    },
    { delayMs: LIST_DELAY_MS, visible },
  );

  useEffect(() => {
    if (!enabled) return;
    // Rows of the previous filter go at once (not selectable while the new ones load).
    publish({ rows: [], total: null, error: null });
    markFresh();
    reload(HIGHLIGHTS_PAGE);
    return () => {
      gen.current += 1;
    };
  }, [key, enabled, reload, publish, markFresh]);

  const loadMore = useCallback(() => {
    const d = data.current;
    if (loading.current || d.total == null || d.rows.length >= d.total) return;
    const my = gen.current;
    const offset = d.rows.length;
    loading.current = true;
    highlightsApi.list(filterRef.current, offset, HIGHLIGHTS_PAGE).then(
      (page) => {
        if (gen.current !== my) return;
        loading.current = false;
        publish({ rows: [...data.current.rows.slice(0, offset), ...page.items], total: page.total, error: null });
      },
      (error: unknown) => {
        if (gen.current !== my) return;
        loading.current = false;
        publish({ ...data.current, error });
      },
    );
  }, [publish]);

  return { rows: data.current.rows, total: data.current.total, error: data.current.error, loadMore };
}
