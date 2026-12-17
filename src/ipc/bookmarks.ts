/**
 * Bookmarks with categories and visited places (src-tauri/src/commands/bookmarks.rs, V030-PLAN F1).
 * Every mutation is undoable and announces the user-data area `bookmarks` or `history`.
 */
import { invoke } from './invoke';
import type { Anchor, Bookmark, HistoryEntry, MarkColor } from './api';

/** A bookmark with its category, manual position and note. */
export interface BookmarkEntry extends Bookmark {
  categoryId: number | null;
  position: number;
  note: string;
}

export interface BookmarkCategory {
  id: number;
  name: string;
  color: MarkColor;
  position: number;
  createdAt: number;
  updatedAt: number;
  /** Bookmarks in the category. */
  count: number;
}

export interface BookmarkFilter {
  category?: number | null;
  /** Only bookmarks without a category (ignored when `category` is set). */
  uncategorized?: boolean;
  /** Text in label or note. */
  query?: string | null;
}

export type BookmarkSort = 'canon' | 'date' | 'manual';

/** Where `addTo` puts the bookmark: a category id, `null` = explicitly without category, `'keep'` =
 * no choice (a new bookmark comes without category, an existing one keeps its own). */
export type CategoryChoice = number | null | 'keep';

/** What `addTo` did: a new bookmark, an existing one moved to another category, or left as it was. */
export interface AddedBookmark {
  bookmark: BookmarkEntry;
  outcome: 'added' | 'moved' | 'kept';
}

/** Where the next page of visits starts (the last entry of the previous page). */
export interface HistoryCursor {
  visitedAt: number;
  id: number;
}

/** Longest category name (Rust `bookmarks::MAX_CATEGORY_NAME`). */
export const MAX_CATEGORY_NAME = 60;
/** Most bookmarks one list call returns. */
export const MAX_BOOKMARKS = 5000;

/** The bookmarks of the Go › Bookmarks menu: newest `perGroup` per filled category (first `groups`)
 * and without category; `more` = some were left out. */
export interface MenuBookmarks {
  bookmarks: BookmarkEntry[];
  more: boolean;
}

export const bookmarksApi = {
  list: (filter: BookmarkFilter = {}, sort: BookmarkSort = 'date') => invoke<BookmarkEntry[]>('bookmarks_list', { filter, sort }),
  /** Bounded menu slice (`bookmarks_menu`), never the whole list. */
  menu: (perGroup: number, groups: number) => invoke<MenuBookmarks>('bookmarks_menu', { perGroup, groups }),
  addTo: (anchor: Anchor, label: string, category: CategoryChoice) =>
    invoke<AddedBookmark>('bookmark_add_to', {
      anchor,
      label,
      categoryId: typeof category === 'number' ? category : null,
      uncategorized: category === null,
    }),
  update: (id: number, label: string, note: string, categoryId: number | null) => invoke<BookmarkEntry>('bookmark_update', { id, label, note, categoryId }),
  move: (ids: number[], categoryId: number | null) => invoke<number>('bookmarks_move', { ids, categoryId }),
  reorder: (ids: number[]) => invoke<void>('bookmarks_reorder', { ids }),
  remove: (ids: number[]) => invoke<number>('bookmarks_delete', { ids }),
  categories: () => invoke<BookmarkCategory[]>('bookmark_categories'),
  createCategory: (name: string, color: MarkColor) => invoke<BookmarkCategory>('bookmark_category_create', { name, color }),
  renameCategory: (id: number, name: string) => invoke<BookmarkCategory>('bookmark_category_rename', { id, name }),
  recolorCategory: (id: number, color: MarkColor) => invoke<BookmarkCategory>('bookmark_category_recolor', { id, color }),
  deleteCategory: (id: number) => invoke<void>('bookmark_category_delete', { id }),
  reorderCategories: (ids: number[]) => invoke<void>('bookmark_category_reorder', { ids }),
  history: (limit = 200, before: HistoryCursor | null = null) => invoke<HistoryEntry[]>('history_list', { limit, before }),
  deleteHistory: (id: number) => invoke<void>('history_delete', { id }),
};
