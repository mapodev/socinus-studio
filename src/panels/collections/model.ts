/**
 * Verse list model (FEATURES B5): rows in display order (entries and section headings), moves by
 * drag and keyboard, and the outputs built from a list — plain/HTML text for the clipboard, a
 * sermon outline, a Bible study and book builder blocks (PDF). Pure: no React, no IPC.
 *
 * Content protection: only free editions' verse text is put into a text output (the caller loads
 * it through `copyverses/load.ts`, which offers free editions only); work passages appear by their
 * reference and the user's own label/note, never with work text. Sermon, study and book outputs
 * hold references only; their own exports go through the guard as before.
 */
import type { Anchor, CollectionItem, EntryRef, ListHeading } from '../../ipc/api';
import type { BlockData } from '../../ipc/bookbuilder';
import type { CanonRange } from '../../app/docTitle';
import type { UiLang } from '../../app/i18n';
import { escapeHtml } from '../../core/cite/formats';
import { MAX_LEVEL, type SermonDoc, type SermonItem } from '../sermon/model';
import type { StudyDoc, StudyQuestion, StudySection } from '../study/model';
import { bibleBlock } from '../bookbuilder/model';

export type Row = { kind: 'heading'; key: string; heading: ListHeading } | { kind: 'item'; key: string; item: CollectionItem };

/**
 * Rows in display order. `order` comes from `list_entries`; rows it does not know yet (a change
 * that arrived in between) follow by position, so nothing is ever hidden.
 */
export function buildRows(items: readonly CollectionItem[], headings: readonly ListHeading[], order: readonly EntryRef[] | null): Row[] {
  const byItem = new Map(items.map((i) => [i.id, i]));
  const byHeading = new Map(headings.map((h) => [h.id, h]));
  const out: Row[] = [];
  const seen = new Set<string>();
  const push = (r: Row) => {
    if (seen.has(r.key)) return;
    seen.add(r.key);
    out.push(r);
  };
  for (const e of order ?? []) {
    if (e.kind === 'item') {
      const item = byItem.get(e.id);
      if (item) push({ kind: 'item', key: `i${item.id}`, item });
    } else {
      const heading = byHeading.get(e.id);
      if (heading) push({ kind: 'heading', key: `h${heading.id}`, heading });
    }
  }
  const rest: Row[] = [
    ...headings.map((heading): Row => ({ kind: 'heading', key: `h${heading.id}`, heading })),
    ...items.map((item): Row => ({ kind: 'item', key: `i${item.id}`, item })),
  ].filter((r) => !seen.has(r.key));
  rest.sort((a, b) => posOf(a) - posOf(b) || (a.kind === b.kind ? 0 : a.kind === 'heading' ? -1 : 1));
  rest.forEach(push);
  return out;
}

function posOf(r: Row): number {
  return r.kind === 'heading' ? r.heading.position : r.item.position;
}

export function refOf(r: Row): EntryRef {
  return r.kind === 'heading' ? { kind: 'heading', id: r.heading.id } : { kind: 'item', id: r.item.id };
}

/** The order after moving the row at `from` to `to` (drag and drop). */
export function moveRows(rows: readonly Row[], from: number, to: number): EntryRef[] {
  const out = rows.map(refOf);
  if (from < 0 || from >= out.length || to < 0 || to >= out.length) return out;
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x!);
  return out;
}

/** Keyboard move: Alt+↑ / Alt+↓ (one place), Alt+Home / Alt+End (to the top or the end). */
export function keyMove(key: string, index: number, count: number): number | null {
  const to = key === 'ArrowUp' ? index - 1 : key === 'ArrowDown' ? index + 1 : key === 'Home' ? 0 : key === 'End' ? count - 1 : null;
  if (to === null || to < 0 || to >= count || to === index) return null;
  return to;
}

// -------------------------------------------------------------------------------------------------
// Text output (clipboard)
// -------------------------------------------------------------------------------------------------

export interface TextOptions {
  /** Section headings of the list. */
  headings: boolean;
  /** Entry notes and remarks. */
  notes: boolean;
  /** Verse text of the chosen edition (free editions only). */
  text: boolean;
}

export const DEFAULT_TEXT_OPTIONS: TextOptions = { headings: true, notes: true, text: true };

/** What a text output needs per entry, prepared by the caller. */
export interface ItemText {
  /** Reference ("Joh 3,16"; for a work passage its citation). */
  ref: string;
  /** Verse text in the chosen edition (empty for work passages or when not loaded). */
  text: string;
}

export interface ListText {
  plain: string;
  html: string;
}

