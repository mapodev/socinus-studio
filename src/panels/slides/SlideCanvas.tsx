/** A slide drawn on a canvas that follows its CSS size (thumbnails, preview, presenter view). */
import { useEffect, useMemo, useRef, useState } from 'react';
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
}

export function SlideCanvas({ slide, style, theme, format, blackout = false, className, label }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const labels = useSlideLabels();
  const [fontsLoaded, setFontsLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    void slideFontsReady().then(() => alive && setFontsLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const paint = () => paintCanvas(canvas, slide, { style, theme, format, labels, blackout });
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [slide, style, theme, format, labels, blackout, fontsLoaded]);

  return (
    <canvas
      ref={ref}
      className={`slide-canvas${className ? ` ${className}` : ''}`}
      style={{ aspectRatio: format === '16:9' ? '16 / 9' : '4 / 3', ['--slide-ratio' as string]: format === '16:9' ? 16 / 9 : 4 / 3 }}
      role="img"
      aria-label={label}
    />
  );
}
