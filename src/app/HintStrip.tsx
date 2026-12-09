/** First-steps strip under the top bar: three hints instead of a tutorial; dismissed for good. */
import { X } from 'lucide-react';
import { formatKeys, runAction } from './actions';
import { useT } from './i18n';
import { useSettings } from './store';
import { useUi } from './ui';
import '../panels/notes/backupTexts';

export function HintStrip() {
  const t = useT();
  const dismissed = useSettings((s) => s.hintsDismissed);
  const dismiss = useSettings((s) => s.setHintsDismissed);
  if (dismissed) return null;
  return (
    <div className="hint-strip" role="note">
      <span className="hint-strip-title">{t('hints.title')}</span>
      <button type="button" className="hint-step" onClick={() => runAction('palette')}>
        <span className="hint-num">1</span>
        <kbd>{formatKeys('mod+k')}</kbd>
        <span>{t('hints.k')}</span>
      </button>
      <span className="hint-step">
        <span className="hint-num">2</span>
        <span className="hint-chips" aria-hidden>
          <span className="link-chip active link-A">A</span>
          <span className="link-chip active link-B">B</span>
          <span className="link-chip active link-C">C</span>
        </span>
        <span>{t('hints.links')}</span>
      </span>
      <button type="button" className="hint-step" onClick={() => runAction('shortcuts')}>
        <span className="hint-num">3</span>
        <span>{t('hints.click')}</span>
      </button>
      {/* Moving from another computer (F19): restore a full backup. */}
      <button type="button" className="hint-step" onClick={() => useUi.getState().openBackup('import')}>
        <span>{t('fullBackup.firstRun')}</span>
      </button>
      <span className="hint-strip-end">
        <button type="button" className="hint-done" onClick={() => dismiss(true)}>
          {t('hints.dismiss')}
        </button>
        <button type="button" className="icon-btn" aria-label={t('hints.dismiss')} onClick={() => dismiss(true)}>
          <X size={14} />
        </button>
      </span>
    </div>
  );
}
