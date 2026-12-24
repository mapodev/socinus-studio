/**
 * Start-up part of the "On air" dock (package S9), imported by the panel registry: its texts (the
 * title in the palette and menus) and the drag sources of every workspace window, so selections,
 * typed passages and own text can be dragged onto the dock or the Live Studio (`drag.ts`). The
 * dock itself loads when it is opened.
 */
import { useSettings } from '../../app/store';
import { installLiveDragSources } from '../../live/content/drag';
import './texts';

if (typeof document !== 'undefined') {
  installLiveDragSources(document, {
    lang: () => useSettings.getState().uiLang,
    edition: () => useSettings.getState().defaultVersion,
  });
}
