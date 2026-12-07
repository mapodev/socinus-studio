/** Presentation of work passages in the passage guide: excerpt segments, hits grouped by work. */
import type { Excerpt, GuideHit } from '../../ipc/api';

export interface ExcerptSegment {
  text: string;
  highlighted: boolean;
}

const ELLIPSIS = '…';

/** Splits an excerpt into text before, the reference and text after; cut edges get an ellipsis. */
export function excerptSegments(e: Excerpt): ExcerptSegment[] {
  const len = e.text.length;
  const hs = Math.max(0, Math.min(len, e.highlightStart));
  const he = Math.max(hs, Math.min(len, e.highlightEnd));
  const out: ExcerptSegment[] = [];
  const before = (e.cutStart ? ELLIPSIS : '') + e.text.slice(0, hs);
  const after = e.text.slice(he) + (e.cutEnd ? ELLIPSIS : '');
  if (before) out.push({ text: before, highlighted: false });
  if (he > hs) out.push({ text: e.text.slice(hs, he), highlighted: true });
  if (after) out.push({ text: after, highlighted: false });
  return out;
}

export interface WorkGroup {
  workId: number;
  title: string;
  author: string | null;
  hits: GuideHit[];
}

/** Groups hits by work; works in the order of their most relevant hit. */
export function groupByWork(hits: readonly GuideHit[]): WorkGroup[] {
  const groups = new Map<number, WorkGroup>();
  for (const h of hits) {
    let g = groups.get(h.workId);
    if (!g) {
      g = { workId: h.workId, title: h.workTitle, author: h.workAuthor, hits: [] };
      groups.set(h.workId, g);
    }
    g.hits.push(h);
  }
  return [...groups.values()];
}
