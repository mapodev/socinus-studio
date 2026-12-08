/**
 * Pure logic of the word-study donut charts: folding small slices into "Other", stable colour slots,
 * donut geometry, slice selection, the corpus drill-down (testament → book group → book) and the
 * numbered senses of a lexicon definition with the passages they cite.
 */
import { CANON_BOOK_GROUPS, parseLexiconReferences, type BookGroupId } from '../../core/bibleref';
import type { Testament } from '../../ipc/api';
import { styledText } from '../lexicon/lexiconMarkup';

/** Categorical colour slots (`--c-chart-1` … `--c-chart-8`); everything past them folds into Other. */
export const SLOTS = 8;
/** Slices under this share of the total fold into Other. */
export const MIN_SHARE = 0.02;
export const OTHER_KEY = '\u0000other';

export interface SliceInput {
  key: string;
  n: number;
  label: string;
}

export interface DisplaySlice extends SliceInput {
  /** Colour slot 1–8; null = the neutral "Other" grey. */
  slot: number | null;
  share: number;
  /** Keys behind the Other slice (filterable ones). */
  members: string[];
  /** Part of the folded remainder (drawn grey when Other is expanded). */
  folded: boolean;
}

/**
 * Display slices: up to eight named slices at ≥ 2 % each, the rest in one "Other" slice
 * (`extraN` = occurrences the server did not list). With `expanded`, Other's members are drawn
 * one by one, still grey: a ninth hue is never generated.
 */
export function foldSlices(input: readonly SliceInput[], opts: { extraN?: number; expanded?: boolean; otherLabel: string }): DisplaySlice[] {
  const extraN = opts.extraN ?? 0;
  const sorted = [...input].sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
  const total = sorted.reduce((a, s) => a + s.n, 0) + extraN;
  if (total === 0) return [];
  const named: DisplaySlice[] = [];
  const rest: SliceInput[] = [];
  for (const s of sorted) {
    if (named.length < SLOTS && s.n / total >= MIN_SHARE) {
      named.push({ ...s, slot: named.length + 1, share: s.n / total, members: [s.key], folded: false });
    } else rest.push(s);
  }
  // A lone small remainder is shown as itself rather than as "Other (1)".
  if (rest.length === 1 && extraN === 0 && named.length < SLOTS) {
    const s = rest[0]!;
    return [...named, { ...s, slot: named.length + 1, share: s.n / total, members: [s.key], folded: false }];
  }
  if (rest.length === 0 && extraN === 0) return named;
  if (opts.expanded) {
    const parts: DisplaySlice[] = rest.map((s) => ({ ...s, slot: null, share: s.n / total, members: [s.key], folded: true }));
    if (extraN > 0) parts.push({ key: OTHER_KEY, n: extraN, label: opts.otherLabel, slot: null, share: extraN / total, members: [], folded: true });
    return [...named, ...parts];
  }
  const n = rest.reduce((a, s) => a + s.n, 0) + extraN;
  return [...named, { key: OTHER_KEY, n, label: opts.otherLabel, slot: null, share: n / total, members: rest.map((s) => s.key), folded: false }];
}

/** Percent for display: one decimal under 10 %, else whole numbers; never "0 %" for a real count. */
export function percent(share: number, locale: string): string {
  if (share <= 0) return '0 %';
  const p = share * 100;
  const digits = p < 10 ? 1 : 0;
  const shown = Math.max(p, digits ? 0.1 : 1);
  return `${shown.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })} %`;
}

// --- Geometry --------------------------------------------------------------------------------------

export interface Arc {
  key: string;
  /** Angles in radians, clockwise from 12 o'clock. */
  a0: number;
  a1: number;
  d: string;
}

function point(cx: number, cy: number, r: number, a: number): string {
  return `${(cx + r * Math.sin(a)).toFixed(2)} ${(cy - r * Math.cos(a)).toFixed(2)}`;
}

