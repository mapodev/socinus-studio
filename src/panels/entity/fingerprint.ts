/**
 * Model of the author citation fingerprint (FEATURES B11, `commands/fingerprint.rs`): pure helpers
 * for the shares, bar lengths and author choices shown on the author page. Counts and references
 * only — the commands return no text.
 */
import type { WorkInfo } from '../../ipc/api';
import type { AuthorFingerprint, DecadeCount } from '../../ipc/entity';

/** Passages listed before "Show all". */
export const PASSAGES_FIRST = 15;

/** Old and New Testament shares in whole percent (summing to 100; both 0 without references). */
export function testamentShare(fp: Pick<AuthorFingerprint, 'otRefs' | 'ntRefs'>): { ot: number; nt: number } {
  const total = fp.otRefs + fp.ntRefs;
  if (total <= 0) return { ot: 0, nt: 0 };
  const ot = Math.round((fp.otRefs / total) * 100);
  return { ot, nt: 100 - ot };
}

/** Bar length in percent of the largest value (at least 2 % for a non-zero value). */
export function barPct(n: number, max: number): number {
  if (n <= 0 || max <= 0) return 0;
  return Math.max(2, Math.min(100, Math.round((n / max) * 1000) / 10));
}

/** Other authors of the catalogue for "Compare with…", alphabetical, without `self`. */
export function otherAuthors(works: WorkInfo[], self: string): string[] {
  const names = new Set<string>();
  for (const w of works) if (w.author && w.author !== self) names.add(w.author);
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** Decades as columns with their height in percent of the busiest decade. */
export function decadeColumns(decades: DecadeCount[]): { decade: number; refs: number; works: number; pct: number }[] {
  const max = Math.max(0, ...decades.map((d) => d.refs));
  return decades.map((d) => ({ ...d, pct: barPct(d.refs, max) }));
}

/** Similarity 0–1 as whole percent. */
export const similarityPct = (s: number) => Math.round(Math.max(0, Math.min(1, s)) * 100);

/** Stable key of a passage (`from-to`). */
export const passageKey = (p: { canonFrom: number; canonTo: number }) => `${p.canonFrom}-${p.canonTo}`;
