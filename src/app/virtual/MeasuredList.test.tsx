// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeasuredList, type MeasuredListHandle } from './MeasuredList';
import { VirtualList } from './VirtualList';

afterEach(cleanup);

const key = (i: number) => `k${i}`;

describe('MeasuredList', () => {
  it('renders only a window of a long list and reserves the rest as spacer', () => {
    const { container } = render(
      <MeasuredList as="ul" className="list" count={10_000} estimate={40} itemKey={key} render={(i) => <span>row {i}</span>} />,
    );
    const ul = container.querySelector('ul.list')!;
    const rows = ul.querySelectorAll('li[data-vi]');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(60);
    expect(rows[0]!.textContent).toBe('row 0');
    // Bottom spacer keeps the scroll height of the unrendered rows (estimate × rest).
    const spacer = ul.lastElementChild as HTMLElement;
    expect(spacer.getAttribute('aria-hidden')).toBe('true');
    expect(parseFloat(spacer.style.height)).toBe((10_000 - rows.length) * 40);
  });

  it('renders short lists completely with list semantics', () => {
    const { container } = render(<MeasuredList as="ul" count={3} estimate={40} itemKey={key} render={(i) => `item ${i}`} />);
    const items = container.querySelectorAll('ul > li');
    expect(Array.from(items).map((li) => li.textContent)).toEqual(['item 0', 'item 1', 'item 2']);
  });

  it('renders nothing but the container for an empty list', () => {
    const { container } = render(<MeasuredList count={0} estimate={40} itemKey={key} render={() => 'x'} className="empty" />);
    expect(container.querySelector('.empty')!.children.length).toBe(0);
  });

  it('survives rows whose height never settles (no "Maximum update depth exceeded")', () => {
    // every measurement differs, as with rows flipping between two layouts or two rows sharing a key
    let n = 0;
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 20 + (n++ % 2) * 20 });
    try {
      const { container } = render(<MeasuredList as="ul" count={5} estimate={40} itemKey={key} render={(i) => `item ${i}`} />);
      expect(container.querySelectorAll('ul > li[data-vi]').length).toBe(5);
    } finally {
      if (desc) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', desc);
    }
  });

  it('measures rows that share a key by the taller one instead of flipping', () => {
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.vi === '1' ? 60 : 20;
      },
    });
    try {
      const { container } = render(<MeasuredList as="ul" count={2} estimate={40} itemKey={() => 'same'} render={(i) => `item ${i}`} />);
      expect(container.querySelectorAll('ul > li[data-vi]').length).toBe(2);
    } finally {
      if (desc) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', desc);
    }
  });
});

/**
 * A laid-out list in happy-dom (which does no layout): rows report `rowHeight(i)`, the list box a
 * width and a 200 px viewport, scrollTop is a plain value, and ResizeObservers fire on demand.
 */
