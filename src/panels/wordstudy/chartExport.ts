/**
 * Export of a word-study chart as a standalone SVG (and PNG drawn from it): title, donut and a
 * legend of labels, counts and shares. Aggregates only; the protected edition is never exported.
 */
import { donutArcs, percent, type DisplaySlice } from './chartModel';

export interface ExportColors {
  background: string;
  text: string;
  secondary: string;
  separator: string;
  /** Slots 1–8, then the "Other" grey. */
  series: string[];
  font: string;
}

export interface ExportSpec {
  title: string;
  subtitle: string;
  slices: DisplaySlice[];
  totalLabel: string;
  locale: string;
  colors: ExportColors;
}

export function escapeXml(text: string): string {
  return text.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
}

const ROW = 22;
const W = 680;

/** Standalone SVG document of the chart. */
export function chartSvg(spec: ExportSpec): { svg: string; width: number; height: number } {
  const { colors, slices } = spec;
  const r1 = 110;
  const r0 = 70;
  const cx = 32 + r1;
  const cy = 92 + r1;
  const total = slices.reduce((a, s) => a + s.n, 0);
  const height = Math.max(cy + r1 + 32, 92 + slices.length * ROW + 40);
  const color = (s: DisplaySlice) => (s.slot === null ? colors.series[8] : colors.series[s.slot - 1]) ?? colors.secondary;
  const arcs = donutArcs(slices, cx, cy, r0, r1, 2);
  const fmt = (n: number) => n.toLocaleString(spec.locale);
  const lx = cx + r1 + 48;
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="${escapeXml(colors.font)}">`,
    `<rect width="100%" height="100%" fill="${colors.background}"/>`,
    `<text x="32" y="44" font-size="22" font-weight="600" fill="${colors.text}">${escapeXml(spec.title)}</text>`,
    `<text x="32" y="68" font-size="13" fill="${colors.secondary}">${escapeXml(spec.subtitle)}</text>`,
  );
  arcs.forEach((arc, i) => {
    out.push(`<path d="${arc.d}" fill="${color(slices[i]!)}" fill-rule="evenodd"/>`);
  });
  out.push(
    `<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="26" font-weight="600" fill="${colors.text}">${fmt(total)}</text>`,
    `<text x="${cx}" y="${cy + 24}" text-anchor="middle" font-size="12" fill="${colors.secondary}">${escapeXml(spec.totalLabel)}</text>`,
  );
  slices.forEach((s, i) => {
    const y = 92 + i * ROW + 14;
    const label = s.label.length > 38 ? `${s.label.slice(0, 37)}…` : s.label;
    out.push(
      `<rect x="${lx}" y="${y - 10}" width="12" height="12" rx="3" fill="${color(s)}"/>`,
      `<text x="${lx + 20}" y="${y}" font-size="13" fill="${colors.text}">${escapeXml(label)}</text>`,
      `<text x="${W - 92}" y="${y}" font-size="13" text-anchor="end" fill="${colors.text}">${fmt(s.n)}</text>`,
      `<text x="${W - 32}" y="${y}" font-size="12" text-anchor="end" fill="${colors.secondary}">${escapeXml(percent(s.share, spec.locale))}</text>`,
    );
  });
  out.push('</svg>');
  return { svg: out.join('\n'), width: W, height };
}

/** Colours of the current theme, resolved from the `--c-*` variables. */
export function themeExportColors(root: HTMLElement = document.documentElement): ExportColors {
  const css = getComputedStyle(root);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    background: v('--c-sheet', '#ffffff'),
    text: v('--c-text', '#161b28'),
    secondary: v('--c-text-secondary', '#586173'),
    separator: v('--c-separator', '#e3e6ec'),
    series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v(`--c-chart-${i}`, '#888888')).concat(v('--c-chart-other', '#8c94a3')),
    font: v('--font-small', 'system-ui, sans-serif'),
  };
}

/** Draws the SVG at 2× into a PNG. */
export async function svgToPng(svg: string, width: number, height: number): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('SVG could not be drawn'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.scale(2, 2);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG failed'))), 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
