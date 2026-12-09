/**
 * Undo coverage of the workspace (V030-PLAN §6 U2): importing this module registers the undo
 * handlers of panels, layouts, sessions, link groups, settings and the search history, and wraps
 * the settings setters. Imported once at start (`src/main.tsx`), before the first render.
 */
import './texts';
import './panels';
import './layout';
import './sessions';
import './search';
import './settings';
import { startModuleRefresh } from './modules';

startModuleRefresh();
