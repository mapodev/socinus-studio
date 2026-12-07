/**
 * Cited Bible books as one calm SVG strip (B11): 66 columns in canonical order, OT and NT apart,
 * bar height on a square-root scale. Each bar is a button (click/Enter → book page) with a label.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { bookAbbr } from '../../core/bibleref';
import { useT, type UiLang } from '../../app/i18n';
import type { BookCount } from '../../ipc/entity';
import { bookAxis } from '../explore/layout';

const H = 96;
const BASE = 18;

export function BookStrip({ books, uiLang, onBook }: { books: BookCount[]; uiLang: UiLang; onBook: (book: number) => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const counts = new Map(books.map((b) => [b.book, b.n]));
  const max = Math.max(1, ...books.map((b) => b.n));
  const axis = bookAxis(width, 8, 14);
  const step = (axis.get(2) ?? 0) - (axis.get(1) ?? 0);
  const barW = Math.max(2, step - 2);
  const lang = uiLang === 'de' ? 'de' : 'en';
  const top = [...books].sort((a, b) => b.n - a.n).slice(0, 5).map((b) => b.book);

  const onKey = (e: KeyboardEvent, book: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onBook(book);
    }
  };

  return (
    <div ref={ref} className="en-strip">
      <svg width={width} height={H + BASE + 16} role="group" aria-label={t('entity.chart.books')}>
        <text className="en-strip-legend" x={(axis.get(1) ?? 0) - 2} y={H + BASE + 12}>
          {t('entity.OT')}
        </text>
        <text className="en-strip-legend" x={(axis.get(40) ?? 0) - 2} y={H + BASE + 12}>
          {t('entity.NT')}
        </text>
        <line className="en-strip-axis" x1={4} x2={width - 4} y1={H + 0.5} y2={H + 0.5} />
        {Array.from({ length: 66 }, (_, i) => i + 1).map((book) => {
          const n = counts.get(book) ?? 0;
          if (n === 0) return null;
          const x = (axis.get(book) ?? 0) - barW / 2;
          const h = Math.max(2, Math.sqrt(n / max) * (H - 6));
          const label = t('entity.chart.bar', { book: bookAbbr(book, lang) ?? String(book), n });
          return (
            <g key={book} className={`en-strip-bar ${book >= 40 ? 'nt' : 'ot'}`} role="button" tabIndex={0} aria-label={label} onClick={() => onBook(book)} onKeyDown={(e) => onKey(e, book)}>
              <title>{label}</title>
              <rect className="en-strip-hit" x={x - 1} y={0} width={barW + 2} height={H + BASE} />
              <rect className="en-strip-fill" x={x} y={H - h} width={barW} height={h} rx={1.5} />
              {top.includes(book) && (
                <text className="en-strip-label" x={x + barW / 2} y={H + 13} textAnchor="middle">
                  {bookAbbr(book, lang)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
