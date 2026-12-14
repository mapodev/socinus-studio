/**
 * Entry of the Live Studio window (`live.html`, label `live`, docs/livestream/PLAN.md). Shares the
 * settings of the workspace windows through local storage (read only): UI language and default
 * Bible. Dark scheme by default in this window (PLAN §2.8).
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../theme/fonts.css';
import '../styles.css';
import './live.css';
import './texts';
import { useSettings } from '../app/store';
import { applyTheme } from '../theme/theme';
import { LiveStudio } from './LiveStudio';

function syncAppearance(): void {
  applyTheme('dark');
  document.documentElement.lang = useSettings.getState().uiLang;
}

syncAppearance();
useSettings.subscribe(syncAppearance);
window.addEventListener('storage', (e) => {
  if (e.key === 'sozzini.settings') void useSettings.persist.rehydrate();
});
// No browser context menu (the picture and texts are painted on canvas).
window.addEventListener('contextmenu', (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LiveStudio />
  </StrictMode>,
);
