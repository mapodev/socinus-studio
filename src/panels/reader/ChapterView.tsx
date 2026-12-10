/**
 * Read mode of the Bible reader: headings, paragraph/poetry layout, red letters, KJV italics,
 * note marks (Racovian NT: carmine letters with a margin column), cross-reference marks and
 * Strong hover on every word with an original-language link; the user's highlights (one click on
 * a highlighted verse removes its newest mark) and one verse per line (L35).
 */
import { memo, useMemo, type MouseEvent as ReactMouseEvent } from 'react';
import { Scale } from 'lucide-react';
import { decodeTokens, type VerseToken } from '../../core/tokens';
import type { ChapterData, ReaderVerse, VerseNote } from '../../ipc/reader';
import type { HeatVerse } from '../../ipc/context';
import { heatLevel } from '../context/rail';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openDossier } from '../../app/workspaceApi';
import { dossiersStartingAt } from '../dossier/terms';
import { dossierById } from '../slides/dossiers';
import '../dossier/texts';
import { buildBlocks, buildInlines, type Inline, type Range } from './layout';
import { noteParts } from './noteText';
import { markClass, type VerseMark } from './marks';

export interface VerseHandlers {
  onVerseNumber: (row: ReaderVerse, e: ReactMouseEvent) => void;
  onWordEnter: (row: ReaderVerse, token: VerseToken, el: HTMLElement) => void;
  onWordLeave: () => void;
  onWordClick: (row: ReaderVerse, token: VerseToken) => void;
  /** Hover without the tooltip (interlinear cells show their words already); `null` = left. */
  onWordHover?: (row: ReaderVerse, token: VerseToken | null) => void;
  onNote: (note: VerseNote, el: HTMLElement) => void;
  onXref: (row: ReaderVerse) => void;
  onRef: (canonFrom: number) => void;
  /** Heat mark clicked: select the verse and show the context rail. */
  onHeat: (row: ReaderVerse) => void;
  /** A highlighted verse was clicked (not on a button, no text selected): remove its newest mark. */
  onMark: (row: ReaderVerse) => void;
  /** Does this token carry a Strong number (linked word or own tagging)? */
  isLinked: (row: ReaderVerse, token: VerseToken) => boolean;
}

interface Props {
  panelId: string;
  data: ChapterData;
  title: string;
  selected: ReadonlySet<number>;
  focused: ReadonlySet<number>;
  /** Show the Racovian margin column with note texts. */
  margin: boolean;
  /** Citation density per local verse (heat marks, B12). */
  heat?: ReadonlyMap<number, HeatVerse>;
  /** User highlights per local verse. */
  marks?: ReadonlyMap<number, VerseMark>;
  /** One verse per line even where the edition has paragraphs. */
  versePerLine?: boolean;
  /** Language of the edition (`hbo` reads right to left). */
  lang?: string;
  handlers: VerseHandlers;
  /** Extra class of a word, e.g. its text-witness mark (FEATURES N11). */
  wordClass?: (row: ReaderVerse, token: VerseToken) => string | undefined;
  /** Visual-filter slot of a word (`data-vf`, visualFilters/). */
  wordVf?: (row: ReaderVerse, token: VerseToken) => string | undefined;
}

export function safeTokens(json: string): VerseToken[] {
  try {
    return decodeTokens(json);
  } catch {
    return [];
  }
}

interface VerseExtras {
  tokens: VerseToken[];
  red: Range[];
  italic: Range[];
  emph: Range[];
  labels: { at: number; label: string }[];
  notes: VerseNote[];
  xrefs: number;
}

/** A plain click on a highlighted verse (not on a control, no text being selected). */
export function isMarkClick(e: ReactMouseEvent): boolean {
  if ((e.target as HTMLElement).closest('button, a')) return false;
  const sel = window.getSelection();
  return !sel || sel.isCollapsed;
}

