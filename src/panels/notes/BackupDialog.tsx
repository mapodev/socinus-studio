/**
 * Dialog for backing up and restoring all user data (`.szbackup`, optional password); restoring
 * also reads a backup of the Socinus Bible app (`.json`) with a preview of what it brings.
 */
import { useRef, useState } from 'react';
import { userApi, type BackupCounts, type ImportMode, type MobileImportReport, type PickedBackup } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { useDialogFocus } from '../../app/focusTrap';

const REASONS = ['workNotInContent', 'collectionEntryMissing', 'dictionaryVisit', 'invalidEntry', 'editionMissing', 'tooMany'];

/** " · 3 memory verses" when a backup carries memory verses (`user::memory`). */
const memoryNote = (c: BackupCounts, t: (k: string, v?: Record<string, number>) => string) => {
  const n = c.memory ?? 0;
  return n > 0 ? ` · ${t('memory.backupCount', { n })}` : '';
};

/** What a Socinus Bible backup brings that Studio cannot take over. */
function MobileReport({ report }: { report: MobileImportReport }) {
  const t = useT();
  const skipped = Object.entries(report.skipped).filter(([, n]) => n > 0);
  const ignored = Object.values(report.ignored).reduce((a, b) => a + b, 0);
  if (skipped.length === 0 && ignored === 0) return null;
  return (
    <ul className="backup-report small muted">
      {skipped.map(([reason, n]) => (
        <li key={reason}>{t(REASONS.includes(reason) ? `backup.reason.${reason}` : 'backup.reason.invalidEntry', { n })}</li>
      ))}
      {ignored > 0 && <li>{t('backup.ignored', { n: ignored })}</li>}
    </ul>
  );
}

export function BackupDialog({ mode, onClose }: { mode: 'export' | 'import'; onClose: () => void }) {
  const t = useT();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedBackup | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>('merge');
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog, true, { onClose, modal: true });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  const doExport = () =>
    run(async () => {
      if (password !== repeat) {
        setError(t('backup.passwordMismatch'));
        return;
      }
      const path = await userApi.exportBackup(password || null);
      if (path) setMessage(t('backup.savedTo', { path }));
    });

  const choose = () =>
    run(async () => {
      setMessage(null);
      const p = await userApi.pickBackup();
      if (p) setPicked(p);
    });

  const doImport = () =>
    run(async () => {
      const c: BackupCounts = await userApi.importBackup(importMode, picked?.encrypted ? password : null);
      const skipped = c.customPlansSkipped ?? 0;
      const plans = skipped > 0 ? ` ${t('backup.plansSkipped', { n: skipped })}` : '';
      const categories = c.categoriesSkipped ? ` ${t('bookmarks.categoriesSkipped', { n: c.categoriesSkipped })}` : '';
      const searches = c.searchesSkipped ? ` ${t('backup.searchesSkipped', { n: c.searchesSkipped })}` : '';
      setMessage(t('backup.done', { ...c, searches: c.searches ?? 0 }) + plans + categories + searches + memoryNote(c, t));
      setPicked(null);
      setPassword('');
    });

  return (
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className="backup-dialog" role="dialog" aria-modal="true" aria-label={t(mode === 'export' ? 'backup.exportTitle' : 'backup.importTitle')}>
        <h2>{t(mode === 'export' ? 'backup.exportTitle' : 'backup.importTitle')}</h2>
        {mode === 'export' ? (
          <>
            <label>
              {t('backup.password')}
              <input type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
            </label>
            {password && (
              <label>
                {t('backup.passwordRepeat')}
                <input type="password" value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
              </label>
            )}
            <p className="muted small">{t('backup.passwordHint')}</p>
            <div className="backup-actions">
              <button type="button" className="primary" disabled={busy} onClick={() => void doExport()}>
                {t('backup.save')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="backup-actions">
              <button type="button" disabled={busy} onClick={() => void choose()}>
                {t('backup.choose')}
              </button>
              {picked && <span className="backup-file">{picked.name}</span>}
            </div>
            {picked?.source === 'socinusBible' && <p className="small">{t('backup.fromMobile')}</p>}
            {picked?.counts && (
              <p className="muted small">{t(picked.source === 'socinusBible' ? 'backup.mobileContents' : 'backup.contents', { ...picked.counts })}{memoryNote(picked.counts, t)}</p>
            )}
            {picked?.report && <MobileReport report={picked.report} />}
            {picked?.encrypted && (
              <>
                <p className="small">{t('backup.encrypted')}</p>
                <label>
                  {t('backup.passwordEnter')}
                  <input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
                </label>
              </>
            )}
            {picked && (
              <fieldset className="backup-mode">
                <label>
                  <input type="radio" checked={importMode === 'merge'} onChange={() => setImportMode('merge')} /> {t('backup.merge')}
                </label>
                <label>
                  <input type="radio" checked={importMode === 'replace'} onChange={() => setImportMode('replace')} /> {t('backup.replace')}
                </label>
              </fieldset>
            )}
            {picked && (
              <div className="backup-actions">
                <button type="button" className="primary" disabled={busy || (picked.encrypted && !password)} onClick={() => void doImport()}>
                  {t('backup.run')}
                </button>
              </div>
            )}
          </>
        )}
        {message && <p className="success small">{message}</p>}
        {error && <p className="error small">{error}</p>}
        <div className="backup-actions end">
          <button type="button" onClick={onClose}>
            {t('backup.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
