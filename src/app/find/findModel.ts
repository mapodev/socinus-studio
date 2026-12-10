/**
 * Find on page (V040-ACCORDANCE #7), pure part: folds the text of a panel (as a list of text
 * segments, one per DOM text node) and the query the same way, and returns the matches as
 * segment offsets. Folding: lower case, combining marks removed (Greek accents and breathings,
 * Hebrew points and cantillation, Polish/German diacritics), final sigma as sigma, ł as l, runs
 * of white space as one space. Each folded character remembers the original range it came from,
 * so a match maps back to exact DOM ranges (marks after a letter belong to that letter).
 */

export interface FindOptions {
  /** Match upper/lower case exactly (default: ignore case). */
  matchCase?: boolean;
  /** Match accents and points exactly (default: ignore them). */
  matchAccents?: boolean;
  /** Only whole words. */
  wholeWord?: boolean;
}

export interface FindSegment {
  text: string;
  /** A space is assumed before this segment (e.g. it starts a new block element). */
  breakBefore?: boolean;
}

/** One match: from (segment, offset) to (segment, offset), end exclusive. */
export interface FindMatch {
  startSeg: number;
  startOff: number;
  endSeg: number;
  endOff: number;
}

/** Upper limit of reported matches (a chapter or section has far fewer). */
export const MAX_MATCHES = 5000;

const MARK = /\p{M}/u;
/** Invisible characters inside words: soft hyphen, zero-width (non-)joiners and spaces, bidi marks. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u2060\uFEFF]/u;
const SPACE = /\s/u;
const WORD = /[\p{L}\p{N}\p{M}]/u;

/** Folds one character (code point) to zero, one or more characters. */
export function foldChar(ch: string, opts: FindOptions = {}): string {
  if (INVISIBLE.test(ch)) return '';
  if (SPACE.test(ch)) return ' ';
  let s = ch;
  if (!opts.matchAccents) {
    if (MARK.test(s)) return '';
    s = s.normalize('NFD').replace(/\p{M}/gu, '');
    if (s === 'ł') s = 'l';
    else if (s === 'Ł') s = 'L';
  }
  if (!opts.matchCase) s = s.toLowerCase();
  // Lower case can add marks again (İ → i + combining dot).
  if (!opts.matchAccents) s = s.replace(/\p{M}/gu, '');
  if (!opts.matchAccents && s === 'ς') s = 'σ';
  return s;
}

/** Folds a whole string (for the query): trimmed, white space collapsed. */
export function foldText(text: string, opts: FindOptions = {}): string {
  let out = '';
  for (const ch of text) {
    const f = foldChar(ch, opts);
    if (f === ' ' && (out === '' || out.endsWith(' '))) continue;
    out += f;
  }
  return out.trimEnd();
}

interface Folded {
  text: string;
  seg: Int32Array;
  start: Int32Array;
  /** End of each folded character's original range: segment and offset (marks may follow in the next segment). */
  endSeg: Int32Array;
  end: Int32Array;
}

function foldSegments(segments: readonly FindSegment[], opts: FindOptions): Folded {
  const chars: string[] = [];
  const seg: number[] = [];
  const start: number[] = [];
  const endSeg: number[] = [];
  const end: number[] = [];
  const last = () => chars[chars.length - 1];
  const extend = (si: number, to: number) => {
    endSeg[endSeg.length - 1] = si;
    end[end.length - 1] = to;
  };
  segments.forEach((s, si) => {
    let off = 0;
    let pendingBreak = !!s.breakBefore;
    for (const ch of s.text) {
      const len = ch.length;
      const f = foldChar(ch, opts);
      if (pendingBreak && f !== '') {
        pendingBreak = false;
        if (chars.length > 0 && last() !== ' ') {
          chars.push(' ');
          seg.push(si);
          start.push(0);
          endSeg.push(si);
          end.push(0);
        }
      }
      if (f === '') {
        // A mark (or an invisible character) belongs to the character before it, even across nodes.
        if (chars.length > 0 && last() !== ' ') extend(si, off + len);
      } else if (f === ' ' && last() === ' ') {
        if (seg[seg.length - 1] === si) extend(si, off + len);
      } else {
        // Per UTF-16 unit, so indices of the joined text line up with the arrays.
        for (let k = 0; k < f.length; k += 1) {
          chars.push(f[k]!);
          seg.push(si);
          start.push(off);
          endSeg.push(si);
          end.push(off + len);
        }
      }
      off += len;
    }
  });
  return {
    text: chars.join(''),
    seg: Int32Array.from(seg),
    start: Int32Array.from(start),
    endSeg: Int32Array.from(endSeg),
    end: Int32Array.from(end),
  };
}

/** All matches of `query` in the segments, in reading order, not overlapping. */
export function findMatches(segments: readonly FindSegment[], query: string, opts: FindOptions = {}): FindMatch[] {
  const q = foldText(query, opts);
  if (!q) return [];
  const f = foldSegments(segments, opts);
  const out: FindMatch[] = [];
  let from = 0;
  while (out.length < MAX_MATCHES) {
    const i = f.text.indexOf(q, from);
    if (i < 0) break;
    const j = i + q.length - 1;
    if (opts.wholeWord && (WORD.test(f.text[i - 1] ?? '') || WORD.test(f.text[j + 1] ?? ''))) {
      from = i + 1;
      continue;
    }
    out.push({
      startSeg: f.seg[i]!,
      startOff: f.start[i]!,
      endSeg: f.endSeg[j]!,
      endOff: f.end[j]!,
    });
    from = j + 1;
  }
  return out;
}

/** Index of the first match at or after the given reading position (wraps to 0). */
export function firstFrom(matches: readonly FindMatch[], seg: number, off: number): number {
  const i = matches.findIndex((m) => m.startSeg > seg || (m.startSeg === seg && m.startOff >= off));
  return i < 0 ? 0 : i;
}

/** Next/previous index with wrap-around. */
export function stepIndex(current: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}
