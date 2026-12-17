/** Open state and last choices of the RNT 1630 reading edition dialog (File › Export, one box). */
import { create } from 'zustand';
import type { RntEditionFormat, RntEditionLayout } from '../../ipc/api';
import { DEFAULT_LAYOUT } from './model';

interface RntEditionUi {
  open: boolean;
  /** Books chosen last (kept while the app runs). */
  books: number[];
  format: RntEditionFormat;
  layout: RntEditionLayout;
  show: (books?: number[]) => void;
  close: () => void;
  setBooks: (books: number[]) => void;
  setFormat: (format: RntEditionFormat) => void;
  setLayout: (patch: Partial<RntEditionLayout>) => void;
}

export const useRntEdition = create<RntEditionUi>()((set) => ({
  open: false,
  books: [],
  format: 'pdf',
  layout: DEFAULT_LAYOUT,
  show: (books) => set((s) => ({ open: true, books: books ?? s.books })),
  close: () => set({ open: false }),
  setBooks: (books) => set({ books }),
  setFormat: (format) => set({ format }),
  setLayout: (patch) => set((s) => ({ layout: { ...s.layout, ...patch } })),
}));

export function openRntEdition(books?: number[]): void {
  useRntEdition.getState().show(books);
}
