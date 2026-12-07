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
