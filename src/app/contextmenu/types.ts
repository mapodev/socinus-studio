/**
 * Context menu framework: what can be right-clicked (targets) and what features contribute to the
 * menu of a target (items). The registry (`registry.ts`) orders and filters the contributions, the
 * opener (`open.ts`) shows them as a native menu (Tauri) or as the HTML fallback (`HtmlMenu.tsx`).
 */
import type { Highlight, Testament } from '../../ipc/api';
import type { LinkGroup, Passage } from '../store';
import type { UiLang } from '../i18n';
import type { Quotable } from '../cite/copy';

/** Kinds of things that can be right-clicked. */
export type TargetKind = 'word' | 'verse' | 'verses' | 'chapter' | 'book' | 'searchHit' | 'lexiconEntry' | 'workBlock' | 'note';

/** One original-language word behind a token (Strong tagging or alignment). */
export interface WordInfo {
  testament: Testament;
  strong: number | null;
  lemma: string | null;
  surface: string | null;
  translit: string | null;
  /** Short gloss in the UI language (or fallback). */
  gloss: string | null;
  morph: string | null;
  /** Morphology in plain language. */
  morphText: string | null;
  srcWordId: number | null;
}

/** One verse row of the edition the target was taken from (local verse number + text). */
export interface TargetVerse {
  verse: number;
  canonIds: readonly number[];
  text: string;
}

/** What a Bible reader offers to the menu items (absent outside a reader). */
export interface ReaderHost {
  /** Link group of the reader panel (`null` = not linked). */
  group: LinkGroup | null;
  mode: 'read' | 'parallel' | 'interlinear';
  setMode: (mode: 'read' | 'parallel' | 'interlinear') => void;
  /** Selects verses (canon IDs) like a click on the verse numbers. */
  select: (canonIds: readonly number[]) => void;
  showRail: () => void;
  /** Opens a popup of the selection toolbar (note editor, verse lists) for the selected verses. */
  openTool: (tool: 'note' | 'list') => void;
  /** Shows a short message (toast) in the reader. */
  message: (text: string, error?: boolean) => void;
  /** Highlights stored for the visible chapter. */
  highlights: readonly Highlight[];
  go: (p: Passage) => void;
  /** Opens the passage picker (go to chapter …). */
  pick: () => void;
  /** Set when the menu belongs to a companion pane of a split reader (ADR 0012). */
  pane?: PaneHost;
}

/** A companion pane of the split view (plan 1.0.0 PC3): its own menu entries. */
export interface PaneHost {
  /** Position of the pane (1-based) in the panel. */
  n: number;
  coupled: boolean;
  maximised: boolean;
  /** The main pane shows the verse too: tools that work on the main pane's selection apply. */
  inMain: boolean;
  toggleCoupled: () => void;
  syncThis: () => void;
  toggleMaximise: () => void;
  close: () => void;
}

interface BibleBase {
  /** Edition code the target was taken from. */
  version: string;
  /** The edition is protected (backend flag): every export goes through the guard. */
  protected: boolean;
  book: number;
  chapter: number;
  host?: ReaderHost;
  /** Text selected with the mouse (free editions only; never set for protected ones). */
  textSelection?: string;
}

export interface WordTarget extends BibleBase {
  kind: 'word';
  /** The word as printed in the edition. */
  text: string;
  /** Canon ID of the verse. */
  canonId: number;
  /** Token index in the verse. */
  token: number;
  words: WordInfo[];
  /** The verse the word belongs to (for the "Verse" submenu). */
  verse: VerseTarget;
}

export interface VerseTarget extends BibleBase {
  kind: 'verse' | 'verses';
  /** Sorted canon IDs of the verse(s). */
  canonIds: number[];
  /** Verse rows of the edition, in order (for copy and share). */
  verses: TargetVerse[];
}

export interface ChapterTarget extends BibleBase {
  kind: 'chapter';
  bookName: string;
  verseCount: number;
  chapterCount: number;
  /** Verse rows of the edition (for copying the chapter; empty if not loaded). */
  verses: TargetVerse[];
}

