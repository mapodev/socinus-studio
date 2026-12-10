/**
 * One-shot requests to the "My books" shelf: files dropped onto the window, "Add file …" from the
 * menu or the library, "New book from clipboard". They wait here, in this window's memory, until
 * the shelf takes them — never in the panel's parameters, which the workspace saves with the
 * session: a saved request ran again at every start, in a duplicated session and after a layout
 * undo (0.3.1: old drops were imported again, the file dialog opened by itself, the clipboard
 * became a book).
 */
import { create } from 'zustand';
import { openPanel } from '../../app/workspaceApi';
import { booksApi } from '../../ipc/books';
import { moduleErrorCode } from '../../ipc/modules';

export type ShelfRequest = { kind: 'files'; paths: string[] } | { kind: 'pick' } | { kind: 'paste' };

interface ShelfRequests {
  queue: ShelfRequest[];
  /** Counts requests, so the shelf notices new ones. */
  seq: number;
  push: (r: ShelfRequest) => void;
  /** The waiting requests, oldest first; the queue is empty afterwards. */
  take: () => ShelfRequest[];
}

export const useShelfRequests = create<ShelfRequests>()((set, get) => ({
  queue: [],
  seq: 0,
  push: (r) => set((s) => ({ queue: [...s.queue, r], seq: s.seq + 1 })),
  take: () => {
    const q = get().queue;
    if (q.length > 0) set({ queue: [] });
    return q;
  },
}));

/** Opens (or brings forward) the shelf and asks it to handle `r` once. */
export function requestShelf(r: ShelfRequest): void {
  useShelfRequests.getState().push(r);
  openPanel('mybooks', {}, { reuse: true });
}

/**
 * Runs `use(path)`. If Rust does not know `path` as chosen or dropped in this run (`[module:pick]`,
 * ADR 0009: after a restart, say), the open dialog opens at that file and `use` runs once more
 * with the user's choice. Resolves to null when the dialog is cancelled; other errors pass through.
 */
export async function withChosenFile<T>(path: string, use: (path: string) => Promise<T>): Promise<T | null> {
  try {
    return await use(path);
  } catch (e) {
    if (moduleErrorCode(e) !== 'pick') throw e;
    const again = await booksApi.pickFile(path);
    return again ? use(again) : null;
  }
}
