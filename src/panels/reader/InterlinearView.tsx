/**
 * Interlinear mode (reverse interlinear): under every word of the translation its original-language
 * word(s) with transliteration, Strong number, morphology code and gloss. Reliable alignments
 * (`sicher`, tagged texts) are shown in full, candidates fainter with their confidence.
 */
import { memo, useMemo } from 'react';
import type { ReaderVerse, InterlinearData, ChapterData } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import { useT } from '../../app/i18n';
import { safeTokens, type VerseHandlers } from './ChapterView';
import { alignKey, alignmentIndex, entriesForAligns, entriesForToken, strongLabel, type WordEntry, type WordLookups } from './words';
import { LangBadge } from '../lexicon/LangBadge';
import { wordAttrs } from '../../app/instantTargets';

interface Props {
  panelId: string;
  data: ChapterData;
  interlinear: InterlinearData | null;
  lookups: WordLookups;
  title: string;
  selected: ReadonlySet<number>;
  focused: ReadonlySet<number>;
  handlers: Pick<VerseHandlers, 'onVerseNumber' | 'onWordClick' | 'onWordHover'>;
  /** Extra class of an original-language word by its `src_word.id` (text-witness mark, N11). */
  srcClass?: (srcWordId: number | null) => string | undefined;
  /** Visual-filter slot of an original-language word (`data-vf`, visualFilters/). */
  srcVf?: (srcWordId: number | null) => string | undefined;
  /** Grammar-filter slots of an original-language word (`data-gf`, grammarFilters/); its translation word gets them too. */
  srcGf?: (srcWordId: number | null) => string | undefined;
  /** Token indexes per local verse of the lemma highlighted everywhere (`lemma-hl`). */
  lemma?: ReadonlyMap<number, ReadonlySet<number>>;
}

interface Cell {
  text: string;
  /** Punctuation and spaces after the word. */
  trail: string;
  token: VerseToken;
  entries: WordEntry[];
}

export const InterlinearView = memo(function InterlinearView({ panelId, data, interlinear, lookups, title, selected, focused, handlers, srcClass, srcVf, srcGf, lemma }: Props) {
  const t = useT();

  const rows = useMemo(() => {
    const aligned = alignmentIndex(interlinear?.alignments);
    return data.verses.map((row) => {
      const tokens = safeTokens(row.tokensJson);
      const cells: Cell[] = tokens.map((tok, i) => {
        const next = tokens[i + 1];
        let entries: WordEntry[];
        if (interlinear?.hasAlignments) {
          entries = entriesForAligns(lookups, aligned.get(alignKey(row.verse, tok.index)) ?? []);
        } else {
          // Editions without alignments, or the chapter's own links while they load.
          entries = entriesForToken(lookups, tok, row.canonId, row.verse);
        }
        return {
          text: row.text.slice(tok.start, tok.end),
          trail: row.text.slice(tok.end, next ? next.start : row.text.length).trim(),
          token: tok,
          entries,
        };
      });
      return { row, cells, lead: tokens[0] ? row.text.slice(0, tokens[0].start).trim() : row.text };
    });
  }, [data, interlinear, lookups]);

  const anyAlignment = rows.some((r) => r.cells.some((c) => c.entries.length > 0));

  return (
    <article data-ctx="chapter" className="rd-page rd-interlinear">
      <h1 className="rd-title">{title}</h1>
      {!anyAlignment && <p className="muted">{t('reader.noInterlinear')}</p>}
      {rows.map(({ row, cells, lead }) => (
        <div
          key={row.verse}
          id={`${panelId}-v${row.verse}`}
          data-ctx="verse"
          data-verse={row.verse}
          data-canon={row.canonIds[0]}
          className={`rd-il-verse${selected.has(row.verse) ? ' selected' : ''}${focused.has(row.verse) ? ' focused' : ''}`}
        >
          <button type="button" className="rd-vnum" aria-label={t('reader.verseN', { n: row.verse })} onClick={(e) => handlers.onVerseNumber(row, e)}>
            {row.verse}
          </button>
          {lead && <span className="rd-il-lead">{lead}</span>}
          {cells.map((c) => (
            <IlCell key={c.token.index} cell={c} row={row} onClick={handlers.onWordClick} onHover={handlers.onWordHover} t={t} srcClass={srcClass} srcVf={srcVf} srcGf={srcGf} hl={lemma?.get(row.verse)?.has(c.token.index) ?? false} />
          ))}
        </div>
      ))}
    </article>
  );
});

function IlCell({
  cell,
  row,
  onClick,
  onHover,
  t,
  srcClass,
  srcVf,
  srcGf,
  hl,
}: {
  cell: Cell;
  row: ReaderVerse;
  onClick: VerseHandlers['onWordClick'];
  onHover?: VerseHandlers['onWordHover'];
  t: (k: string, v?: Record<string, string | number>) => string;
  srcClass?: Props['srcClass'];
  srcVf?: Props['srcVf'];
  srcGf?: Props['srcGf'];
  hl: boolean;
}) {
  const { token } = cell;
  const wordGf = srcGf ? cell.entries.map((e) => srcGf(e.srcWordId)).find((v) => v != null) : undefined;
  return (
    // a11y-ignore: see ChapterView: word cells are a mouse shortcut
    <span
      data-ctx="word"
      data-tok={token.index}
      className={`rd-il-cell${cell.entries.length ? ' linked' : ''}${hl ? ' lemma-hl' : ''}`}
      onClick={cell.entries.length ? () => onClick(row, token) : undefined}
      onMouseEnter={cell.entries.length && onHover ? () => onHover(row, token) : undefined}
      onMouseLeave={cell.entries.length && onHover ? () => onHover(row, null) : undefined}
    >
      <span className="rd-il-word" data-gf={wordGf}>
        {cell.text}
        {cell.trail && <span className="rd-il-trail">{cell.trail}</span>}
      </span>
      {cell.entries.map((e, i) => (
        <span
          key={i}
          className={`rd-il-src${e.kind && e.kind !== 'sicher' ? ' cand' : ''}`}
          title={e.confidence != null && e.kind ? t('reader.candidate', { p: Math.round(e.confidence * 100) }) : undefined}
        >
          <span {...(e.strong != null ? wordAttrs(e.testament, e.strong) : {})} data-vf={srcVf?.(e.srcWordId)} data-gf={srcGf?.(e.srcWordId)} className={`rd-il-orig${e.testament === 'OT' ? ' hebrew' : ''}${srcClass?.(e.srcWordId) ? ` ${srcClass(e.srcWordId)}` : ''}`}>{e.surface ?? e.lemma ?? ''}</span>
          <span className="rd-il-translit">{e.translit ?? ''}</span>
          <span className="rd-il-strong">{e.strong != null ? strongLabel(e.testament, e.strong) : ''}</span>
          <span className="rd-il-morph" title={e.morphLabel?.text}>
            {e.morph ?? ''}
          </span>
          <span className="rd-il-gloss">
            {e.gloss?.text ?? ''}
            <LangBadge text={e.gloss} />
          </span>
        </span>
      ))}
    </span>
  );
}
