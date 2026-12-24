/**
 * Colour scheme of the Live Studio window: dark by default (PLAN §2.8), or the app's own scheme
 * (light, cream, dark, evening) when the operator chose "Like the app" in the layout popover
 * (package P, `layout.ts`). The UI language follows the workspace's settings.
 */
import { useSettings } from '../app/store';
import { applyTheme, effectiveScheme, type ColorScheme } from '../theme/theme';
import { readPrefs } from './layout';

let applied: ColorScheme | null = null;
const prefersDark = () => window.matchMedia('(prefers-color-scheme: dark)');

/** Applies the window's scheme (fading when `animate` and it changes) and language. */
export function syncAppearance(animate = false): void {
  const s = useSettings.getState();
  const scheme = readPrefs().appearance === 'app' ? effectiveScheme(s, prefersDark().matches) : 'dark';
  if (scheme !== applied) applyTheme(scheme, document.documentElement, animate);
  applied = scheme;
  document.documentElement.lang = s.uiLang;
}

/** Keeps the scheme current: settings of the app, the system's scheme, the evening window. */
export function installAppearance(): void {
  syncAppearance();
  useSettings.subscribe(() => syncAppearance());
  prefersDark().addEventListener('change', () => syncAppearance());
  window.setInterval(() => syncAppearance(), 60_000);
}
