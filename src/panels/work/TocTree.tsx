/**
 * Table of contents of a work as a collapsible tree; the current section is highlighted. The open
 * part of the tree is flattened into rows and virtualised (works can have hundreds of sections).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { TocEntry } from '../../ipc/api';
import { MeasuredList, type MeasuredListHandle } from '../../app/virtual/MeasuredList';

export interface TocRow {
  entry: TocEntry;
  depth: number;
  hasKids: boolean;
  /** 1-based position among its siblings and their number (for `aria-posinset`/`aria-setsize`). */
  pos: number;
  size: number;
}

/** Rows of the tree as shown: every root, and the children of every open entry, depth first. */
export function visibleRows(roots: readonly TocEntry[], children: ReadonlyMap<number, readonly TocEntry[]>, open: ReadonlySet<number>): TocRow[] {
  const out: TocRow[] = [];
  const walk = (items: readonly TocEntry[], depth: number) => {
    items.forEach((entry, i) => {
      const kids = children.get(entry.id);
      out.push({ entry, depth, hasKids: !!kids, pos: i + 1, size: items.length });
      if (kids && open.has(entry.id)) walk(kids, depth + 1);
    });
  };
  walk(roots, 0);
  return out;
}

export function ancestorsOf(id: number, byId: Map<number, TocEntry>): TocEntry[] {
  const chain: TocEntry[] = [];
  let cur = byId.get(id);
  while (cur) {
    chain.unshift(cur);
    cur = cur.parentId != null ? byId.get(cur.parentId) : undefined;
  }
  return chain;
}

export function TocTree({ sections, current, onOpen }: { sections: TocEntry[]; current: number | null; onOpen: (id: number) => void }) {
  const { byId, children, roots } = useMemo(() => {
    const byId = new Map(sections.map((s) => [s.id, s]));
    const children = new Map<number, TocEntry[]>();
    const roots: TocEntry[] = [];
    for (const s of sections) {
      if (s.parentId != null && byId.has(s.parentId)) {
        const list = children.get(s.parentId) ?? [];
        list.push(s);
        children.set(s.parentId, list);
      } else roots.push(s);
    }
    return { byId, children, roots };
  }, [sections]);

  const [open, setOpen] = useState<Set<number>>(new Set());
  const listRef = useRef<MeasuredListHandle>(null);
  const rows = useMemo(() => visibleRows(roots, children, open), [roots, children, open]);

  useEffect(() => {
    if (current == null) return;
    const chain = ancestorsOf(current, byId).slice(0, -1);
    setOpen((prev) => (chain.every((s) => prev.has(s.id)) ? prev : new Set([...prev, ...chain.map((s) => s.id)])));
  }, [current, byId]);

  useEffect(() => {
    const i = rows.findIndex((r) => r.entry.id === current);
    if (i >= 0) listRef.current?.scrollToIndex(i, 'nearest');
    // Only when the current section (or the open branches) change, not on every new rows array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, open]);

  const toggle = (id: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <MeasuredList
      className="toc"
      role="tree"
      scroll="parent"
      handle={listRef}
      count={rows.length}
      estimate={30}
      itemKey={(i) => rows[i]!.entry.id}
      render={(i) => {
        const { entry: s, depth, hasKids, pos, size } = rows[i]!;
        const isOpen = open.has(s.id);
        return (
          <div
            role="treeitem"
            aria-level={depth + 1}
            aria-posinset={pos}
            aria-setsize={size}
            aria-expanded={hasKids ? isOpen : undefined}
            aria-selected={s.id === current}
            className={`toc-row${s.id === current ? ' current' : ''}`}
            style={{ paddingLeft: 6 + depth * 14 }}
          >
            {hasKids ? (
              <button type="button" className={`toc-twisty${isOpen ? ' open' : ''}`} onClick={() => toggle(s.id)} aria-label={s.title}>
                <ChevronRight size={14} />
              </button>
            ) : (
              <span className="toc-twisty-space" />
            )}
            <button type="button" className="toc-title" onClick={() => onOpen(s.id)} title={s.title}>
              {s.title || '—'}
            </button>
          </div>
        );
      }}
    />
  );
}
