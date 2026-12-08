/**
 * Inline layout of a work text (model: `reader/book/inline.ts` of the Socinus Bible app).
 *
 * Text, marks and Bible references become a gapless sequence of runs:
 * - Marks nest (italic around bold); each run carries every mark that fully covers it.
 *   Ranges beyond the text are clamped.
 * - Footnote marks have no width; the running number within the section stands in their place.
 *   The n-th footnote mark of a block belongs to the footnote with `ordinal` n.
 * - Hebrew is detected even without a `he` mark (the works carry none) and becomes its own run.
 * - Bible references (`ref`, confidence >= 0.9) become clickable runs; overlapping ones count once.
 * All ranges in UTF-16 like the data.
 */
import type { Mark, RefSpan } from '../../ipc/api';

export interface TextRun {
  kind: 'text';
  text: string;
  start: number;
  end: number;
  italic: boolean;
  bold: boolean;
  smallCaps: boolean;
  hebrew: boolean;
  glossaryKey: string | null;
  href: string | null;
  ref: RefSpan | null;
}

export interface FootnoteRun {
  kind: 'footnote';
  /** `footnote.ordinal` within the block, from 0. */
  ordinal: number;
  /** Running number within the section, from 1. */
  number: number;
}

export type InlineRun = TextRun | FootnoteRun;

const FSI = '⁨';
const PDI = '⁩';
/** Teamim (cantillation) and the points U+05C4/U+05C5: not shown in the works. */
const TEAMIM = /[֑-ׅ֯ׄ]/g;
const NEUTRAL = /^[\p{Z}\p{P}\s]$/u;

function isHebrew(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x0590 && code <= 0x05ff) || (code >= 0xfb1d && code <= 0xfb4f);
}

/** Splits text into Hebrew and other runs; punctuation at the edges is not part of the Hebrew run. */
export function splitHebrew(text: string): { text: string; hebrew: boolean }[] {
  const parts: { text: string; hebrew: boolean }[] = [];
  const push = (piece: string, hebrew: boolean) => {
    if (!piece) return;
    const last = parts.at(-1);
    if (last && last.hebrew === hebrew) last.text += piece;
    else parts.push({ text: piece, hebrew });
  };
  let i = 0;
  while (i < text.length) {
    if (!isHebrew(text[i] ?? '')) {
      let next = i + 1;
      while (next < text.length && !isHebrew(text[next] ?? '')) next += 1;
      push(text.slice(i, next), false);
      i = next;
      continue;
    }
    let end = i + 1;
    let cursor = i + 1;
    while (cursor < text.length) {
      const ch = text[cursor] ?? '';
      if (isHebrew(ch)) {
        cursor += 1;
        end = cursor;
      } else if (NEUTRAL.test(ch)) cursor += 1;
      else break;
    }
    push(text.slice(i, end), true);
    i = end;
  }
  return parts;
}

/** Hebrew for display: without teamim, NFC, wrapped in bidi isolates. */
export function displayHebrew(text: string): string {
  return FSI + text.replace(TEAMIM, '').normalize('NFC') + PDI;
}

const clamp = (v: number, len: number) => Math.max(0, Math.min(len, v));
const covers = (s: { start: number; end: number }, start: number, end: number) => s.start <= start && s.end >= end;

function innermost(marks: readonly Mark[], kind: string, start: number, end: number): Mark | null {
  let best: Mark | null = null;
  for (const m of marks) {
    if (m.kind === kind && covers(m, start, end) && (!best || m.end - m.start < best.end - best.start)) best = m;
  }
  return best;
}

function sameStyle(a: TextRun, b: TextRun): boolean {
  return (
    a.end === b.start &&
    a.italic === b.italic &&
    a.bold === b.bold &&
    a.smallCaps === b.smallCaps &&
    a.hebrew === b.hebrew &&
    a.glossaryKey === b.glossaryKey &&
    a.href === b.href &&
    a.ref === b.ref
  );
}

/** Builds the runs of a text. `firstFootnote` is the number of its first footnote in the section. */
export function buildRuns(text: string, marksIn: readonly Mark[], refsIn: readonly RefSpan[] = [], firstFootnote = 1): InlineRun[] {
  const length = text.length;
  const marks: Mark[] = [];
  const footnotes: number[] = [];
  for (const m of marksIn) {
    const start = clamp(m.start, length);
    const end = clamp(m.end, length);
    if (m.kind === 'fussnote') footnotes.push(start);
    else if (end > start) marks.push({ ...m, start, end });
  }
  footnotes.sort((a, b) => a - b);
  const refs: RefSpan[] = [];
  for (const r of refsIn) {
    const start = clamp(r.start, length);
    const end = clamp(r.end, length);
    if (end > start && !refs.some((o) => o.start < end && start < o.end)) refs.push({ ...r, start, end });
  }
  const cuts = new Set<number>([0, length, ...footnotes]);
  for (const s of [...marks, ...refs]) {
    cuts.add(s.start);
    cuts.add(s.end);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const runs: InlineRun[] = [];
  let next = 0;
  const emit = (run: InlineRun) => {
    const prev = runs.at(-1);
    if (run.kind === 'text' && prev?.kind === 'text' && sameStyle(prev, run)) {
      prev.text += run.text;
      prev.end = run.end;
    } else runs.push(run);
  };
  const footnotesAt = (pos: number) => {
    while (next < footnotes.length && footnotes[next] === pos) {
      emit({ kind: 'footnote', ordinal: next, number: firstFootnote + next });
      next += 1;
    }
  };
  for (let i = 0; i < points.length; i += 1) {
    const start = points[i] ?? 0;
    const end = points[i + 1];
    footnotesAt(start);
    if (end === undefined || end <= start) continue;
    const has = (kind: string) => marks.some((m) => m.kind === kind && covers(m, start, end));
    const glossary = innermost(marks, 'glossar', start, end);
    const link = innermost(marks, 'link', start, end);
    const base = {
      italic: has('kursiv') || has('latin'),
      bold: has('fett'),
      smallCaps: has('kapitaelchen'),
      glossaryKey: glossary?.key ? glossary.key : null,
      href: link?.href ? link.href : null,
      ref: refs.find((r) => covers(r, start, end)) ?? null,
    };
    const source = text.slice(start, end);
    const pieces = has('he') ? [{ text: source, hebrew: true }] : splitHebrew(source);
    let offset = start;
    for (const p of pieces) {
      emit({
        kind: 'text',
        text: p.hebrew ? displayHebrew(p.text) : p.text.normalize('NFC'),
        start: offset,
        end: offset + p.text.length,
        hebrew: p.hebrew,
        ...base,
      });
      offset += p.text.length;
    }
  }
  while (next < footnotes.length) footnotesAt(footnotes[next] ?? length);
  return runs;
}

/** Number of footnote marks in a text (for the running number of the following blocks). */
export function countFootnotes(marks: readonly Mark[]): number {
  return marks.filter((m) => m.kind === 'fussnote').length;
}
