/**
 * Überträgt die Paletten der Socinus Bible (colors.ts, unverändert übernommen) als CSS-Variablen
 * `--c-<token>` auf das Dokument. Alle Komponenten färben nur über diese Variablen.
 */
import { palettes, type ColorScheme, type ThemeColors } from './colors';

export type { ColorScheme };

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

export function themeVariables(scheme: ColorScheme): Record<string, string> {
  const colors: ThemeColors = palettes[scheme];
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(colors)) {
    out[`--c-${kebab(key)}`] = value;
  }
  return out;
}

/** The theme for a choice; `system` follows the OS (light or dark; black is a deliberate choice only). */
export function resolveScheme(mode: 'system' | ColorScheme, prefersDark: boolean): ColorScheme {
  return mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
}

export const THEME_FADE_MS = 220;

/**
 * Applies the palette. With `animate`, colours cross-fade for a moment (class `theme-fade`, see
 * styles.css) so a switch is smooth; the first paint at start is not animated (no flash).
 */
export function applyTheme(scheme: ColorScheme, root: HTMLElement = document.documentElement, animate = false): void {
  if (animate && root.dataset.scheme && root.dataset.scheme !== scheme) {
    root.classList.add('theme-fade');
    window.setTimeout(() => root.classList.remove('theme-fade'), THEME_FADE_MS + 40);
  }
  for (const [name, value] of Object.entries(themeVariables(scheme))) {
    root.style.setProperty(name, value);
  }
  root.dataset.scheme = scheme;
  root.style.colorScheme = scheme === 'light' ? 'light' : 'dark';
}
