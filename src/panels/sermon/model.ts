/**
 * Sermon editor (FEATURES L64, B32): the outline document (points, sub-points, passages,
 * illustrations, notes) and its two outputs from one source — a slide deck (through the outline
 * builder of the slides module) and the handout PDF (template "sermon"). Pure: no React, no IPC.
 */
import { formatReference, parsePolishReferences, parseReferences, type DisplayLang } from '../../core/bibleref';
import type { ExportedQuote, PdfData, Anchor } from '../../ipc/api';
import type { UiLang } from '../../app/i18n';
import { rangeLabel, type CanonRange } from '../../app/docTitle';
import type { OutlineDoc, OutlineSection } from '../slides/deck';
import { parseRunSheet, type RunSheet } from './runsheet';

export type ItemKind = 'point' | 'passage' | 'illustration' | 'note';
export const ITEM_KINDS: readonly ItemKind[] = ['point', 'passage', 'illustration', 'note'];
export const MAX_LEVEL = 3;

export interface SermonItem {
  id: string;
  kind: ItemKind;
  /** 0 = main point, 1 = sub-point … up to 3. */
  level: number;
  text: string;
  /** Passage chips of the item. */
  refs: CanonRange[];
  /** "Main point" marker (the run sheet gives each one a cue). */
  main?: boolean;
  /** Sub-items hidden in the editor. */
  collapsed?: boolean;
  /** Uid of the library illustration the item came from. */
  illustration?: string;
}

/** Outline numbering: I./1./a)/i. (classic), I./A./1./a) (outline), 1./1.1/1.1.1 (decimal), none. */
export type NumberingStyle = 'classic' | 'outline' | 'decimal' | 'none';
export const NUMBERING_STYLES: readonly NumberingStyle[] = ['classic', 'outline', 'decimal', 'none'];

export interface SermonDoc {
  type: 'sermon';
  /** Sermon text (main passage). */
  passage: CanonRange | null;
  version: string;
  lang: UiLang;
  items: SermonItem[];
  /** Absent = classic. */
  numbering?: NumberingStyle;
  /** Own speaking rate (words per minute); absent = the default of the UI language. */
  wpm?: number;
  /** Target length in minutes. */
  targetMin?: number;
  /** Run sheet built from the outline and edited by the user (`runsheet.ts`). */
  runSheet?: RunSheet;
}

/** Speaking rate bounds and longest target (as checked by `user/structured.rs`). */
export const WPM_MIN = 60;
export const WPM_MAX = 250;
export const TARGET_MAX = 240;

export type NewId = () => string;

let counter = 0;
export const randomId: NewId = () => {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
};

export function newSermon(passage: CanonRange | null, version: string, lang: UiLang, newId: NewId = randomId): SermonDoc {
  return { type: 'sermon', passage, version, lang, items: [{ id: newId(), kind: 'point', level: 0, text: '', refs: [] }] };
}

export function parseSermon(value: unknown): SermonDoc | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Partial<SermonDoc>;
  if (v.type !== 'sermon') return null;
  const lang: UiLang = v.lang === 'en' || v.lang === 'pl' ? v.lang : 'de';
  const doc: SermonDoc = {
    type: 'sermon',
    passage: v.passage ?? null,
    version: v.version ?? '',
    lang,
    items: (v.items ?? []).map((i) => {
      const item: SermonItem = {
        id: i.id ?? '',
        kind: ITEM_KINDS.includes(i.kind as ItemKind) ? (i.kind as ItemKind) : 'point',
        level: Math.max(0, Math.min(MAX_LEVEL, i.level ?? 0)),
        text: i.text ?? '',
        refs: i.refs ?? [],
      };
      if (i.main) item.main = true;
      if (i.collapsed) item.collapsed = true;
      if (typeof i.illustration === 'string' && i.illustration) item.illustration = i.illustration;
      return item;
    }),
  };
  if (v.numbering && v.numbering !== 'classic' && NUMBERING_STYLES.includes(v.numbering)) doc.numbering = v.numbering;
  const wpm = cleanWpm(v.wpm);
  if (wpm != null) doc.wpm = wpm;
  const target = cleanTarget(v.targetMin);
  if (target != null) doc.targetMin = target;
  const sheet = parseRunSheet(v.runSheet);
  if (sheet) doc.runSheet = sheet;
  return doc;
}

/** A speaking rate the document may store (whole words per minute in bounds), else null. */
export function cleanWpm(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && Math.round(v) >= WPM_MIN && Math.round(v) <= WPM_MAX ? Math.round(v) : null;
}

/** A target length the document may store (whole minutes, 1 … 240), else null. */
export function cleanTarget(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && Math.round(v) >= 1 && Math.round(v) <= TARGET_MAX ? Math.round(v) : null;
}

