/**
 * Highlights in the reader (B07, L70) as pure functions: which mark a verse shows, how a selection
 * becomes highlight ranges, which older marks a new colour replaces, and the undo of a removal.
 * Highlights made in the reader carry no edition (`version: null`), so they show in every edition
 * and in parallel mode; ranges are canon IDs.
 */
import type { Anchor, Highlight, MarkColor, MarkStyle } from '../../ipc/api';

export interface VerseMark {
  fill: Highlight | null;
  underline: Highlight | null;
}

type BibleAnchor = Extract<Anchor, { type: 'bible' }>;

function bibleRange(h: Highlight): BibleAnchor | null {
  return h.anchor.type === 'bible' ? h.anchor : null;
}

/** Marks of a verse (its canon IDs); the newest highlight of each style wins. */
export function markOf(canonIds: readonly number[], highlights: readonly Highlight[]): VerseMark {
  let fill: Highlight | null = null;
  let underline: Highlight | null = null;
  for (const h of highlights) {
    const a = bibleRange(h);
    if (!a || !canonIds.some((id) => id >= a.canonFrom && id <= a.canonTo)) continue;
    if (h.style === 'fill' && (!fill || newer(h, fill))) fill = h;
    if (h.style === 'underline' && (!underline || newer(h, underline))) underline = h;
  }
  return { fill, underline };
}

function newer(a: Highlight, b: Highlight): boolean {
  return a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id);
}

/** Marks per verse key for a list of verses (`key` → canon IDs). */
export function marksBy<K>(verses: readonly { key: K; canonIds: readonly number[] }[], highlights: readonly Highlight[]): Map<K, VerseMark> {
  const out = new Map<K, VerseMark>();
  if (highlights.length === 0) return out;
  for (const v of verses) {
    const m = markOf(v.canonIds, highlights);
    if (m.fill || m.underline) out.set(v.key, m);
  }
  return out;
}

/** The highlight a click on a marked verse removes: the newest one (fill or underline). */
export function topMark(m: VerseMark | undefined): Highlight | null {
  if (!m) return null;
  if (m.fill && m.underline) return newer(m.fill, m.underline) ? m.fill : m.underline;
  return m.fill ?? m.underline;
}

/** Selected canon IDs as contiguous runs [from, to] (consecutive verses of one chapter). */
export function runsOf(canonIds: Iterable<number>): [number, number][] {
  const sorted = [...new Set(canonIds)].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const id of sorted) {
    const last = runs.at(-1);
    if (last && id === last[1] + 1 && Math.floor(id / 1000) === Math.floor(last[1] / 1000)) last[1] = id;
    else runs.push([id, id]);
  }
  return runs;
}

/** Anchors for highlighting a selection: one per run, valid for every edition. */
export function selectionAnchors(canonIds: Iterable<number>): BibleAnchor[] {
  return runsOf(canonIds).map(([canonFrom, canonTo]) => ({ type: 'bible', version: null, canonFrom, canonTo }));
}

/**
 * Highlights of `style` lying completely inside one of `runs`: a new colour over the same verses
 * replaces them instead of piling up.
 */
export function replacedBy(highlights: readonly Highlight[], runs: readonly [number, number][], style: MarkStyle): Highlight[] {
  return highlights.filter((h) => {
    const a = bibleRange(h);
    return h.style === style && a != null && a.version == null && runs.some(([f, t]) => a.canonFrom >= f && a.canonTo <= t);
  });
}

/** Bible highlights covering at least one of the selected canon IDs (any edition, both styles). */
export function touching(highlights: readonly Highlight[], selection: ReadonlySet<number>): Highlight[] {
  const ids = [...selection];
  return highlights.filter((h) => {
    const a = bibleRange(h);
    return a != null && ids.some((id) => id >= a.canonFrom && id <= a.canonTo);
  });
}

/** What Undo needs to restore a removed highlight. */
export interface RemovedMark {
  anchor: Anchor;
  color: MarkColor;
  style: MarkStyle;
}

export function removedMark(h: Highlight): RemovedMark {
  return { anchor: h.anchor, color: h.color, style: h.style };
}

/** CSS class of a verse with marks ("hl-yellow ul-blue"). */
export function markClass(m: VerseMark | undefined): string {
  if (!m) return '';
  const parts: string[] = [];
  if (m.fill) parts.push(`hl hl-${m.fill.color}`);
  if (m.underline) parts.push(`ul ul-${m.underline.color}`);
  return parts.join(' ');
}

/** Work highlights by block id (newest per style), for the work panel. */
export function workMarks(highlights: readonly Highlight[], workSlug: string, lang: string): Map<number, VerseMark> {
  const out = new Map<number, VerseMark>();
  for (const h of highlights) {
    if (h.anchor.type !== 'work' || h.anchor.workSlug !== workSlug || h.anchor.lang !== lang) continue;
    const cur = out.get(h.anchor.blockId) ?? { fill: null, underline: null };
    if (h.style === 'fill' && (!cur.fill || newer(h, cur.fill))) cur.fill = h;
    if (h.style === 'underline' && (!cur.underline || newer(h, cur.underline))) cur.underline = h;
    out.set(h.anchor.blockId, cur);
  }
  return out;
}