export const ChapterView = memo(function ChapterView({ panelId, data, title, selected, focused, margin, heat, marks, versePerLine = false, lang, handlers, wordClass, wordVf }: Props) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const extras = useMemo(() => {
    const byCanonRed = new Map<number, Range[]>();
    for (const r of data.redLetters) {
      const list = byCanonRed.get(r.canonId) ?? [];
      list.push([r.start, r.end]);
      byCanonRed.set(r.canonId, list);
    }
    const xrefs = new Map(data.xrefs.map((x) => [x.canonId, x.count]));
    return data.verses.map<VerseExtras>((v) => {
      const styles = data.styles.filter((s) => s.verse === v.verse);
      return {
        tokens: safeTokens(v.tokensJson),
        red: byCanonRed.get(v.canonId) ?? [],
        italic: styles.filter((s) => s.kind === 'i').map((s) => [s.start, s.end] as const),
        emph: styles.filter((s) => s.kind === 'e').map((s) => [s.start, s.end] as const),
        labels: styles.filter((s) => s.kind === 'v' && s.label).map((s) => ({ at: s.start, label: s.label! })),
        notes: data.notes.filter((n) => n.verse === v.verse),
        xrefs: v.canonIds.reduce((sum, id) => sum + (xrefs.get(id) ?? 0), 0),
      };
    });
  }, [data]);
  const blocks = useMemo(() => buildBlocks(data.verses, versePerLine ? [] : data.layout, data.headings), [data, versePerLine]);
  const verseMode = versePerLine || data.layout.length === 0;

  const renderInlines = (row: ReaderVerse, inl: Inline[]) =>
    inl.map((item, i) => {
      if (item.type === 'note') {
        return (
          <button
            key={`n${i}`}
            type="button"
            className="rd-notemark"
            onClick={(e) => handlers.onNote(item.note, e.currentTarget)}
            aria-label={`${t('reader.note')} ${item.note.letter ?? ''}`}
          >
            {item.note.letter}
          </button>
        );
      }
      if (item.type === 'label') {
        return (
          <sup key={`l${i}`} className="rd-vlabel">
            {item.label}
          </sup>
        );
      }
      const { run } = item;
      const text = row.text.slice(run.start, run.end);
      const cls = [run.red ? 'red' : '', run.italic ? 'it' : '', run.emph ? 'em' : ''].filter(Boolean).join(' ');
      if (!run.token) return cls ? <span key={i} className={cls}>{text}</span> : text;
      const token = run.token;
      const linked = handlers.isLinked(row, token);
      const extra = wordClass?.(row, token);
      return (
        // a11y-ignore: words as tab stops would flood the tab order; word study by keyboard via the one box (G/H numbers) and the verse selection
        <span
          key={i}
          data-ctx="word"
          data-tok={token.index}
          data-vf={wordVf?.(row, token)}
          className={`w${linked ? ' linked' : ''}${cls ? ` ${cls}` : ''}${extra ? ` ${extra}` : ''}`}
          onMouseEnter={linked ? (e) => handlers.onWordEnter(row, token, e.currentTarget) : undefined}
          onMouseLeave={linked ? handlers.onWordLeave : undefined}
          onClick={linked ? () => handlers.onWordClick(row, token) : undefined}
        >
          {text}
        </span>
      );
    });

  return (
    <article data-ctx="chapter" className={`rd-page${margin ? ' with-margin' : ''}${versePerLine ? ' vpl' : ''}`} lang={lang}>
      <h1 className="rd-title">{title}</h1>
      {blocks.map((b) => {
        if (b.type === 'heading') {
          return (
            <div key={b.key} className={`rd-heading rd-h-${b.kind}`}>
              {noteParts(b.text, b.refsJson).map((p, i) =>
                p.ref ? (
                  <button key={i} type="button" className="rd-ref" onClick={() => handlers.onRef(p.ref!.from)}>
                    {p.text}
                  </button>
                ) : (
                  <span key={i}>{p.text}</span>
                ),
              )}
            </div>
          );
        }
        const verseNotes = verseMode && margin && b.pieces[0] ? extras[b.pieces[0].verseIdx]!.notes : [];
        return (
          <div key={b.key} className={`rd-block rd-s-${b.style}${b.stanzaBefore ? ' stanza' : ''}`}>
            <p className="rd-text">
              {b.pieces.map((piece) => {
                const row = data.verses[piece.verseIdx]!;
                const ex = extras[piece.verseIdx]!;
                const inl = buildInlines({
                  text: row.text,
                  tokens: ex.tokens,
                  from: piece.from,
                  to: piece.to,
                  red: ex.red,
                  italic: ex.italic,
                  emph: ex.emph,
                  notes: ex.notes,
                  labels: ex.labels,
                });
                const sel = selected.has(row.verse);
                const foc = focused.has(row.verse);
                const showNumber = piece.first && b.style !== 'd';
                const h = showNumber ? heat?.get(row.verse) : undefined;
                const mark = marks?.get(row.verse);
                const dossier = showNumber ? dossiersStartingAt(row.canonIds)[0] : undefined;
                const dossierTitle = dossier ? (dossierById(dossier, uiLang)?.title ?? dossier) : '';
                return (
                  <span
                    key={`${row.verse}-${piece.from}`}
                    id={piece.first ? `${panelId}-v${row.verse}` : undefined}
                    data-ctx="verse"
                    data-verse={row.verse}
                    data-canon={row.canonIds[0]}
                    className={`rd-verse${sel ? ' selected' : ''}${foc ? ' focused' : ''}${mark ? ` ${markClass(mark)}` : ''}`}
                    onClickCapture={
                      mark
                        ? (e) => {
                            if (!isMarkClick(e) || document.documentElement.classList.contains('ro-no-hl')) return;
                            e.stopPropagation();
                            handlers.onMark(row);
                          }
                        : undefined
                    }
                  >
                    {/* Number first, so screen readers announce "Verse 16" before anything else of the verse. */}
                    {showNumber && (
                      <button type="button" className="rd-vnum" aria-label={t('reader.verseN', { n: row.verse })} onClick={(e) => handlers.onVerseNumber(row, e)}>
                        {row.verse}
                      </button>
                    )}
                    {h && (
                      <button
                        type="button"
                        className={`rd-heat h${heatLevel(h.works)}`}
                        title={t('context.heat', { n: h.works })}
                        aria-label={t('context.heat', { n: h.works })}
                        onClick={() => handlers.onHeat(row)}
                      />
                    )}
{dossier && (
                      <button
                        type="button"
                        className="rd-dossier"
                        title={t('dossier.badge', { t: dossierTitle })}
                        aria-label={t('dossier.badge', { t: dossierTitle })}
                        onClick={() => openDossier(dossier)}
                      >
                        <Scale aria-hidden />
                      </button>
                    )}
                    {showNumber && ex.xrefs > 0 && (
                      <button
                        type="button"
                        className="rd-xref"
                        title={t('reader.xrefs', { n: ex.xrefs })}
                        aria-label={t('reader.xrefs', { n: ex.xrefs })}
                        onClick={() => handlers.onXref(row)}
                      />
                    )}
                    {renderInlines(row, inl)}{' '}
                  </span>
                );
              })}
            </p>
            {verseNotes.length > 0 && (
              <aside className="rd-margin">
                {verseNotes.map((n) => (
                  <div key={n.ordinal} className="rd-margin-note">
                    {n.letter && <span className="rd-margin-letter">{n.letter}</span>}
                    {noteParts(n.text, n.refsJson, n.spansJson).map((p, i) =>
                      p.ref ? (
                        <button key={i} type="button" className="rd-ref" onClick={() => handlers.onRef(p.ref!.from)}>
                          {p.text}
                        </button>
                      ) : (
                        <span key={i} className={p.italic ? 'it' : undefined}>
                          {p.text}
                        </span>
                      ),
                    )}
                  </div>
                ))}
              </aside>
            )}
          </div>
        );
      })}
    </article>
  );
});
