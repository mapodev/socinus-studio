import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'dockview-react/dist/styles/dockview.css';
import './theme/fonts.css';
import './styles.css';
import { App } from './app/App';
import { addTexts } from './app/i18n';
import './panels/search/paletteSource';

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
