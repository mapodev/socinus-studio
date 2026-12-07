/** Transient UI state of the shell: command palette and settings dialog (not persisted). */
import { create } from 'zustand';

export type SettingsTab = 'general' | 'reader' | 'shortcuts' | 'ai' | 'about';

interface UiState {
  palette: { open: boolean; query: string };
  settings: SettingsTab | null;
  openPalette: (query?: string) => void;
  togglePalette: () => void;
  closePalette: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
}

export const useUi = create<UiState>()((set) => ({
  palette: { open: false, query: '' },
  settings: null,
  openPalette: (query = '') => set({ palette: { open: true, query } }),
  togglePalette: () => set((s) => ({ palette: { open: !s.palette.open, query: '' } })),
  closePalette: () => set({ palette: { open: false, query: '' } }),
  openSettings: (tab = 'general') => set({ settings: tab, palette: { open: false, query: '' } }),
  closeSettings: () => set({ settings: null }),
}));
