/**
 * One-box action `live-studio`: opens the Live Studio window without a verse
 * (docs/livestream/PLAN.md). Loaded by `app/menu/menuActions.ts` after `app/actions.ts` exists.
 */
import { registerAction } from '../app/actions';
import { addTexts } from '../app/i18n';
import { liveApi } from '../ipc/api';
import './content/palette';

addTexts({
  de: { 'action.live-studio': 'Live-Studio öffnen' },
  en: { 'action.live-studio': 'Open Live Studio' },
  pl: { 'action.live-studio': 'Otwórz Studio na żywo' },
});

registerAction('live-studio', {
  labelKey: 'action.live-studio',
  keywords: 'live stream streaming livestream youtube tiktok rtmp kamera camera transmisja sendung',
  run: () => liveApi.open(null),
});
