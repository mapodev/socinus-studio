/** Scripture index of a work: distribution of references across the books (SVG) and a list by book (virtualised per book). */
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { api, type WorkRefEntry } from '../../ipc/api';
import { bookName } from '../../core/bibleref';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { refLabel } from './refs';
import { MeasuredList, type MeasuredListHandle } from '../../app/virtual/MeasuredList';
import { errorText } from '../../app/userData';
import { refAttrs } from '../../app/RefHoverCard';

const BOOKS = 66;
const OT_BOOKS = 39;

export interface BookGroup {
  book: number;
  entries: WorkRefEntry[];
  /** Total locations (for the chart). */
  places: number;
}

/** Groups entries by the book they start in (entries arrive in canonical order). */
export function groupByBook(entries: readonly WorkRefEntry[]): BookGroup[] {
  const groups = new Map<number, BookGroup>();
  for (const e of entries) {
    const book = Math.floor(e.canonFrom / 1_000_000);
    let g = groups.get(book);
    if (!g) groups.set(book, (g = { book, entries: [], places: 0 }));
    g.entries.push(e);
    g.places += e.locations.length;
  }
  return [...groups.values()].sort((a, b) => a.book - b.book);
}

export function RefIndex({ workId, onJump }: { workId: number; onJump: (sectionId: number, blockId: number) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [entries, setEntries] = useState<WorkRefEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cycle = useRef(new Map<string, number>());
  const listRef = useRef<MeasuredListHandle>(null);

  // Formats an error in the current UI language; a language switch must not re-run the load.
  const errorOf = useEffectEvent((e: unknown) => errorText(e, t));
  useEffect(() => {
    let live = true;
    setEntries(null);
    setError(null);
    cycle.current.clear();
    api
      .getWorkRefIndex(workId)
      .then((e) => live && setEntries(e))
      .catch((e) => live && setError(errorOf(e)));
    return () => {
      live = false;
    };
  }, [workId]);

  const groups = useMemo(() => groupByBook(entries ?? []), [entries]);
  const max = Math.max(1, ...groups.map((g) => g.places));

  if (error) return <p className="error ri-pad">{error}</p>;
  if (!entries) return null;
  if (entries.length === 0) return <p className="muted ri-pad">{t('work.refs.empty')}</p>;

  const jump = (e: WorkRefEntry) => {
    const key = `${e.canonFrom}-${e.canonTo}`;
    const i = cycle.current.get(key) ?? 0;
    const loc = e.locations[i % e.locations.length];
    cycle.current.set(key, i + 1);
    if (loc) onJump(loc.sectionId, loc.blockId);
  };

  const showBook = (book: number) => listRef.current?.scrollToIndex(groups.findIndex((g) => g.book === book), 'start');

  const W = 10;
  const H = 90;
  return (
    <div className="ri">
      <p className="ri-summary">{t('work.refs.summary', { n: entries.length, b: groups.length })}</p>
      <svg className="ri-chart" viewBox={`0 0 ${BOOKS * W} ${H + 18}`} role="img" aria-label={t('work.refs.chart')}>
        <line x1={0} x2={BOOKS * W} y1={H + 0.5} y2={H + 0.5} className="ri-axis" />
        <line x1={OT_BOOKS * W} x2={OT_BOOKS * W} y1={0} y2={H + 14} className="ri-divider" />
        {groups.map((g) => {
          const h = Math.max(2, (g.places / max) * (H - 4));
          return (
            // a11y-ignore: mouse shortcut; the book list below holds the same places as buttons
            <rect
              key={g.book}
              className="ri-bar"
              x={(g.book - 1) * W + 1.5}
              y={H - h}
              width={W - 3}
              height={h}
              rx={1.5}
              onClick={() => showBook(g.book)}
            >
              <title>
                {bookName(g.book, uiLang) ?? g.book}: {g.places}
              </title>
            </rect>
          );
        })}
        <text x={(OT_BOOKS * W) / 2} y={H + 14} className="ri-label">
          {t('work.ot')}
        </text>
        <text x={OT_BOOKS * W + ((BOOKS - OT_BOOKS) * W) / 2} y={H + 14} className="ri-label">
          {t('work.nt')}
        </text>
      </svg>
      <MeasuredList
        className="ri-list"
        rowClassName="ri-book"
        scroll="parent"
        handle={listRef}
        count={groups.length}
        estimate={90}
        resetKey={workId}
        itemKey={(i) => groups[i]!.book}
        render={(i) => {
          const g = groups[i]!;
          return (
            <>
              <h3>
                {bookName(g.book, uiLang)} <span className="ri-count">{g.places}</span>
              </h3>
              <div className="ri-chips">
                {g.entries.map((e) => (
                  <button
                    key={`${e.canonFrom}-${e.canonTo}`}
                    type="button"
                    className="ri-chip"
                    {...refAttrs(e.canonFrom, e.canonTo)}
                    onClick={() => jump(e)}
                    title={e.locations.length > 1 ? t('work.refs.places', { n: e.locations.length }) : undefined}
                  >
                    {refLabel(e.canonFrom, e.canonTo, uiLang)}
                    {e.locations.length > 1 && <span className="ri-n">{e.locations.length}</span>}
                  </button>
                ))}
              </div>
            </>
          );
        }}
      />
    </div>
  );
}
