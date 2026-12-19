/**
 * Palette actions for the Live Studio's run sheet (package S3): next, previous, take and clear.
 * They reach the Live Studio through the bridge; with the Live Studio closed they say so instead
 * of opening it (a control has nothing to act on there).
 */
import { registerAction } from '../../app/actions';
import { addTexts, translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { liveBridgeApi, type LiveControl } from '../../ipc/api';
import { sendToLive } from './send';

addTexts({
  de: {
    'action.live-next': 'Live: nächster Eintrag',
    'action.live-prev': 'Live: vorheriger Eintrag',
    'action.live-take': 'Live: nächsten Eintrag senden',
    'action.live-clear': 'Live: Einblendungen ausblenden',
    'live.content.closed': 'Das Live-Studio ist nicht geöffnet.',
  },
  en: {
    'action.live-next': 'Live: next entry',
    'action.live-prev': 'Live: previous entry',
    'action.live-take': 'Live: take the next entry',
    'action.live-clear': 'Live: clear overlays',
    'live.content.closed': 'The Live Studio is not open.',
  },
  pl: {
    'action.live-next': 'Na żywo: następna pozycja',
    'action.live-prev': 'Na żywo: poprzednia pozycja',
    'action.live-take': 'Na żywo: nadaj następną pozycję',
    'action.live-clear': 'Na żywo: ukryj nakładki',
    'live.content.closed': 'Studio na żywo nie jest otwarte.',
  },
});

/** Sends a run-sheet control to an open Live Studio; says so when it is closed. */
export async function liveControl(action: LiveControl): Promise<void> {
  const state = await liveBridgeApi.state();
  if (!state) {
    useUi.getState().showNotice({ text: translate(useSettings.getState().uiLang, 'live.content.closed') });
    return;
  }
  await sendToLive({ type: 'control', action });
}

const KEYWORDS = 'live stream livestream run sheet ablaufplan plan transmisja sendung';
registerAction('live-next', { labelKey: 'action.live-next', keywords: `${KEYWORDS} next weiter dalej`, run: () => liveControl('next') });
registerAction('live-prev', { labelKey: 'action.live-prev', keywords: `${KEYWORDS} previous back zurück wstecz`, run: () => liveControl('prev') });
registerAction('live-take', { labelKey: 'action.live-take', keywords: `${KEYWORDS} take senden nadaj`, run: () => liveControl('take') });
registerAction('live-clear', { labelKey: 'action.live-clear', keywords: `${KEYWORDS} clear blank ausblenden ukryj`, run: () => liveControl('clear') });
