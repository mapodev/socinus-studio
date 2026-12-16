/**
 * The reading ruler (FEATURES C6) over a reader's scroll box: a band that follows the pointer or
 * moves one line per ↑/↓ (while the ruler is on, those keys move the band; at the edge of the view
 * the text scrolls a line). The rest of the text is dimmed with the strength set in focus mode.
 * Rendered as a sibling of the scroll box (it must not scroll with the text), purely visual
 * (`aria-hidden`); it never takes pointer events. Moves without animation for reduced motion.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useFocusReading } from './focusReading';
import { bandAtPointer, bandHeight, bandStart, clampBand, stepBand, type RulerBox } from './ruler';
import './appearance.css';

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Height of one text line in `el` (the first paragraph of text, else 1.6 × the font size). */
export function lineHeightOf(el: HTMLElement): number {
  const text = el.querySelector<HTMLElement>('.rd-text, .rd-verse, .wb-row, p') ?? el;
  const cs = getComputedStyle(text);
  const lh = parseFloat(cs.lineHeight);
  if (Number.isFinite(lh) && lh > 0) return lh;
  const fs = parseFloat(cs.fontSize);
  return (Number.isFinite(fs) && fs > 0 ? fs : 16) * 1.6;
}

const editable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ''));
};

export function ReadingRuler({ scrollRef }: { scrollRef: RefObject<HTMLElement | null> }) {
  const on = useFocusReading((s) => s.ruler);
  const lines = useFocusReading((s) => s.rulerLines);
  const dim = useFocusReading((s) => s.rulerDim);
  const [box, setBox] = useState<Box | null>(null);
  const [band, setBand] = useState<{ top: number; height: number } | null>(null);
  const topRef = useRef<number | null>(null);

  const rulerBox = useCallback((): RulerBox | null => {
    const el = scrollRef.current;
    if (!el || el.clientHeight === 0) return null;
    return { viewport: el.clientHeight, line: lineHeightOf(el), lines };
  }, [scrollRef, lines]);

  const place = useCallback((top: number | null) => {
    const rb = rulerBox();
    if (!rb) return;
    const t = top == null ? bandStart(rb) : clampBand(top, rb);
    topRef.current = t;
    setBand({ top: t, height: bandHeight(rb) });
  }, [rulerBox]);

  // The box of the scroll element within the common offset parent, kept up to date.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!on || !el) {
      setBox(null);
      return;
    }
    const measure = () => {
      setBox({ left: el.offsetLeft, top: el.offsetTop, width: el.clientWidth, height: el.clientHeight });
      place(topRef.current);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [on, scrollRef, place]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!on || !el) return;
    const onMove = (e: PointerEvent) => {
      const rb = rulerBox();
      if (!rb) return;
      const t = bandAtPointer(e.clientY - el.getBoundingClientRect().top, rb);
      topRef.current = t;
      setBand({ top: t, height: bandHeight(rb) });
    };
    // Before the reader's own keys (verse steps): ↑/↓ move the band while the ruler is on.
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || editable(e.target)) return;
      const rb = rulerBox();
      if (!rb) return;
      e.preventDefault();
      e.stopPropagation();
      const r = stepBand(topRef.current ?? bandStart(rb), e.key === 'ArrowUp' ? -1 : 1, rb, { top: el.scrollTop, max: el.scrollHeight - el.clientHeight });
      topRef.current = r.top;
      if (r.scroll !== el.scrollTop) el.scrollTop = r.scroll;
      setBand({ top: r.top, height: bandHeight(rb) });
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('keydown', onKey);
    };
  }, [on, scrollRef, rulerBox]);

  if (!on || !box || !band) return null;
  const style = { left: box.left, top: box.top, width: box.width, height: box.height, '--ruler-dim': String(dim) } as CSSProperties;
  return (
    <div className="ruler" aria-hidden="true" data-testid="reading-ruler" style={style}>
      <div className="ruler-shade ruler-above" style={{ height: band.top }} />
      <div className="ruler-band" style={{ transform: `translateY(${band.top}px)`, height: band.height }} />
      <div className="ruler-shade ruler-below" style={{ top: band.top + band.height }} />
    </div>
  );
}
