/**
 * Links between documents and the Markdown mirror (src-tauri/src/commands/notelinks.rs, V040
 * §1–2): backlinks ("Linked from"), the user's documents at a verse ("In your notes"),
 * autocomplete targets of `[[`, and the mirror settings. All answers are bounded.
 */
import { invoke } from './invoke';
import type { DocumentKind } from './api';

/** A document that links somewhere, with the text around the link. */
export interface LinkedDoc {
  id: number;
  kind: DocumentKind;
  title: string;
  context: string;
  /** The linked passage (verse queries; 0 otherwise). */
  canonFrom: number;
  canonTo: number;
  updatedAt: number;
}

/**
 * An answer of the link index. `complete` is false while the index still catches up (it indexes a
 * bounded number of documents per query, e.g. after a large restore): asking again shows more.
 */
export interface LinkedDocs {
  docs: LinkedDoc[];
  complete: boolean;
}

/** A document a link can point to. */
export interface LinkTarget {
  id: number;
  kind: DocumentKind;
  title: string;
}

export interface MirrorStatus {
  lastAt: number | null;
  files: number;
  lastError: string | null;
}

export interface MirrorView {
  enabled: boolean;
  folder: string | null;
  studies: boolean;
  sermons: boolean;
  status: MirrorStatus;
  folderOk: boolean;
}

export interface MirrorInput {
  enabled: boolean;
  studies: boolean;
  sermons: boolean;
  lang: string;
}

export const linkIndexApi = {
  backlinks: (id: number) => invoke<LinkedDocs>('links_backlinks', { id }),
  forPassage: (canonFrom: number, canonTo: number) => invoke<LinkedDocs>('links_for_passage', { canonFrom, canonTo }),
  targets: (query: string, limit: number, exclude: number | null) => invoke<LinkTarget[]>('links_targets', { query, limit, exclude }),
  resolveTitle: (title: string) => invoke<LinkTarget | null>('links_resolve_title', { title }),
};

export const mirrorApi = {
  get: () => invoke<MirrorView>('mirror_get'),
  set: (input: MirrorInput) => invoke<MirrorView>('mirror_set', { input }),
  /** Native folder dialog; `null` when cancelled. */
  pickFolder: (lang: string) => invoke<MirrorView | null>('mirror_pick_folder', { lang }),
  runNow: () => invoke<MirrorView>('mirror_run_now'),
  openFolder: () => invoke<void>('mirror_open_folder'),
};

/** Subscribes to finished mirror runs; resolves to the unsubscribe function. */
export async function listenMirror(cb: () => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen('mirror-changed', () => cb());
}
