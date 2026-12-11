/**
 * History panel ("Verlauf"): the undo timeline of this window, newest first, grouped by day
 * (V030-PLAN §6 U2). Click or Enter on an entry returns to that point (`jumpTo`, asking above
 * ten steps); entries of other windows' sessions are greyed with their session name; info
 * entries (files written) carry a file icon. Filter chips by area, "Clear History" with
 * confirmation (not undoable). Virtualised rows; a listbox with arrow keys; a live region
 * announces undo and redo.
 */
import { confirmStep } from '../../app/confirm';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Database, FileText, LayoutPanelLeft, SlidersHorizontal, Trash2 } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { listenUndoChanged, undoApi, type UndoEntry } from '../../ipc/undo';
import { translate, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useSession } from '../../app/sessions/sessions';
import { jumpTo, undoSession } from '../../app/undo';
import { fixedWindow } from '../../app/virtual/windowing';
import type { PanelProps } from '../registry';
import { CONFIRM_STEPS, HISTORY_FILTERS, changedStep, dayLabel, entryLabel, entrySession, historyRows, type HistoryArea, type HistoryFilter, type HistoryRow } from './model';
import './texts';
import './history.css';

const PAGE = 200;
const ROW = 46;
const OVERSCAN = 6;

const AREA_ICON: Record<HistoryArea, typeof Database> = { data: Database, layout: LayoutPanelLeft, settings: SlidersHorizontal };

function time(ms: number, lang: string): string {
  return new Date(ms).toLocaleTimeString(lang === 'de' ? 'de-DE' : lang === 'pl' ? 'pl-PL' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function HistoryPanel(_props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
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

  // A refresh reloads as many entries as are loaded now (older pages stay in view).
  const load = useCallback(async () => {
    const want = Math.max(PAGE, last.current.length);
    const list: UndoEntry[] = [];
    let more = false;
    while (list.length < want) {
      const before = list.length > 0 ? list[list.length - 1]!.id : null;
      const page = await undoApi.list(undoSession(), before, PAGE).catch(() => [] as UndoEntry[]);
      list.push(...page);
      more = page.length >= PAGE;
      if (!more) break;
    }
    const step = changedStep(last.current, list);
    if (step) {
      const action = entryLabel(step.entry, lang);
      setAnnounce(translate(lang, step.direction === 'undo' ? 'history.announceUndo' : 'history.announceRedo', { action }));
    }
    last.current = list;
    setEntries(list);
    setHasMore(more);
  }, [lang]);

  useEffect(() => {
    void load();
    if (!inTauri()) return;
    let alive = true;
    let stop: (() => void) | undefined;
    void listenUndoChanged(() => void load()).then((u) => {
      if (alive) stop = u;
      else u();
    });
    return () => {
      alive = false;
      stop?.();
    };
  }, [load]);

  const loadMore = async () => {
    const oldest = entries[entries.length - 1];
    if (!oldest) return;
    const page = await undoApi.list(undoSession(), oldest.id, PAGE).catch(() => [] as UndoEntry[]);
    const all = [...entries, ...page];
    last.current = all;
    setEntries(all);
    setHasMore(page.length >= PAGE);
  };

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
    await load();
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

  const { first, last: end } = fixedWindow(rows.length, ROW, top, height, OVERSCAN);
  const nearEnd = rows.length > 0 && end >= rows.length - 3;
  useEffect(() => {
    if (nearEnd && hasMore) void loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      <div key={i} className="hist-row" role="none" style={{ top: i * ROW, height: ROW }}>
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
