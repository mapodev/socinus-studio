/** Dialog for backing up and restoring all user data (`.szbackup`, optional password). */
import { useState } from 'react';
import { userApi, type BackupCounts, type ImportMode, type PickedBackup } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';

export function BackupDialog({ mode, onClose }: { mode: 'export' | 'import'; onClose: () => void }) {
  const t = useT();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedBackup | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>('merge');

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
      setMessage(t('backup.done', { ...c }));
      setPicked(null);
      setPassword('');
    });

  return (
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="backup-dialog" role="dialog" aria-modal="true" aria-label={t(mode === 'export' ? 'backup.exportTitle' : 'backup.importTitle')}>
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
            {picked?.counts && <p className="muted small">{t('backup.contents', { ...picked.counts })}</p>}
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
