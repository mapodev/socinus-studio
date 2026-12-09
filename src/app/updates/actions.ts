/** The "Check for Updates…" action (app menu on macOS, Help menu elsewhere, one box). */
import { registerAction } from '../actions';
import { checkForUpdates } from './updates';

registerAction('check-updates', {
  labelKey: 'menu.check-updates',
  keywords: 'update updates aktualisierung aktualizacja version download',
  run: () => checkForUpdates(true),
});