/** The list as plain text and HTML: title, headings, "ref text", remark and note per entry. */
export function renderListText(title: string, rows: readonly Row[], texts: ReadonlyMap<number, ItemText>, o: TextOptions): ListText {
  const plain: string[] = [title.trim(), ''];
  const html: string[] = [`<h2>${escapeHtml(title.trim())}</h2>`];
  for (const r of rows) {
    if (r.kind === 'heading') {
      if (!o.headings) continue;
      plain.push('', r.heading.title.toUpperCase(), '');
      html.push(`<h3>${escapeHtml(r.heading.title)}</h3>`);
      continue;
    }
    const t = texts.get(r.item.id);
    if (!t) continue;
    const body = o.text && t.text ? `${t.ref} ${t.text}` : t.ref;
    plain.push(body);
    html.push(`<p><strong>${escapeHtml(t.ref)}</strong>${o.text && t.text ? ` ${escapeHtml(t.text)}` : ''}</p>`);
    if (o.notes) {
      const extra = [r.item.label.trim(), r.item.note.trim()].filter(Boolean);
      for (const e of extra) {
        plain.push(...e.split('\n').map((l) => `    ${l}`));
        html.push(`<p style="margin-left:2em"><em>${escapeHtml(e).replace(/\n/g, '<br>')}</em></p>`);
      }
    }
  }
  return { plain: plain.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n', html: html.join('\n') };
}

/** Bible ranges of the entries that carry verse text (copy loads these). */
export function bibleRanges(rows: readonly Row[]): { id: number; from: number; to: number }[] {
  return rows.flatMap((r) => (r.kind === 'item' && r.item.anchor.type === 'bible' ? [{ id: r.item.id, from: r.item.anchor.canonFrom, to: r.item.anchor.canonTo }] : []));
}

// -------------------------------------------------------------------------------------------------
// Sermon, study, book
// -------------------------------------------------------------------------------------------------

/** Most rows a sermon or study receives (`user/structured.rs` MAX_ITEMS). */
export const MAX_DOC_ROWS = 400;

type IdGen = () => string;

function counter(prefix: string): IdGen {
  let n = 0;
  return () => `${prefix}${++n}`;
}

/**
 * A sermon outline: headings become main points, entries passages (with their remark as text),
 * notes sub-notes; work passages become illustrations by their reference.
 */
export function sermonFromRows(rows: readonly Row[], version: string, lang: UiLang, refLabel: (a: Anchor) => string, newId: IdGen = counter('l')): SermonDoc {
  const items: SermonItem[] = [];
  let base = 0;
  let first: CanonRange | null = null;
  for (const r of rows.slice(0, MAX_DOC_ROWS)) {
    if (r.kind === 'heading') {
      items.push({ id: newId(), kind: 'point', level: 0, text: r.heading.title, refs: [] });
      base = 1;
      continue;
    }
    const a = r.item.anchor;
    if (a.type === 'bible') {
      first ??= { canonFrom: a.canonFrom, canonTo: a.canonTo };
      items.push({ id: newId(), kind: 'passage', level: base, text: r.item.label, refs: [{ canonFrom: a.canonFrom, canonTo: a.canonTo }] });
    } else {
      items.push({ id: newId(), kind: 'illustration', level: base, text: [refLabel(a), r.item.label].filter(Boolean).join(' – '), refs: [] });
    }
    if (r.item.note.trim()) items.push({ id: newId(), kind: 'note', level: Math.min(MAX_LEVEL, base + 1), text: r.item.note.trim(), refs: [] });
  }
  if (items.length === 0) items.push({ id: newId(), kind: 'point', level: 0, text: '', refs: [] });
  return { type: 'sermon', passage: first, version, lang, items };
}

/**
 * A Bible study: one own section per heading (the list name before the first), a question per
 * Bible entry (reference + remark; the note as leader answer), work passages as quotes.
 * Null when the list has no Bible passage (a study needs one).
 */
export function studyFromRows(title: string, rows: readonly Row[], version: string, lang: UiLang, refLabel: (a: Anchor) => string, newId: IdGen = counter('q')): StudyDoc | null {
  const sections: StudySection[] = [];
  const quotes: StudyDoc['quotes'] = [];
  let passage: CanonRange | null = null;
  let current: StudySection = { kind: 'own', title: title.trim(), questions: [] };
  for (const r of rows.slice(0, MAX_DOC_ROWS)) {
    if (r.kind === 'heading') {
      if (current.questions.length > 0 || sections.length > 0 || current.title !== title.trim()) sections.push(current);
      current = { kind: 'own', title: r.heading.title, questions: [] };
      continue;
    }
    const a = r.item.anchor;
    if (a.type === 'bible') {
      passage ??= { canonFrom: a.canonFrom, canonTo: a.canonTo };
      const q: StudyQuestion = { id: newId(), text: [refLabel(a), r.item.label.trim()].filter(Boolean).join(' – '), answer: r.item.note.trim(), anchor: null, label: '' };
      current.questions.push(q);
    } else {
      quotes.push({ anchor: a, label: r.item.label.trim() || refLabel(a), note: r.item.note.trim() });
    }
  }
  sections.push(current);
  if (!passage) return null;
  return { type: 'study', passage, version, lang, intro: '', sections: sections.filter((s) => s.questions.length > 0 || s.title), quotes, noteLines: 6 };
}

/** Book builder blocks (PDF): heading blocks, a Bible block per entry, the remark/note as text. */
export function bookBlocksFromRows(title: string, rows: readonly Row[], fallbackVersion: string, withNotes: boolean): BlockData[] {
  const out: BlockData[] = [{ kind: 'heading', text: title.trim(), level: 1 }];
  for (const r of rows) {
    if (r.kind === 'heading') {
      out.push({ kind: 'heading', text: r.heading.title, level: 2 });
      continue;
    }
    const a = r.item.anchor;
    const note = [r.item.label.trim(), r.item.note.trim()].filter(Boolean).join('\n');
    if (a.type === 'bible') {
      out.push(bibleBlock([{ from: a.canonFrom, to: a.canonTo }], a.version ?? null, fallbackVersion));
      if (withNotes && note) out.push({ kind: 'text', text: note });
    } else {
      out.push({ kind: 'quote', anchor: a, note: withNotes ? note : '' });
    }
  }
  return out;
}
