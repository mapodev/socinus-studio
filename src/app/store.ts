/**
 * Globaler Zustand: Einstellungen und Verknüpfungsgruppen.
 *
 * Verknüpfungsgruppen (Logos-Prinzip): Panels derselben Gruppe folgen derselben Stelle und
 * demselben Wort. Ein Panel ohne Gruppe ist eigenständig.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ColorScheme } from '../theme/theme';
import type { UiLang } from './i18n';
import type { Testament } from '../ipc/api';

export type LinkGroup = 'A' | 'B' | 'C';
export const LINK_GROUPS: readonly LinkGroup[] = ['A', 'B', 'C'];

export interface Passage {
  book: number;
  chapter: number;
  verse?: number;
  verseTo?: number;
}

export interface WordFocus {
  testament: Testament;
  strong: number;
  /** Grundtextwort, von dem aus das Wort gewählt wurde. */
  srcWordId?: number;
  /** Stelle, an der das Wort gewählt wurde. */
  canonId?: number;
}

interface Settings {
  scheme: ColorScheme;
  uiLang: UiLang;
  fontSize: number;
  defaultVersion: string;
  setScheme: (s: ColorScheme) => void;
  setUiLang: (l: UiLang) => void;
  setFontSize: (n: number) => void;
  setDefaultVersion: (v: string) => void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      scheme: 'light',
      uiLang: 'de',
      fontSize: 18,
      defaultVersion: 'LUT1912',
      setScheme: (scheme) => set({ scheme }),
      setUiLang: (uiLang) => set({ uiLang }),
      setFontSize: (fontSize) => set({ fontSize: Math.max(12, Math.min(32, fontSize)) }),
      setDefaultVersion: (defaultVersion) => set({ defaultVersion }),
    }),
    { name: 'sozzini.settings' },
  ),
);

interface LinkState {
  passage: Record<LinkGroup, Passage>;
  word: Record<LinkGroup, WordFocus | null>;
  setPassage: (g: LinkGroup, p: Passage) => void;
  setWord: (g: LinkGroup, w: WordFocus | null) => void;
}

const START: Passage = { book: 43, chapter: 1, verse: 1 };

export const useLinks = create<LinkState>()(
  persist(
    (set) => ({
      passage: { A: START, B: START, C: START },
      word: { A: null, B: null, C: null },
      setPassage: (g, p) => set((s) => ({ passage: { ...s.passage, [g]: p } })),
      setWord: (g, w) => set((s) => ({ word: { ...s.word, [g]: w } })),
    }),
    { name: 'sozzini.links' },
  ),
);
