/**
 * The shell's sync indicator (top bar): hidden while sync is not set up; a quiet cloud while all is
 * well; a warning when the user is needed (`needsAttention`, `paused`) or the file has not been
 * reached for more than ten minutes. The button opens Settings › Sync; the menu beside it offers
 * "Sync now", "Versions …" and, after an internal error, "Send crash report …". Conditions that
 * risk data (held deletes, removed device, refused file, unconfirmed write, pause) show a one-time
 * non-modal notice.
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, Cloud, RefreshCw } from 'lucide-react';
import { inTauri, listenSyncStatus, syncApi, type SyncStatus } from '../../ipc/api';
import { useCrashReport } from '../crash/CrashReportDialog';
import { useT } from '../i18n';
import { PanelBoundary } from '../log/PanelBoundary';
import { useUi } from '../ui';
import { freshEvents, indicatorLevel, isTrouble, type NoticeEvent } from './indicatorLogic';
import './indicatorTexts';
import './syncIndicator.css';

// Opened from the menu only; it brings the Settings › Sync texts (`sync.err.*`) along.
const VersionsDialog = lazy(() => import('./VersionsDialog').then((m) => ({ default: m.VersionsDialog })));

function Indicator() {
  const t = useT();
  const [s, setS] = useState<SyncStatus | null>(null);
  const [troubleSince, setTroubleSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState(false);
  const [versions, setVersions] = useState(false);
  const seen = useRef<Set<NoticeEvent>>(new Set());
  const openCrash = useCrashReport((x) => x.open);

  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | undefined;
    let live = true;
    const take = (next: SyncStatus) => live && setS(next);
    syncApi.status().then(take).catch(() => undefined);
    void listenSyncStatus(take).then((u) => (live ? (off = u) : u()));
    // the ten-minute rule needs a clock even when no status arrives
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      live = false;
      off?.();
      window.clearInterval(id);
    };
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
      text: t(`syncInd.notice.${event}`) + (s.error && event === 'paused' ? ` ${t(`sync.code.${s.error}`)}` : ''),
      error: true,
      action: crash
        ? { label: t('crash.send'), run: () => openCrash({ kind: 'sync', syncCode: s.error }) }
        : { label: t('syncInd.notice.open'), run: () => useUi.getState().openSettings('sync') },
    });
  }, [s, t, openCrash]);

  const level = indicatorLevel(s, troubleSince, now);
  const dialog = versions && (
    <Suspense fallback={null}>
      <VersionsDialog onClose={() => setVersions(false)} />
    </Suspense>
  );
  if (level === 'hidden' || !s) return dialog || null;
  const stateText = t(`sync.state.${s.state}`);
  const detail = [
    s.error ? t(`sync.code.${s.error}`) : '',
    troubleSince != null && now - troubleSince > 10 * 60_000 ? t('syncInd.stuck') : '',
    (s.consecutiveFailures ?? 0) > 1 ? t('syncInd.failures', { n: s.consecutiveFailures ?? 0 }) : '',
  ]
    .filter((x) => x && !x.startsWith('sync.code.'))
    .join(' · ');
  const title = detail ? `${stateText} – ${detail}` : stateText;
  const Icon = level === 'warn' ? AlertTriangle : level === 'busy' ? RefreshCw : Cloud;
  return (
    <div className={`sync-ind sync-ind-${level}`}>
      <button type="button" className="icon-btn sync-ind-main" onClick={() => useUi.getState().openSettings('sync')} aria-label={t('syncInd.label', { state: title })} title={title}>
        <Icon size={15} className={level === 'busy' ? 'sync-ind-spin' : undefined} />
      </button>
      <button type="button" className="icon-btn sync-ind-more" aria-haspopup="menu" aria-expanded={menu} aria-label={t('syncInd.menu')} title={t('syncInd.menu')} onClick={() => setMenu((m) => !m)}>
        <ChevronDown size={12} />
      </button>
      {menu && (
        <div className="sync-ind-menu" role="menu" onMouseLeave={() => setMenu(false)} onKeyDown={(e) => e.key === 'Escape' && setMenu(false)}>
          <p className="sync-ind-state">{title}</p>
          <button type="button" role="menuitem" onClick={() => (setMenu(false), useUi.getState().openSettings('sync'))}>
            {t('syncInd.open')}
          </button>
          <button type="button" role="menuitem" onClick={() => (setMenu(false), void syncApi.now().catch(() => undefined))}>
            {t('syncInd.now')}
          </button>
          <button type="button" role="menuitem" onClick={() => (setMenu(false), setVersions(true))}>
            {t('syncInd.versions')}
          </button>
          {s.error === 'E_PANIC' && (
            <button type="button" role="menuitem" onClick={() => (setMenu(false), openCrash({ kind: 'sync', syncCode: s.error }))}>
              {t('crash.send')}
            </button>
          )}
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
