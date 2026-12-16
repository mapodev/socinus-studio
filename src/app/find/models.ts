/**
 * Find on page in virtualized lists: a list that renders only the rows in view registers its whole
 * model (the text of every row) here, so the find bar counts and steps through all rows, not only
 * the rendered ones. The list's container carries `data-find-model="<id>"`, each rendered row
 * `data-find-item="<index>"`; `reveal(index)` scrolls a row into the rendered window, after which
 * the bar paints the match inside that row's DOM.
 */
import { useEffect, useId, useRef } from 'react';

export interface FindItems {
  /** Number of rows of the whole list. */
  count: number;
  /** Text of row `index` as shown ('' while its data is not loaded). */
  text: (index: number) => string;
  /** Brings row `index` into the rendered window. */
  reveal: (index: number) => void;
}

/** Upper bound of searched rows per list (a concordance or hit list rarely has more). */
export const MAX_MODEL_ITEMS = 50_000;

const models = new Map<string, FindItems>();

export function registerFindItems(id: string, items: FindItems): () => void {
  models.set(id, items);
  return () => {
    if (models.get(id) === items) models.delete(id);
  };
}

export function findItemsOf(id: string | null | undefined): FindItems | undefined {
  return id ? models.get(id) : undefined;
}

export const MODEL_ATTR = 'data-find-model';
export const ITEM_ATTR = 'data-find-item';

/**
 * Registers the list's model while mounted; spread the returned attributes on the list's
 * container and put `data-find-item={index}` on each rendered row. The latest `items` are read on
 * every search, so passing a fresh object per render is fine.
 */
export function useFindItems(items: FindItems | null): Record<string, string> {
  const id = `fm${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const latest = useRef(items);
  latest.current = items;
  const enabled = items !== null;
  useEffect(() => {
    if (!enabled) return;
    return registerFindItems(id, {
      get count() {
        return latest.current?.count ?? 0;
      },
      text: (i) => latest.current?.text(i) ?? '',
      reveal: (i) => latest.current?.reveal(i),
    });
  }, [id, enabled]);
  return enabled ? { [MODEL_ATTR]: id } : {};
}
