/**
 * Pure typesetting logic of the reader: chapter → blocks (headings, paragraphs, poetry lines, psalm
 * titles) and verse piece → inline runs (words, red letters, italics, note marks).
 *
 * Model: `reader/VerseLines.tsx`, `db/layoutQueries.ts`, `db/headingQueries.ts` of Socinus Bible.
 * All character positions are UTF-16 indices into the stored verse text (like `tokens_json`).
 */
import type { VerseToken } from '../../core/tokens';
import type { Heading, HeadingKind, LayoutLine, LayoutStyle, VerseNote } from '../../ipc/reader';

/** Part of a verse inside a block; `first` = start of the verse (show its number). */
export interface Piece {
  verseIdx: number;
  from: number;
  to: number;
  first: boolean;
}

export type BlockStyle = LayoutStyle | 'verse';

export type Block =
  | { type: 'heading'; key: string; kind: HeadingKind; text: string; refsJson: string | null }
  | { type: 'para'; key: string; style: BlockStyle; stanzaBefore: boolean; pieces: Piece[] };

export interface BlockVerse {
  verse: number;
  canonId: number;
  text: string;
}

/** Psalm title or printed superscription: local verse 0 or canon verse 0 (Luther: Ps 3:1). */
export function isTitleVerse(v: BlockVerse): boolean {
  return v.verse === 0 || v.canonId % 1000 === 0;
}

/**
 * Builds the blocks of a chapter. With `verse_layout` (BSB, LXX) paragraphs and poetry lines start
 * where the source starts them; without layout every verse gets its own block (study view).
 * Headings stand before character `offset` of their verse, also in mid-verse.
 */
export function buildBlocks(verses: readonly BlockVerse[], layout: readonly LayoutLine[], headings: readonly Heading[]): Block[] {
  const hasLayout = layout.length > 0;
  const layoutByVerse = groupBy(layout, (l) => l.verse);
  const headingsByVerse = groupBy(headings, (h) => h.verse);
  const blocks: Block[] = [];
  let current: Extract<Block, { type: 'para' }> | null = null;

  const open = (style: BlockStyle, stanzaBefore: boolean, key: string) => {
    current = { type: 'para', key, style, stanzaBefore, pieces: [] };
    blocks.push(current);
    return current;
  };

  verses.forEach((v, verseIdx) => {
    const lines = layoutByVerse.get(v.verse) ?? [];
    const heads = headingsByVerse.get(v.verse) ?? [];
    const len = v.text.length;
    const cuts = new Set<number>([0]);
    for (const l of lines) if (l.offset < len) cuts.add(l.offset);
    for (const h of heads) cuts.add(Math.min(h.offset, len));
    const points = [...cuts].sort((a, b) => a - b);

    points.forEach((p, i) => {
      for (const h of heads) {
        if (Math.min(h.offset, len) === p) {
          blocks.push({ type: 'heading', key: `h${v.verse}-${h.ordinal}`, kind: h.kind, text: h.text, refsJson: h.refsJson });
          current = null;
        }
      }
      const end = points[i + 1] ?? len;
      if (end === p && !(p === 0 && len === 0)) return;
      let block: Extract<Block, { type: 'para' }> | null = current;
      if (!hasLayout) {
        if (p === 0 || block === null) block = open(isTitleVerse(v) ? 'd' : 'verse', false, `v${v.verse}-${p}`);
      } else {
        const line = lines.find((l) => l.offset === p);
        if (line && (line.starts || block === null)) block = open(line.style, line.stanzaBefore, `v${v.verse}-${p}`);
        else if (block === null) block = open(isTitleVerse(v) ? 'd' : 'p', false, `v${v.verse}-${p}`);
      }
      block!.pieces.push({ verseIdx, from: p, to: end, first: p === 0 });
    });
  });
  return blocks;
}

function groupBy<T>(items: readonly T[], key: (t: T) => number): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

export type Range = readonly [number, number];

export interface Run {
  start: number;
  end: number;
  token: VerseToken | null;
  red: boolean;
  italic: boolean;
  emph: boolean;
}

export type Inline = { type: 'run'; run: Run } | { type: 'note'; note: VerseNote } | { type: 'label'; label: string };

export interface InlineInput {
  text: string;
  tokens: readonly VerseToken[];
  from: number;
  to: number;
  red?: readonly Range[];
  italic?: readonly Range[];
  emph?: readonly Range[];
  /** Anchored notes of the verse (mark before position `anchor`). */
  notes?: readonly VerseNote[];
  /** Inserted verse labels (LXX "50a") at position `at`. */
  labels?: readonly { at: number; label: string }[];
}

const covers = (ranges: readonly Range[] | undefined, a: number, b: number) =>
  ranges?.some(([s, e]) => s <= a && b <= e) ?? false;

/**
 * Splits the piece [from, to) of a verse into runs of equal markup. Note marks and verse labels stand
 * before the run at their position; marks at the end of the verse (BSB) after the last run.
 */
export function buildInlines(input: InlineInput): Inline[] {
  const { text, tokens, from, to } = input;
  const cuts = new Set<number>([from, to]);
  const add = (n: number) => {
    if (n > from && n < to) cuts.add(n);
  };
  for (const t of tokens) {
    add(t.start);
    add(t.end);
  }
  for (const list of [input.red, input.italic, input.emph]) for (const [s, e] of list ?? []) (add(s), add(e));
  for (const n of input.notes ?? []) if (n.anchor != null) add(n.anchor);
  for (const l of input.labels ?? []) add(l.at);
  const points = [...cuts].sort((a, b) => a - b);

  const atEnd = to === text.length;
  const marksAt = (p: number, last: boolean): Inline[] => {
    const out: Inline[] = [];
    for (const l of input.labels ?? []) if (l.at === p || (last && l.at > p)) out.push({ type: 'label', label: l.label });
    for (const n of input.notes ?? []) {
      if (n.anchor == null) continue;
      if (n.anchor === p || (last && n.anchor > p)) out.push({ type: 'note', note: n });
    }
    return out;
  };

  const out: Inline[] = [];
  let tokenIdx = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    out.push(...marksAt(a, false));
    while (tokenIdx < tokens.length && tokens[tokenIdx]!.end <= a) tokenIdx += 1;
    const t = tokens[tokenIdx];
    const token = t && t.start <= a && b <= t.end ? t : null;
    out.push({
      type: 'run',
      run: {
        start: a,
        end: b,
        token,
        red: covers(input.red, a, b),
        italic: (token?.italic ?? false) || covers(input.italic, a, b),
        emph: covers(input.emph, a, b),
      },
    });
  }
  if (atEnd) out.push(...marksAt(to, true));
  return out;
}
