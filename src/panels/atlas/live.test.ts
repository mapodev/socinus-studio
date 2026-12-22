// @vitest-environment happy-dom
/** The atlas view on air (package S7): styles written inline, label fonts embedded, the snapshot's size. */
import { describe, expect, it, vi } from 'vitest';
import { embeddedFonts, inlineStyles, snapshotSize } from './live';

describe('atlas snapshot', () => {
  it('writes the computed presentation properties inline and names the label fonts', () => {
    const doc = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg"><rect class="ov-map-sea"/><text class="atlas-label">Jerusalem</text></svg>', 'image/svg+xml');
    const src = doc.documentElement;
    const dst = src.cloneNode(true) as Element;
    const css: Record<string, Record<string, string>> = {
      rect: { fill: 'rgb(230, 238, 247)', stroke: 'none' },
      text: { fill: 'rgb(88, 97, 115)', 'font-family': '"Inter Small", system-ui, sans-serif', 'font-size': '3.2px', 'font-weight': '600' },
    };
    const families = inlineStyles(src, dst, (el) => ({ getPropertyValue: (p: string) => css[el.tagName.toLowerCase()]?.[p] ?? '' }));
    expect(dst.querySelector('rect')!.getAttribute('style')).toBe('fill:rgb(230, 238, 247);stroke:none');
    expect(dst.querySelector('text')!.getAttribute('style')).toContain('font-family:"Inter Small", system-ui, sans-serif');
    expect([...families]).toEqual(['Inter Small']);
  });

  it('embeds the faces of the label font as data URLs', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }));
    vi.stubGlobal('fetch', fetchMock);
    const rule = (family: string, url: string, weight: string) => {
      const r = Object.create(CSSFontFaceRule.prototype) as CSSFontFaceRule;
      Object.defineProperty(r, 'style', { value: { getPropertyValue: (p: string) => ({ 'font-family': `'${family}'`, src: `url('${url}') format('truetype')`, 'font-weight': weight })[p] ?? '' } });
      return r;
    };
    const sheet = { cssRules: [rule('Inter Small', '/fonts/InterSmall-Regular.ttf', '400'), rule('Inter Text', '/fonts/InterText-Regular.ttf', '400')] } as unknown as CSSStyleSheet;
    const css = await embeddedFonts(new Set(['Inter Small']), [sheet]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(css).toBe('@font-face{font-family:"Inter Small";src:url(data:font/ttf;base64,AQID) format("truetype");font-weight:400;font-style:normal}');
    vi.unstubAllGlobals();
  });

  it('draws the longer side at 1920 pixels in the panel aspect', () => {
    expect(snapshotSize(800, 450)).toEqual({ w: 1920, h: 1080 });
    expect(snapshotSize(400, 600)).toEqual({ w: 1280, h: 1920 });
  });
});
