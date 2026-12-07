/** Which study pack dialog is open (File › Export/Import study pack, a pack opened by the OS or dropped). */
import { create } from 'zustand';

interface PackUi {
  mode: 'export' | 'import' | null;
  /** Import: a file the OS opened or the user dropped; `null` = ask with the open dialog. */
  path: string | null;
  /** Changes whenever a dialog is (re)opened, so an open import dialog reloads. */
  nonce: number;
  openExport: () => void;
  openImport: (path?: string | null) => void;
  close: () => void;
}

export const usePack = create<PackUi>()((set) => ({
  mode: null,
  path: null,
  nonce: 0,
  openExport: () => set((s) => ({ mode: 'export', path: null, nonce: s.nonce + 1 })),
  openImport: (path = null) => set((s) => ({ mode: 'import', path, nonce: s.nonce + 1 })),
  close: () => set({ mode: null, path: null }),
}));
