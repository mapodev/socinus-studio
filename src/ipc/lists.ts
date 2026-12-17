/**
 * Typed calls of the verse list extras (`commands/lists.rs`, FEATURES B5): entry notes, section
 * headings, one order over entries and headings, and smart lists. Part of the IPC layer; `api.ts`
 * re-exports it. Every mutation is one undoable action (area `collections`).
 *
 * Notes, headings and smart lists stay on this computer (not synced; they travel in backups).
 */
import { invoke } from './invoke';
import type { Anchor, Collection, CollectionItem, MarkColor } from './user';
import type { SavedSearchFilters } from './searches';

/** Most passages a smart list yields (`user::lists::MAX_SMART_ITEMS`). */
export const SMART_MAX_ITEMS = 500;
/** Longest entry note (`MAX_NOTE`). */
export const NOTE_MAX = 4000;
/** Longest heading or smart list name (`MAX_TITLE`). */
export const HEADING_MAX = 200;

export interface ListHeading {
  id: number;
  collectionId: number;
  title: string;
  position: number;
  createdAt: number;
}

/** A row of a verse list in display order. */
export type EntryRef = { kind: 'item'; id: number } | { kind: 'heading'; id: number };

/** A Bible, Strong or grammar search run by a smart list (a saved search without name). */
export interface RuleSearch {
  kind: 'bible' | 'strong' | 'grammar';
  query: string;
  filters: SavedSearchFilters;
}

export type SmartRule =
  | { kind: 'highlight'; colors: MarkColor[] }
  | { kind: 'tag'; tag: string }
  | { kind: 'author'; author: string }
  | { kind: 'search'; search: RuleSearch };

export interface SmartList {
  id: number;
  name: string;
  rule: SmartRule;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface SmartItems {
  anchors: Anchor[];
  /** More passages matched than were returned. */
  truncated: boolean;
}

export const listsApi = {
  setNote: (id: number, note: string) => invoke<CollectionItem>('list_item_note', { id, note }),
  headings: (collectionId: number) => invoke<ListHeading[]>('list_headings', { collectionId }),
  addHeading: (collectionId: number, title: string, before: number | null = null) => invoke<ListHeading>('list_heading_add', { collectionId, title, before }),
  renameHeading: (id: number, title: string) => invoke<ListHeading>('list_heading_rename', { id, title }),
  deleteHeading: (id: number) => invoke<void>('list_heading_delete', { id }),
  entries: (collectionId: number) => invoke<EntryRef[]>('list_entries', { collectionId }),
  reorderEntries: (collectionId: number, order: EntryRef[]) => invoke<void>('list_entries_reorder', { collectionId, order }),
  smartLists: () => invoke<SmartList[]>('smart_lists'),
  createSmart: (name: string, rule: SmartRule) => invoke<SmartList>('smart_list_create', { name, rule }),
  updateSmart: (id: number, name: string, rule: SmartRule) => invoke<SmartList>('smart_list_update', { id, name, rule }),
  deleteSmart: (id: number) => invoke<void>('smart_list_delete', { id }),
  freezeSmart: (id: number, anchors: Anchor[]) => invoke<Collection>('smart_list_freeze', { id, anchors }),
  /** `highlight`, `tag` and `author` rules; `search` rules run in the UI (`panels/collections/smart.ts`). */
  ruleItems: (rule: SmartRule) => invoke<SmartItems>('smart_rule_items', { rule }),
};
