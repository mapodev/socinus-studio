/** Verteilung der Treffer nach Büchern als schlichtes SVG-Säulendiagramm; Klick wählt das Buch. */
import type { BookCount, BookInfo } from '../../ipc/api';

interface Props {
  books: BookInfo[];
  counts: BookCount[];
  selected: number | null;
  label: (b: BookInfo) => string;
  tooltip: (book: string, n: number) => string;
  onPick: (book: number | null) => void;
  /** Accessible name of the chart. */
  title: string;
}

const H = 56;
const BAR = 8;
const GAP = 2;

export function BookChart({ books, counts, selected, label, tooltip, onPick, title }: Props) {
  const byBook = new Map(counts.map((c) => [c.book, c.count]));
  const max = Math.max(1, ...counts.map((c) => c.count));
  const width = books.length * (BAR + GAP);
  const firstNt = books.findIndex((b) => b.testament === 'NT');
  return (
    <svg className="search-chart" viewBox={`0 0 ${Math.max(width, 1)} ${H + 2}`} preserveAspectRatio="none" role="img" aria-label={title}>
      {books.map((b, i) => {
        const n = byBook.get(b.book) ?? 0;
        const h = n === 0 ? 0 : Math.max(2, (n / max) * H);
        const x = i * (BAR + GAP);
        return (
          // a11y-ignore: mouse shortcut only; the book scope selects above the list do the same by keyboard
          <g key={b.book} className={`bar${selected === b.book ? ' selected' : ''}${selected != null && selected !== b.book ? ' dim' : ''}`} onClick={() => onPick(selected === b.book ? null : b.book)}>
            <title>{tooltip(label(b), n)}</title>
            <rect x={x} y={0} width={BAR + GAP} height={H} className="hit" />
            <rect x={x} y={H - h} width={BAR} height={h} />
          </g>
        );
      })}
      {firstNt > 0 && <line x1={firstNt * (BAR + GAP) - GAP / 2} x2={firstNt * (BAR + GAP) - GAP / 2} y1={0} y2={H} className="split" />}
      <line x1={0} x2={width} y1={H + 0.5} y2={H + 0.5} className="axis" />
    </svg>
  );
}
