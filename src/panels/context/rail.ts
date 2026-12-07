/** Pure helpers of the context rail: heat levels, rail visibility, verse of a passage, labels. */
import type { ContextHit, HeatVerse } from '../../ipc/context';
import type { Passage } from '../../app/store';

/** Below this panel width the docked rail collapses (FEATURES L45). */
export const RAIL_MIN_PANEL_WIDTH = 900;

/**
 * Heat level 0–4 from the number of citing works (B12: density = number of works). Thresholds
 * from the real index: the most discussed verses (John 1:1, 1:14, Phil 2:6) reach 15–20 works,
 * a quiet narrative verse one or two.
 */
export function heatLevel(works: number): 0 | 1 | 2 | 3 | 4 {
  if (works <= 0) return 0;
  if (works <= 2) return 1;
  if (works <= 7) return 2;
  if (works <= 14) return 3;
  return 4;
}

/** Heat per local verse number. */
export function heatByVerse(list: readonly HeatVerse[]): Map<number, HeatVerse> {
  return new Map(list.map((h) => [h.verse, h]));
}

export type RailMode = 'docked' | 'overlay' | 'hidden';

/**
 * How the rail shows: docked beside the text when open and the panel is wide enough; in a narrow
 * panel only as an overlay the user opened explicitly for this panel (`narrowOpen`).
 */
export function railMode(open: boolean, panelWidth: number, narrowOpen: boolean): RailMode {
  if (panelWidth >= RAIL_MIN_PANEL_WIDTH) return open ? 'docked' : 'hidden';
  return narrowOpen ? 'overlay' : 'hidden';
}

/** Canon ID of the first verse of a passage; `null` for a whole chapter. */
export function canonOfPassage(p: Passage | null | undefined): number | null {
  if (!p || p.verse == null) return null;
  return p.book * 1_000_000 + p.chapter * 1000 + p.verse;
}

/** "Author · Work · Section" without empty parts. */
export function hitMeta(hit: Pick<ContextHit, 'workAuthor' | 'workTitle' | 'sectionTitle'>): string {
  return [hit.workAuthor, hit.workTitle, hit.sectionTitle]
    .map((s) => s?.trim())
    .filter((s): s is string => !!s)
    .join(' · ');
}
