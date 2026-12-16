/**
 * Corresponding-word highlighting of a reader panel (V040): see `useSympathetic`.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { useSettings } from '../../app/store';
import type { ChapterData, ReaderVerse, VersionColumn } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import { safeTokens } from './ChapterView';
import { hoverKeys, parallelMatches, reliableLemmas, sharesVerse, useWordHover, type HoverWord } from './hover';
import type { Mode } from './readerModel';
import type { WordEntry } from './words';

export interface SympatheticInput {
  scrollRef: RefObject<HTMLDivElement | null>;
  panelId: string;
  mode: Mode;
  data: ChapterData | null;
  columns: VersionColumn[];
  entriesOf: (row: ReaderVerse, token: VerseToken) => WordEntry[];
  versePerLine: boolean;
}

export function useSympathetic({ scrollRef, panelId, mode, data, columns, entriesOf, versePerLine }: SympatheticInput): void {
  const sympathetic = useSettings((s) => s.sympathetic);
  const symState = useRef({ mode, data, columns, entriesOf });
  symState.current = { mode, data, columns, entriesOf };
  useEffect(() => {
    if (!sympathetic) return;
    let marked: Element[] = [];
    const clear = () => {
      for (const el of marked) el.classList.remove('sym-hl');
      marked = [];
    };
    const mark = (el: Element | null | undefined) => {
      if (!el) return;
      el.classList.add('sym-hl');
      marked.push(el);
    };
    const apply = (w: HoverWord | null) => {
      clear();
      const root = scrollRef.current;
      if (!w || !root || w.words.length === 0) return;
      const keys = hoverKeys(w);
      const { mode: m, data: d, columns: cols, entriesOf: entries } = symState.current;
      if (m === 'parallel') {
        for (const col of cols) {
          if (w.source === `${panelId}|${col.version}`) continue;
          for (const v of col.verses) {
            if (!v.strongs?.length || !sharesVerse(v.canonIds, w.canonIds)) continue;
            const toks = parallelMatches(v.strongs, keys);
            if (toks.length === 0) continue;
            const verseEl = root.querySelector(`.rd-par-cell[data-version="${CSS.escape(col.version)}"] [data-ctx="verse"][data-canon="${v.canonIds[0]}"]`);
            for (const tok of toks) mark(verseEl?.querySelector(`[data-tok="${tok}"]`));
          }
        }
        return;
      }
      if (w.source === panelId || !d) return;
      for (const row of d.verses) {
        if (!sharesVerse(row.canonIds, w.canonIds)) continue;
        const byIndex = new Map(safeTokens(row.tokensJson).map((tk) => [tk.index, tk]));
        for (const verseEl of root.querySelectorAll(`[data-ctx="verse"][data-verse="${row.verse}"]`)) {
          for (const el of verseEl.querySelectorAll<HTMLElement>('[data-ctx="word"].linked')) {
            const token = byIndex.get(Number(el.dataset.tok));
            if (token && reliableLemmas(entries(row, token)).some((x) => keys.has(`${x.testament}:${x.strong}`))) mark(el);
          }
        }
      }
    };
    apply(useWordHover.getState().current);
    const unsub = useWordHover.subscribe((s, prev) => {
      if (s.current !== prev.current) apply(s.current);
    });
    return () => {
      unsub();
      clear();
    };
  }, [sympathetic, scrollRef, panelId, mode, data, columns, versePerLine]);
}
