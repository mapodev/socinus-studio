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
import { DEFAULT_BIBLE, FIRST_PASSAGE, detectUiLang } from './firstRun';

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

/** Reader display options, applied app-wide (see `src/app/readerOptions.css`). */
export interface ReaderOptions {
  verseNumbers: boolean;
  redLetters: boolean;
  /** Free editions without source layout flow as paragraphs instead of one verse per line. */
  paragraphs: boolean;
}

export const FONT_SIZE_DEFAULT = 18;

interface Settings extends ReaderOptions {
  scheme: ColorScheme;
  uiLang: UiLang;
  fontSize: number;
  /** Default Bible of the current UI language (what panels read). */
  defaultVersion: string;
  /** Default Bible per UI language; switching the language switches the Bible too. */
  bibleByLang: Record<UiLang, string>;
  /** The first-steps hint strip was dismissed. */
  hintsDismissed: boolean;
  setScheme: (s: ColorScheme) => void;
  setUiLang: (l: UiLang) => void;
  setFontSize: (n: number) => void;
  setDefaultVersion: (v: string) => void;
  setReaderOption: (key: keyof ReaderOptions, value: boolean) => void;
  setHintsDismissed: (v: boolean) => void;
}

/** Zero-config first run: UI language from the OS, Bible from the UI language. */
const osLang = detectUiLang(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]);

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      scheme: 'light',
      uiLang: osLang,
      fontSize: FONT_SIZE_DEFAULT,
      defaultVersion: DEFAULT_BIBLE[osLang],
      bibleByLang: { ...DEFAULT_BIBLE },
      verseNumbers: true,
      redLetters: true,
      paragraphs: false,
      hintsDismissed: false,
      setScheme: (scheme) => set({ scheme }),
      setUiLang: (uiLang) => set((s) => ({ uiLang, defaultVersion: s.bibleByLang[uiLang] ?? DEFAULT_BIBLE[uiLang] })),
      setFontSize: (fontSize) => set({ fontSize: Math.max(12, Math.min(32, fontSize)) }),
      setDefaultVersion: (defaultVersion) =>
        set((s) => ({ defaultVersion, bibleByLang: { ...s.bibleByLang, [s.uiLang]: defaultVersion } })),
      setReaderOption: (key, value) => set({ [key]: value } as Pick<ReaderOptions, typeof key>),
      setHintsDismissed: (hintsDismissed) => set({ hintsDismissed }),
    }),
    {
      name: 'sozzini.settings',
      // Older saved settings lack `bibleByLang`: keep their chosen Bible for their language.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Settings>;
        const merged = { ...current, ...p };
        merged.bibleByLang = { ...DEFAULT_BIBLE, ...(p.bibleByLang ?? (p.uiLang && p.defaultVersion ? { [p.uiLang]: p.defaultVersion } : {})) };
        return merged;
      },
    },
  ),
);

interface LinkState {
  passage: Record<LinkGroup, Passage>;
  word: Record<LinkGroup, WordFocus | null>;
  setPassage: (g: LinkGroup, p: Passage) => void;
  setWord: (g: LinkGroup, w: WordFocus | null) => void;
}

const START: Passage = { ...FIRST_PASSAGE };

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
