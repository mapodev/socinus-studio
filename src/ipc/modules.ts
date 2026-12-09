/**
 * User modules (src-tauri/src/commands/modules.rs): import (stage → preview → commit), the module
 * manager, and the read queries of commentaries, dictionaries, cross references, devotionals and
 * personal books. Imported Bibles need no own calls: their `U_…` codes work in every Bible call.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Testament, VersionInfo } from './api';

export type ModuleKind = 'bible' | 'commentary' | 'dictionary' | 'crossrefs' | 'devotions' | 'book';
export const MODULE_KINDS: readonly ModuleKind[] = ['bible', 'commentary', 'dictionary', 'crossrefs', 'devotions', 'book'];

export interface ModuleStats {
  books: number;
  chapters: number;
  verses: number;
  entries: number;
  mappedPct: number;
  skipped: number;
  truncated: number;
  hasStrongs: boolean;
  hasNotes: boolean;
  hasHeadings: boolean;
  hasRedLetters: boolean;
  strongKeyed: boolean;
  testaments: Testament[];
  pages: number;
  /** Bible references linked at import (books; absent in older modules). */
  refs?: number;
  /** References were linked at import (personal books): the display adds none. */
  refsLinked?: boolean;
}

export interface ModuleInfo {
  id: number;
  code: string;
  kind: ModuleKind;
  format: string;
  title: string;
  short: string;
  lang: string;
  license: string;
  description: string;
  author: string;
  enabled: boolean;
  sourceName: string;
  size: number;
  importedAt: number;
  stats: ModuleStats;
}

export interface StagedModule {
  index: number;
  code: string;
  kind: ModuleKind;
  format: string;
  title: string;
  short: string;
  lang: string;
  license: string;
  description: string;
  author: string;
  sourceName: string;
  size: number;
  stats: ModuleStats;
  duplicateOf: number | null;
  /** `[module:<code>] detail` when this item could not be converted. */
  error: string | null;
}

export interface StageResult {
  token: string;
  items: StagedModule[];
}

export interface ImportProgress {
  token: string;
  phase: 'reading' | 'unpacking' | 'indexing' | 'done';
  item: number;
  items: number;
  name: string;
  percent: number;
}

export interface ModuleRef {
  id: number;
  code: string;
  title: string;
  short: string;
  lang: string;
}

export interface CommentaryItem {
  id: number;
  canonFrom: number;
  canonTo: number;
  marker: string | null;
  /** Rich-text JSON (see `RichBlock`). */
  body: string;
}

export interface CommentaryGroup {
  module: ModuleRef;
  items: CommentaryItem[];
}

export interface DictHit {
  module: ModuleRef;
  id: number;
  topic: string;
  lemma: string | null;
  snippet: string;
}

export interface DictEntry {
  module: ModuleRef;
  id: number;
  topic: string;
  lemma: string | null;
  translit: string | null;
  strong: string | null;
  body: string;
}

export interface ModuleXref {
  module: ModuleRef;
  targetFrom: number;
  targetTo: number;
  votes: number;
}

export interface Devotion {
  module: ModuleRef;
  day: number;
  title: string;
  body: string;
}

export interface TocEntry {
  level: number;
  title: string;
  sectionId: number;
  anchor: string | null;
}

export interface BookSection {
  id: number;
  title: string;
  page: number | null;
  body: string;
  prev: number | null;
  next: number | null;
  index: number;
  count: number;
}

export interface EntryHit {
  module: ModuleRef;
  kind: ModuleKind;
  id: number;
  title: string;
  snippet: string;
  canonFrom: number | null;
  canonTo: number | null;
}

/** Rich text of module bodies: blocks of styled spans; links to verses, Strong numbers or anchors. */
export interface RichSpan {
  t: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  sup?: boolean;
  red?: boolean;
  /** Bible link: canon range. */
  r?: [number, number];
  /** Strong link: `H1234` / `G3056`. */
  g?: string;
  /** Anchor link inside a book (`doc#id`). */
  a?: string;
}

export interface RichBlock {
  k: 'p' | 'h1' | 'h2' | 'h3' | 'li' | 'q' | 'hr';
  /** Missing for `hr`. */
  s?: RichSpan[];
  ids?: string[];
}

export const PROGRESS_EVENT = 'modules://progress';

