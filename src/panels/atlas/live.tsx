/**
 * "On air" in the atlas (Live package S7): the view as it is now as a picture card. The map's SVG
 * is copied with every presentation property the stylesheet gives it written inline (the theme's
 * `--c-*` colours resolved as they are now), the faces of its label font embedded, drawn on a canvas
 * and put into the Live Studio's media library as a PNG (`live_media_put`: stored by its content,
 * so the same view is kept once). The card shows it whole with the atlas's data credit
 * (OpenBible.info CC BY 4.0, Natural Earth, Wikidata).
 */
import type { RefObject } from 'react';
import { liveBridgeApi } from '../../ipc/api';
import { OnAirButton } from '../../live/content/OnAirButton';
import { newId, type RunPicture } from '../../live/scene/model';
import { svgToPng } from '../wordstudy/chartExport';

/** Presentation properties the atlas's stylesheet sets on map elements (openviews.css). */
export const MAP_PROPS = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linejoin',
  'stroke-linecap',
  'paint-order',
  'opacity',
  'vector-effect',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'visibility',
  'display',
] as const;

/** Longer side of the snapshot in pixels. */
export const SNAPSHOT_SIDE = 1920;

/** Writes the computed presentation properties of every element of `src` inline on its copy `dst`. */
export function inlineStyles(src: Element, dst: Element, read: (el: Element) => Pick<CSSStyleDeclaration, 'getPropertyValue'> = (el) => getComputedStyle(el)): Set<string> {
  const families = new Set<string>();
  const from = [src, ...src.querySelectorAll('*')];
  const to = [dst, ...dst.querySelectorAll('*')];
  from.forEach((el, i) => {
    const css = read(el);
    const decl = MAP_PROPS.map((p) => [p, css.getPropertyValue(p).trim()] as const).filter(([, v]) => v !== '');
    to[i]?.setAttribute('style', decl.map(([p, v]) => `${p}:${v}`).join(';'));
    if (el.tagName.toLowerCase() === 'text') {
      const family = css.getPropertyValue('font-family').split(',')[0]?.trim().replace(/^["']|["']$/g, '');
      if (family) families.add(family);
    }
  });
  return families;
}

/** `@font-face` rules of the document for these families, their files embedded as data URLs. */
export async function embeddedFonts(families: ReadonlySet<string>, sheets: Iterable<CSSStyleSheet> = document.styleSheets): Promise<string> {
  const out: string[] = [];
  for (const sheet of sheets) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of rules) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const family = rule.style.getPropertyValue('font-family').trim().replace(/^["']|["']$/g, '');
      if (!families.has(family)) continue;
      const url = /url\(["']?([^"')]+)["']?\)/.exec(rule.style.getPropertyValue('src'))?.[1];
      if (!url) continue;
      const res = await fetch(url);
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const weight = rule.style.getPropertyValue('font-weight') || '400';
      const style = rule.style.getPropertyValue('font-style') || 'normal';
      out.push(`@font-face{font-family:"${family}";src:url(data:font/ttf;base64,${btoa(bin)}) format("truetype");font-weight:${weight};font-style:${style}}`);
    }
  }
  return out.join('');
}

/** Size of a snapshot of a `w`×`h` element: the longer side `side` pixels, the element's aspect. */
export function snapshotSize(w: number, h: number, side = SNAPSHOT_SIDE): { w: number; h: number } {
  const k = side / Math.max(1, w, h);
  return { w: Math.max(1, Math.round(Math.max(1, w) * k)), h: Math.max(1, Math.round(Math.max(1, h) * k)) };
}

/** A PNG of the map as shown: inline styles, embedded label fonts, drawn at `SNAPSHOT_SIDE`. */
export async function mapSnapshot(svg: SVGSVGElement): Promise<Uint8Array> {
  const rect = svg.getBoundingClientRect();
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const families = inlineStyles(svg, copy);
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  // The element's own size: strokes and labels keep the proportions they have on screen.
  copy.setAttribute('width', String(Math.max(1, Math.round(rect.width))));
  copy.setAttribute('height', String(Math.max(1, Math.round(rect.height))));
  const fonts = await embeddedFonts(families);
  if (fonts) {
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = fonts;
    copy.insertBefore(style, copy.firstChild);
  }
  const size = snapshotSize(rect.width, rect.height);
  // svgToPng draws at twice the size it is given.
  return svgToPng(new XMLSerializer().serializeToString(copy), size.w / 2, size.h / 2);
}

/** The picture entry of the map's view: the snapshot stored in the media library first. */
export async function atlasEntry(svg: SVGSVGElement, caption: string, credit: string): Promise<RunPicture> {
  const item = await liveBridgeApi.mediaPut(await mapSnapshot(svg), `${caption || 'atlas'}.png`);
  return { id: newId(), kind: 'picture', mediaId: item.id, caption, credit };
}

export function AtlasOnAir({ svg, caption, credit, disabled = false }: { svg: RefObject<SVGSVGElement | null>; caption: string; credit: string; disabled?: boolean }) {
  return (
    <OnAirButton
      build={async () => {
        const el = svg.current;
        return el ? [await atlasEntry(el, caption, credit)] : [];
      }}
      disabled={disabled}
    />
  );
}
