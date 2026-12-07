/** Transient UI state of the shell: command palette, settings and small dialogs (not persisted). */
import { create } from 'zustand';

export type SettingsTab = 'general' | 'reader' | 'shortcuts' | 'ai' | 'news' | 'about';

/** A one-line text question (name of a layout, a verse list …). */
export interface PromptRequest {
  title: string;
  value?: string;
  onSubmit: (value: string) => void;
}

export interface Notice {
  text: string;
  error?: boolean;
  /** A button next to the text (e.g. "Open link" for a link the OS handed over). */
  action?: { label: string; run: () => void };
}

interface UiState {
  palette: { open: boolean; query: string };
  settings: SettingsTab | null;
  prompt: PromptRequest | null;
  notice: Notice | null;
  /** Backup dialog of the File menu. */
  backup: 'export' | 'import' | null;
  /** "Report a problem" dialog. */
  report: boolean;
  openPalette: (query?: string) => void;
  togglePalette: () => void;
  closePalette: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  openPrompt: (p: PromptRequest) => void;
  closePrompt: () => void;
  showNotice: (n: Notice | null) => void;
  openBackup: (mode: 'export' | 'import' | null) => void;
  openReport: (open: boolean) => void;
}

export const useUi = create<UiState>()((set) => ({
  palette: { open: false, query: '' },
  settings: null,
  prompt: null,
  notice: null,
  backup: null,
  report: false,
  openPalette: (query = '') => set({ palette: { open: true, query } }),
  togglePalette: () => set((s) => ({ palette: { open: !s.palette.open, query: '' } })),
  closePalette: () => set({ palette: { open: false, query: '' } }),
  openSettings: (tab = 'general') => set({ settings: tab, palette: { open: false, query: '' } }),
  closeSettings: () => set({ settings: null }),
  openPrompt: (prompt) => set({ prompt, palette: { open: false, query: '' } }),
  closePrompt: () => set({ prompt: null }),
  showNotice: (notice) => set({ notice }),
  openBackup: (backup) => set({ backup }),
  openReport: (report) => set({ report }),
}));
