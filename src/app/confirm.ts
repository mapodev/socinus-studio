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

/** Longest piece of user or third-party text (module title, device name) inside a confirm message. */
export const CONFIRM_PART_MAX = 120;

/**
 * User or third-party text for a native confirm message: one line (whitespace and line breaks
 * collapsed) and at most `CONFIRM_PART_MAX` characters, so an imported module's title cannot fill
 * or reshape the dialog.
 */
export function confirmPart(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length > CONFIRM_PART_MAX ? `${chars.slice(0, CONFIRM_PART_MAX - 1).join('').trimEnd()}…` : line;
}

/** True if the user confirms `message`; false on cancel or when the dialog fails. */
export async function confirmStep(message: string, okLabel?: string): Promise<boolean> {
  if (!inTauri()) return window.confirm(message);
  const lang = useSettings.getState().uiLang;
  return api.confirmDialog(message, okLabel ?? translate(lang, 'confirm.ok'), translate(lang, 'confirm.cancel')).catch(() => false);
}
