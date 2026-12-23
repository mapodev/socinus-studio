/**
 * Fuzzy matching and ranking of the one box. Tiers: exact > prefix > word start > substring >
 * all words found > subsequence. Matching ignores case and diacritics ("prasentation" finds
 * "Präsentation"). Recently used items get a boost, and lead the list while the box is empty.
 */
import { fold } from './intents';

export interface Rankable {
  id: string;
  label: string;
  /** Extra words that should find the item (synonyms, other languages); each line is matched as a phrase of its own. */
  keywords?: string;
  /** Matched by its source already (search hits, references): always kept, ranked by `score`. */
  fixedScore?: number;
}

const isWordStart = (t: string, i: number) => i === 0 || /[\s\-:/(,.·]/.test(t.charAt(i - 1));

/** Score of `query` against `text`; null if it does not match. Higher is better. */
export function fuzzyScore(query: string, text: string): number | null {
  return matchFolded(fold(query).trim(), fold(text));
}

/** `fuzzyScore` of texts folded already. */
function matchFolded(q: string, t: string): number | null {
  if (!q) return 0;
  if (t === q) return 1000;
  if (t.startsWith(q)) return 900 - Math.min(t.length - q.length, 99);
  const idx = t.indexOf(q);
  if (idx >= 0) return (isWordStart(t, idx) ? 800 : 650) - Math.min(idx, 99);
  const words = q.split(' ').filter(Boolean);
  if (words.length > 1 && words.every((w) => t.includes(w))) {
    return 550 + (words.every((w) => t.split(/[\s\-:/(,.·]+/).some((tw) => tw.startsWith(w))) ? 50 : 0);
  }
  // Subsequence: every query character in order. Prefer the next character right after the
  // previous match, then the next word start, then any occurrence; runs and word starts score more.
  const chars = q.replace(/ /g, '');
  let score = 0;
  let pos = 0;
  let prev = -2;
  for (const ch of chars) {
    let found = t.charAt(prev + 1) === ch && prev + 1 >= pos ? prev + 1 : -1;
    if (found < 0) {
      for (let i = t.indexOf(ch, pos); i >= 0; i = t.indexOf(ch, i + 1)) {
        if (isWordStart(t, i)) {
          found = i;
          break;
        }
      }
    }
    if (found < 0) found = t.indexOf(ch, pos);
    if (found < 0) return null;
    score += found === prev + 1 ? 12 : isWordStart(t, found) ? 9 : 1;
    prev = found;
    pos = found + 1;
  }
  // Too scattered to be meant (e.g. 3 letters spread over a long label).
  if (score < chars.length * 5) return null;
  return Math.min(500, 200 + score - Math.min(t.length, 60));
}

/**
 * The lines of labels and keywords, folded once: the box ranks the same menu, panel and action
 * texts on every key and source answer (hits of the sources carry their score and stay out).
 */
const foldedLines = new Map<string, readonly string[]>();

function linesOf(text: string): readonly string[] {
  let lines = foldedLines.get(text);
  if (!lines) foldedLines.set(text, (lines = text.split('\n').filter((l) => l.trim()).map(fold)));
  return lines;
}

/** Best score of the folded query against a text; lines are separate phrases (a label in another language), each matched on its own. */
function bestLine(q: string, text: string): number | null {
  let best: number | null = null;
  for (const line of linesOf(text)) {
    const s = matchFolded(q, line);
    if (s !== null && (best === null || s > best)) best = s;
  }
  return best;
}

/** Best score of an item (label counts fully, keywords a little less). */
export function itemScore(query: string, item: Rankable): number | null {
  return scoreItem(fold(query).trim(), item);
}

function scoreItem(q: string, item: Rankable): number | null {
  if (item.fixedScore !== undefined) return item.fixedScore;
  const own = bestLine(q, item.label);
  const kw = item.keywords ? bestLine(q, item.keywords) : null;
  const kwScore = kw === null ? null : kw - 60;
  if (own === null) return kwScore;
  return kwScore === null ? own : Math.max(own, kwScore);
}

/**
 * Ranks items for `query`: non-matching items are dropped, recent items (`recent`, most recent
 * first) get a boost. With an empty query, recent items come first in recency order, then the
 * others in their given order. Stable for equal scores.
 */
export function rankItems<T extends Rankable>(items: readonly T[], query: string, recent: readonly string[] = [], limit = 40): T[] {
  const recentRank = new Map(recent.map((id, i) => [id, i]));
  const boost = (id: string) => {
    const r = recentRank.get(id);
    return r === undefined ? 0 : 120 - Math.min(r, 20) * 4;
  };
  if (!query.trim()) {
    const withIndex = items.map((item, i) => ({ item, i, r: recentRank.get(item.id) }));
    withIndex.sort((a, b) => {
      if (a.r !== undefined || b.r !== undefined) return (a.r ?? Infinity) - (b.r ?? Infinity) || a.i - b.i;
      return a.i - b.i;
    });
    return withIndex.slice(0, limit).map((x) => x.item);
  }
  const q = fold(query).trim();
  const scored: { item: T; score: number; i: number }[] = [];
  items.forEach((item, i) => {
    const s = scoreItem(q, item);
    if (s !== null) scored.push({ item, score: s + boost(item.id), i });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const { item } of scored) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
