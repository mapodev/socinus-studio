/**
 * Typed calls of the preaching log and the stream/presentation session log (`commands/preaching.rs`,
 * FEATURES N20, A4). Part of the IPC layer; `api.ts` re-exports it. Only canon ranges, the user's
 * own titles and slide titles travel here, never text of a work or an edition.
 *
 * The Live Studio window may call `save`, `update`, `verseList` and `earlier` (allowlist
 * `commands::WINDOW_COMMANDS`).
 */
import { invoke } from './invoke';
import type { Collection } from './user';

export type PreachingKind = 'stream' | 'presentation' | 'manual';

/** Inclusive canon range `[from, to]`. */
export type CanonSpan = [number, number];

/** A time mark: a passage (`range`) or a label (slide title, work reference), at an offset. */
export interface PreachingMark {
  offsetS: number;
  range: CanonSpan | null;
  label: string;
}

export interface PreachingEntry {
  id: number;
  heldAt: number;
  durationS: number;
  kind: PreachingKind;
  title: string;
  place: string;
  passages: CanonSpan[];
  markCount: number;
  /** Empty in lists; filled by `get`, `save` and `update`. */
  marks: PreachingMark[];
  createdAt: number;
  updatedAt: number;
}

export interface PreachingInput {
  heldAt: number;
  durationS: number;
  kind: PreachingKind;
  title: string;
  place: string;
  /** Empty: the passages are the verse marks (merged in Rust). */
  passages: CanonSpan[];
  marks: PreachingMark[];
}

export interface PreachingEdit {
  title: string;
  place: string;
  heldAt: number;
  /** Replaces the passages when given. */
  passages?: CanonSpan[] | null;
}

export interface PreachingPage {
  entries: PreachingEntry[];
  total: number;
}

/** An earlier entry with an overlapping passage (duplicate warning). */
export interface EarlierUse {
  entryId: number;
  heldAt: number;
  title: string;
  place: string;
  kind: PreachingKind;
  range: CanonSpan;
  asked: CanonSpan;
}

/** Most entries one list call returns (`MAX_LIST` in `user/preaching.rs`). */
export const PREACHING_PAGE = 200;
/** Most time marks one session keeps (`MAX_MARKS`). */
export const PREACHING_MAX_MARKS = 2000;
/** Most ranges one search or duplicate check takes (`MAX_QUERY_RANGES`). */
export const PREACHING_MAX_QUERY = 50;

export const preachingApi = {
  list: (ranges: CanonSpan[] = [], limit = PREACHING_PAGE, offset = 0) => invoke<PreachingPage>('preaching_list', { ranges, limit, offset }),
  get: (id: number) => invoke<PreachingEntry>('preaching_get', { id }),
  save: (input: PreachingInput) => invoke<PreachingEntry>('preaching_save', { input }),
  update: (id: number, edit: PreachingEdit) => invoke<PreachingEntry>('preaching_update', { id, edit }),
  delete: (id: number) => invoke<void>('preaching_delete', { id }),
  /** A new verse list with the entry's passages (one undo step). */
  verseList: (id: number, name: string) => invoke<Collection>('preaching_verse_list', { id, name }),
  earlier: (ranges: CanonSpan[], exclude: number | null = null, limit = 3) =>
    invoke<EarlierUse[]>('preaching_earlier', { ranges: ranges.slice(0, PREACHING_MAX_QUERY), exclude, limit }),
};
