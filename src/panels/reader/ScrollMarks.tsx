/**
 * Marks beside the scrollbar (FEATURES L36): favourites (bookmarks) and the last-read verse of the
 * chapter, placed at the height of their verse; a click scrolls there. The strip's tooltip is the
 * legend.
 */
import { useEffect, useState, type RefObject } from 'react';
import { useT } from '../../app/i18n';

export interface StripMark {
  key: string;
  kind: 'fav' | 'last';
  /** Element id of the verse in the scroll container. */
  targetId: string;
  title: string;
}

interface Placed extends StripMark {
  top: number;
}

export function ScrollMarks({ scrollRef, marks, layoutKey }: { scrollRef: RefObject<HTMLDivElement | null>; marks: StripMark[]; layoutKey: unknown }) {
  const t = useT();
  const [placed, setPlaced] = useState<Placed[]>([]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || marks.length === 0) {
      setPlaced([]);
      return;
    }
    const place = () => {
      const height = scroller.scrollHeight || 1;
      const box = scroller.getBoundingClientRect();
      const out: Placed[] = [];
      for (const m of marks) {
        const el = document.getElementById(m.targetId);
        if (!el) continue;
        const y = el.getBoundingClientRect().top - box.top + scroller.scrollTop;
        out.push({ ...m, top: Math.max(0, Math.min(100, (y / height) * 100)) });
      }
      setPlaced(out);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(scroller);
    if (scroller.firstElementChild) ro.observe(scroller.firstElementChild);
    return () => ro.disconnect();
  }, [scrollRef, marks, layoutKey]);

  if (placed.length === 0) return null;
  return (
    <div className="rd-strip" title={t('reader.marksLegend')}>
      {placed.map((m) => (
        <button
          key={m.key}
          type="button"
          className={`rd-strip-mark ${m.kind}`}
          style={{ top: `${m.top}%` }}
          title={m.title}
          aria-label={m.title}
          onClick={() => document.getElementById(m.targetId)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}
        />
      ))}
    </div>
  );
}
