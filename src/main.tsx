import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'dockview-react/dist/styles/dockview.css';
import './theme/fonts.css';
import './styles.css';
import { App } from './app/App';
import { addTexts } from './app/i18n';
import './panels/search/paletteSource';
import { useSettings } from './app/store';
import { applyTheme, resolveScheme } from './theme/theme';
import { applyZoom } from './app/zoom';
import { setEditionOrder } from './ipc/api';

// Before the first paint: the saved theme and zoom, so the window never flashes the wrong colours.
const saved = useSettings.getState();
applyTheme(resolveScheme(saved.themeMode, window.matchMedia('(prefers-color-scheme: dark)').matches));
if (saved.zoom !== 1) applyZoom(saved.zoom);
setEditionOrder(saved.editionOrder);

addTexts({
  de: { 'layout.study': 'Studium', 'layout.parallel': 'Parallel (Luther · RNT · KJV)' },
  en: { 'layout.study': 'Study', 'layout.parallel': 'Parallel (Luther · RNT · KJV)' },
  pl: { 'layout.study': 'Studium', 'layout.parallel': 'Równolegle (Luter · RNT · KJV)' },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
