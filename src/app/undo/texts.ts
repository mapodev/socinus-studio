/** UI texts of undo/redo (DE/EN/PL): menu templates; `{action}` is the action's own label. */
import { addTexts } from '../i18n';

addTexts({
  de: {
    'undo.menu.undo': 'Rückgängig: {action}',
    'undo.menu.redo': 'Wiederholen: {action}',
    'undo.menu.history': 'Verlauf …',
  },
  en: {
    'undo.menu.undo': 'Undo {action}',
    'undo.menu.redo': 'Redo {action}',
    'undo.menu.history': 'History…',
  },
  pl: {
    'undo.menu.undo': 'Cofnij: {action}',
    'undo.menu.redo': 'Ponów: {action}',
    'undo.menu.history': 'Historia…',
  },
});
