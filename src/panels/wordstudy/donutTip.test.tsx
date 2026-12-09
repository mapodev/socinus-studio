// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DonutChart } from './DonutChart';
import type { DisplaySlice } from './chartModel';
import './chartTexts';

afterEach(cleanup);

const slices: DisplaySlice[] = [
  { key: 'grass', n: 3, label: 'Gras', slot: 1, share: 0.6, members: ['grass'], folded: false },
  { key: 'hay', n: 2, label: 'Gras (hay)', slot: 2, share: 0.4, members: ['hay'], folded: false },
];

describe('donut tooltip (F14)', () => {
  it('floats in document.body, outside the clipping panel', () => {
    const { container } = render(
      <div style={{ overflow: 'hidden' }}>
        <DonutChart slices={slices} title="Bedeutungen" selected={null} />
      </div>,
    );
    const slice = container.querySelectorAll('g.ws-slice')[1]!;
    fireEvent.focus(slice);
    const tip = document.body.querySelector('.ws-donut-tip');
    expect(tip).not.toBeNull();
    expect(container.contains(tip)).toBe(false);
    expect(tip!.textContent).toContain('Gras (hay)');
    expect((tip as HTMLElement).style.position).toBe('fixed');
    fireEvent.blur(slice);
    expect(document.body.querySelector('.ws-donut-tip')).toBeNull();
  });
});
