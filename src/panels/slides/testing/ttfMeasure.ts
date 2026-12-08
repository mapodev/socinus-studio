/**
 * Test helper: text widths from the real TTF files in `public/fonts` (advance widths from `cmap`
 * and `hmtx`, no kerning, so slightly wider than shaped text, never narrower by much). Lets layout
 * and PDF tests run in Node with the metrics of the fonts the app and Typst embed.
 */
import type { FontSpec, Measure } from '../layout';

/** The font files as data URLs (Vite inlines them; no file system access needed). */
const DATA = import.meta.glob<string>('../../../../public/fonts/*.ttf', { query: '?inline', import: 'default', eager: true });

function bytes(file: string): Uint8Array {
  const url = Object.entries(DATA).find(([path]) => path.endsWith(`/${file}`))?.[1];
  if (!url) throw new Error(`font file ${file} missing`);
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Metrics {
  unitsPerEm: number;
  advance: (codePoint: number) => number;
}

function parse(buf: Uint8Array): Metrics {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (at: number) => String.fromCharCode(buf[at]!, buf[at + 1]!, buf[at + 2]!, buf[at + 3]!);
  const tables = new Map<string, number>();
  const count = dv.getUint16(4);
  for (let i = 0; i < count; i++) {
    const rec = 12 + i * 16;
    tables.set(tag(rec), dv.getUint32(rec + 8));
  }
  const table = (tag: string) => {
    const at = tables.get(tag);
    if (at === undefined) throw new Error(`table ${tag} missing`);
    return at;
  };
  const unitsPerEm = dv.getUint16(table('head') + 18);
  const metricsCount = dv.getUint16(table('hhea') + 34);
  const hmtx = table('hmtx');
  const advanceOf = (glyph: number) => dv.getUint16(hmtx + 4 * Math.min(glyph, metricsCount - 1));

  const cmap = table('cmap');
  let f4 = -1;
  let f12 = -1;
  for (let i = 0; i < dv.getUint16(cmap + 2); i++) {
    const rec = cmap + 4 + i * 8;
    const platform = dv.getUint16(rec);
    const encoding = dv.getUint16(rec + 2);
    const sub = cmap + dv.getUint32(rec + 4);
    const format = dv.getUint16(sub);
    if (platform === 3 && encoding === 10 && format === 12) f12 = sub;
    if (platform === 3 && encoding === 1 && format === 4) f4 = sub;
  }
  const glyphOf = (cp: number): number => {
    if (f12 >= 0) {
      const groups = dv.getUint32(f12 + 12);
      for (let i = 0; i < groups; i++) {
        const g = f12 + 16 + i * 12;
        const start = dv.getUint32(g);
        const end = dv.getUint32(g + 4);
        if (cp >= start && cp <= end) return dv.getUint32(g + 8) + (cp - start);
      }
      return 0;
    }
    if (f4 < 0 || cp > 0xffff) return 0;
    const segs = dv.getUint16(f4 + 6) / 2;
    const ends = f4 + 14;
    const starts = ends + segs * 2 + 2;
    const deltas = starts + segs * 2;
    const ranges = deltas + segs * 2;
    for (let i = 0; i < segs; i++) {
      if (cp > dv.getUint16(ends + i * 2)) continue;
      const start = dv.getUint16(starts + i * 2);
      if (cp < start) return 0;
      const delta = dv.getInt16(deltas + i * 2);
      const ro = dv.getUint16(ranges + i * 2);
      if (ro === 0) return (cp + delta) & 0xffff;
      const glyph = dv.getUint16(ranges + i * 2 + ro + (cp - start) * 2);
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
    }
    return 0;
  };
  return { unitsPerEm, advance: (cp) => advanceOf(glyphOf(cp)) };
}

const FILES: Record<string, string> = {
  'display:600': 'InterDisplay-SemiBold.ttf',
  'display:700': 'InterDisplay-Bold.ttf',
  'text:400': 'InterText-Regular.ttf',
  'text:500': 'InterText-Medium.ttf',
  'text:600': 'InterText-SemiBold.ttf',
  'text:400:i': 'InterText-Italic.ttf',
  'text:600:i': 'InterText-SemiBoldItalic.ttf',
  'small:400': 'InterSmall-Regular.ttf',
  'small:500': 'InterSmall-Medium.ttf',
  'small:600': 'InterSmall-SemiBold.ttf',
  'hebrew:400': 'NotoSansHebrew-Regular.ttf',
  'hebrew:500': 'NotoSansHebrew-Medium.ttf',
};

const cache = new Map<string, Metrics>();

/** The font file of a spec (as the app loads it); throws for faces that do not exist. */
export function fontFile(font: Pick<FontSpec, 'family' | 'weight' | 'italic'>): string {
  const key = `${font.family}:${font.weight}${font.italic ? ':i' : ''}`;
  const file = FILES[key];
  if (!file) throw new Error(`no font face ${key}`);
  return file;
}

function metrics(font: FontSpec): Metrics {
  const file = fontFile(font);
  let m = cache.get(file);
  if (!m) {
    m = parse(bytes(file));
    cache.set(file, m);
  }
  return m;
}

export const ttfMeasure: Measure = (text, font) => {
  const m = metrics(font);
  let units = 0;
  let chars = 0;
  for (const ch of text) {
    units += m.advance(ch.codePointAt(0) ?? 0);
    chars++;
  }
  return (units / m.unitsPerEm) * font.size + (font.tracking ?? 0) * font.size * chars;
};