/** Sets or clears (null) the document's speaking rate, numbering or target. */
export function setDocOption(doc: SermonDoc, patch: { wpm?: number | null; targetMin?: number | null; numbering?: NumberingStyle }): SermonDoc {
  const out: SermonDoc = { ...doc };
  if ('wpm' in patch) {
    const w = cleanWpm(patch.wpm);
    if (w == null) delete out.wpm;
    else out.wpm = w;
  }
  if ('targetMin' in patch) {
    const m = cleanTarget(patch.targetMin);
    if (m == null) delete out.targetMin;
    else out.targetMin = m;
  }
  if (patch.numbering) {
    if (patch.numbering === 'classic') delete out.numbering;
    else out.numbering = patch.numbering;
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// Editing
// -------------------------------------------------------------------------------------------------

/** Inserts a new item after `index` (-1: at the start) with the level of the item before it. */
export function insertItem(doc: SermonDoc, index: number, kind: ItemKind, newId: NewId = randomId): { doc: SermonDoc; id: string } {
  const id = newId();
  const prev = doc.items[index];
  const level = prev ? (kind === 'point' ? prev.level : Math.min(MAX_LEVEL, prev.kind === 'point' ? prev.level + 1 : prev.level)) : 0;
  const items = [...doc.items];
  items.splice(index + 1, 0, { id, kind, level, text: '', refs: [] });
  return { doc: { ...doc, items }, id };
}

export function updateItem(doc: SermonDoc, id: string, patch: Partial<Omit<SermonItem, 'id'>>): SermonDoc {
  return { ...doc, items: doc.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) };
}

export function removeItem(doc: SermonDoc, id: string): SermonDoc {
  return { ...doc, items: doc.items.filter((i) => i.id !== id) };
}

/** Indent (+1) or outdent (-1); an item is at most one level deeper than the one before it. */
export function shiftItem(doc: SermonDoc, id: string, delta: -1 | 1): SermonDoc {
  const index = doc.items.findIndex((i) => i.id === id);
  if (index < 0) return doc;
  const max = index === 0 ? 0 : Math.min(MAX_LEVEL, doc.items[index - 1]!.level + 1);
  const level = Math.max(0, Math.min(max, doc.items[index]!.level + delta));
  return updateItem(doc, id, { level });
}

/** Moves an item one place up (-1) or down (+1). */
export function moveItem(doc: SermonDoc, id: string, delta: -1 | 1): SermonDoc {
  const i = doc.items.findIndex((x) => x.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= doc.items.length) return doc;
  const items = [...doc.items];
  [items[i], items[j]] = [items[j]!, items[i]!];
  return { ...doc, items };
}

/** End (exclusive) of the block of item `index`: the item and the items below it with a deeper level. */
export function blockEnd(items: readonly SermonItem[], index: number): number {
  const level = items[index]?.level ?? 0;
  let end = index + 1;
  while (end < items.length && items[end]!.level > level) end += 1;
  return end;
}

/** Whether the item has sub-items (items right below it with a deeper level). */
export function hasChildren(items: readonly SermonItem[], index: number): boolean {
  return blockEnd(items, index) > index + 1;
}

/**
 * Moves an item together with its sub-items past the previous (-1) or next (+1) block of the same
 * level under the same parent (a main point moves as a whole section).
 */
export function moveBlock(doc: SermonDoc, id: string, delta: -1 | 1): SermonDoc {
  const items = doc.items;
  const start = items.findIndex((x) => x.id === id);
  if (start < 0) return doc;
  const level = items[start]!.level;
  const end = blockEnd(items, start);
  if (delta < 0) {
    let prev = start - 1;
    while (prev >= 0 && items[prev]!.level > level) prev -= 1;
    if (prev < 0 || items[prev]!.level < level) return doc;
    return { ...doc, items: [...items.slice(0, prev), ...items.slice(start, end), ...items.slice(prev, start), ...items.slice(end)] };
  }
  if (end >= items.length || items[end]!.level < level) return doc;
  const nextEnd = blockEnd(items, end);
  return { ...doc, items: [...items.slice(0, start), ...items.slice(end, nextEnd), ...items.slice(start, end), ...items.slice(nextEnd)] };
}

/** Ids of the items hidden by a collapsed item above them. */
export function hiddenItems(items: readonly SermonItem[]): Set<string> {
  const hidden = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    if (!items[i]!.collapsed || hidden.has(items[i]!.id)) continue;
    const end = blockEnd(items, i);
    for (let k = i + 1; k < end; k += 1) hidden.add(items[k]!.id);
  }
  return hidden;
}

