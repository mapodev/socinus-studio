/**
 * Pure logic of the book builder (V030 F17): block defaults, reordering, passage input, the
 * Markdown-subset toolbar of own text and the labels of blocks. No React, no IPC — tested in
 * `model.test.ts`. Blocks hold references only; texts are fetched in Rust when typesetting.
 */
import { formatReference, type DisplayLang } from '../../core/bibleref';
import { parsePassages } from '../pdf/model';
import { MAX_PARALLEL, MAX_PASSAGES, MAX_VERSIONS, type BlockData, type BlockKind, type BookPassage, type BookSettings } from '../../ipc/bookbuilder';

/** Moves the item at `from` to index `to` (both clamped); returns a new array. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = list.slice();
  if (from < 0 || from >= out.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, item!);
  return out;
}

/** Index where a dragged block lands when dropped before (`after` false) or after `target`. */
export function dropIndex(from: number, target: number, after: boolean): number {
  const to = after ? target + 1 : target;
  return from < to ? to - 1 : to;
}

/** A fresh block of a kind (Bible blocks start with the given editions). */
export function newBlock(kind: BlockKind, versions: readonly string[]): BlockData {
  switch (kind) {
    case 'heading':
      return { kind, text: '', level: 1 };
    case 'text':
      return { kind, text: '' };
    case 'bible':
      return { kind, passages: [], versions: versions.slice(0, MAX_VERSIONS), layout: 'sequential', verseNumbers: true };
    case 'pageBreak':
      return { kind };
    case 'quote':
      throw new Error('quote blocks come from a work passage');
  }
}

/** A Bible block is complete enough to be stored (Rust refuses empty passages/editions). */
export function isStorable(b: BlockData): boolean {
  if (b.kind !== 'bible') return true;
  return b.passages.length > 0 && b.versions.length > 0 && b.versions.length <= (b.layout === 'parallel' ? MAX_PARALLEL : MAX_VERSIONS);
}

/** Passages typed by the user („Joh 1,1–5; Ps 23“), at most `MAX_PASSAGES`. */
export function parseBookPassages(input: string, uiLang: string): BookPassage[] {
  return parsePassages(input, uiLang)
    .slice(0, MAX_PASSAGES)
    .map(({ from, to }) => ({ from, to }));
}

function refLang(uiLang: string): DisplayLang {
  return uiLang === 'en' || uiLang === 'pl' ? uiLang : 'de';
}

/** „Joh 1,1-5; Ps 23“ — the input form of stored passages. */
export function passagesLabel(passages: readonly BookPassage[], uiLang: string): string {
  return passages.map((p) => formatReference(p.from, p.to, refLang(uiLang), 'short')).join('; ');
}

/** Toggling an edition: parallel blocks hold at most four, others six. */
export function toggleVersion(b: Extract<BlockData, { kind: 'bible' }>, code: string): Extract<BlockData, { kind: 'bible' }> {
  if (b.versions.includes(code)) return { ...b, versions: b.versions.filter((v) => v !== code) };
  const max = b.layout === 'parallel' ? MAX_PARALLEL : MAX_VERSIONS;
  if (b.versions.length >= max) return b;
  return { ...b, versions: [...b.versions, code] };
}

/** Switching to side by side keeps the first four editions. */
export function setLayout(b: Extract<BlockData, { kind: 'bible' }>, layout: 'sequential' | 'parallel'): Extract<BlockData, { kind: 'bible' }> {
  return { ...b, layout, versions: layout === 'parallel' ? b.versions.slice(0, MAX_PARALLEL) : b.versions };
}

export interface TextEdit {
  text: string;
  start: number;
  end: number;
}

/**
 * Bold/italic for the selection of a textarea: wraps it in `**`/`*`, or removes the markers when
 * the selection is already wrapped. Without a selection the markers are inserted around the caret.
 */
export function toggleMarker(text: string, start: number, end: number, marker: '**' | '*'): TextEdit {
  const n = marker.length;
  const before = text.slice(Math.max(0, start - n), start);
  const after = text.slice(end, end + n);
  // `*` must not mistake the inner star of `**` for its own marker.
  const wrapped = before === marker && after === marker && (marker === '**' || (text[start - 2] !== '*' && text[end + 1] !== '*'));
  if (wrapped) {
    return { text: text.slice(0, start - n) + text.slice(start, end) + text.slice(end + n), start: start - n, end: end - n };
  }
  return { text: text.slice(0, start) + marker + text.slice(start, end) + marker + text.slice(end), start: start + n, end: end + n };
}

/** Turns the lines touched by the selection into list items (`- ` or `1. `), or back. */
export function toggleList(text: string, start: number, end: number, kind: 'bullet' | 'ordered'): TextEdit {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', Math.max(start, end - 1));
  const lineEnd = nl === -1 ? text.length : nl;
  const lines = text.slice(lineStart, lineEnd).split('\n');
  const pattern = kind === 'bullet' ? /^- / : /^\d+\. /;
  const all = lines.every((l) => pattern.test(l) || l.trim() === '');
  const out = lines.map((l, i) => {
    if (l.trim() === '') return l;
    const bare = l.replace(/^(- |\d+\. )/, '');
    if (all) return bare;
    return kind === 'bullet' ? `- ${bare}` : `${i + 1}. ${bare}`;
  });
  const block = out.join('\n');
  return { text: text.slice(0, lineStart) + block + text.slice(lineEnd), start: lineStart, end: lineStart + block.length };
}

/** Default settings of a new book. */
export function defaultSettings(title: string, uiLang: string): BookSettings {
  const lang = uiLang === 'en' || uiLang === 'pl' ? uiLang : 'de';
  return { title, subtitle: '', author: '', lang, pageSize: 'a5', font: 'atkinson', toc: true, cover: true };
}

/** A safe file name from the book title. */
export function fileName(title: string, ext: 'pdf' | 'md'): string {
  const stem = title.trim().replace(/[\\/:*?"<>|]/g, '_') || 'book';
  return `${stem}.${ext}`;
}

/** The default editions of a new Bible block: the user's default plus the UI language's free one. */
export function defaultVersions(defaultVersion: string, uiLang: string): string[] {
  return [defaultVersion || (uiLang === 'pl' ? 'PLBG' : uiLang === 'en' ? 'KJV' : 'LUT1912')];
}

/** Passages of picked verses: one per run of neighbouring canon IDs (sorted, duplicates dropped). */
export function passageRuns(ids: readonly number[]): BookPassage[] {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  const out: BookPassage[] = [];
  for (const id of sorted) {
    const last = out[out.length - 1];
    if (last && id === last.to + 1) last.to = id;
    else out.push({ from: id, to: id });
  }
  return out;
}

/** A Bible block for verses picked elsewhere (reader, verse list, search hit). */
export function bibleBlock(passages: BookPassage[], version: string | null | undefined, fallback: string): BlockData {
  return { kind: 'bible', passages: passages.slice(0, MAX_PASSAGES), versions: [version || fallback], layout: 'sequential', verseNumbers: true };
}
