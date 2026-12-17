/**
 * The shell's sync indicator (top bar): hidden while sync is not set up; otherwise an icon and a
 * short text for each state (idle, syncing, up to date with the time, offline, problem, entries to
 * check, paused), never colour alone. State changes are announced politely (`role="status"`).
 * The button opens the details: the state with a readable message, the last run (time, duration,
 * what was sent and received per kind of entry), changes still waiting, "Sync now", Pause/Resume,
 * the sync settings and the file's versions. Conditions that risk data (held deletes, removed
 * device, refused file, unconfirmed write, a pause after failures) show a one-time notice.
 */
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Cloud, CloudOff, GitMerge, Pause, RefreshCw } from 'lucide-react';
import { inTauri, listenSyncStatus, syncApi, type SyncStatus } from '../../ipc/api';
import { useCrashReport } from '../crash/CrashReportDialog';
import { useT } from '../i18n';
import { PanelBoundary } from '../log/PanelBoundary';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { attentionCount, countRows, errorKey, freshEvents, indicatorLevel, indicatorState, isTrouble, STUCK_MS, whenText, type IndicatorState, type NoticeEvent } from './indicatorLogic';
import './indicatorTexts';
import './syncIndicator.css';

// Opened from the details only; it brings the Settings › Sync texts (`sync.err.*`) along.
const VersionsDialog = lazy(() => import('./VersionsDialog').then((m) => ({ default: m.VersionsDialog })));

const ICONS: Record<Exclude<IndicatorState, 'hidden'>, typeof Cloud> = {
  idle: Cloud,
  syncing: RefreshCw,
  upToDate: Check,
  offline: CloudOff,
  error: AlertTriangle,
  conflicts: GitMerge,
  paused: Pause,
};

export interface IndicatorProps {
  /** Status to start with (tests; the app asks Rust and listens to `sync-status-changed`). */
  initial?: SyncStatus | null;
}

