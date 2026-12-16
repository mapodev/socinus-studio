/**
 * Entry of the quick-lookup popup window (`quick.html`, label `quick`). Shares the settings of the
 * workspace windows through local storage (read only): theme, UI language and default Bible are
 * re-read each time the popup is shown.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../theme/fonts.css';
import '../styles.css';
import './quick.css';
import './texts';
import { useSettings } from '../app/store';
import { AppErrorBoundary } from '../app/crash/AppErrorBoundary';
import { logUiError } from '../app/log/forward';
import { applyTheme, effectiveScheme } from '../theme/theme';
import { inTauri, listenHere, QUICK_SHOWN } from '../ipc/api';
import { QuickPopup } from './QuickPopup';
import { installContextMenuGuard } from './protect';

const dark = window.matchMedia('(prefers-color-scheme: dark)');

function syncAppearance(): void {
  const s = useSettings.getState();
  applyTheme(effectiveScheme(s, dark.matches));
  document.documentElement.lang = s.uiLang;
}

syncAppearance();
installContextMenuGuard();
useSettings.subscribe(syncAppearance);
dark.addEventListener('change', syncAppearance);
// Another window changed the settings (same origin, shared storage).
window.addEventListener('storage', (e) => {
  if (e.key === 'sozzini.settings') void useSettings.persist.rehydrate();
});

if (inTauri()) {
  void listenHere<string | null>(QUICK_SHOWN, (e) => {
    void Promise.resolve(useSettings.persist.rehydrate()).then(() => {
      syncAppearance();
      window.dispatchEvent(new CustomEvent('quick:reset', { detail: e.payload ?? '' }));
    });
  });
}

createRoot(document.getElementById('root')!, {
  // Render errors outside the boundary's reach go to the app log, like in the workspace windows.
  onUncaughtError: (error, info) => {
    console.error(error);
    logUiError('react', error, info.componentStack);
  },
}).render(
  <StrictMode>
    <AppErrorBoundary canReport={false}>
      <QuickPopup />
    </AppErrorBoundary>
  </StrictMode>,
);