export interface BookTarget {
  kind: 'book';
  version: string;
  book: number;
  bookName: string;
  chapterCount: number;
  host?: ReaderHost;
}

/** A hit of the Bible search. */
export interface SearchHitTarget {
  kind: 'searchHit';
  canonId: number;
  version: string;
  query: string;
  /** Link group of the search panel. */
  group: LinkGroup | null;
  /** Shows the hit in the linked reader (what a click does). */
  open: () => void;
}

/** An entry of the lexicon. */
export interface LexiconEntryTarget {
  kind: 'lexiconEntry';
  testament: Testament;
  strong: number;
  lemma: string | null;
  group: LinkGroup | null;
  /** Text selected with the mouse (the lexicon is free). */
  textSelection?: string;
  /** Loads the entry as a quotable source (citations pack, "Copy as …"). */
  quote?: () => Promise<Quotable>;
  message?: (text: string, error?: boolean) => void;
}

/** A block (paragraph) of a work in the work reader (protected: nothing is copied from here). */
export interface WorkBlockTarget {
  kind: 'workBlock';
  workId: number;
  blockId: number;
  /** Work title. */
  title: string;
  /** Opens the highlight popup of the block (absent where marking is not possible). */
  mark?: () => void;
  /** Work slug and language (for the deep link). */
  slug?: string | null;
  lang?: string;
  /** Opens the errata report for the block (citations pack). */
  report?: () => void;
  message?: (text: string, error?: boolean) => void;
}

/** A note (document or verse note). */
export interface NoteTarget {
  kind: 'note';
  documentId: number;
  title: string;
}

export interface TargetMap {
  word: WordTarget;
  verse: VerseTarget;
  verses: VerseTarget;
  chapter: ChapterTarget;
  book: BookTarget;
  searchHit: SearchHitTarget;
  lexiconEntry: LexiconEntryTarget;
  workBlock: WorkBlockTarget;
  note: NoteTarget;
}

export type Target = TargetMap[TargetKind];

/** Translation in the UI language of the open menu. */
export type Tr = (key: string, vars?: Record<string, string | number>) => string;

/** A child produced at open time (lists of verse lists, presentation entries …). */
export type DynamicChild =
  | 'separator'
  | {
      label: string;
      run?: () => unknown;
      enabled?: boolean;
      checked?: boolean;
      children?: DynamicChild[];
    };

/**
 * A contribution to the context menu of one or more target kinds.
 *
 * - `group` + `order` place it (groups are separated by lines, see `defineGroup`).
 * - `parent` puts it into the submenu of another item (e.g. `verse.present`).
 * - An item without `run` and without children is shown as a disabled info line.
 */
export interface CtxItem<K extends TargetKind = TargetKind> {
  id: string;
  kinds: readonly K[];
  /** i18n key, or a function for labels that depend on the target. */
  label: string | ((target: TargetMap[K], tr: Tr, lang: UiLang) => string);
  group?: string;
  order?: number;
  /** Parent item id: the item appears in that item's submenu. */
  parent?: string;
  /** Lucide icon name for the HTML menu (native menus show no icons). */
  icon?: string;
  /** Shortcut hint ("mod+c"); shown only, the shortcut itself lives in `actions.ts`. */
  accel?: string;
  visible?: (target: TargetMap[K]) => boolean;
  enabled?: (target: TargetMap[K]) => boolean;
  checked?: (target: TargetMap[K]) => boolean;
  run?: (target: TargetMap[K]) => unknown;
  /** Children computed when the menu opens (may load data). */
  children?: (target: TargetMap[K], tr: Tr, lang: UiLang) => DynamicChild[] | Promise<DynamicChild[]>;
}

/** A resolved menu entry, ready to show. */
export type MenuNode =
  | {
      type: 'item';
      id: string;
      label: string;
      enabled: boolean;
      checked?: boolean;
      accel?: string;
      icon?: string;
      run?: () => unknown;
      children?: MenuNode[];
    }
  | { type: 'separator' };
