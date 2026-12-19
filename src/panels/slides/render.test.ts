// @vitest-environment happy-dom
/**
 * App audit (output): a thumbnail repainted on every resize frame laid the slide out again each
 * time (every size step, every word measured). The layout is now kept per slide object.
 */
import { describe, expect, it } from 'vitest';
import { cachedLayout, drawSlide } from './render';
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

  it('keeps the 16:9 and the 9:16 layout of a slide painted for both outputs', () => {
    const slide = titleSlide('Römer 8', 'Gnade', () => 'b');
    const wide = { style: 'paper' as const, format: '16:9' as const, labels };
    const tall = { ...wide, format: '9:16' as const };
    const a = cachedLayout(slide, wide);
    const b = cachedLayout(slide, tall);
    expect(b).not.toBe(a);
    expect(cachedLayout(slide, wide)).toBe(a);
    expect(cachedLayout(slide, tall)).toBe(b);
  });
});

describe('drawSlide in portrait', () => {
  /** A 2D context that records transforms and filled rectangles. */
  function recorder() {
    const transforms: number[][] = [];
    const rects: number[][] = [];
    const ctx = {
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      fillText() {},
      setTransform(...m: number[]) {
        transforms.push(m);
      },
      fillRect(...r: number[]) {
        rects.push(r);
      },
      fillStyle: '',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      direction: 'ltr',
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, transforms, rects };
  }

  it('lays the slide out on 1080×1920 and fits it into the target', () => {
    const slide = titleSlide('Römer 8', 'Gnade', () => 'p');
    const opts = { style: 'paper' as const, format: '9:16' as const, labels };
    expect(cachedLayout(slide, opts)).toMatchObject({ width: 1080, height: 1920 });
    const { ctx, transforms, rects } = recorder();
    // A 16:9 target: the portrait slide is pillarboxed, scaled to the height.
    drawSlide(ctx, slide, opts, 1920, 1080);
    const scale = 1080 / 1920;
    expect(transforms[1]).toEqual([scale, 0, 0, scale, (1920 - 1080 * scale) / 2, 0]);
    // Black behind, then the ground of the slide at its base size.
    expect(rects[0]).toEqual([0, 0, 1920, 1080]);
    expect(rects[1]).toEqual([0, 0, 1080, 1920]);
  });
});
