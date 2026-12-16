/**
 * Settings › Sync › "Connect a phone": a QR code that opens Socinus Bible at its sync screen with
 * the guide of this file's cloud service. The code carries no file (there is no server), only the
 * syncId, the file name and the provider (`sync::phone` in Rust); the phone checks the syncId of
 * the file the user picks. Never the passphrase, keys or the folder path.
 */
import { useState } from 'react';
import { Smartphone } from 'lucide-react';
import { syncApi, type SyncPhoneLink } from '../../ipc/api';
import { useT } from '../i18n';
import { errorKey, qrPath, QR_QUIET } from './logic';

const PROVIDER_NAMES: Record<SyncPhoneLink['provider'], string | null> = {
  icloud: 'iCloud Drive',
  dropbox: 'Dropbox',
  onedrive: 'OneDrive',
  gdrive: 'Google Drive',
  nextcloud: 'Nextcloud',
  other: null,
};

/** QR light and dark modules: fixed black on white in every palette (scanners need the contrast). */
const QR_LIGHT = '#ffffff';
const QR_DARK = '#000000';

/** The QR code as SVG. Black on white whatever the palette: scanners need the contrast. */
export function QrCode({ width, modules, label }: { width: number; modules: string; label: string }) {
  const d = qrPath(width, modules);
  if (!d) return null;
  const side = width + 2 * QR_QUIET;
  return (
    <svg className="sync-qr" role="img" aria-label={label} viewBox={`0 0 ${side} ${side}`} shapeRendering="crispEdges">
      <rect width={side} height={side} fill={QR_LIGHT} />
      <path d={d} fill={QR_DARK} />
    </svg>
  );
}

export function PhoneConnect({ encrypted }: { encrypted: boolean }) {
  const t = useT();
  const [link, setLink] = useState<SyncPhoneLink | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setError(null);
    // Fetched on every opening; the settings remount this component when the linked file changes
    // ("Start over": new file name and syncId), so an open code never outlives its file.
    syncApi
      .phoneLink()
      .then((l) => {
        setLink(l);
        setOpen(true);
      })
      .catch((e) => {
        const { key, code } = errorKey(e);
        setError(t(key, { code }));
      });
  };

  const provider = link ? PROVIDER_NAMES[link.provider] : null;
  const file = link?.fileName ? t('sync.phoneQuoted', { name: link.fileName }) : t('sync.phoneUnnamed');
  return (
    <div className="sync-phone">
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('sync.phone')}</div>
          <div className="set-hint">{t('sync.phoneHint')}</div>
        </div>
        <div className="set-control">
          <button type="button" className="set-button" aria-expanded={open} onClick={toggle}>
            <Smartphone size={14} aria-hidden /> {t(open ? 'sync.phoneHide' : 'sync.phoneShow')}
          </button>
        </div>
      </div>
      {error && <p className="sync-problem" role="alert">{error}</p>}
      {open && link && (
        <div className="sync-phone-card">
          <QrCode width={link.width} modules={link.modules} label={t('sync.phoneQr')} />
          <ol className="sync-phone-steps">
            <li>{provider ? t('sync.phoneStep1', { provider }) : t('sync.phoneStep1Other')}</li>
            <li>{t('sync.phoneStep2')}</li>
            <li>{provider ? t('sync.phoneStep3', { file, provider }) : t('sync.phoneStep3Other', { file })}</li>
            {encrypted && <li>{t('sync.phoneStepPass')}</li>}
          </ol>
          {link.provider === 'icloud' && <p className="set-hint">{t('sync.phoneIcloudAndroid')}</p>}
          <p className="set-hint">{t('sync.phoneNoCamera', { file })}</p>
          <p className="set-hint">{t('sync.phonePrivacy')}</p>
        </div>
      )}
    </div>
  );
}
