/**
 * The update dialog (V030-PLAN §14): version, release notes and "Install and restart" / "Later" /
 * "Skip this version", then the download progress. Mounted once per workspace window; the main
 * window also runs the quiet daily check, and every window writes its pending edits when an update
 * is about to be installed. While the Live Studio streams or records it asks before it goes on. The
 * Microsoft Store edition only says that the Store updates it.
 */
import { useEffect, useRef } from 'react';
import { version as APP_VERSION } from '../../../package.json';
import { inTauri } from '../../ipc/api';
import { updatesApi } from '../../ipc/updates';
import { useDialogFocus } from '../focusTrap';
import { useT } from '../i18n';
import { Markdown } from '../Markdown';
import { useSettings } from '../store';
import { checkForUpdates, closeUpdate, finishLiveFirst, flushPendingEdits, installUpdate, loadUpdateMode, skipVersion, startupCheck, storeKey, useUpdateDialog } from './updates';
import './texts';
import './updates.css';

/** Delay of the quiet check after the start, so it never competes with the first chapter. */
const STARTUP_DELAY_MS = 8000;

export function UpdateDialog() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const phase = useUpdateDialog((s) => s.phase);
  const dialog = useRef<HTMLDivElement>(null);
  const open = phase.kind !== 'closed';
  const busy = phase.kind === 'checking' || phase.kind === 'downloading' || phase.kind === 'installing';
  useDialogFocus(dialog, open, { onClose: closeUpdate, modal: true });

  useEffect(() => {
    if (!inTauri()) return;
    // How this build is updated (the Store edition shows the Store notice instead), known before any click.
    void loadUpdateMode();
    const timer = window.setTimeout(() => startupCheck(), STARTUP_DELAY_MS);
    const stop = updatesApi.onFlush(() => void flushPendingEdits());
    return () => {
      window.clearTimeout(timer);
      void stop.then((f) => f());
    };
  }, []);

  if (!open) return null;
  const info = 'info' in phase ? phase.info : null;
  const date = info?.date ? new Date(info.date).toLocaleDateString(lang) : null;
  const title = info && phase.kind !== 'error' ? t('updates.title') : t('updates.titleCheck');

  return (
    <div className="upd-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && closeUpdate()}>
      <div
        ref={dialog}
        className="upd-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-busy={busy}
        onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), closeUpdate())}
      >
        <h2>{title}</h2>
        {phase.kind === 'store' && <p role="status">{t(storeKey('store'), { version: APP_VERSION })}</p>}
        {phase.kind === 'checking' && <p role="status">{t('updates.checking')}</p>}
        {phase.kind === 'current' && <p role="status">{t('updates.current', { version: APP_VERSION })}</p>}
        {phase.kind === 'error' && (
          <>
            <p role="alert">{t('updates.error')}</p>
            <p className="upd-detail">{phase.message}</p>
          </>
        )}
        {info && phase.kind !== 'error' && (
          <>
            <p>
              {t('updates.version', { version: info.version, current: info.currentVersion })}
              {date && <span className="upd-detail"> {t('updates.date', { date })}</span>}
            </p>
            {info.mode === 'notice' && <p className="upd-detail">{t('updates.noticeHint')}</p>}
            {info.notes && (
              <section className="upd-notes" aria-label={t('updates.notes')}>
                <Markdown source={info.notes} />
              </section>
            )}
          </>
        )}
        {phase.kind === 'downloading' && (
          <div className="upd-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={phase.percent ?? undefined}>
            <span className="upd-progress-text">
              {phase.percent == null ? t('updates.downloadingUnknown') : t('updates.downloading', { percent: phase.percent })}
            </span>
            <span className="upd-bar">
              <span style={{ width: `${phase.percent ?? 0}%` }} />
            </span>
          </div>
        )}
        {phase.kind === 'installing' && <p role="status">{t('updates.installing')}</p>}
        {phase.kind === 'live' && <p role="alert">{t('updates.live')}</p>}
        <div className="upd-actions">
          {phase.kind === 'available' && (
            <button type="button" className="upd-skip" onClick={() => skipVersion(phase.info.version)}>
              {t('updates.skip')}
            </button>
          )}
          {phase.kind === 'live' && (
            <>
              <button type="button" onClick={() => void installUpdate(phase.info, phase.from, true)}>
                {t('updates.liveAnyway')}
              </button>
              <button type="button" className="primary" onClick={finishLiveFirst}>
                {t('updates.liveFirst')}
              </button>
            </>
          )}
          {!busy && phase.kind !== 'live' && (
            <button type="button" onClick={closeUpdate}>
              {phase.kind === 'available' ? t('updates.later') : t('updates.close')}
            </button>
          )}
          {(phase.kind === 'error' || (phase.kind === 'available' && phase.info.mode === 'notice')) && (
            <button type="button" className={phase.kind === 'available' ? 'primary' : ''} onClick={() => void updatesApi.openPage()}>
              {t('updates.openPage')}
            </button>
          )}
          {phase.kind === 'available' && phase.info.mode === 'install' && (
            <button type="button" className="primary" onClick={() => void installUpdate(phase.info, phase.from)}>
              {t('updates.install')}
            </button>
          )}
          {phase.kind === 'error' && phase.info === null && (
            <button type="button" onClick={() => void checkForUpdates(true)}>
              {t('updates.checkNow')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
