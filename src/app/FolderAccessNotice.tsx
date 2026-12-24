/**
 * Mac App Store edition (App Sandbox, `commands/sandbox.rs`, docs/STORES.md): shown once per start in
 * the main window when a folder of a feature in use (sync, Markdown mirror, automatic backups,
 * recordings) cannot be opened: picked in an earlier run but moved, deleted or on a disk that is not
 * connected, or named by settings restored from a backup of the website edition or another computer
 * and never chosen in this edition. The user chooses it again where it was set up; that grants the
 * access.
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { inTauri, sandboxApi, type FolderAccessProblem } from '../ipc/api';
import { currentLabel } from '../ipc/windows';
import { addTexts, useT } from './i18n';

addTexts({
  de: {
    'folderAccess.title': 'Ordner nicht erreichbar',
    'folderAccess.intro': 'Diese Ordner kann Socinus Studio zurzeit nicht öffnen:',
    'folderAccess.moved': 'verschoben nach {now}',
    'folderAccess.unavailable': 'gelöscht, umbenannt oder auf einem nicht angeschlossenen Laufwerk',
    'folderAccess.notGranted': 'aus einer Sicherung übernommen, in dieser Ausgabe noch nicht ausgewählt',
    'folderAccess.again': 'Wählen Sie ihn dort erneut, wo Sie ihn eingerichtet haben; die Mac-App-Store-Ausgabe darf nur Ordner öffnen, die Sie ausgewählt haben.',
    'folderAccess.place.sync': 'Sync-Ordner (Einstellungen › Synchronisierung)',
    'folderAccess.place.mirror': 'Markdown-Ordner der Notizen (Einstellungen › Allgemein)',
    'folderAccess.place.backup': 'Ordner der automatischen Sicherung (Datensicherung › Automatische Sicherung)',
    'folderAccess.place.recordings': 'Aufnahmeordner (Live Studio › Aufnahme)',
    'folderAccess.dismiss': 'Verstanden',
  },
  en: {
    'folderAccess.title': 'Folder out of reach',
    'folderAccess.intro': 'Socinus Studio cannot open these folders at the moment:',
    'folderAccess.moved': 'moved to {now}',
    'folderAccess.unavailable': 'deleted, renamed or on a disk that is not connected',
    'folderAccess.notGranted': 'taken over from a backup, not chosen in this edition yet',
    'folderAccess.again': 'Choose it again where you set it up; the Mac App Store edition may only open folders you have chosen.',
    'folderAccess.place.sync': 'Sync folder (Settings › Sync)',
    'folderAccess.place.mirror': 'Markdown folder of the notes (Settings › General)',
    'folderAccess.place.backup': 'Automatic backup folder (Backup › Automatic backup)',
    'folderAccess.place.recordings': 'Recording folder (Live Studio › Recording)',
    'folderAccess.dismiss': 'Got it',
  },
  pl: {
    'folderAccess.title': 'Folder niedostępny',
    'folderAccess.intro': 'Socinus Studio nie może teraz otworzyć tych folderów:',
    'folderAccess.moved': 'przeniesiony do {now}',
    'folderAccess.unavailable': 'usunięty, przemianowany lub na niepodłączonym dysku',
    'folderAccess.notGranted': 'przejęty z kopii zapasowej, jeszcze nie wybrany w tym wydaniu',
    'folderAccess.again': 'Wybierz go ponownie tam, gdzie go ustawiono; wydanie z Mac App Store może otwierać tylko foldery wybrane przez ciebie.',
    'folderAccess.place.sync': 'Folder synchronizacji (Ustawienia › Synchronizacja)',
    'folderAccess.place.mirror': 'Folder Markdown notatek (Ustawienia › Ogólne)',
    'folderAccess.place.backup': 'Folder automatycznej kopii zapasowej (Kopia zapasowa › Automatyczna kopia)',
    'folderAccess.place.recordings': 'Folder nagrań (Live Studio › Nagrywanie)',
    'folderAccess.dismiss': 'Rozumiem',
  },
});

const PLACES = new Set(['sync', 'mirror', 'backup', 'recordings']);

function useReasonText() {
  const t = useT();
  return (p: FolderAccessProblem) => {
    if (p.reason === 'moved' && p.now) return t('folderAccess.moved', { now: p.now });
    if (p.reason === 'notGranted') return t('folderAccess.notGranted');
    return t('folderAccess.unavailable');
  };
}

export function FolderAccessNotice() {
  const t = useT();
  const reasonText = useReasonText();
  const [problems, setProblems] = useState<FolderAccessProblem[]>([]);
  useEffect(() => {
    if (!inTauri() || currentLabel() !== 'main') return;
    let alive = true;
    sandboxApi
      .status()
      .then((s) => alive && setProblems(s.problems.filter((p) => PLACES.has(p.key))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  if (problems.length === 0) return null;
  const dismiss = () => setProblems([]);
  return (
    <div className="hint-strip recovery-strip" role="alert">
      <span className="hint-strip-title">{t('folderAccess.title')}</span>
      <span className="recovery-text">
        {t('folderAccess.intro')}{' '}
        {problems.map((p) => (
          <span key={p.key} className="folder-access-item">
            {t(`folderAccess.place.${p.key}`)}: <code>{p.path}</code> – {reasonText(p)}.{' '}
          </span>
        ))}
        {t('folderAccess.again')}
      </span>
      <span className="hint-strip-end">
        <button type="button" className="hint-done" onClick={dismiss}>
          {t('folderAccess.dismiss')}
        </button>
        <button type="button" className="icon-btn" aria-label={t('folderAccess.dismiss')} onClick={dismiss}>
          <X size={14} />
        </button>
      </span>
    </div>
  );
}
