/**
 * Log panel ("Protokoll", V031-PLAN P1): what went wrong in this session, from Rust and from the
 * windows, newest at the bottom. Level chips with counts, a local search (never logged), "Follow"
 * keeps the newest line in view. Click selects a line, ⌘/Ctrl-click adds one, ⇧-click a range;
 * ⌘A selects all shown, ⌘C copies the selection. "Copy All", "Copy Selection" and "Report on
 * GitHub…" put a Markdown block with system details on the clipboard (built and redacted in Rust).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Bug, ClipboardCopy, FolderOpen, Search, Trash2 } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { logApi, type LogEntry } from '../../ipc/log';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { copyLog, reportProblem } from '../../app/log/report';
import { logPanelOpened } from '../../app/log/hintState';
import type { PanelProps } from '../registry';
import { ALL_LEVELS, LEVELS, clickSelection, countLevels, filterEntries, mergeEntries, shortTarget, sourceOf, type LevelFilter } from './model';
import './texts';
import './log.css';

/** How often the panel asks for new entries while it is visible (ms). */
const POLL_MS = 1_500;

function clock(ms: number, lang: string): string {
  return new Date(ms).toLocaleTimeString(lang === 'de' ? 'de-DE' : lang === 'pl' ? 'pl-PL' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function LogPanel(_props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [levels, setLevels] = useState<LevelFilter>(ALL_LEVELS);
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const rev = useRef(0);
  const generation = useRef<number | null>(null);
  const busy = useRef(false);

  const pull = useCallback(async () => {
    if (busy.current || !inTauri()) return;
    busy.current = true;
    try {
      let page = await logApi.entries(rev.current);
      if (generation.current !== null && page.generation !== generation.current) {
        // Cleared (here or in another window): start over.
        rev.current = 0;
        setEntries([]);
        setSelected(new Set());
        page = await logApi.entries(0);
      }
      generation.current = page.generation;
      const incoming = [...page.entries];
      rev.current = page.rev;
      // A burst (more than one page) is read in a few steps, never all at once.
      for (let i = 0; page.more && i < 4; i++) {
        page = await logApi.entries(rev.current);
        incoming.push(...page.entries);
        rev.current = page.rev;
      }
      if (incoming.length > 0) setEntries((prev) => mergeEntries(prev, incoming));
    } catch {
      /* the next poll tries again */
    } finally {
      busy.current = false;
    }
  }, []);

  // While a Log panel is open, the one-time report hint waits (the user is already here).
  useEffect(() => logPanelOpened(), []);
  useEffect(() => {
    void pull();
    const id = window.setInterval(() => {
      if (!document.hidden) void pull();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [pull]);

  const counts = useMemo(() => countLevels(entries), [entries]);
  const shown = useMemo(() => filterEntries(entries, levels, query), [entries, levels, query]);
  const shownLevels = LEVELS.filter((l) => l !== 'debug' || counts.debug > 0);
  const picked = useMemo(() => shown.filter((e) => selected.has(e.seq)).map((e) => e.seq), [shown, selected]);

  // "Follow": the newest line stays in view; scrolling up stops following, back down resumes.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [shown, follow]);
  const onScroll = () => {
    const el = list.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (atEnd !== follow) setFollow(atEnd);
  };

  const onRow = (e: MouseEvent, seq: number) => {
    const mode = e.shiftKey ? 'range' : e.metaKey || e.ctrlKey ? 'toggle' : 'single';
    setSelected((s) => clickSelection(s, shown, seq, anchor.current, mode));
    if (mode !== 'range') anchor.current = seq;
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelected(new Set(shown.map((x) => x.seq)));
    } else if (mod && e.key.toLowerCase() === 'c' && picked.length > 0) {
      e.preventDefault();
      void copyLog(picked);
    } else if (e.key === 'Escape' && selected.size > 0) {
      e.stopPropagation();
      setSelected(new Set());
    }
  };

  const clear = async () => {
    await logApi.clear().catch(() => undefined);
    await pull();
  };

  const openFolder = () => {
    logApi.openFolder().catch(() => useUi.getState().showNotice({ text: t('log.folderFailed'), error: true }));
  };

  return (
    <div className="panel log-panel">
      <div className="log-bar">
        <div className="log-chips" role="group" aria-label={t('log.levels')}>
          {shownLevels.map((l) => (
            <button key={l} type="button" className={`log-chip lv-${l}${levels[l] ? ' on' : ''}`} aria-pressed={levels[l]} onClick={() => setLevels((v) => ({ ...v, [l]: !v[l] }))}>
              <span className="log-dot" aria-hidden />
              {t(`log.level.${l}`)}
              <span className="log-count">{counts[l]}</span>
            </button>
          ))}
        </div>
        <label className="log-search">
          <Search size={14} aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('log.filter')} aria-label={t('log.filter')} spellCheck={false} />
        </label>
        <label className="log-follow">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          {t('log.autoScroll')}
        </label>
      </div>

      {shown.length === 0 ? (
        <div className="log-empty">
          <p>{entries.length === 0 ? t('log.empty') : t('log.noMatch')}</p>
          <p className="log-privacy">{t('log.privacy')}</p>
        </div>
      ) : (
        <div ref={list} className="log-list" role="listbox" aria-multiselectable="true" aria-label={t('panel.log')} tabIndex={0} onKeyDown={onKey} onScroll={onScroll}>
          {shown.map((e) => {
            const source = sourceOf(e.target);
            return (
              <div key={e.seq} role="option" aria-selected={selected.has(e.seq)} className={`log-row lv-${e.level}${selected.has(e.seq) ? ' selected' : ''}`} onClick={(ev) => onRow(ev, e.seq)}>
                <time className="log-time" dateTime={new Date(e.time).toISOString()} title={new Date(e.time).toLocaleString(lang)}>
                  {clock(e.time, lang)}
                </time>
                <span className="log-level">{e.level.toUpperCase()}</span>
                <span className="log-source" title={e.target}>
                  {t(`log.source.${source}`)}
                  {source !== 'panic' && <span className="log-target"> · {shortTarget(e.target)}</span>}
                </span>
                <span className="log-msg">
                  {e.message.split('\n')[0]}
                  {e.repeat > 1 && <span className="log-repeat">{t('log.repeat', { n: e.repeat })}</span>}
                  {e.message.includes('\n') && <span className="log-more">{e.message.split('\n').slice(1).map((l) => l.trim()).join('\n')}</span>}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="log-foot">
        <span className="log-status">{picked.length > 0 ? t('log.selected', { n: picked.length }) : entries.length > 0 ? t('log.privacy') : ''}</span>
        <div className="log-actions">
          <button type="button" onClick={() => void copyLog(picked)} disabled={picked.length === 0}>
            {t('log.copySelection')}
          </button>
          <button type="button" onClick={() => void copyLog()}>
            <ClipboardCopy size={14} aria-hidden />
            {t('log.copyAll')}
          </button>
          <button type="button" className="primary" onClick={() => void reportProblem()}>
            <Bug size={14} aria-hidden />
            {t('log.report')}
          </button>
          <button type="button" className="log-icon" onClick={openFolder} title={t('log.openFolder')} aria-label={t('log.openFolder')}>
            <FolderOpen size={15} aria-hidden />
          </button>
          <button type="button" className="log-icon" onClick={() => void clear()} disabled={entries.length === 0} title={t('log.clear')} aria-label={t('log.clear')}>
            <Trash2 size={15} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}

export default LogPanel;
