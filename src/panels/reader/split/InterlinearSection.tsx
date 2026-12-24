/**
 * One chapter of a companion pane in interlinear mode: the reader's `InterlinearView` with the
 * chapter's alignments, loaded through the same command as the reader's interlinear mode. Wrapped as
 * a chapter section (`data-cs`) so continuous scroll and the coupler treat it like a read-mode chapter.
 * Hovered words feed corresponding-word highlighting (`onWordHover`); the pane's current chapter gets
 * the visual- and grammar-filter slots of its source words (`srcVf`, `srcGf`).
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { readerApi, type ChapterData, type InterlinearData, type ReaderVerse } from '../../../ipc/reader';
import type { VerseToken } from '../../../core/tokens';
import { useSettings } from '../../../app/store';
import { useT } from '../../../app/i18n';
import './texts';
import { InterlinearView } from '../InterlinearView';
import type { VerseHandlers } from '../ChapterView';
import { tokenEntries } from '../readerModel';
import { alignmentIndex, buildLookups, mergeLookups, type WordEntry } from '../words';
import { SECTION_ATTR } from '../useContinuous';
import type { ChapterRef } from '../navigate';

const NONE: ReadonlySet<number> = new Set();

interface Props {
  panelId: string;
  version: string;
  chapter: ChapterRef;
  data: ChapterData;
  title: string;
  onWordClick: (row: ReaderVerse, entries: WordEntry[]) => void;
  /** A word hovered (`null` entries: left). */
  onWordHover?: (row: ReaderVerse, entries: WordEntry[] | null) => void;
  srcVf?: (srcWordId: number | null) => string | undefined;
  srcGf?: (srcWordId: number | null) => string | undefined;
}

export const InterlinearSection = memo(function InterlinearSection({ panelId, version, chapter, data, title, onWordClick, onWordHover, srcVf, srcGf }: Props) {
  const uiLang = useSettings((s) => s.uiLang);
  const t = useT();
  const [loaded, setLoaded] = useState<{ key: string; data: InterlinearData } | null>(null);
  /** The chapter whose interlinear data failed to load (it is shown as plain text, and says so). */
  const [failed, setFailed] = useState<string | null>(null);
  const key = `${version}|${chapter.book}|${chapter.chapter}|${uiLang}`;
  useEffect(() => {
    let live = true;
    readerApi
      .interlinear(version, chapter.book, chapter.chapter, uiLang)
      .then((d) => live && setLoaded({ key, data: d }))
      .catch(() => live && setFailed(key));
    return () => {
      live = false;
    };
  }, [key, version, chapter.book, chapter.chapter, uiLang]);
  const il = loaded?.key === key ? loaded.data : null;
  const lookups = useMemo(() => {
    const base = buildLookups(data.words, data.strongs, data.tokenStrongs, data.aligns);
    return il ? mergeLookups(base, buildLookups(il.words, il.strongs)) : base;
  }, [data, il]);
  const index = useMemo(() => (il?.hasAlignments ? alignmentIndex(il.alignments) : null), [il]);
  const latest = useRef({ lookups, index, onWordClick, onWordHover });
  latest.current = { lookups, index, onWordClick, onWordHover };
  const handlers = useMemo<Pick<VerseHandlers, 'onVerseNumber' | 'onWordClick' | 'onWordHover'>>(
    () => ({
      onVerseNumber: () => undefined,
      onWordClick: (row: ReaderVerse, token: VerseToken) => {
        const { lookups: lk, index: ix, onWordClick: click } = latest.current;
        click(row, tokenEntries(lk, ix, row, token));
      },
      onWordHover: (row: ReaderVerse, token: VerseToken | null) => {
        const { lookups: lk, index: ix, onWordHover: hover } = latest.current;
        hover?.(row, token ? tokenEntries(lk, ix, row, token) : null);
      },
    }),
    [],
  );
  return (
    <div className="rd-cs rd-cs-near" {...{ [SECTION_ATTR]: `${chapter.book}:${chapter.chapter}` }}>
      {failed === key && !il && (
        <p className="rd-message" role="status">
          {t('split.interlinearFailed')}
        </p>
      )}
      <InterlinearView panelId={`${panelId}-c${chapter.book}-${chapter.chapter}`} data={data} interlinear={il} lookups={lookups} title={title} selected={NONE} focused={NONE} handlers={handlers} srcVf={srcVf} srcGf={srcGf} />
    </div>
  );
});
