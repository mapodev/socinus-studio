/**
 * Shown once after a start that found the user data (`user.db`) damaged: the app moved the damaged
 * file aside and restored the newest automatic snapshot, or started empty (`user::safety`).
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { inTauri, userApi, type UserStatus } from '../ipc/api';
import { addTexts, useT } from './i18n';
import { useSettings } from './store';

addTexts({
  de: {
    'recovery.title': 'Benutzerdaten repariert',
    'recovery.restored': 'Die Datei war beschädigt. Wiederhergestellt wurde die automatische Sicherung vom {date}; spätere Änderungen fehlen.',
    'recovery.empty': 'Die Datei war beschädigt und es gab keine Sicherung. Das Programm startet mit leeren Benutzerdaten.',
    'recovery.kept': 'Die beschädigte Datei liegt als „{file}“ im Datenordner.',
    'recovery.dismiss': 'Verstanden',
  },
  en: {
    'recovery.title': 'User data repaired',
    'recovery.restored': 'The file was damaged. The automatic backup of {date} was restored; later changes are missing.',
    'recovery.empty': 'The file was damaged and there was no backup. The app starts with empty user data.',
    'recovery.kept': 'The damaged file is kept as “{file}” in the data folder.',
    'recovery.dismiss': 'Got it',
  },
  pl: {
    'recovery.title': 'Dane użytkownika naprawione',
    'recovery.restored': 'Plik był uszkodzony. Przywrócono automatyczną kopię z {date}; późniejsze zmiany zostały utracone.',
    'recovery.empty': 'Plik był uszkodzony i nie było kopii zapasowej. Program startuje z pustymi danymi użytkownika.',
    'recovery.kept': 'Uszkodzony plik zachowano jako „{file}” w folderze danych.',
    'recovery.dismiss': 'Rozumiem',
  },
});

export function RecoveryNotice() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [recovery, setRecovery] = useState<UserStatus['recovery']>(null);
  useEffect(() => {
    if (!inTauri()) return;
    userApi
      .status()
      .then((s) => setRecovery(s.recovery))
      .catch(() => undefined);
  }, []);
  if (!recovery) return null;
  const date = recovery.restoredAt != null ? new Date(recovery.restoredAt).toLocaleString(lang) : '';
  return (
    <div className="hint-strip recovery-strip" role="alert">
      <span className="hint-strip-title">{t('recovery.title')}</span>
      <span className="recovery-text">
        {recovery.restoredFrom ? t('recovery.restored', { date }) : t('recovery.empty')} {t('recovery.kept', { file: recovery.damagedCopy })}
      </span>
      <span className="hint-strip-end">
        <button type="button" className="hint-done" onClick={() => setRecovery(null)}>
          {t('recovery.dismiss')}
        </button>
        <button type="button" className="icon-btn" aria-label={t('recovery.dismiss')} onClick={() => setRecovery(null)}>
          <X size={14} />
        </button>
      </span>
    </div>
  );
}
