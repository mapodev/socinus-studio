/**
 * Entry of the small window shown while the automatic backup on quit runs (`backup-quit.html`,
 * label `backup-quit`, FEATURES F19). It only listens to the progress events; it may call no app
 * command (`commands::command_allowed`). Language and theme come from the shared settings.
 */
import '../../../theme/fonts.css';
import './quit.css';
import '../backupTexts';
import { translate } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { applyTheme, resolveScheme } from '../../../theme/theme';
import { listenBackupProgress } from '../../../ipc/backup';
import { progressPercent } from '../fullBackupModel';

const settings = useSettings.getState();
applyTheme(resolveScheme(settings.themeMode, window.matchMedia('(prefers-color-scheme: dark)').matches));
document.documentElement.lang = settings.uiLang;

const show = (id: string, key: string): void => {
  const el = document.getElementById(id);
  if (el) el.textContent = translate(settings.uiLang, key);
};
show('title', 'fullBackup.quit.title');
show('note', 'fullBackup.quit.note');

const bar = document.getElementById('bar') as HTMLProgressElement | null;
void listenBackupProgress((p) => {
  if (bar && p.phase === 'quit') bar.value = progressPercent(p);
});
