/**
 * Parallel mode: up to six versions as columns, aligned verse by verse over canon IDs
 * (`verse_map`). One grid, so all columns scroll together. Highlights (stored for all editions)
 * show in every column; one click on a highlighted verse removes its newest mark.
 */
import { memo, useMemo, type MouseEvent as ReactMouseEvent } from 'react';
import type { MappedVerse, VersionColumn } from '../../ipc/reader';
import { isMarkClick, safeTokens } from './ChapterView';
import { markClass, markOf, type VerseMark } from './marks';
import type { Highlight } from '../../ipc/api';
import { alignParallel } from './parallel';
import { useT } from '../../app/i18n';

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
}

function VerseText({ v }: { v: MappedVerse }) {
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

export const ParallelView = memo(function ParallelView({ panelId, columns, chapter, selectedCanon, focusedCanon, onVerse, highlights = [], onMark }: Props) {
  const t = useT();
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
  return (
    <div data-ctx="chapter" className="rd-parallel" style={{ gridTemplateColumns: template }}>
      {columns.map((c) => (
        <div key={c.version} className="rd-par-head" title={c.title}>
          {c.version}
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
                    {v.chapter !== chapter ? `${v.chapter},${v.verse}` : v.verse}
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
