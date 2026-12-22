/**
 * A neighbouring chapter in continuous scroll (FEATURES C6): drawn like the current chapter, with
 * its own heading, notes, cross-reference marks, word links and the user's highlights. Per-chapter
 * features of the reader (selection, heat marks, grammar and visual filters, text witnesses, the
 * lemma highlight) belong to the current chapter only; a click on a verse number makes this
 * chapter the current one at that verse. A pane of the split view draws its own chapters with it and
 * hands in its filters and own-link marks (plan 1.0.0 PC3).
 */
import { memo, useMemo } from 'react';
import type { ChapterData, ReaderVerse, VerseNote } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import type { Highlight } from '../../ipc/api';
import type { VerseMarks } from '../../app/crosslinks/model';
import { ChapterView, type VerseHandlers } from './ChapterView';
import { buildLookups, linkOf as tokenLink, type WordEntry } from './words';
import { tokenEntries } from './readerModel';
import { marksBy } from './marks';
import type { ChapterRef } from './navigate';
import { SECTION_ATTR } from './useContinuous';

const NONE: ReadonlySet<number> = new Set();

export interface NeighbourCallbacks {
  /** Make this chapter the current one at `verse`. */
  onVerse: (ref: ChapterRef, verse: number) => void;
  onWordEnter: (entries: WordEntry[], el: HTMLElement, row: ReaderVerse) => void;
  onWordLeave: () => void;
  onWordClick: (row: ReaderVerse, entries: WordEntry[]) => void;
  onNote: (note: VerseNote, el: HTMLElement) => void;
  onXref: (row: ReaderVerse) => void;
  onRef: (canonFrom: number) => void;
}

interface Props {
  panelId: string;
  chapter: ChapterRef;
  data: ChapterData;
  title: string;
  lang?: string;
  versePerLine: boolean;
  highlights: readonly Highlight[];
  callbacks: NeighbourCallbacks;
  /** Own cross references and chain places per local verse (split view panes). */
  own?: ReadonlyMap<number, VerseMarks>;
  /** Visual- and grammar-filter slots of a word (split view panes: their current chapter). */
  wordVf?: (row: ReaderVerse, token: VerseToken) => string | undefined;
  wordGf?: (row: ReaderVerse, token: VerseToken) => string | undefined;
}

export const ContinuousChapter = memo(function ContinuousChapter({ panelId, chapter, data, title, lang, versePerLine, highlights, callbacks, own, wordVf, wordGf }: Props) {
  const lookups = useMemo(() => buildLookups(data.words, data.strongs, data.tokenStrongs, data.aligns), [data]);
  const marks = useMemo(() => marksBy(data.verses.map((v) => ({ key: v.verse, canonIds: v.canonIds })), highlights), [data, highlights]);
  const handlers = useMemo<VerseHandlers>(() => {
    const entries = (row: ReaderVerse, token: VerseToken) => tokenEntries(lookups, null, row, token);
    return {
      onVerseNumber: (row) => callbacks.onVerse(chapter, row.verse),
      onWordEnter: (row, token, el) => callbacks.onWordEnter(entries(row, token), el, row),
      onWordLeave: callbacks.onWordLeave,
      onWordClick: (row, token) => callbacks.onWordClick(row, entries(row, token)),
      onNote: callbacks.onNote,
      onXref: callbacks.onXref,
      onRef: callbacks.onRef,
      onHeat: () => undefined,
      onMark: () => undefined,
    };
  }, [lookups, callbacks, chapter]);
  const linkOf = useMemo(() => (row: ReaderVerse, token: VerseToken) => tokenLink(lookups, token, row.canonId, row.verse), [lookups]);
  return (
    <div className="rd-cs rd-cs-near" {...{ [SECTION_ATTR]: `${chapter.book}:${chapter.chapter}` }}>
      <ChapterView
        panelId={`${panelId}-c${chapter.book}-${chapter.chapter}`}
        data={data}
        lang={lang}
        title={title}
        selected={NONE}
        focused={NONE}
        margin={data.version === 'RNT1630'}
        marks={marks}
        versePerLine={versePerLine}
        handlers={handlers}
        linkOf={linkOf}
        own={own}
        wordVf={wordVf}
        wordGf={wordGf}
      />
    </div>
  );
});
