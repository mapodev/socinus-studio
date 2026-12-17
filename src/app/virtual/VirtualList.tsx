/** Virtualised list with a fixed row height; reports when the end is near (for loading more pages). */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fixedWindow } from './windowing';
import { ITEM_ATTR, useFindItems } from '../find/models';

interface Props {
  count: number;
  rowHeight: number;
  render: (index: number) => ReactNode;
  onNearEnd?: () => void;
  /** The rendered rows changed: `first` inclusive, `last` exclusive (to load their data in batches). */
  onRange?: (first: number, last: number) => void;
  /** Changing it scrolls back to the top (new query). */
  resetKey?: unknown;
  /** Class of the scroll container (default `vlist`, styled by the owning panel). */
  className?: string;
  /**
   * Text of row `index` as shown: makes the whole list searchable with find on page (the model is
   * searched, not only the rendered rows; `find/models.ts`).
   */
  findText?: (index: number) => string;
}

const OVERSCAN = 6;

export function VirtualList({ count, rowHeight, render, onNearEnd, onRange, resetKey, className = 'vlist', findText }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setHeight(el.clientHeight);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    box.current?.scrollTo({ top: 0 });
    setTop(0);
  }, [resetKey]);

  const findAttrs = useFindItems(
    findText
      ? {
          count,
          text: findText,
          reveal: (i) => {
            const el = box.current;
            if (el) el.scrollTop = Math.max(0, i * rowHeight - (el.clientHeight - rowHeight) / 2);
          },
        }
      : null,
  );

  const { first, last } = fixedWindow(count, rowHeight, top, height, OVERSCAN);
  const nearEnd = count > 0 && last >= count - 3;
  useEffect(() => {
    if (nearEnd) onNearEnd?.();
  }, [nearEnd, count, onNearEnd]);
  useEffect(() => {
    onRange?.(first, last);
  }, [first, last, onRange]);

  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    rows.push(
      <div key={i} className="vrow" {...(findText ? { [ITEM_ATTR]: String(i) } : {})} style={{ position: 'absolute', top: i * rowHeight, height: rowHeight, left: 0, right: 0 }}>
        {render(i)}
      </div>,
    );
  }
  return (
    <div ref={box} className={className} {...findAttrs} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div style={{ height: count * rowHeight, position: 'relative' }}>{rows}</div>
    </div>
  );
}
