/**
 * Virtualised list with variable row heights (FEATURES 0.7). Rows stay in normal flow between two
 * spacers, so list semantics (`ul > li`) and ordinary CSS keep working; each rendered row is
 * measured (layout effect + ResizeObserver) and unmeasured rows count as `estimate` pixels.
 *
 * `scroll="self"`: the list is its own scroll container (give it a height, e.g. `flex: 1; min-height: 0`).
 * `scroll="parent"`: the list sits inside a larger scrolling page; the nearest scrolling ancestor
 * decides which rows are visible.
 *
 * Row wrappers (`rowClassName`) must not have vertical margins (use padding): those are not
 * measured. Margins of the row's content are (rows are `display: flow-root`).
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { rowOffsets, scrollToReveal, variableWindow } from './windowing';

export interface MeasuredListHandle {
  /** Scrolls so that row `index` is visible (`nearest`) or at the top (`start`). */
  scrollToIndex: (index: number, align?: 'nearest' | 'start') => void;
}

interface Props {
  count: number;
  /** Assumed height of a row that has not been rendered yet. */
  estimate: number;
  /** Stable key of row `i` (measured heights follow the key, not the position). */
  itemKey: (index: number) => string | number;
  /** Content of row `i`; it is wrapped in an `li` (for `ul`/`ol`) or a `div`. */
  render: (index: number) => ReactNode;
  as?: 'div' | 'ul' | 'ol';
  className?: string;
  rowClassName?: string | ((index: number) => string | undefined);
  scroll?: 'self' | 'parent';
  /** Extra rows rendered above and below the visible ones. */
  overscan?: number;
  /** Changing it scrolls a self-scrolling list back to the top and forgets measured heights. */
  resetKey?: unknown;
  onNearEnd?: () => void;
  /** Rendered range `[first, last)` after every change (e.g. to load data for the visible rows). */
  onRange?: (first: number, last: number) => void;
  handle?: Ref<MeasuredListHandle>;
  role?: string;
  'aria-label'?: string;
  /** For `role="listbox"` with several selectable rows. */
  'aria-multiselectable'?: boolean;
}

interface View {
  /** Pixels of the list scrolled above the visible area (list coordinates). */
  top: number;
  height: number;
}

const DEFAULT_VIEW: View = { top: 0, height: 800 };
const ROW_STYLE: CSSProperties = { display: 'flow-root' };
/** Measuring re-renders before the browser may paint (heights normally settle in two or three). */
const MAX_LAYOUT_PASSES = 20;

function isScroller(el: Element): boolean {
  const s = getComputedStyle(el);
  return /(auto|scroll|overlay)/.test(`${s.overflowY}`);
}

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (isScroller(p)) return p;
  }
  return null;
}

