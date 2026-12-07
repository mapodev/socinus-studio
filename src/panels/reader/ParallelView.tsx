/**
 * Parallel mode: up to six versions as columns, aligned verse by verse over canon IDs
 * (`verse_map`). One grid, so all columns scroll together.
 */
import { memo, useMemo, type MouseEvent as ReactMouseEvent } from 'react';
import type { MappedVerse, VersionColumn } from '../../ipc/reader';
import { safeTokens } from './ChapterView';
import { alignParallel } from './parallel';

interface Props {
  panelId: string;
  columns: VersionColumn[];
  chapter: number;
  /** Canon IDs of selected / focused verses. */
  selectedCanon: ReadonlySet<number>;
  focusedCanon: ReadonlySet<number>;
  onVerse: (v: MappedVerse, e: ReactMouseEvent) => void;
}

function VerseText({ v }: { v: MappedVerse }) {
  const parts = useMemo(() => {
    const tokens = safeTokens(v.tokensJson).filter((t) => t.italic);
    if (tokens.length === 0) return [v.text];
    const out: (string | { it: string })[] = [];
    let pos = 0;
    for (const t of tokens) {
      out.push(v.text.slice(pos, t.start), { it: v.text.slice(t.start, t.end) });
      pos = t.end;
    }
    out.push(v.text.slice(pos));
    return out;
  }, [v]);
  return (
    <>
      {parts.map((p, i) => (typeof p === 'string' ? p : <i key={i}>{p.it}</i>))}
    </>
  );
}

export const ParallelView = memo(function ParallelView({ panelId, columns, chapter, selectedCanon, focusedCanon, onVerse }: Props) {
  const rows = useMemo(() => alignParallel(columns.map((c) => c.verses)), [columns]);
  const template = `repeat(${columns.length}, minmax(9em, 1fr))`;
  return (
    <div className="rd-parallel" style={{ gridTemplateColumns: template }}>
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
          >
            {cell.map((v) => (
              <span key={`${v.chapter}:${v.verse}`} className="rd-par-verse">
                <button type="button" className="rd-vnum" onClick={(e) => onVerse(v, e)}>
                  {v.chapter !== chapter ? `${v.chapter},${v.verse}` : v.verse}
                </button>
                <VerseText v={v} />{' '}
              </span>
            ))}
          </div>
        ));
      })}
    </div>
  );
});
