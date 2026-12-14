// @vitest-environment happy-dom
/**
 * App audit (output): a thumbnail repainted on every resize frame laid the slide out again each
 * time (every size step, every word measured). The layout is now kept per slide object.
 */
import { describe, expect, it } from 'vitest';
import { cachedLayout } from './render';
import { titleSlide } from './deck';

const labels = { wordmark: 'Socinus Studio', wordStudy: 'Wortstudie', quotePending: '…' };

describe('cachedLayout', () => {
  it('lays a slide out once per design, again after an edit or another design', () => {
    const slide = titleSlide('Römer 8', 'Gnade', () => 'a');
    const opts = { style: 'paper' as const, format: '16:9' as const, labels };
    const first = cachedLayout(slide, opts);
    expect(cachedLayout(slide, { ...opts })).toBe(first);
    expect(cachedLayout(slide, { ...opts, format: '4:3' })).not.toBe(first);
    expect(cachedLayout({ ...slide, title: 'Römer 9' }, opts)).not.toBe(first);
    expect(cachedLayout(null, opts)).toBe(cachedLayout(null, opts));
  });
});
