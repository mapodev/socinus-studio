/** Small pure helpers of the split view: sources offered for new panes, minimum pane size. */
import type { Highlight, VersionInfo } from '../../../ipc/api';
import type { Size } from '../../../core/split/layoutTree';

export const NO_HIGHLIGHTS: readonly Highlight[] = [];

/** Height of a pane's bar (keep in step with `--sv-bar` in split.css). */
export const BAR_PX = 30;

/** Editions a new pane offers first, in this order, when the content package has them. */
const PREFERRED = ['KJV', 'LUT1912', 'RNT1630', 'ELB1905', 'BSB', 'PLBG'];

/** Sources for new panes: the preferred editions first, then every other edition in package order. */
export function sourceCandidates(versions: readonly Pick<VersionInfo, 'code'>[], primary: string): string[] {
  const codes = versions.map((v) => v.code);
  const preferred = PREFERRED.filter((c) => codes.includes(c));
  const rest = codes.filter((c) => !preferred.includes(c));
  const out = [...preferred, ...rest].filter((c) => c !== primary);
  return out.length > 0 ? out : [primary];
}

/**
 * Minimum pane size (ADR 0012 point 1): 14 em of the panel's UI font wide, the pane bar plus three
 * lines of reader text high.
 */
export function minPaneSize(emPx: number, readerFontPx: number): Size {
  return { w: Math.round(14 * emPx), h: Math.round(BAR_PX + 3 * readerFontPx * 1.72) };
}
