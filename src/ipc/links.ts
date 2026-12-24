/**
 * Typed calls for `socinusstudio://` links and study packs (`src-tauri/src/deeplink.rs`,
 * `commands/pack.rs`). Part of the IPC layer; `api.ts` re-exports it.
 */
import { invoke } from './invoke';
import type { Anchor } from './api';

/** Event to one window: links or packs wait in the inbox (`linksApi.take`). */
export const DEEPLINK_OPEN = 'deeplink:open';

/** Something the OS asked the app to open (`audiobook`: an `.m4b` opened with the app, AB5). */
export type Incoming = { kind: 'link'; url: string } | { kind: 'pack'; path: string } | { kind: 'audiobook'; path: string };

export type PackSection = 'document' | 'note' | 'highlight' | 'collection' | 'deck';
export type PackStatus = 'new' | 'same' | 'duplicate' | 'conflict';
export type PackChoice = 'add' | 'skip' | 'mine' | 'theirs' | 'both';

/** One line of the import preview. */
export interface PackEntry {
  section: PackSection;
  uid: string;
  title: string;
  /** Document kind (`note`/`study`/`sermon`) or highlight `color:style`. */
  kind?: string;
  anchor?: Anchor;
  /** Items of a verse list, slides of a deck. */
  count?: number;
  status: PackStatus;
  updatedAt: number;
  localId?: number;
  localTitle?: string;
  localUpdatedAt?: number;
}

export interface PackPreview {
  name: string;
  title: string;
  generator: string;
  createdAt: number;
  entries: PackEntry[];
}

export interface PackApplied {
  added: number;
  replaced: number;
  linked: number;
  skipped: number;
}

/** What can go into a pack. */
export interface PackCatalog {
  documents: { id: number; title: string; kind: string; updatedAt: number }[];
  notes: { id: number; anchor: Anchor; text: string }[];
  highlights: { id: number; anchor: Anchor; text: string }[];
  collections: { id: number; name: string; itemCount: number }[];
  decks: { id: string; title: string; updatedAt: number; slideCount: number }[];
}

export interface PackSelection {
  title: string;
  documents: number[];
  notes: number[];
  highlights: number[];
  collections: number[];
  decks: string[];
}

export const linksApi = {
  /** Takes the links and packs waiting for this window. */
  take: () => invoke<Incoming[]>('deeplink_take'),
  /** Stable id of a note document (for `socinusstudio://note/<uid>`). */
  documentUid: (id: number) => invoke<string>('user_document_uid', { id }),
  documentByUid: (uid: string) => invoke<{ id: number; kind: 'note' | 'study' | 'sermon'; title: string } | null>('user_document_by_uid', { uid }),
};

export const packApi = {
  catalog: () => invoke<PackCatalog>('pack_catalog'),
  /** Writes a pack (save dialog); the path, or null when cancelled. */
  exportPack: (selection: PackSelection) => invoke<string | null>('pack_export', { selection }),
  /** Opens a pack (`path` from the OS or a drop; otherwise the open dialog, opened at `hint`) and
   * compares it. */
  preview: (path?: string | null, hint?: string | null) => invoke<PackPreview | null>('pack_preview', { path: path ?? null, hint: hint ?? null }),
  /** Imports the previewed pack; `choices` by `<section>:<uid>`. */
  importPack: (choices: Record<string, PackChoice>) => invoke<PackApplied>('pack_import', { choices }),
  cancel: () => invoke<void>('pack_cancel'),
};
