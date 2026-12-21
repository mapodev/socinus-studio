/**
 * User data calls (`commands/user.rs`). Part of the IPC layer; `api.ts` re-exports everything.
 */
import { invoke } from './invoke';

// ---------------------------------------------------------------------------------------------
// User data (src-tauri/src/commands/user.rs). Work quotes are stored only as anchors; their text
// is shown via `resolveQuotes` (read throttle) and never saved.

export type MarkColor = 'yellow' | 'green' | 'teal' | 'blue' | 'violet';
export const MARK_COLORS: readonly MarkColor[] = ['yellow', 'green', 'teal', 'blue', 'violet'];
export type MarkStyle = 'fill' | 'underline';

/** Reference to a Bible passage (canon IDs, optional edition and word range) or a work passage. */
export type Anchor =
  | { type: 'bible'; version?: string | null; canonFrom: number; canonTo: number; wordFrom?: number | null; wordTo?: number | null }
  | { type: 'work'; workSlug: string; lang: string; blockId: number; charStart: number; charEnd: number };

export interface Highlight {
  id: number;
  anchor: Anchor;
  color: MarkColor;
  style: MarkStyle;
  createdAt: number;
  updatedAt: number;
}

export interface Note {
  id: number;
  anchor: Anchor;
  body: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

/** ProseMirror/TipTap JSON document. */
export interface DocJson {
  type: 'doc';
  content?: unknown[];
}

/** Kind of a note document: rich-text note, Bible study (L63) or sermon outline (L64). */
export type DocumentKind = 'note' | 'study' | 'sermon';

export interface NoteDocument {
  id: number;
  title: string;
  kind: DocumentKind;
  folderId: number | null;
  /** ProseMirror JSON for notes; typed JSON for studies and sermons (`src/panels/study/model.ts`, `src/panels/sermon/model.ts`). */
  doc: DocJson | Record<string, unknown>;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface NoteDocumentSummary {
  id: number;
  title: string;
  kind: DocumentKind;
  folderId: number | null;
  tags: string[];
  snippet: string;
  createdAt: number;
  updatedAt: number;
}

/** Filter of the document list; `folderId: 0` = outside every folder. */
export interface DocumentFilter {
  tag?: string | null;
  folderId?: number | null;
  kind?: DocumentKind | null;
  /** At most this many, the most recently changed first. */
  limit?: number | null;
}

/** A folder ("notebook", L69) of note documents. */
export interface Folder {
  id: number;
  name: string;
  position: number;
  documentCount: number;
  createdAt: number;
  updatedAt: number;
}

/** Text of an anchor for an export file (`null`: the export rule keeps only the reference). */
export interface ExportedQuote {
  text: string | null;
  citation: string;
  protected: boolean;
  truncated: boolean;
}

export interface Tag {
  id: number;
  name: string;
  count: number;
}

export interface SearchHit {
  kind: 'document' | 'note';
  id: number;
  title: string;
  snippet: string;
  anchor: Anchor | null;
  tags: string[];
  updatedAt: number;
}

export interface Collection {
  id: number;
  name: string;
  description: string;
  position: number;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CollectionItem {
  id: number;
  collectionId: number;
  anchor: Anchor;
  label: string;
  /** Longer note of the entry (multi-line plain text; local, not synced — `user::lists`). */
  note: string;
  position: number;
  addedAt: number;
}

export interface Bookmark {
  id: number;
  anchor: Anchor;
  label: string;
  createdAt: number;
}

export interface HistoryEntry {
  id: number;
  anchor: Anchor;
  visitedAt: number;
}

export interface QuotePart {
  canonId: number | null;
  text: string;
}

export interface ResolvedQuote {
  parts: QuotePart[];
  /** Edition title or "author, title – section". */
  source: string;
  protected: boolean;
  error: string | null;
}

export interface BackupCounts {
  highlights: number;
  notes: number;
  documents: number;
  collections: number;
  collectionItems: number;
  bookmarks: number;
  history: number;
  plans: number;
  drill?: number;
  bookmarkCategories?: number;
  /** Bookmark categories of the backup not taken over (empty name, limit reached). */
  categoriesSkipped?: number;
  customPlans?: number;
  /** Custom plans of the backup that could not be imported (unreadable or invalid). */
  customPlansSkipped?: number;
  memory?: number;
  /** Colour names taken from the backup (F2). */
  highlightLabels?: number;
  searches?: number;
  /** Saved searches of the backup that could not be imported (unreadable, invalid or no room). */
  searchesSkipped?: number;
  books?: number;
  /** Books of the backup that could not be imported (unreadable or invalid). */
  booksSkipped?: number;
  /**
   * Entries this version cannot read (from a newer version): kept unchanged beside the user data
   * and written into every later backup (`user::unread`).
   */
  kept?: number;
  preaching?: number;
  topicPaths?: number;
  /** Illustrations of the sermon editor's library. */
  illustrations?: number;
  /** Trainer decks and word cards. */
  trainer?: number;
  /** Verse list headings (B5). */
  collectionHeadings?: number;
  /** Smart lists (B5). */
  smartLists?: number;
  /** Bible quizzes. */
  quizzes?: number;
  /** Own cross references (A1). */
  crossLinks?: number;
  /** Chains of passages (A1). */
  chains?: number;
  /** Readings of the reading progress (A2). */
  reading?: number;
  /** Audiobook places (AB4). */
  audiobooks?: number;
  /** Audiobook bookmarks (AB4). */
  audiobookBookmarks?: number;
  /** Rows of listening statistics, per day, book and chapter (AB4). */
  listening?: number;
}

/** What a Socinus Bible backup brings that cannot be placed (per reason) or has no counterpart. */
export interface MobileImportReport {
  skipped: Record<string, number>;
  ignored: Record<string, number>;
}

export interface PickedBackup {
  name: string;
  /** Own backup or a backup of the Socinus Bible app. */
  source: 'studio' | 'socinusBible';
  encrypted: boolean;
  counts: BackupCounts | null;
  report: MobileImportReport | null;
}

export interface PlanProgress {
  planId: string;
  /** Calendar day of plan day 1 (days since 1970-01-01). */
  startDay: number;
  active: boolean;
  completed: { day: number; completedAt: number }[];
}

export type ImportMode = 'merge' | 'replace';

/**
 * Payload of `user-data-changed`. Document commands also name the documents (`ids`) and whether
 * it was only an edit of their title, body or tags (`edit`: none created, moved or deleted).
 */
export interface UserDataChange {
  area: UserDataArea;
  ids?: number[];
  edit?: boolean;
  /** Documents a delete removed (also in `ids`): asking for them again could only fail. */
  deleted?: number[];
}

/** Areas announced by the `user-data-changed` event. */
export type UserDataArea = 'highlights' | 'notes' | 'documents' | 'tags' | 'collections' | 'bookmarks' | 'history' | 'plans' | 'drill' | 'modules' | 'prayer' | 'memory' | 'searches' | 'books' | 'preaching' | 'topicpaths' | 'illustrations' | 'trainer' | 'quizzes' | 'crosslinks' | 'reading' | 'audiobooks' | 'all';

/** State of `user.db`; `recovery` is set when the start found it damaged and repaired it. */
export interface UserStatus {
  ok: boolean;
  error: string | null;
  recovery: { damagedCopy: string; restoredFrom: string | null; restoredAt: number | null } | null;
}

export const userApi = {
  status: () => invoke<UserStatus>('user_status'),

  highlightsBible: (canonFrom: number, canonTo: number, version?: string | null) =>
    invoke<Highlight[]>('user_highlights_bible', { canonFrom, canonTo, version: version ?? null }),
  highlightsWork: (workSlug: string, lang: string) => invoke<Highlight[]>('user_highlights_work', { workSlug, lang }),
  addHighlight: (anchor: Anchor, color: MarkColor, style: MarkStyle = 'fill') => invoke<Highlight>('user_add_highlight', { anchor, color, style }),
  updateHighlight: (id: number, color: MarkColor, style: MarkStyle) => invoke<Highlight>('user_update_highlight', { id, color, style }),
  deleteHighlight: (id: number) => invoke<number | null>('user_delete_highlight', { id }),

  notesBible: (canonFrom: number, canonTo: number, version?: string | null) =>
    invoke<Note[]>('user_notes_bible', { canonFrom, canonTo, version: version ?? null }),
  notesWork: (workSlug: string, lang: string) => invoke<Note[]>('user_notes_work', { workSlug, lang }),
  getNote: (id: number) => invoke<Note>('user_get_note', { id }),
  addNote: (anchor: Anchor, body: string, tags: string[] = []) => invoke<Note>('user_add_note', { anchor, body, tags }),
  updateNote: (id: number, body: string, tags: string[] = []) => invoke<Note>('user_update_note', { id, body, tags }),
  deleteNote: (id: number) => invoke<number | null>('user_delete_note', { id }),

  listDocuments: (filter: DocumentFilter = {}) =>
    invoke<NoteDocumentSummary[]>('user_list_documents', {
      filter: { tag: filter.tag ?? null, folderId: filter.folderId ?? null, kind: filter.kind ?? null },
    }),
  getDocument: (id: number) => invoke<NoteDocument>('user_get_document', { id }),
  createDocument: (title: string, doc: DocJson | object, tags: string[] = [], kind: DocumentKind = 'note', folderId: number | null = null) =>
    invoke<NoteDocument>('user_create_document', { title, doc, tags, kind, folderId }),
  /**
   * Saves an editor's state written on top of the version it loaded (`base` = its `updatedAt`).
   * If the document changed meanwhile (sync, undo, another window), the edit is kept as a
   * conflict copy (`conflictCopy`, holding the edit) and the result is the current document. The
   * editor goes on in the copy, so nothing overwrites the other text. If the document was deleted
   * meanwhile, the edit becomes a new document (`conflictCopy`, `restored: true`).
   */
  updateDocument: (id: number, title: string, doc: DocJson | object, tags: string[], base: number | null = null) =>
    invoke<NoteDocument & { conflictCopy: NoteDocument | null; restored?: boolean }>('user_update_document', { id, title, doc, tags, base }),
  deleteDocument: (id: number) => invoke<number | null>('user_delete_document', { id }),
  moveDocument: (id: number, folderId: number | null) => invoke<void>('user_move_document', { id, folderId }),
  listFolders: () => invoke<Folder[]>('user_list_folders'),
  createFolder: (name: string) => invoke<Folder>('user_create_folder', { name }),
  renameFolder: (id: number, name: string) => invoke<Folder>('user_rename_folder', { id, name }),
  deleteFolder: (id: number) => invoke<number | null>('user_delete_folder', { id }),
  /** Texts for an export file; protected passages only as far as one export check grants them. */
  exportQuotes: (anchors: Anchor[], defaultVersion?: string) =>
    invoke<ExportedQuote[]>('user_export_quotes', { anchors, defaultVersion: defaultVersion ?? null }),
  /** Save dialog for a Markdown file; the path, or `null` if cancelled. */
  saveMarkdown: (title: string, content: string) => invoke<string | null>('user_save_markdown', { title, content }),
  searchNotes: (query: string) => invoke<SearchHit[]>('user_search_notes', { query }),

  listTags: () => invoke<Tag[]>('user_list_tags'),
  renameTag: (id: number, name: string) => invoke<void>('user_rename_tag', { id, name }),
  deleteTag: (id: number) => invoke<number | null>('user_delete_tag', { id }),

  listCollections: () => invoke<Collection[]>('user_list_collections'),
  createCollection: (name: string, description = '') => invoke<Collection>('user_create_collection', { name, description }),
  updateCollection: (id: number, name: string, description: string) => invoke<Collection>('user_update_collection', { id, name, description }),
  deleteCollection: (id: number) => invoke<number | null>('user_delete_collection', { id }),
  reorderCollections: (ids: number[]) => invoke<void>('user_reorder_collections', { ids }),
  collectionItems: (collectionId: number) => invoke<CollectionItem[]>('user_collection_items', { collectionId }),
  addCollectionItem: (collectionId: number, anchor: Anchor, label = '') => invoke<CollectionItem>('user_add_collection_item', { collectionId, anchor, label }),
  updateCollectionItem: (id: number, label: string) => invoke<CollectionItem>('user_update_collection_item', { id, label }),
  removeCollectionItem: (id: number) => invoke<void>('user_remove_collection_item', { id }),
  reorderCollectionItems: (collectionId: number, ids: number[]) => invoke<void>('user_reorder_collection_items', { collectionId, ids }),

  listBookmarks: () => invoke<Bookmark[]>('user_list_bookmarks'),
  addBookmark: (anchor: Anchor, label = '') => invoke<Bookmark>('user_add_bookmark', { anchor, label }),
  deleteBookmark: (id: number) => invoke<number | null>('user_delete_bookmark', { id }),
  listHistory: (limit = 100) => invoke<HistoryEntry[]>('user_list_history', { limit }),
  addHistory: (anchor: Anchor) => invoke<HistoryEntry>('user_add_history', { anchor }),
  clearHistory: () => invoke<void>('user_clear_history'),

  /** Text of anchors for display (max. 50 per call); protected anchors count against the read throttle. */
  resolveQuotes: (anchors: Anchor[], defaultVersion?: string) =>
    invoke<ResolvedQuote[]>('user_resolve_quotes', { anchors, defaultVersion: defaultVersion ?? null }),

  /** Opens the save dialog and writes a backup; `null` if cancelled. */
  exportBackup: (password?: string | null) => invoke<string | null>('user_export_backup', { password: password || null }),
  /** Opens the file dialog; only the chosen file can be imported afterwards. */
  pickBackup: () => invoke<PickedBackup | null>('user_pick_backup'),
  importBackup: (mode: ImportMode, password?: string | null) => invoke<BackupCounts>('user_import_backup', { mode, password: password || null }),

  plans: () => invoke<PlanProgress[]>('user_plans'),
  planStart: (planId: string, startDay: number) => invoke<PlanProgress>('user_plan_start', { planId, startDay }),
  planSetActive: (planId: string, active: boolean) => invoke<PlanProgress>('user_plan_set_active', { planId, active }),
  /** `chapters`: the day's whole chapters, counted in the reading progress (A2) in the same undo step. */
  planMark: (planId: string, day: number, done: boolean, chapters?: { book: number; chapter: number }[]) =>
    invoke<PlanProgress>('user_plan_mark', { planId, day, done, chapters: chapters ?? null }),
  planRemove: (planId: string) => invoke<void>('user_plan_remove', { planId }),
};

/** Subscribes to `user-data-changed`; resolves to the unsubscribe function. */
export async function listenUserDataChanged(cb: (area: UserDataArea, change: UserDataChange) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<UserDataChange>('user-data-changed', (e) => cb(e.payload.area, e.payload));
}
