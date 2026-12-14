// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MeasuredList } from './MeasuredList';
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

describe('VirtualList', () => {
  it('renders a window of fixed-height rows', () => {
    const { container } = render(<VirtualList count={5000} rowHeight={30} render={(i) => `r${i}`} />);
    const rows = container.querySelectorAll('.vrow');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(60);
    expect((container.querySelector('.vlist > div') as HTMLElement).style.height).toBe('150000px');
  });
});
