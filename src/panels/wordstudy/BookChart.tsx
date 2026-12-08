/**
 * Occurrences per book as a plain horizontal SVG bar chart (one row per book with occurrences, in
 * canonical order). Bars are buttons: click or Enter/Space filters the concordance to the book.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useT } from '../../app/i18n';

export interface BookBar {
  book: number;
  label: string;
  n: number;
}

const ROW = 20;
const LABEL_W = 64;
const COUNT_W = 44;

export function BookChart({ bars, selected, onSelect }: { bars: BookBar[]; selected: number | null; onSelect: (book: number | null) => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(480);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const max = Math.max(1, ...bars.map((b) => b.n));
  const barW = width - LABEL_W - COUNT_W;
  const toggle = (book: number) => onSelect(selected === book ? null : book);
  const onKey = (e: KeyboardEvent, book: number, index: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle(book);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = ref.current?.querySelectorAll<SVGGElement>('g.ws-bar')[index + (e.key === 'ArrowDown' ? 1 : -1)];
      next?.focus();
    }
  };

  return (
    <div ref={ref} className="ws-chart">
      <svg width={width} height={bars.length * ROW + 4} role="group" aria-label={t('wordstudy.section.books')}>
        {bars.map((b, i) => {
          const y = i * ROW + 2;
          const w = Math.max(2, Math.round((b.n / max) * barW));
          const active = selected === b.book;
          const label = t('wordstudy.books.bar', { book: b.label, n: b.n });
          return (
            <g
              key={b.book}
              className={`ws-bar${active ? ' active' : ''}${selected !== null && !active ? ' dim' : ''}`}
              role="button"
              tabIndex={0}
              aria-pressed={active}
              aria-label={label}
              onClick={() => toggle(b.book)}
              onKeyDown={(e) => onKey(e, b.book, i)}
            >
              <title>{label}</title>
              <rect className="ws-bar-hit" x={0} y={y} width={width} height={ROW - 2} />
              <text className="ws-bar-label" x={LABEL_W - 8} y={y + ROW / 2 + 1} textAnchor="end" dominantBaseline="middle">
                {b.label}
              </text>
              <rect className="ws-bar-fill" x={LABEL_W} y={y + 3} width={w} height={ROW - 8} rx={2} />
              <text className="ws-bar-count" x={LABEL_W + w + 6} y={y + ROW / 2 + 1} dominantBaseline="middle">
                {b.n}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