/** Ring segment between radii r0 < r1 from angle a0 to a1. */
export function ringPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const sweep = a1 - a0;
  if (sweep >= Math.PI * 2 - 1e-6) {
    // Full ring: two half circles each way, the inner one reversed (even-odd hole).
    return [
      `M ${point(cx, cy, r1, 0)} A ${r1} ${r1} 0 1 1 ${point(cx, cy, r1, Math.PI)} A ${r1} ${r1} 0 1 1 ${point(cx, cy, r1, 0)} Z`,
      `M ${point(cx, cy, r0, 0)} A ${r0} ${r0} 0 1 0 ${point(cx, cy, r0, Math.PI)} A ${r0} ${r0} 0 1 0 ${point(cx, cy, r0, 0)} Z`,
    ].join(' ');
  }
  const large = sweep > Math.PI ? 1 : 0;
  return [
    `M ${point(cx, cy, r1, a0)}`,
    `A ${r1} ${r1} 0 ${large} 1 ${point(cx, cy, r1, a1)}`,
    `L ${point(cx, cy, r0, a1)}`,
    `A ${r0} ${r0} 0 ${large} 0 ${point(cx, cy, r0, a0)}`,
    'Z',
  ].join(' ');
}

/** Donut arcs with a `gap` (px, at the outer edge) of surface between neighbours. */
export function donutArcs(slices: readonly { key: string; n: number }[], cx: number, cy: number, r0: number, r1: number, gap = 2): Arc[] {
  const total = slices.reduce((a, s) => a + s.n, 0);
  if (total <= 0) return [];
  const pad = slices.length > 1 ? gap / r1 : 0;
  let a = 0;
  return slices.map((s) => {
    const sweep = (s.n / total) * Math.PI * 2;
    const full = slices.length === 1;
    const a0 = full ? 0 : a + pad / 2;
    const a1 = full ? Math.PI * 2 : Math.max(a0 + 0.004, a + sweep - pad / 2);
    a += sweep;
    return { key: s.key, a0, a1, d: ringPath(cx, cy, r0, r1, a0, a1) };
  });
}

// --- Selection -------------------------------------------------------------------------------------

export interface ChartSelection {
  /** Key of the selected display slice. */
  slice: string;
  label: string;
  /** Keys the concordance filters by (members of Other included). */
  keys: string[];
}

/** Click on a slice: select it, or clear when it is already selected. Other without members is inert. */
export function toggleSelection(current: ChartSelection | null, slice: Pick<DisplaySlice, 'key' | 'label' | 'members'>): ChartSelection | null {
  if (current?.slice === slice.key) return null;
  if (slice.members.length === 0) return current;
  return { slice: slice.key, label: slice.label, keys: [...slice.members] };
}

/** Arrow-key focus movement around the ring (wraps). */
export function nextIndex(index: number, count: number, key: string): number {
  if (count === 0) return -1;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (index + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return index;
  }
}

// --- Corpus drill-down -----------------------------------------------------------------------------

export interface CorpusNode {
  /** `OT`/`NT`, `g:<group id>` or `b:<book>`. */
  key: string;
  n: number;
  books: number[];
  kind: 'testament' | 'group' | 'book';
  group?: BookGroupId;
  testament: Testament;
  book?: number;
}

function testamentOf(book: number): Testament {
  return book >= 40 ? 'NT' : 'OT';
}

/**
 * Children at a drill-down path (`[]`, `['NT']`, `['NT', 'g:pauline']`). A level with a single
 * testament or group is skipped (a Greek word has no OT slice to show).
 */
