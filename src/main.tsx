import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Trimmed dockview stylesheet (base rules + light theme); regenerate with `npm run dockview:css`.
import './theme/dockview.css';
import './theme/fonts.css';
import './styles.css';
import { App } from './app/App';
import { AppErrorBoundary } from './app/crash/AppErrorBoundary';
import './panels/search/paletteSource';
import { handleSettingsStorage, useSettings } from './app/store';
// Undo of panels, layouts, sessions and settings (wraps the settings setters before any render).
import './app/undo/handlers';
import { applyTheme, effectiveScheme } from './theme/theme';
import { applyZoom } from './app/zoom';
import { setEditionOrder } from './ipc/api';
import { markStartup } from './ipc/perf';
import { installLogForwarding, logUiError } from './app/log/forward';
import { installSelectionGuard } from './app/selectionGuard';

markStartup('page-start', false, performance.timeOrigin);
markStartup('js-start');
// Errors of this window go to the app log (Help › Show Log).
installLogForwarding();

// Before the first paint: the saved theme and zoom, so the window never flashes the wrong colours.
const saved = useSettings.getState();
applyTheme(effectiveScheme(saved, window.matchMedia('(prefers-color-scheme: dark)').matches));
if (saved.zoom !== 1) applyZoom(saved.zoom);
setEditionOrder(saved.editionOrder);
window.addEventListener('storage', (e) => handleSettingsStorage(e.key));
// A copy, cut or drag of a selection that touches protected text carries nothing (QA2 #1).
installSelectionGuard(document);
// Screenshot mode (`npm run shots`): only when Rust hands over a script, development builds only.
if (import.meta.env.DEV) void import('./app/shots/runner').then((m) => m.startShots());
// Release tests, stage `ui` (scripts/release/ui-flows.mjs): the flows load their test bridge on
// demand. Only in QA builds (SOZZINI_QA_BUILD=1, debug only, vite.config.ts): elsewhere the constant
// is false and the bundler drops the listener and the bridge.
if (__SOZZINI_QA__) {
  window.addEventListener('sozzini-qa', () => void import('./app/qa/bridge').then((m) => m.installQaBridge()), { once: true });
}
if (import.meta.env.DEV && window.location.search) {
  void import('./app/devStart').then((m) => m.applyDevStart(window.location.search));
}

createRoot(document.getElementById('root')!, {
  // Render errors outside the panel boundaries (the shell); panels log their own (`PanelBoundary`).
  onUncaughtError: (error, info) => {
    console.error(error);
    logUiError('react', error, info.componentStack);
  },
}).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
