/**
 * Settings › About › Updates: "Check for updates automatically" (default on, undoable through
 * `recordSettingsChange`), "Check Now" and the time of the last check. The Store editions (Microsoft
 * Store, Mac App Store) show only that the Store updates them.
 */
import { useEffect } from 'react';
import { inTauri } from '../../ipc/api';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { recordSettingsChange } from '../undo';
import { checkForUpdates, loadUpdateMode, storeKey, useUpdateMode, useUpdatePrefs } from './updates';
import './texts';

export function UpdateSettings() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const auto = useSettings((s) => s.autoUpdateCheck);
  const lastCheck = useUpdatePrefs((s) => s.lastCheck);
  const mode = useUpdateMode((s) => s.mode);
  useEffect(() => void loadUpdateMode(), []);
  const toggle = () => recordSettingsChange('undo.updates.autoCheck', () => useSettings.setState({ autoUpdateCheck: !auto }));
  if (mode === 'store') {
    return (
      <>
        <div className="set-group-title">{t('updates.settings')}</div>
        <div className="set-row">
          <div className="set-row-text">
            <div className="set-label">{t(storeKey('storeLabel'))}</div>
            <div className="set-hint">{t(storeKey('storeHint'))}</div>
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="set-group-title">{t('updates.settings')}</div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('updates.auto')}</div>
          <div className="set-hint">{t('updates.autoHint')}</div>
        </div>
        <div className="set-control">
          <button type="button" role="switch" aria-checked={auto} aria-label={t('updates.auto')} className={`set-switch${auto ? ' on' : ''}`} onClick={toggle}>
            <span />
          </button>
        </div>
      </div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-hint">{lastCheck != null ? t('updates.lastCheck', { date: new Date(lastCheck).toLocaleString(lang) }) : ''}</div>
        </div>
        <div className="set-control">
          <button type="button" className="set-button" disabled={!inTauri()} onClick={() => void checkForUpdates(true)}>
            {t('updates.checkNow')}
          </button>
        </div>
      </div>
    </>
  );
}
