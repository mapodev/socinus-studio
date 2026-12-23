/**
 * Parallel mode: up to six versions as columns, aligned verse by verse over canon IDs
 * (`verse_map`). One grid, so all columns scroll together. Highlights (stored for all editions)
 * show in every column; one click on a highlighted verse removes its newest mark. With a base column
 * chosen, the other columns mark their differing words (`diffMarks.ts`, CW1b).
 */
import { memo, useMemo, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import type { MappedVerse, VersionColumn } from '../../ipc/reader';
import { isMarkClick, safeTokens } from './ChapterView';
import { markClass, markOf, type VerseMark } from './marks';
import type { Highlight } from '../../ipc/api';
import { alignParallel } from './parallel';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { chapterVerse } from '../../core/bibleref';
import { LIKELY_CONFIDENCE } from './words';
import { parallelConfidence } from './hover';
import { useParallelDiff, type ReaderDiff } from './diffMarks';
import { DiffBadge, DiffMenuButton, DiffNote } from './DiffBadge';

interface Props {
  panelId: string;
  columns: VersionColumn[];
  chapter: number;
  /** Canon IDs of selected / focused verses. */
  selectedCanon: ReadonlySet<number>;
  focusedCanon: ReadonlySet<number>;
  onVerse: (v: MappedVerse, e: ReactMouseEvent) => void;
  highlights?: readonly Highlight[];
  onMark?: (mark: VerseMark) => void;
  /** A word with Strong numbers was hovered (`null`: the mouse left it) or clicked. */
  onWord?: (hit: ParallelWord | null, click: boolean) => void;
  /** Differences against a base column (CW1b) and the columns' "Mark differences" menu. */
  diff?: ReaderDiff | null;
  onDiffMenu?: (version: string, el: HTMLElement) => void;
}

export interface ParallelWord {
  version: string;
  verse: MappedVerse;
  token: number;
}

/** Text of a verse with its Strong-tagged words as spans (corresponding-word highlighting). */
function TaggedText({ v }: { v: MappedVerse }) {
  const parts = useMemo(() => {
    const tokens = safeTokens(v.tokensJson);
    // Rewritten text (Hebrew without points) no longer fits the offsets: plain text then.
    if (tokens.length === 0 || (tokens.at(-1)?.end ?? 0) > v.text.length) return null;
    // Token → best confidence of its links: below `LIKELY_CONFIDENCE` the word is an uncertain link.
    const tagged = new Map<number, number>();
    for (const s of v.strongs ?? []) tagged.set(s[0], Math.max(tagged.get(s[0]) ?? 0, parallelConfidence(s)));
    const out: (string | { tok: number; text: string; it: boolean; linked: boolean; cand: boolean })[] = [];
    let pos = 0;
    for (const t of tokens) {
      if (t.start > pos) out.push(v.text.slice(pos, t.start));
      const conf = tagged.get(t.index);
      out.push({ tok: t.index, text: v.text.slice(t.start, t.end), it: t.italic, linked: conf != null, cand: conf != null && conf < LIKELY_CONFIDENCE });
      pos = t.end;
    }
    out.push(v.text.slice(pos));
    return out;
  }, [v]);
  if (!parts) return <PlainText v={v} />;
  return (
    <>
      {parts.map((p, i) => {
        if (typeof p === 'string') return p;
        const Tag = p.it ? 'i' : 'span';
        return (
          <Tag key={i} data-tok={p.tok} className={p.linked ? (p.cand ? 'w linked cand' : 'w linked') : 'w'}>
            {p.text}
          </Tag>
        );
      })}
    </>
  );
}

function VerseText({ v }: { v: MappedVerse }) {
  return v.strongs && v.strongs.length > 0 ? <TaggedText v={v} /> : <PlainText v={v} />;
}

function PlainText({ v }: { v: MappedVerse }) {
  const parts = useMemo(() => {
    const tokens = safeTokens(v.tokensJson).filter((t) => t.italic);
    if (tokens.length === 0) return [v.text];
    const out: (string | { it: string })[] = [];
    let pos = 0;
    for (const t of tokens) {
      out.push(v.text.slice(pos, t.start), {
        it: v.text.slice(t.start, t.end),
      });
      pos = t.end;
    }
    out.push(v.text.slice(pos));
    return out;
  }, [v]);
  return <>{parts.map((p, i) => (typeof p === 'string' ? p : <i key={i}>{p.it}</i>))}</>;
}

export const ParallelView = memo(function ParallelView({ panelId, columns, chapter, selectedCanon, focusedCanon, onVerse, highlights = [], onMark, onWord, diff = null, onDiffMenu }: Props) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const rootRef = useRef<HTMLDivElement>(null);
  const diffStatus = useParallelDiff(rootRef, panelId, columns, diff);
  const rows = useMemo(() => alignParallel(columns.map((c) => c.verses)), [columns]);
  const marks = useMemo(() => {
    const out = new Map<string, VerseMark>();
    if (highlights.length === 0) return out;
    for (const c of columns) {
      for (const v of c.verses) {
        const m = markOf(v.canonIds, highlights);
        if (m.fill || m.underline) out.set(v.canonIds.join(','), m);
      }
    }
    return out;
  }, [columns, highlights]);
  const template = `repeat(${columns.length}, minmax(9em, 1fr))`;
  // One listener for the whole grid (no handler per word): the tagged word under the mouse.
  const byKey = useMemo(() => {
    const m = new Map<string, MappedVerse>();
    for (const c of columns) for (const v of c.verses) if (v.strongs?.length) m.set(`${c.version}|${v.canonIds[0]}`, v);
    return m;
  }, [columns]);
  const hovered = useRef<Element | null>(null);
  const wordAt = (target: EventTarget | null) => {
    const el = (target as HTMLElement | null)?.closest?.('.w.linked[data-tok]');
    if (!el) return null;
    const version = el.closest<HTMLElement>('.rd-par-cell')?.dataset.version;
    const canon = el.closest<HTMLElement>('[data-ctx="verse"]')?.dataset.canon;
    const v = version ? byKey.get(`${version}|${canon}`) : undefined;
    return v && version ? { el, word: { version, verse: v, token: Number((el as HTMLElement).dataset.tok) } } : null;
  };
  const onOver = (e: ReactMouseEvent) => {
    if (!onWord) return;
    const hit = wordAt(e.target);
    if (hit?.el === hovered.current) return;
    hovered.current = hit?.el ?? null;
    onWord(hit?.word ?? null, false);
  };
  const onClick = (e: ReactMouseEvent) => {
    const hit = onWord ? wordAt(e.target) : null;
    if (hit) onWord!(hit.word, true);
  };
  return (
    // a11y-ignore: word hover/click is a mouse shortcut (as in ChapterView); verses stay keyboard-selectable
    <div
      ref={rootRef}
      data-ctx="chapter"
      className="rd-parallel"
      style={{ gridTemplateColumns: template }}
      onMouseOver={onWord && byKey.size > 0 ? onOver : undefined}
      onMouseLeave={onWord && byKey.size > 0 ? () => {
              hovered.current = null;
              onWord(null, false);
            } : undefined}
      onClick={onWord && byKey.size > 0 ? onClick : undefined}
    >
      {diff && diffStatus && <DiffNote statuses={diffStatus} base={diff.base} />}
      {columns.map((c) => (
        <div key={c.version} className="rd-par-head" title={c.title}>
          {c.version}
          {diff && <DiffBadge status={diffStatus?.get(c.version)} base={diff.base} code={c.version} />}
          {onDiffMenu && <DiffMenuButton onOpen={(el) => onDiffMenu(c.version, el)} />}
        </div>
      ))}
      {rows.map((row) => {
        const sel = row.canonIds.some((id) => selectedCanon.has(id));
        const foc = row.canonIds.some((id) => focusedCanon.has(id));
        return row.cells.map((cell, ci) => (
          <div
            key={`${row.canonIds[0]}-${columns[ci]!.version}`}
            id={ci === 0 ? `${panelId}-c${row.canonIds[0]}` : undefined}
            className={`rd-par-cell${columns[ci]!.protected ? ' protected' : ''}${sel ? ' selected' : ''}${foc ? ' focused' : ''}`}
            lang={columns[ci]!.lang}
            data-version={columns[ci]!.version}
          >
            {cell.map((v) => {
              const mark = marks.get(v.canonIds.join(','));
              return (
                <span
                  key={`${v.chapter}:${v.verse}`}
                  data-ctx="verse"
                  data-verse={v.verse}
                  data-canon={v.canonIds[0]}
                  className={`rd-par-verse${mark ? ` ${markClass(mark)}` : ''}`}
                  onClickCapture={
                    mark && onMark
                      ? (e) => {
                          if (!isMarkClick(e) || document.documentElement.classList.contains('ro-no-hl')) return;
                          e.stopPropagation();
                          onMark(mark);
                        }
                      : undefined
                  }
                >
                  <button
                    type="button"
                    className="rd-vnum"
                    aria-label={v.chapter !== chapter ? t('reader.verseCN', { c: v.chapter, n: v.verse }) : t('reader.verseN', { n: v.verse })}
                    onClick={(e) => onVerse(v, e)}
                  >
                    {v.chapter !== chapter ? chapterVerse(v.chapter, v.verse, uiLang) : v.verse}
                  </button>
                  <VerseText v={v} />{' '}
                </span>
              );
            })}
          </div>
        ));
      })}
    </div>
  );
});
