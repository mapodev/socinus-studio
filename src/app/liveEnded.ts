/**
 * Workspace windows: a notice when the Live Studio's session ended without it — its page reloaded
 * or sent no frames (`live/sessionEnded.ts`, `live::watchdog`).
 */
import { sessionEndedKey, watchSessionEnded } from '../live/sessionEnded';
import { translate } from './i18n';
import { useSettings } from './store';
import { useUi } from './ui';

/** Shows a notice in this window for every session end reported from now on; returns the stop function. */
export function startLiveEndedNotice(): () => void {
  return watchSessionEnded((reason) => useUi.getState().showNotice({ text: translate(useSettings.getState().uiLang, sessionEndedKey(reason)), error: true }));
}
