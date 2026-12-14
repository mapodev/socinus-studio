/**
 * Interactive donut (plain SVG) with a legend table. Every slice is a button: hover or focus pops
 * it out and shows label, count and share in a floating card (a portal on the document, placed
 * within the viewport, so no panel clips it), optionally with more content (the reverse donut of a
 * rendering); click, Enter or Space selects it; arrow keys move around the ring; Esc clears. With
 * `ringLabels` the larger slices are also labelled around the ring with leader lines. The table
 * lists the same rows sorted by count, so nothing depends on colour or hover.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { FLOAT_TIP, Floating, pointRect } from '../../app/floating';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { donutArcs, nextIndex, OTHER_KEY, percent, type DisplaySlice } from './chartModel';
import { layoutRingLabels, ringText, themeFont } from './ringLabels';
import { plural } from './variantTexts';

export function sliceColor(slot: number | null): string {
  return slot === null ? 'var(--c-chart-other)' : `var(--c-chart-${slot})`;
}

const R1 = 92;
const R0 = 58;
const PAD = 12;
/** Room beside the ring for its labels. */
const LABEL_W = 132;
/** Distance a hovered slice moves out of the ring. */
const POP = 7;


export interface DonutProps {
  slices: DisplaySlice[];
  title: string;
  selected: string | null;
  /** Absent: the chart only shows (Racovian NT counts, comparison). */
  onSelect?: (slice: DisplaySlice) => void;
  onClear?: () => void;
  /** Second tooltip line (e.g. the raw glosses of a meaning). */
  detail?: (slice: DisplaySlice) => string | null;
  /** Mark after a legend label (e.g. the EN fallback badge). */
  badge?: (slice: DisplaySlice) => ReactNode;
  /** Folded remainder: count of members and the expand toggle. */
  folded?: { count: number; expanded: boolean; onToggle: () => void } | null;
  /** Occurrences the server did not list one by one. */
  unlisted?: number;
  compact?: boolean;
  /** Label the larger slices around the ring. */
  ringLabels?: boolean;
  /** Centre text while nothing is hovered (the lemma), above the total. */
  center?: { title: string; script?: 'greek' | 'hebrew' } | null;
  /** More content in the floating card of a hovered slice (e.g. the reverse donut). */
  card?: (slice: DisplaySlice) => ReactNode;
}

