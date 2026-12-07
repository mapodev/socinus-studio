/** Table of contents of a work as a collapsible tree; the current section is highlighted. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { TocEntry } from '../../ipc/api';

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
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (current == null) return;
    const chain = ancestorsOf(current, byId).slice(0, -1);
    setOpen((prev) => (chain.every((s) => prev.has(s.id)) ? prev : new Set([...prev, ...chain.map((s) => s.id)])));
  }, [current, byId]);

  useEffect(() => {
    listRef.current?.querySelector('.toc-row.current')?.scrollIntoView({ block: 'nearest' });
  }, [current, open]);

  const toggle = (id: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const render = (items: TocEntry[], depth: number) =>
    items.map((s) => {
      const kids = children.get(s.id);
      const isOpen = open.has(s.id);
      return (
        <div key={s.id} role="treeitem" aria-expanded={kids ? isOpen : undefined} aria-selected={s.id === current}>
          <div className={`toc-row${s.id === current ? ' current' : ''}`} style={{ paddingLeft: 6 + depth * 14 }}>
            {kids ? (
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
          {kids && isOpen && <div role="group">{render(kids, depth + 1)}</div>}
        </div>
      );
    });

  return (
    <div className="toc" role="tree" ref={listRef}>
      {render(roots, 0)}
    </div>
  );
}
