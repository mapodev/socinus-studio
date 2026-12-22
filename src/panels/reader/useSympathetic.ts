/**
 * Corresponding-word highlighting of a reader panel (V040): see `useSympathetic`. Split view panes
 * (ADR 0012, plan 1.0.0 PC3) take part through `usePaneSympathetic`: a word hovered in a companion pane
 * lights up its counterparts in the primary pane, the other panes and other readers, and a word hovered
 * anywhere else lights up the counterparts in the pane's chapters.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { useSettings } from '../../app/store';
import type { ChapterData, ReaderVerse, VersionColumn } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import { safeTokens } from './ChapterView';
import { hoverKeys, parallelMatches, reliableLemmas, sharesVerse, useWordHover, type HoverWord } from './hover';
import type { Mode } from './readerModel';
import { tokenEntries } from './readerModel';
import { SECTION_ATTR } from './useContinuous';
import { buildLookups, type WordEntry, type WordLookups } from './words';

export interface SympatheticInput {
  scrollRef: RefObject<HTMLDivElement | null>;
  panelId: string;
  mode: Mode;
  data: ChapterData | null;
  columns: VersionColumn[];
  entriesOf: (row: ReaderVerse, token: VerseToken) => WordEntry[];
  versePerLine: boolean;
}

/** The words of `rows` (inside `scope`) whose reliable lemmas meet the hovered word's, passed to `mark`. */
function markRows(
  scope: Element,
  rows: readonly ReaderVerse[],
  w: HoverWord,
  keys: ReadonlySet<string>,
  entries: (row: ReaderVerse, token: VerseToken) => WordEntry[],
  mark: (el: Element) => void,
): void {
  for (const row of rows) {
    if (!sharesVerse(row.canonIds, w.canonIds)) continue;
    const byIndex = new Map(safeTokens(row.tokensJson).map((tk) => [tk.index, tk]));
    for (const verseEl of scope.querySelectorAll(`[data-ctx="verse"][data-verse="${row.verse}"]`)) {
      for (const el of verseEl.querySelectorAll<HTMLElement>('[data-ctx="word"].linked')) {
        const token = byIndex.get(Number(el.dataset.tok));
        if (token && reliableLemmas(entries(row, token)).some((x) => keys.has(`${x.testament}:${x.strong}`))) mark(el);
      }
    }
  }
}

/** Subscribes `apply` to the hovered word while corresponding-word highlighting is on; clears on change. */
function useMarks(enabled: boolean, apply: (w: HoverWord, mark: (el: Element) => void) => void, deps: readonly unknown[]): void {
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    if (!enabled) return;
    let marked: Element[] = [];
    const clear = () => {
      for (const el of marked) el.classList.remove('sym-hl');
      marked = [];
    };
    const mark = (el: Element) => {
      el.classList.add('sym-hl');
      marked.push(el);
    };
    const run = (w: HoverWord | null) => {
      clear();
      if (w && w.words.length > 0) latest.current(w, mark);
    };
    run(useWordHover.getState().current);
    const unsub = useWordHover.subscribe((s, prev) => {
      if (s.current !== prev.current) run(s.current);
    });
    return () => {
      unsub();
      clear();
    };
    // `deps` are the inputs `apply` reads; it is called through the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps]);
}

export function useSympathetic({ scrollRef, panelId, mode, data, columns, entriesOf, versePerLine }: SympatheticInput): void {
  const sympathetic = useSettings((s) => s.sympathetic);
  useMarks(
    sympathetic,
    (w, mark) => {
      const root = scrollRef.current;
      if (!root) return;
      const keys = hoverKeys(w);
      if (mode === 'parallel') {
        for (const col of columns) {
          if (w.source === `${panelId}|${col.version}`) continue;
          for (const v of col.verses) {
            if (!v.strongs?.length || !sharesVerse(v.canonIds, w.canonIds)) continue;
            const toks = parallelMatches(v.strongs, keys);
            if (toks.length === 0) continue;
            const verseEl = root.querySelector(`.rd-par-cell[data-version="${CSS.escape(col.version)}"] [data-ctx="verse"][data-canon="${v.canonIds[0]}"]`);
            for (const tok of toks) {
              const el = verseEl?.querySelector(`[data-tok="${tok}"]`);
              if (el) mark(el);
            }
          }
        }
        return;
      }
      if (w.source === panelId || !data) return;
      markRows(root, data.verses, w, keys, entriesOf, mark);
    },
    [scrollRef, panelId, mode, data, columns, versePerLine],
  );
}

/** Hover source of a companion pane (never equal to a panel id or a parallel column's source). */
export const paneHoverSource = (panelId: string, paneId: string): string => `${panelId}#${paneId}`;

/** Word lookups of a chapter, built once per chapter object. */
const lookupCache = new WeakMap<ChapterData, WordLookups>();
export function chapterLookups(data: ChapterData): WordLookups {
  let l = lookupCache.get(data);
  if (!l) {
    l = buildLookups(data.words, data.strongs, data.tokenStrongs, data.aligns);
    lookupCache.set(data, l);
  }
  return l;
}

export interface PaneSympatheticInput {
  scrollRef: RefObject<HTMLDivElement | null>;
  /** `paneHoverSource` of this pane: its own hovers light up nothing here. */
  source: string;
  /** The chapters drawn in the pane (continuous scroll: the chapter and its neighbours). */
  sections: readonly { ref: { book: number; chapter: number }; data: ChapterData }[];
  versePerLine: boolean;
}

/** Corresponding-word highlighting inside one companion pane of the split view. */
export function usePaneSympathetic({ scrollRef, source, sections, versePerLine }: PaneSympatheticInput): void {
  const sympathetic = useSettings((s) => s.sympathetic);
  useMarks(
    sympathetic,
    (w, mark) => {
      const root = scrollRef.current;
      if (!root || w.source === source) return;
      const keys = hoverKeys(w);
      for (const s of sections) {
        const scope = root.querySelector(`[${SECTION_ATTR}="${s.ref.book}:${s.ref.chapter}"]`);
        if (!scope) continue;
        const lookups = chapterLookups(s.data);
        markRows(scope, s.data.verses, w, keys, (row, token) => tokenEntries(lookups, null, row, token), mark);
      }
    },
    [scrollRef, source, sections, versePerLine],
  );
}
