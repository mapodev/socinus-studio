/**
 * Globaler Zustand: Einstellungen und Verknüpfungsgruppen.
 *
 * Verknüpfungsgruppen (Logos-Prinzip): Panels derselben Gruppe folgen derselben Stelle und
 * demselben Wort. Ein Panel ohne Gruppe ist eigenständig.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { EVENING_DEFAULT, type ColorScheme, type EveningWindow, type ThemeMode } from '../theme/theme';
import { clampZoom } from './zoom';
import type { UiLang } from './i18n';
import type { Testament } from '../ipc/api';
import { DEFAULT_BIBLE, FIRST_PASSAGE, detectUiLang } from './firstRun';
import { APPEARANCE_DEFAULTS, sanitizeAppearance, type ReadingAppearance } from './appearance/model';

export type { ThemeMode };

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
  /** One verse per line in every edition, also those with source paragraphs (FEATURES L35). */
  versePerLine: boolean;
  /** Show the user's highlights (FEATURES L69). */
  showHighlights: boolean;
  /** Section headings of the editions. */
  headings: boolean;
  /** Note marks and the margin notes (Racovian NT). */
  notes: boolean;
  /** Hebrew editions (WLC): show the cantillation marks. */
  hebrewAccents: boolean;
  /** Hebrew editions (WLC): show the vowel points (off = consonantal text). */
  hebrewVowels: boolean;
  /** Hovering a word marks the words with the same Strong number in the other open editions (V040). */
  sympathetic: boolean;
}

export const FONT_SIZE_DEFAULT = 18;

interface Settings extends ReaderOptions, ReadingAppearance {
  /** The theme in effect (for `system` and `evening` kept in step with the OS or clock by the shell). */
  scheme: ColorScheme;
  themeMode: ThemeMode;
  /** Window and scheme of `themeMode: 'evening'` (local time). */
  evening: EveningWindow;
  /** Scale of the whole UI (⌘+ / ⌘− / ⌘0), 1 = 100 %. */
  zoom: number;
  /** Preferred order of Bible editions in version selectors (codes; others follow). */
  editionOrder: string[];
  uiLang: UiLang;
  fontSize: number;
  /** Default Bible of the current UI language (what panels read). */
  defaultVersion: string;
  /** Default Bible per UI language; switching the language switches the Bible too. */
  bibleByLang: Record<UiLang, string>;
  /** The first-steps hint strip was dismissed. */
  hintsDismissed: boolean;
  /** "Show in …" edition of the reader and the search hits (F11); '' = none chosen yet. */
  targetEdition: string;
  /** Daily update check against the GitHub releases (Settings › About › Updates, `src/app/updates`). */
  autoUpdateCheck: boolean;
  setScheme:(s: ColorScheme) => void;
  setThemeMode: (m: ThemeMode) => void;
  setEvening: (patch: Partial<EveningWindow>) => void;
  /** Used by the shell to follow the OS in `system` mode (does not change the mode). */
  setEffectiveScheme: (s: ColorScheme) => void;
  setZoom: (z: number) => void;
  setEditionOrder: (codes: string[]) => void;
  setUiLang: (l: UiLang) => void;
  setFontSize: (n: number) => void;
  setDefaultVersion: (v: string) => void;
  setReaderOption: (key: keyof ReaderOptions, value: boolean) => void;
  setHintsDismissed: (v: boolean) => void;
  setTargetEdition: (code: string) => void;
  /** Reading appearance (font, spacing, line width; `src/app/appearance/`), values clamped. */
  setAppearance: (patch: Partial<ReadingAppearance>) => void;
}

/** One-way flag next to the settings: the first-steps strip was dismissed (only the explicit "first steps" actions clear it). */
export const HINTS_DONE_KEY = 'sozzini.hintsDone';

