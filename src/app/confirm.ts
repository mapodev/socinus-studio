/**
 * Confirmation before destructive steps. Never `window.confirm` in the app: the dialog plugin
 * replaces it with an async function whose Promise is always truthy, so `if (window.confirm(…))`
 * went ahead without asking (QA 0.4.0 round 4). In the app a native dialog with translated
 * buttons (`commands/confirm.rs`); outside Tauri (tests, browser) the browser's own.
 */
import { api, inTauri } from '../ipc/api';
import { addTexts, translate } from './i18n';
import { useSettings } from './store';

addTexts({
  de: { 'confirm.ok': 'OK', 'confirm.cancel': 'Abbrechen' },
  en: { 'confirm.ok': 'OK', 'confirm.cancel': 'Cancel' },
  pl: { 'confirm.ok': 'OK', 'confirm.cancel': 'Anuluj' },
});

/** True if the user confirms `message`; false on cancel or when the dialog fails. */
export async function confirmStep(message: string, okLabel?: string): Promise<boolean> {
  if (!inTauri()) return window.confirm(message);
  const lang = useSettings.getState().uiLang;
  return api.confirmDialog(message, okLabel ?? translate(lang, 'confirm.ok'), translate(lang, 'confirm.cancel')).catch(() => false);
}