export function MeasuredList({
  count,
  estimate,
  itemKey,
  render,
  as = 'div',
  className,
  rowClassName,
  scroll = 'self',
  overscan = 4,
  resetKey,
  onNearEnd,
  onRange,
  handle,
  role,
  'aria-label': ariaLabel,
  'aria-multiselectable': multiselectable,
}: Props) {
  const box = useRef<HTMLElement | null>(null);
  const heights = useRef(new Map<string | number, number>());
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<View>(DEFAULT_VIEW);

  const scroller = useCallback((): HTMLElement | null => {
    const el = box.current;
    if (!el) return null;
    return scroll === 'self' ? el : scrollParentOf(el);
  }, [scroll]);

  /** Reads the visible part of the list from the DOM; sets state only when it changed. */
  const readView = useCallback(() => {
    const el = box.current;
    if (!el) return;
    let next: View;
    if (scroll === 'self') {
      next = { top: el.scrollTop, height: el.clientHeight };
    } else {
      const sc = scrollParentOf(el);
      const listTop = el.getBoundingClientRect().top;
      if (sc) next = { top: sc.getBoundingClientRect().top - listTop, height: sc.clientHeight };
      else next = { top: -listTop, height: window.innerHeight };
    }
    setView((v) => (Math.abs(v.top - next.top) < 0.5 && v.height === next.height ? v : next));
  }, [scroll]);

  // Scroll and resize of the scrolling element.
  useEffect(() => {
    const sc = scroller();
    const target: HTMLElement | Window = sc ?? window;
    const onScroll = () => readView();
    target.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' && sc ? new ResizeObserver(onScroll) : null;
    if (ro && sc) ro.observe(sc);
    readView();
    return () => {
      target.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [scroller, readView]);

  // Later size changes of rendered rows (fonts, wrapping after a width change).
  const rowObserver = useRef<ResizeObserver | null>(null);
  if (rowObserver.current === null && typeof ResizeObserver !== 'undefined') {
    rowObserver.current = new ResizeObserver((entries) => {
      let changed = false;
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const key = el.dataset.vk;
        if (key === undefined) continue;
        const h = el.offsetHeight;
        const k = el.dataset.vkn === '1' ? Number(key) : key;
        if (h > 0 && heights.current.get(k) !== h) {
          heights.current.set(k, h);
          changed = true;
        }
      }
      if (changed) setVersion((v) => v + 1);
    });
  }
  useEffect(() => () => rowObserver.current?.disconnect(), []);

  useEffect(() => {
    heights.current.clear();
    if (scroll === 'self' && box.current) box.current.scrollTop = 0;
    setVersion((v) => v + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const keys = useMemo(() => Array.from({ length: count }, (_, i) => itemKey(i)), [count, itemKey]);
  const offsets = useMemo(
    () => rowOffsets(keys.map((k) => heights.current.get(k)), estimate),
    // `version` changes whenever a measured height does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [keys, estimate, version],
  );
  const { first, last } = variableWindow(offsets, view.top, view.height, overscan);

  /**
   * Layout-effect passes since the last task (reset by a timer, which a synchronous re-render loop
   * never reaches). Bounded: rows whose heights or scroll position flip between two states would
   * otherwise re-render forever (React error #185, seen in 0.4.0).
   */
  const passes = useRef(0);

  // Measure what was just rendered before the browser paints; repeat until heights are stable.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (passes.current >= MAX_LAYOUT_PASSES) return;
    if (passes.current++ === 0) setTimeout(() => (passes.current = 0), 0);
    // rows sharing a key (a caller bug) count with the tallest, instead of flipping on each pass
    const measured = new Map<string | number, number>();
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const key = child.dataset.vk;
      if (key === undefined) continue;
      const k = child.dataset.vkn === '1' ? Number(key) : key;
      measured.set(k, Math.max(child.offsetHeight, measured.get(k) ?? 0));
    }
    let changed = false;
    for (const [k, h] of measured) {
      if (h > 0 && heights.current.get(k) !== h) {
        heights.current.set(k, h);
        changed = true;
      }
    }
    if (changed) setVersion((v) => v + 1);
    readView();
  });

  const nearEnd = count > 0 && last >= count - 3;
  useEffect(() => {
    if (nearEnd) onNearEnd?.();
  }, [nearEnd, count, onNearEnd]);

  useEffect(() => {
    onRange?.(first, last);
  }, [first, last, onRange]);

  useImperativeHandle(
    handle,
    () => ({
      scrollToIndex: (index, align = 'nearest') => {
        const el = box.current;
        const sc = scroller();
        if (!el || index < 0 || index >= count) return;
        const rowTop = offsets[index]!;
        const rowH = offsets[index + 1]! - rowTop;
        if (sc) {
          const listOffset = scroll === 'self' ? 0 : el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
          sc.scrollTop = scrollToReveal(listOffset + rowTop, rowH, sc.scrollTop, sc.clientHeight, align);
        } else {
          const listOffset = el.getBoundingClientRect().top + window.scrollY;
          window.scrollTo({ top: scrollToReveal(listOffset + rowTop, rowH, window.scrollY, window.innerHeight, align) });
        }
        readView();
      },
    }),
    [count, offsets, scroll, scroller, readView],
  );

  const Tag = as;
  const Row = as === 'div' ? 'div' : 'li';
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i += 1) {
    const key = keys[i]!;
    const cls = typeof rowClassName === 'function' ? rowClassName(i) : rowClassName;
    rows.push(
      <Row
        key={key}
        className={cls}
        data-vk={String(key)}
        data-vkn={typeof key === 'number' ? '1' : undefined}
        data-vi={i}
        // flow-root: margins of the row's content stay inside the row and are measured.
        style={ROW_STYLE}
        ref={(node: HTMLElement | null) => {
          if (!node || !rowObserver.current) return;
          const ro = rowObserver.current;
          ro.observe(node);
          return () => ro.unobserve(node);
        }}
      >
        {render(i)}
      </Row>,
    );
  }
  const spacer = (h: number, k: string) => {
    const style: CSSProperties = { height: h, padding: 0, margin: 0, border: 0, listStyle: 'none' };
    return h > 0 ? <Row key={k} aria-hidden="true" style={style} /> : null;
  };
  const style: CSSProperties | undefined = scroll === 'self' ? { overflowY: 'auto' } : undefined;
  return (
    <Tag
      ref={(node: HTMLElement | null) => {
        box.current = node;
      }}
      className={className}
      style={style}
      role={role}
      aria-label={ariaLabel}
      aria-multiselectable={multiselectable}
    >
      {spacer(offsets[first] ?? 0, '__top')}
      {rows}
      {spacer((offsets[count] ?? 0) - (offsets[last] ?? 0), '__bottom')}
    </Tag>
  );
}
