/**
 * Dialog for backing up and restoring. Backing up offers the complete backup (FEATURES F19,
 * `FullBackup.tsx`: everything incl. settings, sessions, books, modules, to a USB stick or cloud
 * folder, plus automatic backups) or the small user-data file of before (`.szbackup` version 1).
 * Restoring reads all of them and backups of the Socinus Bible app (`.json`), with a preview.
 */
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { userApi, type MobileImportReport } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { useDialogFocus } from '../../app/focusTrap';
import { FullExport, Restore } from './FullBackup';
import './backupTexts';
// The dialog frame (`.backup-dialog`) lives in notes.css; the menu opens it without the panel.
import './notes.css';

const REASONS = ['workNotInContent', 'collectionEntryMissing', 'dictionaryVisit', 'invalidEntry', 'editionMissing', 'tooMany'];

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
  const [kind, setKind] = useState<'full' | 'data'>('full');
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog, true, { onClose, modal: true });
  const title = t(mode === 'export' ? 'fullBackup.title' : 'fullBackup.restoreTitle');

  // In `document.body`: a dock panel is the containing block of fixed elements and cuts them.
  return createPortal(
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className="backup-dialog fb-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {mode === 'export' ? (
          <>
            <div className="fb-kinds" role="radiogroup">
              {(['full', 'data'] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={`fb-target${kind === k ? ' on' : ''}`} onClick={() => setKind(k)}>
                  {t(`fullBackup.kind.${k}`)}
                </button>
              ))}
            </div>
            {kind === 'full' ? <FullExport /> : <DataExport />}
          </>
        ) : (
          <Restore report={(r) => <MobileReport report={r} />} />
        )}
        <div className="backup-actions end">
          <button type="button" onClick={onClose}>
            {t('backup.close')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The small backup of user data only (version 1 file), as before. */
function DataExport() {
  const t = useT();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const doExport = async () => {
    if (password !== repeat) {
      setError(t('backup.passwordMismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const path = await userApi.exportBackup(password || null);
      if (path) setMessage(t('backup.savedTo', { path }));
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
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
      {message && <p className="success small">{message}</p>}
      {error && <p className="error small">{error}</p>}
    </>
  );
}
