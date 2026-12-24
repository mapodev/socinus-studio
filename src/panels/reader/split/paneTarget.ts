/**
 * Context-menu targets of a companion pane (plan 1.0.0 PC3): the word, verse or chapter under a hit
 * in the pane, taken from the chapter section it lies in (continuous scroll draws the chapter and its
 * neighbours), in the pane's own edition and numbering, through the reader's `readerTarget`.
 */
import type { UiLang } from '../../../app/i18n';
import type { DomHit } from '../../../app/contextmenu/detect';
import type { ReaderHost, Target } from '../../../app/contextmenu/types';
import type { BookInfo } from '../../../ipc/api';
import type { ChapterData } from '../../../ipc/reader';
import { keyboardHitOf, readerTarget } from '../readerTarget';
import { tokenEntries } from '../readerModel';
import { chapterLookups } from '../useSympathetic';
import { SECTION_ATTR } from '../useContinuous';
import type { ChapterRef } from '../navigate';
import type { PaneMode } from './state';

export interface PaneSection {
  ref: ChapterRef;
  data: ChapterData;
}

export interface PaneTargetInput {
  sections: readonly PaneSection[];
  /** The pane's chapter (the section a hit outside every section, or the keyboard, falls back to). */
  center: ChapterRef | null;
  mode: PaneMode;
  version: string;
  books: readonly BookInfo[];
  uiLang: UiLang;
  host: () => ReaderHost;
  textSelection: () => string | undefined;
}

const NONE: ReadonlySet<number> = new Set();

/** The section an element lies in, else the pane's chapter. */
export function sectionOf(el: Element | null, sections: readonly PaneSection[], center: ChapterRef | null): PaneSection | null {
  const key = el?.closest(`[${SECTION_ATTR}]`)?.getAttribute(SECTION_ATTR);
  return sections.find((s) => `${s.ref.book}:${s.ref.chapter}` === key) ?? sections.find((s) => center != null && s.ref.book === center.book && s.ref.chapter === center.chapter) ?? null;
}

/** The menu target of a hit in the pane (`null` hit: the chapter); null while nothing is drawn. */
export function paneTarget(hit: DomHit | null, input: PaneTargetInput): Target | null {
  const s = sectionOf(hit?.el ?? null, input.sections, input.center);
  if (!s) return null;
  const lookups = chapterLookups(s.data);
  return readerTarget(hit, {
    mode: input.mode,
    columns: [],
    data: s.data,
    version: input.version,
    passage: { book: s.ref.book, chapter: s.ref.chapter },
    selection: NONE,
    book: input.books.find((b) => b.book === s.ref.book),
    uiLang: input.uiLang,
    title: '',
    host: input.host,
    textSelection: input.textSelection,
    entriesOf: (row, token) => tokenEntries(lookups, null, row, token),
  });
}

/** Keyboard (Shift+F10, context-menu key): the focused element of the pane, else its chapter. */
export function paneKeyboardHit(root: HTMLElement | null, input: Pick<PaneTargetInput, 'sections' | 'center' | 'mode'>): DomHit | null {
  if (!root) return null;
  const s = sectionOf(document.activeElement, input.sections, input.center);
  return keyboardHitOf(root, { mode: input.mode, columns: [], data: s?.data ?? null, selection: NONE, focusedCanon: NONE });
}
