/**
 * Deck formats keep their layouts: 16:9 and 4:3 give the same draw operations for every sample
 * slide, theme and colourway as before the portrait layout (docs/livestream/PLAN.md §13.5, S2
 * acceptance 2). The snapshot holds one hash per slide, so a change shows which slide moved; it was
 * written with the layout code before 9:16 existed.
 */
import { describe, expect, it } from 'vitest';
import { SLIDE_FORMATS, SLIDE_STYLES } from './deck';
import { layoutSlide } from './layout';
import { slideTheme, THEME_IDS } from './themes';
import { ttfMeasure } from './testing/ttfMeasure';
import { LABELS, limitSlides, sampleSlides } from './testing/samples';

/** cyrb53: a small, stable 53-bit string hash. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

describe('deck formats keep their draw operations', () => {
  // The limit slides too: long sources, headings and labels must not change in the deck formats.
  const slides = [...sampleSlides(), ...limitSlides()];
  for (const format of SLIDE_FORMATS) {
    it(format, () => {
      const out: Record<string, string> = {};
      for (const id of THEME_IDS) {
        const styles = id === 'socinus' ? SLIDE_STYLES : (['paper'] as const);
        for (const style of styles) {
          const theme = slideTheme(id, style);
          for (const slide of slides) {
            const layout = layoutSlide(slide, format, LABELS, ttfMeasure, theme);
            out[`${id}/${style} ${slide.kind} ${slide.id}`] = `${layout.mainSize} ${hash(JSON.stringify(layout.ops))}`;
          }
        }
      }
      expect(out).toMatchSnapshot();
    });
  }
});
