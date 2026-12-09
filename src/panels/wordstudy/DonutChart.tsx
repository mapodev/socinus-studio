/**
 * Interactive donut (plain SVG) with a legend table. Every slice is a button: hover or focus shows
 * label, count and share; click, Enter or Space selects it; arrow keys move around the ring; Esc
 * clears. The table lists the same rows sorted by count, so nothing depends on colour or hover.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FLOAT_TIP, Floating, pointRect } from '../../app/floating';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { donutArcs, nextIndex, OTHER_KEY, percent, type DisplaySlice } from './chartModel';

export function sliceColor(slot: number | null): string {
  return slot === null ? 'var(--c-chart-other)' : `var(--c-chart-${slot})`;
}

const R1 = 92;
const R0 = 58;
const PAD = 12;

export interface DonutProps {
  slices: DisplaySlice[];
  title: string;
  selected: string | null;
  /** Absent: the chart only shows (protected edition, comparison). */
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
}

export function DonutChart({ slices, title, selected, onSelect, onClear, detail, badge, folded, unlisted, compact }: DonutProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const figRef = useRef<HTMLDivElement>(null);
  // New slices (expand, drill-down, other word): a stale hover index would point at another slice.
  useEffect(() => setHover(null), [slices]);
  const size = (R1 + PAD) * 2;
  const c = size / 2;
  const arcs = useMemo(() => donutArcs(slices, c, c, R0, R1, 2), [slices, c]);
  const hits = useMemo(() => donutArcs(slices, c, c, R0 - 6, R1 + 8, 0), [slices, c]);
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

  // Tooltip next to the slice, at its middle angle just outside the ring; floating in the window
  // layer (F14), so the panel edge never cuts it off; it flips to the other side when needed.
  let tip: ReactNode = null;
  if (shownSlice && hover !== null) {
    const arc = arcs[hover]!;
    const mid = (arc.a0 + arc.a1) / 2;
    const x = c + (R1 + 10) * Math.sin(mid);
    const y = c - (R1 + 10) * Math.cos(mid);
    const extra = detail?.(shownSlice);
    const at = () => {
      const r = figRef.current?.getBoundingClientRect();
      return r ? pointRect(r.left + x, r.top + y) : null;
    };
    tip = (
      <Floating anchor={at} zIndex={FLOAT_TIP} side={x < c ? 'left' : 'right'} align="center" gap={4} className="ws-donut-tip" role="presentation" aria-hidden>
        <strong>
          {fmt(shownSlice.n)} · {percent(shownSlice.share, uiLang)}
        </strong>
        <span className="ws-donut-tip-label">
          <i style={{ background: sliceColor(shownSlice.slot) }} />
          {shownSlice.label}
        </span>
        {extra && <span className="ws-donut-tip-extra">{extra}</span>}
      </Floating>
    );
  }

  return (
    <div className={`ws-donut${compact ? ' compact' : ''}`}>
      <div ref={figRef} className="ws-donut-figure" style={{ width: size, height: size }} onPointerLeave={() => setHover(null)}>
        <svg ref={svgRef} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="group" aria-label={title}>
          {arcs.map((arc, i) => {
            const s = slices[i]!;
            const active = s.key === selected;
            const dim = selIndex >= 0 && !active;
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
                <path className="ws-slice-fill" d={arc.d} style={{ fill: sliceColor(s.slot) }} />
              </g>
            );
          })}
          <text className="ws-donut-value" x={c} y={c + 2} textAnchor="middle">
            {fmt(shownSlice ? shownSlice.n : total)}
          </text>
          <text className="ws-donut-caption" x={c} y={c + 20} textAnchor="middle">
            {shownSlice ? percent(shownSlice.share, uiLang) : t('wordstudy.chart.total')}
          </text>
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

export function isOther(key: string): boolean {
  return key === OTHER_KEY;
}
