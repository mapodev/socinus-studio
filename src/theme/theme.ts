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

export function applyTheme(scheme: ColorScheme, root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(themeVariables(scheme))) {
    root.style.setProperty(name, value);
  }
  root.dataset.scheme = scheme;
  root.style.colorScheme = scheme === 'light' ? 'light' : 'dark';
}