export function DonutChart({ slices, title, selected, onSelect, onClear, detail, badge, folded, unlisted, compact, ringLabels, center, card }: DonutProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  // New slices (expand, drill-down, other word): a stale hover index would point at another slice.
  useEffect(() => setHover(null), [slices]);
  const size = (R1 + PAD) * 2;
  const width = ringLabels ? size + LABEL_W * 2 : size;
  const height = ringLabels ? size + 28 : size;
  const cx = width / 2;
  const c = height / 2;
  const arcs = useMemo(() => donutArcs(slices, cx, c, R0, R1, 2), [slices, cx, c]);
  const hits = useMemo(() => donutArcs(slices, cx, c, R0 - 6, R1 + 8, 0), [slices, cx, c]);
  const labels = useMemo(() => (ringLabels ? layoutRingLabels(arcs, { cx, cy: c, r: R1 }) : []), [ringLabels, arcs, cx, c]);
  // Ring labels are measured bold (the hovered one is bold); fonts are read once per chart.
  const labelFont = useMemo(() => themeFont(700, 12), []);
  const centerFont = useMemo(
    () => themeFont(600, center?.script === 'hebrew' ? 21 : 19, center?.script === 'hebrew' ? '--font-hebrew' : '--font-display'),
    [center?.script],
  );
  const total = slices.reduce((a, s) => a + s.n, 0);
  const selIndex = slices.findIndex((s) => s.key === selected);
  const shown = hover ?? (selIndex >= 0 ? selIndex : null);
  const shownSlice = shown !== null ? slices[shown] : undefined;
  const fmt = (n: number) => n.toLocaleString(uiLang);
  const sliceLabel = (s: DisplaySlice) =>
    t(s.key === selected ? 'wordstudy.chart.slice.selected' : 'wordstudy.chart.slice', { label: s.label, n: fmt(s.n), pct: percent(s.share, uiLang) });
  const selectable = (s: DisplaySlice) => onSelect !== undefined && s.members.length > 0;

  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key === 'Escape') {
      if (selected !== null && onClear) {
        e.preventDefault();
        e.stopPropagation();
        onClear();
      }
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && onSelect) {
      e.preventDefault();
      if (selectable(slices[i]!)) onSelect(slices[i]!);
      return;
    }
    const next = nextIndex(i, slices.length, e.key);
    if (next !== i) {
      e.preventDefault();
      setFocus(next);
      svgRef.current?.querySelectorAll<SVGGElement>('g.ws-slice')[next]?.focus();
    }
  };

  // Floating card beside the hovered slice, at its middle angle just outside the ring.
  let tip: ReactNode = null;
  if (shownSlice && hover !== null && arcs[hover]) {
    const arc = arcs[hover]!;
    const mid = (arc.a0 + arc.a1) / 2;
    const extra = detail?.(shownSlice);
    tip = (
      <FloatingCard svg={svgRef} viewWidth={width} x={cx + (R1 + POP + 6) * Math.sin(mid)} y={c - (R1 + POP + 6) * Math.cos(mid)} prefer={Math.sin(mid) >= 0 ? 'right' : 'left'} rich={card !== undefined}>
        <strong>
          {fmt(shownSlice.n)} · {percent(shownSlice.share, uiLang)}
        </strong>
        <span className="ws-donut-tip-label">
          <i style={{ background: sliceColor(shownSlice.slot) }} />
          {shownSlice.label}
        </span>
        {extra && <span className="ws-donut-tip-extra">{extra}</span>}
        {card?.(shownSlice)}
      </FloatingCard>
    );
  }

  return (
    <div className={`ws-donut${compact ? ' compact' : ''}`}>
      {/* Natural size at most; narrower panels scale the drawing down (viewBox). */}
      <div className={`ws-donut-figure${ringLabels ? ' labelled' : ''}`} style={{ width }} onPointerLeave={() => setHover(null)}>
        <svg ref={svgRef} width="100%" viewBox={`0 0 ${width} ${height}`} role="group" aria-label={title}>
          {labels.map((l) => {
            const s = slices[l.index]!;
            const active = s.key === selected;
            return (
              <g
                key={`l-${s.key}`}
                className={`ws-ring-label ${l.side}${active ? ' active' : ''}${hover === l.index ? ' hover' : ''}${selIndex >= 0 && !active ? ' dim' : ''}`}
                // Mouse shortcut to the slice, which is the keyboard and screen-reader control.
                role="presentation"
                aria-hidden
                onPointerEnter={() => setHover(l.index)}
                onClick={() => selectable(s) && onSelect?.(s)}
              >
                <path className="ws-ring-leader" d={l.path} style={{ stroke: sliceColor(s.slot) }} />
                <text x={l.x} y={l.y} dy="0.35em" textAnchor={l.side === 'right' ? 'start' : 'end'}>
                  {ringText(s.label, LABEL_W + PAD - 26, labelFont)}
                </text>
              </g>
            );
          })}
          {arcs.map((arc, i) => {
            const s = slices[i]!;
            const active = s.key === selected;
            const dim = selIndex >= 0 && !active;
            const mid = (arc.a0 + arc.a1) / 2;
            const out = hover === i && slices.length > 1 ? `translate(${(POP * Math.sin(mid)).toFixed(1)}px, ${(-POP * Math.cos(mid)).toFixed(1)}px)` : undefined;
            return (
              <g
                key={s.key}
                className={`ws-slice${active ? ' active' : ''}${dim ? ' dim' : ''}${hover === i ? ' hover' : ''}${selectable(s) ? '' : ' inert'}`}
                role={onSelect ? 'button' : 'img'}
                tabIndex={i === (focus < slices.length ? focus : 0) ? 0 : -1}
                aria-pressed={onSelect ? active : undefined}
                aria-label={sliceLabel(s)}
                onPointerEnter={() => setHover(i)}
                onFocus={() => {
                  setFocus(i);
                  setHover(i);
                }}
                onBlur={() => setHover(null)}
                onClick={() => selectable(s) && onSelect?.(s)}
                onKeyDown={(e) => onKey(e, i)}
              >
                <path className="ws-slice-hit" d={hits[i]!.d} />
                <path className="ws-slice-fill" d={arc.d} style={{ fill: sliceColor(s.slot), transform: out }} />
              </g>
            );
          })}
          {center && !shownSlice ? (
            <>
              <text className={`ws-donut-lemma ${center.script ?? ''}`} x={cx} y={c - 2} textAnchor="middle">
                {ringText(center.title, R0 * 2 - 14, centerFont)}
              </text>
              <text className="ws-donut-caption" x={cx} y={c + 16} textAnchor="middle">
                {t(plural('wordstudy.chart.centerTotal', total, uiLang), { n: fmt(total) })}
              </text>
            </>
          ) : (
            <>
              <text className="ws-donut-value" x={cx} y={c + 2} textAnchor="middle">
                {fmt(shownSlice ? shownSlice.n : total)}
              </text>
              <text className="ws-donut-caption" x={cx} y={c + 20} textAnchor="middle">
                {shownSlice ? percent(shownSlice.share, uiLang) : t('wordstudy.chart.total')}
              </text>
            </>
          )}
        </svg>
        {tip}
      </div>
      <div className="ws-legend-wrap">
        <table className="ws-legend">
          <caption className="ws-sr-only">{title}</caption>
          <thead className="ws-sr-only">
            <tr>
              <th scope="col">{t('wordstudy.chart.col.label')}</th>
              <th scope="col">{t('wordstudy.chart.col.n')}</th>
              <th scope="col">{t('wordstudy.chart.col.pct')}</th>
            </tr>
          </thead>
          <tbody>
            {slices.map((s, i) => {
              const active = s.key === selected;
              return (
                <tr
                  key={s.key}
                  className={`${active ? 'active' : ''}${selIndex >= 0 && !active ? ' dim' : ''}${hover === i ? ' hover' : ''}${s.folded ? ' folded' : ''}`}
                  onPointerEnter={() => setHover(i)}
                  onPointerLeave={() => setHover(null)}
                >
                  <th scope="row">
                    {onSelect && selectable(s) ? (
                      <button type="button" className="ws-legend-btn" aria-pressed={active} onClick={() => onSelect(s)} title={detail?.(s) ?? undefined}>
                        <i className="ws-swatch" style={{ background: sliceColor(s.slot) }} aria-hidden />
                        <span className="ws-legend-label">{s.label}</span>
                        {badge?.(s)}
                      </button>
                    ) : (
                      <span className="ws-legend-btn static" title={detail?.(s) ?? undefined}>
                        <i className="ws-swatch" style={{ background: sliceColor(s.slot) }} aria-hidden />
                        <span className="ws-legend-label">{s.label}</span>
                        {badge?.(s)}
                      </span>
                    )}
                  </th>
                  <td className="ws-legend-n">{fmt(s.n)}</td>
                  <td className="ws-legend-pct">{percent(s.share, uiLang)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {folded && folded.count > 1 && (
          <button type="button" className="ws-more" aria-expanded={folded.expanded} onClick={folded.onToggle}>
            {folded.expanded ? t('wordstudy.chart.collapse') : t('wordstudy.chart.expand', { n: folded.count })}
          </button>
        )}
        {unlisted ? <p className="ws-hint">{t('wordstudy.chart.unlisted', { n: fmt(unlisted) })}</p> : null}
      </div>
    </div>
  );
}

/**
 * The hover card: floats in the window layer (F14 `Floating`: portal on `document.body`, flips and
 * shifts into the viewport, re-placed when the reverse donut arrives), beside the point (`x`, `y`)
 * of the chart's SVG, so the panel edge never cuts it off.
 */
function FloatingCard({
  svg,
  viewWidth,
  x,
  y,
  prefer,
  rich,
  children,
}: {
  svg: RefObject<SVGSVGElement | null>;
  viewWidth: number;
  x: number;
  y: number;
  prefer: 'left' | 'right';
  rich: boolean;
  children: ReactNode;
}) {
  const at = () => {
    const r = svg.current?.getBoundingClientRect();
    if (!r) return null;
    // The drawing may be scaled down to the panel width.
    const k = r.width > 0 ? r.width / viewWidth : 1;
    return pointRect(r.left + x * k, r.top + y * k);
  };
  return (
    <Floating anchor={at} zIndex={FLOAT_TIP} side={prefer} align="center" gap={4} className={`ws-donut-tip${rich ? ' rich' : ''}`} role="presentation" aria-hidden>
      {children}
    </Floating>
  );
}

export function isOther(key: string): boolean {
  return key === OTHER_KEY;
}
