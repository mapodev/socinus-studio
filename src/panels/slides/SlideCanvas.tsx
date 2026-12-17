/** A slide drawn on a canvas that follows its CSS size (thumbnails, preview, presenter view). */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../app/i18n';
import type { Slide, SlideFormat, SlideStyle } from './deck';
import type { LayoutLabels } from './layout';
import type { ThemeId } from './themes';
import { paintCanvas, slideFontsReady } from './render';

export function useSlideLabels(): LayoutLabels {
  const t = useT();
  const wordmark = t('slides.wordmark');
  const wordStudy = t('slides.wordStudy');
  const quotePending = t('slides.quotePending');
  return useMemo(() => ({ wordmark, wordStudy, quotePending }), [wordmark, wordStudy, quotePending]);
}

interface Props {
  slide: Slide | null;
  style: SlideStyle;
  /** Deck theme; missing = Socinus. */
  theme?: ThemeId;
  format: SlideFormat;
  blackout?: boolean;
  className?: string;
  label?: string;
  /**
   * Paint only near the visible part of the scroll area (thumbnails of a long deck): a canvas far
   * out of view is not painted and gives its pixel buffer back, and is painted when it comes near.
   */
  lazy?: boolean;
}

/** How far outside the visible area a lazy canvas is still painted (so scrolling shows no gaps). */
const LAZY_MARGIN = '400px 0px';

/** The nearest ancestor that scrolls (`null`: the viewport). */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === 'auto' || overflowY === 'scroll') return p;
  }
  return null;
}

export const SlideCanvas = memo(function SlideCanvas({ slide, style, theme, format, blackout = false, className, label, lazy = false }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const labels = useSlideLabels();
  const [fontsLoaded, setFontsLoaded] = useState(false);
  const [near, setNear] = useState(!lazy);

  useEffect(() => {
    let alive = true;
    void slideFontsReady().then(() => alive && setFontsLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    if (!lazy || !canvas || typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    // Margins count only for the root, so observe against the scroll area itself.
    const io = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), { root: scrollParent(canvas), rootMargin: LAZY_MARGIN });
    io.observe(canvas);
    return () => io.disconnect();
  }, [lazy]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (!near) {
      // Out of view: give the pixel buffer back (the CSS box keeps its size).
      canvas.width = 1;
      canvas.height = 1;
      return;
    }
    const paint = () => paintCanvas(canvas, slide, { style, theme, format, labels, blackout });
    paint();
    // A drag of a splitter reports many sizes per frame: paint once per frame.
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        paint();
      });
    });
    ro.observe(canvas);
    return () => {
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [slide, style, theme, format, labels, blackout, fontsLoaded, near]);

  return (
    <canvas
      ref={ref}
      className={`slide-canvas${className ? ` ${className}` : ''}`}
      style={{ aspectRatio: format === '16:9' ? '16 / 9' : '4 / 3', ['--slide-ratio' as string]: format === '16:9' ? 16 / 9 : 4 / 3 }}
      role="img"
      aria-label={label}
    />
  );
});