function readHintsDone(): boolean {
  try {
    return localStorage.getItem(HINTS_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeHintsDone(done: boolean): void {
  try {
    if (done) localStorage.setItem(HINTS_DONE_KEY, '1');
    else localStorage.removeItem(HINTS_DONE_KEY);
  } catch {
    /* storage unavailable: the persisted setting still carries the state */
  }
}

/**
 * Another window changed the settings (same origin, shared storage): adopt them, so a window never
 * writes stale values back. Rehydrating goes through zustand's internal `set`, NOT through the
 * `set*` setters, so the undo recording of settings (`recordSettingsChange`, package U2) must stay
 * in the setter wrappers and is not triggered here. No write loop: the write after a rehydrate
 * stores the same string, and the browser fires no `storage` event for an unchanged value.
 *
 * While the cross-window sync runs (`setSettingsStateSync`, workspace windows in the app) the
 * settings already arrive as its patches; a second rehydrate of the whole store would only rebuild
 * every object and re-render whatever selects them. The hint key still counts: it is not a patch.
 */
export function handleSettingsStorage(key: string | null): void {
  if (key === HINTS_DONE_KEY || (key === 'sozzini.settings' && !settingsViaStateSync)) void useSettings.persist.rehydrate();
}

let settingsViaStateSync = false;

/** The cross-window sync carries the settings of this window from now on (or no longer). */
export function setSettingsStateSync(on: boolean): void {
  settingsViaStateSync = on;
}

/** Zero-config first run: UI language from the OS, Bible from the UI language. */
const osLang = detectUiLang(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]);

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      scheme: 'light',
      themeMode: 'light',
      evening: EVENING_DEFAULT,
      zoom: 1,
      editionOrder: [],
      uiLang: osLang,
      fontSize: FONT_SIZE_DEFAULT,
      defaultVersion: DEFAULT_BIBLE[osLang],
      bibleByLang: { ...DEFAULT_BIBLE },
      verseNumbers: true,
      redLetters: true,
      paragraphs: false,
      versePerLine: false,
      showHighlights: true,
      headings: true,
      notes: true,
      hebrewAccents: true,
      hebrewVowels: true,
      sympathetic: true,
      hintsDismissed: false,
      targetEdition: '',
      ...APPEARANCE_DEFAULTS,
      autoUpdateCheck: true,
      setScheme: (scheme) => set({ scheme, themeMode: scheme }),
      setThemeMode: (themeMode) => set(themeMode === 'system' || themeMode === 'evening' ? { themeMode } : { themeMode, scheme: themeMode }),
      setEvening: (patch) => set((s) => ({ evening: { ...s.evening, ...patch } })),
      setEffectiveScheme: (scheme) => set({ scheme }),
      setZoom: (zoom) => set({ zoom: clampZoom(zoom) }),
      setEditionOrder: (editionOrder) => set({ editionOrder }),
      setUiLang: (uiLang) => set((s) => ({ uiLang, defaultVersion: s.bibleByLang[uiLang] ?? DEFAULT_BIBLE[uiLang] })),
      setFontSize: (fontSize) => set({ fontSize: Math.max(12, Math.min(32, fontSize)) }),
      setDefaultVersion: (defaultVersion) =>
        set((s) => ({ defaultVersion, bibleByLang: { ...s.bibleByLang, [s.uiLang]: defaultVersion } })),
      setReaderOption: (key, value) => set({ [key]: value } as Pick<ReaderOptions, typeof key>),
      setHintsDismissed: (hintsDismissed) => {
        writeHintsDone(hintsDismissed);
        set({ hintsDismissed });
      },
      setTargetEdition: (targetEdition) => set({ targetEdition }),
      setAppearance: (patch) => set((s) => sanitizeAppearance({ ...s, ...patch })),
    }),
    {
      name: 'sozzini.settings',
      // A window holding stale state must never write `hintsDismissed: false` over a dismissal.
      partialize: (s) => ({ ...s, hintsDismissed: s.hintsDismissed || readHintsDone() }),
      // Older saved settings lack `bibleByLang`: keep their chosen Bible for their language.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Settings>;
        const merged = { ...current, ...p };
        // The dismissal is one-way: the separate key wins over any stale `hintsDismissed: false`.
        if (readHintsDone()) merged.hintsDismissed = true;
        // Settings saved before the appearance choice existed: the saved theme becomes the choice.
        if (p.themeMode == null) merged.themeMode = merged.scheme;
        merged.evening = { ...EVENING_DEFAULT, ...(p.evening ?? {}) };
        merged.zoom = clampZoom(merged.zoom);
        if (!Array.isArray(merged.editionOrder)) merged.editionOrder = [];
        Object.assign(merged, sanitizeAppearance(merged));
        merged.bibleByLang = { ...DEFAULT_BIBLE, ...(p.bibleByLang ?? (p.uiLang && p.defaultVersion ? { [p.uiLang]: p.defaultVersion } : {})) };
        // A language this version does not know (a newer version, a damaged entry) would leave the
        // window blank: every text lookup needs a known language. (`DEFAULT_BIBLE` has one entry per
        // UI language; `i18n` imports this module, so its list is not ready while settings load.)
        if (typeof merged.uiLang !== 'string' || !Object.hasOwn(DEFAULT_BIBLE, merged.uiLang)) merged.uiLang = current.uiLang;
        return merged;
      },
    },
  ),
);

interface LinkState {
  passage: Record<LinkGroup, Passage>;
  word: Record<LinkGroup, WordFocus | null>;
  /**
   * Passage last set with `{ history: false }` (verse steps, read-aloud, back/forward, selection):
   * readers of the group show it without a back/forward entry. Cleared by every other change.
   */
  quiet: Record<LinkGroup, Passage | null>;
  setPassage: (g: LinkGroup, p: Passage, opts?: { history?: boolean }) => void;
  setWord: (g: LinkGroup, w: WordFocus | null) => void;
}

const START: Passage = { ...FIRST_PASSAGE };

/** Where link groups were kept before sessions (read once by the main window, then removed). */
export const LEGACY_LINKS_KEY = 'sozzini.links';

/**
 * Link groups of this window's session. Not in the local storage (shared by all windows): they
 * are saved with the session (`src/app/sessions/`) and shared only with windows linked to it.
 */
export const useLinks = create<LinkState>()((set) => ({
  passage: { A: START, B: START, C: START },
  word: { A: null, B: null, C: null },
  quiet: { A: null, B: null, C: null },
  setPassage: (g, p, opts) =>
    set((s) => {
      const quiet = opts?.history === false ? p : null;
      return { passage: { ...s.passage, [g]: p }, ...(s.quiet[g] === quiet ? {} : { quiet: { ...s.quiet, [g]: quiet } }) };
    }),
  setWord: (g, w) => set((s) => ({ word: { ...s.word, [g]: w } })),
}));