export function corpusLevel(books: readonly { book: number; n: number }[], path: readonly string[]): { nodes: CorpusNode[]; path: string[] } {
  const count = (list: readonly number[]) => books.filter((b) => list.includes(b.book)).reduce((a, b) => a + b.n, 0);
  const present = books.filter((b) => b.n > 0);
  const resolved = [...path];
  const testaments = (['OT', 'NT'] as const)
    .map((t) => {
      const list = present.filter((b) => testamentOf(b.book) === t).map((b) => b.book);
      return { key: t, n: count(list), books: list, kind: 'testament' as const, testament: t };
    })
    .filter((n) => n.n > 0);
  if (resolved.length === 0) {
    if (testaments.length !== 1) return { nodes: testaments, path: resolved };
    resolved.push(testaments[0]!.key);
  }
  const t = resolved[0] as Testament;
  const groups: CorpusNode[] = CANON_BOOK_GROUPS.filter((g) => g.testament === t)
    .map((g) => {
      const list = present.filter((b) => g.books.includes(b.book)).map((b) => b.book);
      return { key: `g:${g.id}`, n: count(list), books: list, kind: 'group' as const, group: g.id, testament: t };
    })
    .filter((n) => n.n > 0);
  if (resolved.length === 1) {
    if (groups.length !== 1) return { nodes: groups, path: resolved };
    resolved.push(groups[0]!.key);
  }
  const group = groups.find((g) => g.key === resolved[1]);
  const nodes: CorpusNode[] = (group?.books ?? []).map((b) => ({
    key: `b:${b}`,
    n: count([b]),
    books: [b],
    kind: 'book',
    book: b,
    group: group?.group,
    testament: t,
  }));
  return { nodes, path: resolved.slice(0, 2) };
}

/** Books behind corpus keys (for the concordance filter). */
export function corpusBooks(nodes: readonly CorpusNode[], keys: readonly string[]): number[] {
  return [...new Set(nodes.filter((n) => keys.includes(n.key)).flatMap((n) => n.books))].sort((a, b) => a - b);
}

// --- Lexicon senses --------------------------------------------------------------------------------

export interface LexiconSense {
  /** `1`, `2`, … */
  num: string;
  heading: string;
  /** Canon ranges cited under this sense and its sub-senses. */
  ranges: [number, number][];
}

const TOP_SENSE = /^\s*(\d{1,2})[.)]\s+(.*)$/;

/**
 * Top-level numbered senses of a lexicon definition (Abbott-Smith `1. …`, Strong/BDB `1) …`) with
 * the passages each cites. Returns [] unless there are at least two numbered senses.
 */
export function lexiconSenses(html: string, testament: Testament): LexiconSense[] {
  const plain = styledText(html.replace(/\r/g, ''))
    .map((s) => s.text)
    .join('');
  const senses: { num: string; lines: string[] }[] = [];
  for (const line of plain.split('\n')) {
    const m = TOP_SENSE.exec(line);
    if (m && (senses.length === 0 || Number(m[1]) === Number(senses[senses.length - 1]!.num) + 1)) {
      senses.push({ num: m[1]!, lines: [m[2]!] });
    } else if (senses.length > 0) {
      // Sub-senses (`(a)`, `1a)`) and continuation lines belong to the current sense; an
      // unnumbered paragraph after the list (`SYN.:`) ends it.
      if (/^\s*(\(\w\)|\d{1,2}[a-z][.)])/.test(line) || /^\s*[a-z(]/.test(line)) senses[senses.length - 1]!.lines.push(line);
      else if (line.trim()) senses[senses.length - 1]!.lines.push('\u0000');
    }
  }
  if (senses.length < 2) return [];
  const kingdoms = testament === 'NT' ? 'lxx' : 'hebrew';
  return senses.map((s) => {
    const body = s.lines.slice(0, s.lines.includes('\u0000') ? s.lines.indexOf('\u0000') : undefined).join('\n');
    const ranges = parseLexiconReferences(body, { kingdoms }).map((r) => [r.canonFrom, r.canonTo] as [number, number]);
    const first = s.lines[0] ?? '';
    const refs = parseLexiconReferences(first, { kingdoms });
    const beforeRef = refs.length > 0 ? first.slice(0, refs[0]!.start) : first;
    // The heading ends at its colon ("Of men's love: …"); citations and notes follow it.
    const colon = beforeRef.indexOf(':');
    const cut = colon > 0 ? beforeRef.slice(0, colon) : beforeRef;
    const heading = cut.replace(/[\s:;,.(]+$/, '').trim();
    return { num: s.num, heading: heading.length > 90 ? `${heading.slice(0, 88).trimEnd()}…` : heading, ranges };
  });
}