export function Indicator({ initial = null }: IndicatorProps) {
  const t = useT();
  const lang = useSettings((x) => x.uiLang);
  const [s, setS] = useState<SyncStatus | null>(initial);
  const [troubleSince, setTroubleSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState(false);
  const [busy, setBusy] = useState(false);
  const seen = useRef<Set<NoticeEvent>>(new Set());
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const popId = useId();
  const openCrash = useCrashReport((x) => x.open);

  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | undefined;
    let live = true;
    const take = (next: SyncStatus) => live && setS(next);
    syncApi.status().then(take).catch(() => undefined);
    void listenSyncStatus(take).then((u) => (live ? (off = u) : u()));
    return () => {
      live = false;
      off?.();
    };
  }, []);

  useEffect(() => {
    // the ten-minute rule and "last synced" need a clock even when no status arrives
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!s) return;
    if (!s.linked || !isTrouble(s)) setTroubleSince(null);
    else setTroubleSince((x) => x ?? Date.now());
    if (!s.linked) return;
    const { seen: next, fresh } = freshEvents(seen.current, s);
    seen.current = next;
    const event = fresh[0];
    if (!event) return;
    const crash = event === 'paused' && s.error === 'E_PANIC';
    useUi.getState().showNotice({
      text: t(`syncInd.notice.${event}`) + (s.error && event === 'paused' ? ` ${t(errorKey(s.error, s.state))}` : ''),
      error: true,
      action: crash
        ? { label: t('crash.send'), run: () => openCrash({ kind: 'sync', syncCode: s.error }) }
        : { label: t('syncInd.notice.open'), run: () => useUi.getState().openSettings('sync') },
    });
  }, [s, t, openCrash]);

  // the details close on Escape and on a click outside; focus goes into them and back
  useEffect(() => {
    if (!open) return;
    pop.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && !pop.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const state = indicatorState(s, troubleSince, now);
  const level = indicatorLevel(s, troubleSince, now);
  const dialog = versions && (
    <Suspense fallback={null}>
      <VersionsDialog onClose={() => setVersions(false)} />
    </Suspense>
  );
  if (state === 'hidden' || !s) return dialog || null;

  const attention = attentionCount(s);
  const short =
    state === 'upToDate' && s.lastSyncAt != null
      ? t('syncInd.short.upToDate', { time: whenText(s.lastSyncAt, lang, now) })
      : t(`syncInd.short.${state}`, { n: attention });
  const message = s.error ? t(errorKey(s.error, s.state)) : '';
  const long = (() => {
    switch (state) {
      case 'upToDate':
        return t('syncInd.long.upToDate', { time: whenText(s.lastSyncAt ?? now, lang, now) });
      case 'paused':
        return t('syncInd.long.paused');
      case 'conflicts':
        return t('syncInd.long.conflicts', { n: attention });
      case 'idle':
        return t('syncInd.long.idle');
      case 'syncing':
        return t('sync.state.syncing');
      default:
        return message || t(`sync.state.${s.state}`);
    }
  })();
  const retry = s.nextRetryAt != null && !s.userPaused && (state === 'offline' || state === 'error') ? t('syncInd.retry', { time: whenText(s.nextRetryAt, lang, now) }) : '';
  const stuck = troubleSince != null && now - troubleSince > STUCK_MS ? t('syncInd.stuck') : '';
  const failures = (s.consecutiveFailures ?? 0) > 1 ? t('syncInd.failures', { n: s.consecutiveFailures ?? 0 }) : '';
  const title = [short, message && message !== long ? message : long !== short ? long : '', stuck].filter(Boolean).join(' – ');
  const Icon = ICONS[state];
  const run = s.lastRun ?? null;
  const sent = countRows(run?.sent);
  const received = countRows(run?.received);

  const act = (f: () => Promise<unknown>) => {
    setBusy(true);
    void f()
      .then((next) => {
        if (next && typeof next === 'object' && 'linked' in next) setS(next as SyncStatus);
      })
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };

  const list = (heading: string, c: ReturnType<typeof countRows>, testid: string) => (
    <section className="sync-ind-counts" data-testid={testid}>
      <h3>{t(heading, { n: c.total })}</h3>
      {c.total === 0 ? (
        <p className="sync-ind-none">{t('syncInd.none')}</p>
      ) : (
        <ul>
          {c.rows.map((r) => (
            <li key={r.key}>
              <span>{t(r.key)}</span>
              <span className="sync-ind-n">{r.n}</span>
            </li>
          ))}
          {c.rest > 0 && (
            <li>
              <span>{t('syncInd.more')}</span>
              <span className="sync-ind-n">{c.rest}</span>
            </li>
          )}
        </ul>
      )}
    </section>
  );

  return (
    <div className={`sync-ind sync-ind-${level} sync-ind-st-${state}`} data-testid="sync-indicator" data-state={state}>
      <button
        ref={button}
        type="button"
        className="icon-btn sync-ind-main"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        aria-label={t('syncInd.label', { state: title })}
        title={title}
      >
        <Icon size={15} aria-hidden="true" className={state === 'syncing' ? 'sync-ind-spin' : undefined} />
        <span className="sync-ind-text" aria-hidden="true">
          {short}
        </span>
      </button>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {t('syncInd.label', { state: short })}
      </span>
      {open && (
        <div ref={pop} id={popId} className="sync-ind-pop" role="dialog" aria-label={t('syncInd.details')} tabIndex={-1} data-testid="sync-details">
          <h2 className="sync-ind-title">
            <Icon size={14} aria-hidden="true" /> {t('syncInd.details')}
          </h2>
          <p className={`sync-ind-msg${level === 'warn' ? ' warn' : ''}`} data-testid="sync-details-state">
            {long}
          </p>
          {(retry || failures) && <p className="sync-ind-sub">{[failures, retry].filter(Boolean).join(' · ')}</p>}
          {stuck && <p className="sync-ind-sub">{stuck}</p>}
          {s.pendingChanges > 0 && <p className="sync-ind-sub">{t('syncInd.pending', { n: s.pendingChanges })}</p>}
          {!s.encrypted && (
            <p className="sync-ind-plain" data-testid="sync-plain">
              <AlertTriangle size={13} aria-hidden="true" /> {t('syncInd.plain')}
            </p>
          )}
          <section className="sync-ind-run" data-testid="sync-last-run">
            <h3>{t('syncInd.lastRun')}</h3>
            {run ? (
              <p>
                {t('syncInd.runLine', { time: whenText(run.at, lang, now), ms: run.ms })} {run.wrote ? t('syncInd.wrote') : t('syncInd.notWritten')}
                {run.error && <span className="sync-ind-run-err"> {t(errorKey(run.error, s.state))}</span>}
              </p>
            ) : (
              <p className="sync-ind-none">{t('syncInd.noRun')}</p>
            )}
          </section>
          {run && (
            <div className="sync-ind-cols">
              {list('syncInd.sent', sent, 'sync-sent')}
              {list('syncInd.received', received, 'sync-received')}
            </div>
          )}
          <div className="sync-ind-actions">
            <button type="button" className="sync-ind-btn" disabled={busy || !!s.userPaused} onClick={() => act(() => syncApi.now())}>
              <RefreshCw size={13} aria-hidden="true" /> {t('syncInd.now')}
            </button>
            <button type="button" className="sync-ind-btn" disabled={busy} aria-pressed={!!s.userPaused} onClick={() => act(() => syncApi.pause(!s.userPaused))}>
              {s.userPaused ? t('syncInd.resume') : t('syncInd.pause')}
            </button>
          </div>
          <div className="sync-ind-links">
            <button type="button" className="sync-ind-link" onClick={() => (setOpen(false), useUi.getState().openSettings('sync'))}>
              {t('syncInd.open')}
            </button>
            <button type="button" className="sync-ind-link" onClick={() => (setOpen(false), setVersions(true))}>
              {t('syncInd.versions')}
            </button>
            {s.error === 'E_PANIC' && (
              <button type="button" className="sync-ind-link" onClick={() => (setOpen(false), openCrash({ kind: 'sync', syncCode: s.error }))}>
                {t('crash.send')}
              </button>
            )}
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
}

export function SyncIndicator() {
  return (
    <PanelBoundary>
      <Indicator />
    </PanelBoundary>
  );
}