/** Toggles the collapse of an item (only items with sub-items collapse). */
export function toggleCollapsed(doc: SermonDoc, id: string): SermonDoc {
  const index = doc.items.findIndex((i) => i.id === id);
  const item = doc.items[index];
  if (!item) return doc;
  if (item.collapsed) return { ...doc, items: doc.items.map((i) => (i.id === id ? withoutKey(i, 'collapsed') : i)) };
  return hasChildren(doc.items, index) ? updateItem(doc, id, { collapsed: true }) : doc;
}

/** Toggles the "main point" marker of an item. */
export function toggleMain(doc: SermonDoc, id: string): SermonDoc {
  const item = doc.items.find((i) => i.id === id);
  if (!item) return doc;
  return item.main ? { ...doc, items: doc.items.map((i) => (i.id === id ? withoutKey(i, 'main') : i)) } : updateItem(doc, id, { main: true });
}

function withoutKey(item: SermonItem, key: 'main' | 'collapsed' | 'illustration'): SermonItem {
  const out = { ...item };
  delete out[key];
  return out;
}

/** The items marked as main points, in order (input of the run sheet). */
export function mainPoints(doc: SermonDoc): SermonItem[] {
  return doc.items.filter((i) => i.main);
}

/** What the library hands to the outline: own text, passages, its uid. */
export interface LibraryPick {
  uid: string;
  title: string;
  body: string;
  passages: readonly (readonly [number, number])[];
}

/** Inserts an illustration from the library after `index` (-1: at the start). */
export function insertIllustration(doc: SermonDoc, index: number, pick: LibraryPick, newId: NewId = randomId): { doc: SermonDoc; id: string } {
  const r = insertItem(doc, index, 'illustration', newId);
  const text = pick.body.trim() || pick.title.trim();
  const refs = pick.passages.slice(0, 12).map(([a, b]) => ({ canonFrom: a, canonTo: b }));
  return { doc: updateItem(r.doc, r.id, { text, refs, illustration: pick.uid }), id: r.id };
}

/** Links an item to a library illustration (after "Save to library"). */
export function linkIllustration(doc: SermonDoc, id: string, uid: string | null): SermonDoc {
  if (uid) return updateItem(doc, id, { illustration: uid });
  return { ...doc, items: doc.items.map((i) => (i.id === id ? withoutKey(i, 'illustration') : i)) };
}

/** Passages written in a text ("Röm 8,28; Joh 3,16") as canon ranges. */
export function parseChips(text: string, lang: DisplayLang): CanonRange[] {
  // The strict parser has no Polish table: Polish short forms ("J 3,16", "Rz 8,28") come from the
  // Polish interpreter, which takes the input only as a whole.
  const refs = parseReferences(text, { lang: lang === 'en' ? 'en' : 'de' }).filter((r) => r.confidence >= 0.5);
  const pl = lang === 'pl' ? parsePolishReferences(text) : [];
  return (pl.length > refs.length ? pl : refs).map((r) => ({ canonFrom: r.canonFrom, canonTo: r.canonTo }));
}

export function addChips(doc: SermonDoc, id: string, chips: readonly CanonRange[]): SermonDoc {
  const item = doc.items.find((i) => i.id === id);
  if (!item) return doc;
  const refs = [...item.refs];
  for (const c of chips) if (!refs.some((r) => r.canonFrom === c.canonFrom && r.canonTo === c.canonTo)) refs.push(c);
  return updateItem(doc, id, { refs: refs.slice(0, 12) });
}

export function removeChip(doc: SermonDoc, id: string, index: number): SermonDoc {
  const item = doc.items.find((i) => i.id === id);
  return item ? updateItem(doc, id, { refs: item.refs.filter((_, k) => k !== index) }) : doc;
}

/**
 * Number of each item in the printed outline: classic "I.", "1.", "a)", "i." (like the PDF
 * template's default), outline "I.", "A.", "1.", "a)", decimal "1.", "1.1", "1.1.1", or none.
 */
export function itemNumbers(items: readonly SermonItem[], style: NumberingStyle = 'classic'): string[] {
  const counts = [0, 0, 0, 0];
  const roman = (n: number) => ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'][n] ?? String(n);
  const letter = (n: number) => String.fromCharCode(96 + Math.min(26, n));
  const small = (n: number) => roman(n).toLowerCase();
  return items.map((it) => {
    const l = Math.max(0, Math.min(MAX_LEVEL, it.level));
    counts[l] = (counts[l] ?? 0) + 1;
    for (let d = l + 1; d <= MAX_LEVEL; d += 1) counts[d] = 0;
    const n = counts[l]!;
    switch (style) {
      case 'none':
        return '';
      case 'decimal': {
        const parts = counts.slice(0, l + 1).map((c) => Math.max(1, c));
        return l === 0 ? `${n}.` : parts.join('.');
      }
      case 'outline':
        return [`${roman(n)}.`, `${letter(n).toUpperCase()}.`, `${n}.`, `${letter(n)})`][l]!;
      default:
        return [`${roman(n)}.`, `${n}.`, `${letter(n)})`, `${small(n)}.`][l]!;
    }
  });
}