export const modulesApi = {
  list: () => invoke<ModuleInfo[]>('modules_list'),
  stage: (path: string) => invoke<StageResult>('modules_stage', { path }),
  commit: (token: string, index: number, title?: string | null, short?: string | null) =>
    invoke<ModuleInfo>('modules_commit', { token, index, title: title ?? null, short: short ?? null }),
  discard: (token: string) => invoke<void>('modules_discard', { token }),
  setEnabled: (id: number, enabled: boolean) => invoke<ModuleInfo>('modules_set_enabled', { id, enabled }),
  rename: (id: number, title: string, short: string) => invoke<ModuleInfo>('modules_rename', { id, title, short }),
  remove: (id: number) => invoke<void>('modules_delete', { id }),
  reorder: (ids: number[]) => invoke<void>('modules_reorder', { ids }),
  reindex: (id: number) => invoke<ModuleInfo>('modules_reindex', { id }),
  commentaryVerse: (canonId: number) => invoke<CommentaryGroup[]>('module_commentary_verse', { canonId }),
  commentaryChapter: (id: number, book: number, chapter: number) => invoke<CommentaryGroup>('module_commentary_chapter', { id, book, chapter }),
  commentaryMarks: (book: number, chapter: number) => invoke<number[]>('module_commentary_marks', { book, chapter }),
  dictSearch: (query: string, id?: number | null, limit?: number) => invoke<DictHit[]>('module_dict_search', { query, id: id ?? null, limit: limit ?? null }),
  dictEntry: (id: number, entry: number) => invoke<DictEntry | null>('module_dict_entry', { id, entry }),
  dictStrong: (testament: Testament, number: number) => invoke<DictEntry[]>('module_dict_strong', { testament, number }),
  dictLookup: (word: string) => invoke<DictEntry[]>('module_dict_lookup', { word }),
  xrefs: (canonId: number) => invoke<ModuleXref[]>('module_xrefs', { canonId }),
  devotions: (day: number) => invoke<Devotion[]>('module_devotions', { day }),
  bookToc: (id: number) => invoke<TocEntry[]>('module_book_toc', { id }),
  bookSection: (id: number, section?: number | null, anchor?: string | null) =>
    invoke<BookSection | null>('module_book_section', { id, section: section ?? null, anchor: anchor ?? null }),
  search: (query: string, opts: { id?: number | null; kinds?: ModuleKind[]; limit?: number } = {}) =>
    invoke<EntryHit[]>('module_search', { query, id: opts.id ?? null, kinds: opts.kinds ?? null, limit: opts.limit ?? null }),
  /** Native file dialog for module files (several allowed); null when cancelled. */
  pickFiles: async (): Promise<string[] | null> => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const r = await open({ multiple: true, directory: false });
    if (r == null) return null;
    return Array.isArray(r) ? r : [r];
  },
  /** Native folder dialog (USFM folders, unpacked SWORD modules). */
  pickFolder: async (): Promise<string | null> => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const r = await open({ directory: true, multiple: false });
    return typeof r === 'string' ? r : null;
  },
  onProgress: async (cb: (p: ImportProgress) => void): Promise<() => void> => {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<ImportProgress>(PROGRESS_EVENT, (e) => cb(e.payload));
  },
  /** Files dropped onto the window (Tauri drag-and-drop); resolves to the unsubscribe function. */
  onDrop: async (cb: (paths: string[]) => void, hover?: (over: boolean) => void): Promise<() => void> => {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    return getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === 'over' || p.type === 'enter') hover?.(true);
      else if (p.type === 'leave') hover?.(false);
      else if (p.type === 'drop') {
        hover?.(false);
        if (p.paths.length > 0) cb(p.paths);
      }
    });
  },
};

/** Parses a module body; invalid JSON gives no blocks. */
export function parseRich(json: string): RichBlock[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as RichBlock[]) : [];
  } catch {
    return [];
  }
}

/** Code of the module error (`[module:<code>] …`), or null for other errors. */
export function moduleErrorCode(e: unknown): string | null {
  const m = /\[module:([a-z-]+)\]/.exec(String(e));
  return m?.[1] ?? null;
}

/** Label of a version in pickers: imported Bibles show their short label. */
export function versionLabel(v: Pick<VersionInfo, 'code' | 'module' | 'short'>): string {
  return v.module ? v.short || v.code : v.code;
}

/** Text of a version option in pickers; imported Bibles carry the "Module" mark. */
export function versionOption(v: Pick<VersionInfo, 'code' | 'module' | 'short'>, badge: string): string {
  return v.module ? `${versionLabel(v)} · ${badge}` : v.code;
}
