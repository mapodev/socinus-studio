/**
 * History panel ("Verlauf"): the undo timeline of this window, newest first, grouped by day
 * (V030-PLAN §6 U2). Click or Enter on an entry returns to that point (`jumpTo`, asking above
 * ten steps); entries of other windows' sessions are greyed with their session name; info
 * entries (files written) carry a file icon. Filter chips by area, "Clear History" with
 * confirmation (not undoable). Virtualised rows; a listbox with arrow keys; a live region
 * announces undo and redo.
 */
import { confirmStep } from '../../app/confirm';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Database, FileText, LayoutPanelLeft, SlidersHorizontal, Trash2 } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { listenUndoChanged, undoApi, type UndoEntry } from '../../ipc/undo';
import { translate, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useSession } from '../../app/sessions/sessions';
import { jumpTo, undoSession } from '../../app/undo';
import { fixedWindow } from '../../app/virtual/windowing';
import type { PanelProps } from '../registry';
import { usePanelVisible } from '../usePanelVisible';
import { CONFIRM_STEPS, HISTORY_FILTERS, changedStep, dayLabel, entryLabel, entrySession, historyRows, type HistoryArea, type HistoryFilter, type HistoryRow } from './model';
import './texts';
import './history.css';
import { FIND_ROOT } from '../../app/find/registry';
import { ITEM_ATTR, useFindItems } from '../../app/find/models';

const PAGE = 200;
/** Undo changes arriving in a burst (autosave, a jump of many steps) refresh the list once. */
const REFRESH_DELAY = 250;
const ROW = 46;
const OVERSCAN = 6;

const AREA_ICON: Record<HistoryArea, typeof Database> = { data: Database, layout: LayoutPanelLeft, settings: SlidersHorizontal };