// -------------------------------------------------------------------------------------------------
// Outputs
// -------------------------------------------------------------------------------------------------

/**
 * The outline for the slide builder (`slidesFromOutline`): the sermon text first, every main
 * point a section, sub-points as point slides, passages as verse slides. Illustrations and notes
 * are speaker material and stay off the slides. Passage queries are written in `refLang`, the
 * reference language of the edition the slides load.
 */
export function sermonOutline(doc: SermonDoc, title: string, refLang: DisplayLang): OutlineDoc {
  const ref = (r: CanonRange) => formatReference(r.canonFrom, r.canonTo, refLang, 'short');
  const sections: OutlineSection[] = [];
  if (doc.passage) sections.push({ heading: '', entries: [{ kind: 'passage', query: ref(doc.passage) }] });
  let current: OutlineSection | null = null;
  for (const it of doc.items) {
    if (it.kind === 'illustration' || it.kind === 'note') continue;
    const text = it.text.trim();
    if (it.kind === 'point' && it.level === 0 && text) {
      current = { heading: text, entries: [] };
      sections.push(current);
    } else {
      if (!current) {
        current = { heading: '', entries: [] };
        sections.push(current);
      }
      if (it.kind === 'point' && text) current.entries.push({ kind: 'point', text });
    }
    for (const r of it.refs) current?.entries.push({ kind: 'passage', query: ref(r) });
    if (it.kind === 'passage' && it.refs.length === 0 && text) current?.entries.push({ kind: 'passage', query: text });
  }
  return { title, sections: sections.filter((s) => s.heading !== '' || s.entries.length > 0) };
}

/** Items with their numbers in the document's style. */
function withNumbers(doc: SermonDoc): { item: SermonItem; number: string }[] {
  const numbers = itemNumbers(doc.items, doc.numbering);
  return doc.items.map((item, i) => ({ item, number: numbers[i] ?? '' }));
}

/** Data for the sermon PDF template (numbers only when the style is not the template's own). */
export function sermonPdfData(doc: SermonDoc, title: string): PdfData {
  return {
    title,
    passages: doc.passage ? [{ from: doc.passage.canonFrom, to: doc.passage.canonTo }] : [],
    versions: doc.version ? [doc.version] : [],
    outline: withNumbers(doc)
      .filter(({ item: i }) => i.text.trim() !== '' || i.refs.length > 0)
      .map(({ item: i, number }) => ({
        text: i.text,
        level: i.level,
        kind: i.kind,
        refs: i.refs.map((r) => ({ from: r.canonFrom, to: r.canonTo })),
        ...(doc.numbering && doc.numbering !== 'classic' ? { number } : {}),
      })),
    noteLines: 4,
  };
}

export interface SermonLabels {
  kind: string;
  sermonText: string;
  illustration: string;
  note: string;
}

/** Anchors an export needs, in the order `sermonMarkdown` consumes them: the sermon text only. */
export function sermonExportAnchors(doc: SermonDoc): Anchor[] {
  return doc.passage ? [{ type: 'bible', version: doc.version || null, canonFrom: doc.passage.canonFrom, canonTo: doc.passage.canonTo }] : [];
}

/** The sermon outline as Markdown (nested list; passages as references). */
export function sermonMarkdown(doc: SermonDoc, title: string, labels: SermonLabels, resolved: readonly (ExportedQuote | undefined)[]): string {
  const out: string[] = [`# ${title}`, '', `*${labels.kind}*`, ''];
  if (doc.passage) {
    out.push(`## ${labels.sermonText}: ${rangeLabel(doc.passage, doc.lang)}${doc.version ? ` (${doc.version})` : ''}`, '');
    const r = resolved[0];
    if (r?.text) out.push(`> ${r.text}`, `> — ${r.citation}`, '');
  }
  const numbers = itemNumbers(doc.items, doc.numbering);
  doc.items.forEach((it, i) => {
    if (!it.text.trim() && it.refs.length === 0) return;
    const indent = '   '.repeat(it.level);
    const refs = it.refs.map((r) => rangeLabel(r, doc.lang)).join('; ');
    let text = it.text.trim().replace(/\r?\n/g, ' ');
    if (it.kind === 'illustration') text = `*${labels.illustration}:* ${text}`;
    if (it.kind === 'note') text = `*${labels.note}:* ${text}`;
    if (it.level === 0 && it.kind === 'point') text = `**${text}**`;
    out.push(`${indent}- ${numbers[i] ? `${numbers[i]} ` : ''}${text}${refs ? ` (${refs})` : ''}`.replace(/\s+$/, ''));
  });
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
