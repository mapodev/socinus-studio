/**
 * Settings › Sync › Versions: the versions of the sync file this device kept (`sync::history`),
 * newest first, each restorable after a second click. Restoring brings back entries live in that
 * version but deleted or changed since; nothing is deleted, and a user-data backup comes first.
 */
import { useEffect, useState } from 'react';
import { syncHistoryApi, type SyncVersion } from '../../ipc/syncHistory';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { errorKey } from './logic';
import './indicatorTexts';
import './texts'; // `sync.err.*` (errorKey)
import './syncIndicator.css';

function size(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function VersionsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [list, setList] = useState<SyncVersion[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => {
    syncHistoryApi
      .list()
      .then(setList)
      .catch((e: unknown) => {
        setList([]);
        const { key, code } = errorKey(e);
        setMessage({ text: t(key, { code }), error: true });
      });
    // once per opening (and again if the language changes, for the message)
  }, [t]);
  const restore = (name: string) => {
    if (confirm !== name) {
      setConfirm(name);
      return;
    }
    setBusy(true);
    setConfirm(null);
    syncHistoryApi
      .restore(name)
      .then((n) => setMessage({ text: n > 0 ? t('syncVersions.restored', { n }) : t('syncVersions.nothing') }))
      .catch((e: unknown) => {
        const { key, code } = errorKey(e);
        setMessage({ text: t(key, { code }), error: true });
      })
      .finally(() => setBusy(false));
  };
  return (
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="backup-dialog sync-versions" role="dialog" aria-modal="true" aria-label={t('syncVersions.title')} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
        <h2>{t('syncVersions.title')}</h2>
        <p className="sync-versions-intro">{t('syncVersions.intro')}</p>
        {list && list.length === 0 && !message && <p>{t('syncVersions.empty')}</p>}
        <ul className="sync-versions-list">
          {(list ?? []).map((v) => (
            <li key={v.name} className={v.failed ? 'failed' : undefined}>
              <span className="sync-versions-when">{new Date(v.writtenAt ?? v.savedAt).toLocaleString(lang)}</span>
              <span className="sync-versions-meta">
                #{v.rev} · {size(v.size)}
                {v.deviceName ? ` · ${t('syncVersions.by', { device: v.deviceName })}` : ''}
                {v.failed ? ` · ${t('syncVersions.failed')}` : ''}
              </span>
              {!v.failed && (
                <button type="button" className={confirm === v.name ? 'primary' : undefined} disabled={busy} onClick={() => restore(v.name)}>
                  {confirm === v.name ? t('syncVersions.confirm') : t('syncVersions.restore')}
                </button>
              )}
            </li>
          ))}
        </ul>
        {message && (
          <p className={`sync-versions-msg${message.error ? ' error' : ''}`} role={message.error ? 'alert' : 'status'}>
            {message.text}
          </p>
        )}
        <div className="backup-actions end">
          <button type="button" onClick={onClose}>
            {t('syncVersions.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