function time(ms: number, lang: string): string {
  return new Date(ms).toLocaleTimeString(lang === 'de' ? 'de-DE' : lang === 'pl' ? 'pl-PL' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function HistoryPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const visible = usePanelVisible(props.api);
  const sessions = useSession((s) => s.list);
  const session = useSession((s) => s.id);
  const [entries, setEntries] = useState<UndoEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [active, setActive] = useState(-1);
  const [announce, setAnnounce] = useState('');
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<UndoEntry[]>([]);

  const langRef = useRef(lang);
  langRef.current = lang;

  /**
   * Loads run one at a time; requests made meanwhile are merged and run next, so a slow older load
   * can never overwrite a newer list and "more" never appends to a list being replaced. A refresh
   * reloads as many entries as are loaded (older pages stay in view; any of them may have been
   * undone or redone), "more" only the next page.
   */
  const queue = useRef({ running: false, refresh: false, more: false });
  const fetchPages = async (want: number) => {
    const list: UndoEntry[] = [];
    let more = false;
    while (list.length < want) {
      const before = list.length > 0 ? list[list.length - 1]!.id : null;
      const page = await undoApi.list(undoSession(), before, PAGE).catch(() => [] as UndoEntry[]);
      list.push(...page);
      more = page.length >= PAGE;
      if (!more) break;
    }
    return { list, more };
  };
  const apply = (list: UndoEntry[], more: boolean) => {
    const step = changedStep(last.current, list);
    if (step) {
      const action = entryLabel(step.entry, langRef.current);
      setAnnounce(translate(langRef.current, step.direction === 'undo' ? 'history.announceUndo' : 'history.announceRedo', { action }));
    }
    last.current = list;
    setEntries(list);
    setHasMore(more);
  };
  const run = async () => {
    const q = queue.current;
    if (q.running) return;
    q.running = true;
    try {
      while (q.refresh || q.more) {
        if (q.refresh) {
          const want = Math.max(PAGE, last.current.length + (q.more ? PAGE : 0));
          q.refresh = false;
          q.more = false;
          const { list, more } = await fetchPages(want);
          // A newer refresh is waiting: it loads again, this list is already out of date.
          if (!q.refresh) apply(list, more);
        } else {
          q.more = false;
          const oldest = last.current[last.current.length - 1];
          if (!oldest) continue;
          const page = await undoApi.list(undoSession(), oldest.id, PAGE).catch(() => [] as UndoEntry[]);
          if (!q.refresh) {
            const all = [...last.current, ...page];
            last.current = all;
            setEntries(all);
            setHasMore(page.length >= PAGE);
          }
        }
      }
    } finally {
      q.running = false;
    }
  };
  const refresh = () => {
    queue.current.refresh = true;
    void run();
  };
  const loadMore = () => {
    queue.current.more = true;
    void run();
  };

  // Undo changes: coalesced, and deferred while the panel is a background tab (it catches up when
  // shown); every autosave and verse visit elsewhere would otherwise reload the whole list.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const stale = useRef(false);
  useEffect(() => {
    refresh();
    if (!inTauri()) return;
    let alive = true;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void listenUndoChanged(() => {
      if (!visibleRef.current) {
        stale.current = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(refresh, REFRESH_DELAY);
    }).then((u) => {
      if (alive) stop = u;
      else u();
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- subscribe once; `refresh` works through refs only
  }, []);
  useEffect(() => {
    if (visible && stale.current) {
      stale.current = false;
      refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `refresh` works through refs only
  }, [visible]);

  const rows = useMemo(() => historyRows(entries, undoSession() ?? session, filter), [entries, session, filter]);
  const listed = rows.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setHeight(el.clientHeight);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [listed]);
  const names = useMemo(() => new Map(sessions.map((s) => [s.id, s.name])), [sessions]);
  const entryIndexes = useMemo(() => rows.flatMap((r, i) => (r.kind === 'entry' ? [i] : [])), [rows]);
  const positions = useMemo(() => new Map(entryIndexes.map((row, n) => [row, n + 1])), [entryIndexes]);

  const go = async (entry: UndoEntry, steps: number | null) => {
    if (steps === null || steps === 0) return;
    if (steps > CONFIRM_STEPS && !(await confirmStep(t('history.jumpConfirm', { n: steps })))) return;
    await jumpTo(entry.id);
  };

  const clear = async () => {
    if (!(await confirmStep(t('history.clearConfirm')))) return;
    await undoApi.clear().catch(() => undefined);
    refresh();
  };

  const show = (i: number) => {
    const el = box.current;
    if (!el) return;
    const y = i * ROW;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (entryIndexes.length === 0) return;
    const pos = entryIndexes.indexOf(active);
    let next = -1;
    if (e.key === 'ArrowDown') next = entryIndexes[Math.min(entryIndexes.length - 1, pos + 1)]!;
    else if (e.key === 'ArrowUp') next = entryIndexes[Math.max(0, pos < 0 ? 0 : pos - 1)]!;
    else if (e.key === 'Home') next = entryIndexes[0]!;
    else if (e.key === 'End') next = entryIndexes[entryIndexes.length - 1]!;
    else if ((e.key === 'Enter' || e.key === ' ') && rows[active]?.kind === 'entry') {
      e.preventDefault();
      const r = rows[active] as Extract<HistoryRow, { kind: 'entry' }>;
      void go(r.entry, r.steps);
      return;
    } else return;
    e.preventDefault();
    setActive(next);
    show(next);
  };

  // Find on page searches every loaded entry, not only the rendered window (`find/models.ts`).
  const findAttrs = useFindItems({
    count: rows.length,
    text: (i) => {
      const r = rows[i];
      return r?.kind === 'entry' ? entryLabel(r.entry, lang) : '';
    },
    reveal: (i) => {
      const el = box.current;
      if (el) el.scrollTop = Math.max(0, i * ROW - (el.clientHeight - ROW) / 2);
    },
  });

  const { first, last: end } = fixedWindow(rows.length, ROW, top, height, OVERSCAN);
  const nearEnd = rows.length > 0 && end >= rows.length - 3;
  useEffect(() => {
    if (nearEnd && hasMore) loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `loadMore` works through refs only
  }, [nearEnd, hasMore]);

  // Day headers and the "Now" line are drawn for the eye only; options carry both as hidden text.
  const renderRow = (row: HistoryRow, i: number) => {
    if (row.kind === 'day') {
      return (
        <div className="hist-day" role="presentation" aria-hidden="true">
          {dayLabel(row.at, lang)}
        </div>
      );
    }
    if (row.kind === 'now') {
      return (
        <div className="hist-now" role="presentation" aria-hidden="true">
          <span>{t('history.now')}</span>
        </div>
      );
    }
    const { entry, area, own, steps } = row;
    const prev = rows[i - 1];
    const isNow = prev?.kind === 'now';
    const dayRow = prev?.kind === 'day' ? prev : isNow && rows[i - 2]?.kind === 'day' ? rows[i - 2] : undefined;
    const dayText = dayRow?.kind === 'day' ? dayLabel(dayRow.at, lang) : null;
    const info = entry.kind === 'info';
    const Icon = info ? FileText : AREA_ICON[area];
    const other = entrySession(entry);
    const badge = other === null ? null : own ? t('history.thisWindow') : names.get(other) ? t('history.otherSession', { name: names.get(other)! }) : t('history.otherSessionUnnamed');
    const note = info ? t('history.info') : !own ? t('history.otherHint') : entry.state === 'undone' ? t('history.undone') : null;
    const cls = ['hist-entry', entry.state === 'undone' ? 'undone' : '', !own ? 'other' : '', info ? 'info' : '', i === active ? 'active' : ''].filter(Boolean).join(' ');
    return (
      <div
        id={`hist-${entry.id}`}
        className={cls}
        role="option"
        aria-selected={i === active}
        aria-disabled={steps === null}
        aria-setsize={entryIndexes.length}
        aria-posinset={positions.get(i)}
        title={steps ? t('history.returnHere') : undefined}
        onClick={() => {
          setActive(i);
          void go(entry, steps);
        }}
      >
        <Icon size={15} aria-hidden="true" className="hist-icon" />
        <div className="hist-text">
          {dayText && <span className="sr-only">{dayText}: </span>}
          {isNow && <span className="sr-only">{t('history.now')}: </span>}
          <span className="hist-label">{entryLabel(entry, lang)}</span>
          {note && <span className="hist-note">{note}</span>}
        </div>
        {badge && <span className="hist-badge">{badge}</span>}
        <time className="hist-time">{time(entry.createdAt, lang)}</time>
      </div>
    );
  };

  const items = [];
  for (let i = first; i < end; i++) {
    items.push(
      <div key={i} className="hist-row" {...{ [ITEM_ATTR]: String(i) }} role="none" style={{ top: i * ROW, height: ROW }}>
        {renderRow(rows[i]!, i)}
      </div>,
    );
  }
  // Only a rendered row can be the active descendant.
  const activeRow = active >= first && active < end ? rows[active] : undefined;

  return (
    <div className="panel history">
      <div className="hist-bar">
        <div className="hist-chips" role="group" aria-label={t('history.filter')}>
          {HISTORY_FILTERS.map((f) => (
            <button key={f} type="button" className={`hist-chip${filter === f ? ' on' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(`history.filter.${f}`)}
            </button>
          ))}
        </div>
        <button type="button" className="hist-clear" onClick={() => void clear()} disabled={entries.length === 0}>
          <Trash2 size={14} aria-hidden="true" />
          {t('history.clear')}
        </button>
      </div>
      {rows.length === 0 ? (
        <div className="hist-empty">
          <p>{t('history.empty')}</p>
          <p className="hist-privacy">{t('history.privacy')}</p>
        </div>
      ) : (
        <div
          ref={box}
          {...FIND_ROOT}
          {...findAttrs}
          className="hist-list"
          role="listbox"
          aria-label={t('panel.history')}
          tabIndex={0}
          aria-activedescendant={activeRow?.kind === 'entry' ? `hist-${activeRow.entry.id}` : undefined}
          onKeyDown={onKey}
          onFocus={() => {
            if (active < 0 && entryIndexes.length > 0) setActive(entryIndexes[0]!);
          }}
          onScroll={(e) => setTop(e.currentTarget.scrollTop)}
        >
          <div className="hist-track" role="none" style={{ height: rows.length * ROW }}>
            {items}
          </div>
        </div>
      )}
      {rows.length > 0 && <p className="hist-privacy hist-foot">{t('history.privacy')}</p>}
      <div className="sr-only" aria-live="polite" role="status">
        {announce}
      </div>
    </div>
  );
}