describe('MeasuredList layout', () => {
  let rowHeight: (i: number) => number;
  let listWidth: number;
  const scrollTops = new WeakMap<Element, number>();
  const observers: { cb: ResizeObserverCallback; targets: Set<Element> }[] = [];
  let observeCalls = 0;
  const restore: (() => void)[] = [];

  const stub = (name: string, get: (this: HTMLElement) => number, set?: (this: HTMLElement, v: number) => void) => {
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name) ?? Object.getOwnPropertyDescriptor(Element.prototype, name);
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get, set });
    restore.push(() => (desc ? Object.defineProperty(HTMLElement.prototype, name, desc) : delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]));
  };

  beforeEach(() => {
    rowHeight = () => 20;
    listWidth = 300;
    observers.length = 0;
    const isList = (el: HTMLElement) => el.classList.contains('vl');
    stub('offsetHeight', function () {
      const i = this.dataset.vi;
      return i === undefined ? 0 : rowHeight(Number(i));
    });
    stub('clientHeight', function () {
      return isList(this) ? 200 : 0;
    });
    stub('clientWidth', function () {
      return isList(this) ? listWidth : 0;
    });
    stub(
      'scrollTop',
      function () {
        return scrollTops.get(this) ?? 0;
      },
      function (v: number) {
        scrollTops.set(this, Math.max(0, v));
      },
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private o: { cb: ResizeObserverCallback; targets: Set<Element> };
        constructor(cb: ResizeObserverCallback) {
          this.o = { cb, targets: new Set() };
          observers.push(this.o);
        }
        observe(el: Element) {
          observeCalls += 1;
          this.o.targets.add(el);
        }
        unobserve(el: Element) {
          this.o.targets.delete(el);
        }
        disconnect() {
          this.o.targets.clear();
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    while (restore.length) restore.pop()!();
  });

  const list = (c: HTMLElement) => c.querySelector('.vl') as HTMLElement;
  const spacers = (c: HTMLElement) => {
    const kids = Array.from(list(c).children) as HTMLElement[];
    const h = (el: HTMLElement | undefined) => (el && el.getAttribute('aria-hidden') === 'true' ? parseFloat(el.style.height) : 0);
    return { top: h(kids[0]), bottom: h(kids.at(-1)) };
  };
  const rendered = (c: HTMLElement) => Array.from(list(c).querySelectorAll<HTMLElement>('[data-vi]')).map((el) => Number(el.dataset.vi));
  const scrollTo = (c: HTMLElement, top: number) =>
    act(() => {
      list(c).scrollTop = top;
      list(c).dispatchEvent(new Event('scroll'));
    });
  /** Fires the observers watching `el` (as the browser does after a size change). */
  const resize = (el: Element) => act(() => observers.filter((o) => o.targets.has(el)).forEach((o) => o.cb([{ target: el } as ResizeObserverEntry], {} as ResizeObserver)));
  /** Where row `i` starts relative to the top of the view, from the spacer and the rows above it. */
  const rowTopInView = (c: HTMLElement, i: number) => {
    const above = rendered(c).filter((j) => j < i);
    return spacers(c).top + above.reduce((sum, j) => sum + rowHeight(j), 0) - list(c).scrollTop;
  };

  it('counts unmeasured rows as the measured average, not the fixed estimate', () => {
    const { container } = render(<MeasuredList className="vl" count={2000} estimate={160} itemKey={key} render={(i) => `row ${i}`} />);
    const n = rendered(container).length;
    expect(n).toBeGreaterThan(5);
    // 2,000 rows of 20 px: about 40,000 px of scroll height, not 2,000 × 160.
    expect(spacers(container).bottom).toBe((2000 - n) * 20);
  });

  it('forgets measured heights when the list gets wider (no blank space below the end)', () => {
    // Narrow: rows wrap to three lines.
    rowHeight = () => 60;
    const { container } = render(<MeasuredList className="vl" count={400} estimate={40} itemKey={key} render={(i) => `row ${i}`} />);
    scrollTo(container, 3000);
    scrollTo(container, 6000);
    expect(rendered(container)[0]).toBeGreaterThan(50);
    // Wider: one line each. Rows measured before and now off screen must not keep 60 px.
    rowHeight = () => 20;
    listWidth = 900;
    resize(list(container));
    const total = spacers(container).top + rendered(container).length * 20 + spacers(container).bottom;
    expect(total).toBe(400 * 20);
  });

  it('keeps the first visible row in place when heights above it change', () => {
    rowHeight = () => 60;
    const { container } = render(<MeasuredList className="vl" count={400} estimate={40} itemKey={key} render={(i) => `row ${i}`} />);
    scrollTo(container, 6000);
    const first = rendered(container).find((i) => rowTopInView(container, i) + rowHeight(i) > 0)!;
    const before = rowTopInView(container, first);
    rowHeight = () => 20;
    listWidth = 900;
    resize(list(container));
    expect(rowTopInView(container, first)).toBe(before);
  });

  it('lands scrollToIndex on its row although the rows above it were never measured', () => {
    // Short rows at the top (all that is measured at first), tall rows further down.
    rowHeight = (i) => (i < 300 ? 20 : 100);
    const ref = createRef<MeasuredListHandle>();
    const { container } = render(<MeasuredList className="vl" count={1000} estimate={40} itemKey={key} render={(i) => `row ${i}`} handle={ref} />);
    act(() => ref.current!.scrollToIndex(800, 'start'));
    expect(rendered(container)).toContain(800);
    expect(Math.abs(rowTopInView(container, 800))).toBeLessThan(1);
  });

  it('observes each rendered row once instead of again on every render', () => {
    const { container, rerender } = render(<MeasuredList className="vl" count={50} estimate={20} itemKey={key} render={(i) => `row ${i}`} />);
    const before = observeCalls;
    rerender(<MeasuredList className="vl" count={50} estimate={20} itemKey={(i) => `k${i}`} render={(i) => `row ${i}!`} />);
    scrollTo(container, 20);
    expect(rendered(container).length).toBeGreaterThan(0);
    // Only rows that newly came into the window are observed.
    const fresh = rendered(container).length;
    expect(observeCalls - before).toBeLessThan(fresh);
  });
});

describe('VirtualList', () => {
  it('renders a window of fixed-height rows', () => {
    const { container } = render(<VirtualList count={5000} rowHeight={30} render={(i) => `r${i}`} />);
    const rows = container.querySelectorAll('.vrow');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(60);
    expect((container.querySelector('.vlist > div') as HTMLElement).style.height).toBe('150000px');
  });
});
