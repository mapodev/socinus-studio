/** Pure helpers of the study pack dialogs (FEATURES N53): selection, preview grouping, choices. */
import type { PackCatalog, PackChoice, PackEntry, PackSection, PackSelection, PackStatus } from '../../ipc/links';

/** Order of the sections in both dialogs. */
export const SECTIONS: readonly PackSection[] = ['document', 'collection', 'deck', 'note', 'highlight'];

/** Key of an entry in the import choices (the same as `user::pack::entry_key`). */
export function choiceKey(e: Pick<PackEntry, 'section' | 'uid'>): string {
  return `${e.section}:${e.uid}`;
}

/** What happens to an entry unless the user says otherwise. */
export function defaultChoice(e: Pick<PackEntry, 'status'>): PackChoice {
  switch (e.status) {
    case 'new':
      return 'add';
    case 'conflict':
      return 'mine';
    case 'duplicate':
      return 'add';
    case 'same':
      return 'skip';
  }
}

/** The choices for every entry: defaults, overridden by what the user picked. */
export function choicesFor(entries: readonly PackEntry[], picked: Readonly<Record<string, PackChoice>>): Record<string, PackChoice> {
  const out: Record<string, PackChoice> = {};
  for (const e of entries) out[choiceKey(e)] = picked[choiceKey(e)] ?? defaultChoice(e);
  return out;
}

/** Counts per status. */
export function statusCounts(entries: readonly PackEntry[]): Record<PackStatus, number> {
  const n: Record<PackStatus, number> = { new: 0, same: 0, duplicate: 0, conflict: 0 };
  for (const e of entries) n[e.status] += 1;
  return n;
}

/** Entries per section, in dialog order; empty sections left out. */
export function bySection<T extends { section: PackSection }>(entries: readonly T[]): [PackSection, T[]][] {
  return SECTIONS.map((s) => [s, entries.filter((e) => e.section === s)] as [PackSection, T[]]).filter(([, list]) => list.length > 0);
}

/** Ids of the items picked in the export dialog, per section (decks by id string). */
export type Picked = Record<PackSection, ReadonlySet<string>>;

export function emptyPicked(): Picked {
  return { document: new Set(), note: new Set(), highlight: new Set(), collection: new Set(), deck: new Set() };
}

/** All ids of a catalog section as strings (the dialog keys). */
export function catalogIds(c: PackCatalog, s: PackSection): string[] {
  switch (s) {
    case 'document':
      return c.documents.map((d) => String(d.id));
    case 'note':
      return c.notes.map((d) => String(d.id));
    case 'highlight':
      return c.highlights.map((d) => String(d.id));
    case 'collection':
      return c.collections.map((d) => String(d.id));
    case 'deck':
      return c.decks.map((d) => d.id);
  }
}

/** The export request; only ids that are still in the catalog. */
export function selectionOf(c: PackCatalog, picked: Picked, title: string): PackSelection {
  const ids = (s: PackSection) => catalogIds(c, s).filter((id) => picked[s].has(id));
  return {
    title: title.trim(),
    documents: ids('document').map(Number),
    notes: ids('note').map(Number),
    highlights: ids('highlight').map(Number),
    collections: ids('collection').map(Number),
    decks: ids('deck'),
  };
}

export function selectionSize(s: PackSelection): number {
  return s.documents.length + s.notes.length + s.highlights.length + s.collections.length + s.decks.length;
}
