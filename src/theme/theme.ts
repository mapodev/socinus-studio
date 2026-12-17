/**
 * Überträgt die Paletten der Socinus Bible (colors.ts, unverändert übernommen) als CSS-Variablen
 * `--c-<token>` auf das Dokument. Alle Komponenten färben nur über diese Variablen.
 */
import { isDarkScheme, palettes, type ColorScheme, type ThemeColors } from './colors';

export type { ColorScheme };

/**
 * Appearance choice: a fixed theme, `system` (follows the OS appearance live) or `evening`
 * (light by day, the evening scheme between two local clock times; no location, no network).
 */
export type ThemeMode = 'system' | 'evening' | ColorScheme;

/** The evening window of `evening` mode: minutes after local midnight and the scheme used then. */
export interface EveningWindow {
  start: number;
  end: number;
  scheme: ColorScheme;
}

export const EVENING_DEFAULT: EveningWindow = { start: 19 * 60, end: 7 * 60, scheme: 'cream' };

const DAY_MINUTES = 24 * 60;

function minuteOfDay(now: Date): number {
  return now.getHours() * 60 + now.getMinutes();
}

/** Whether `now` lies in the window; it may wrap past midnight, and start = end means never. */
export function inEvening(now: Date, w: EveningWindow): boolean {
  const m = minuteOfDay(now);
  if (w.start === w.end) return false;
  return w.start < w.end ? m >= w.start && m < w.end : m >= w.start || m < w.end;
}

/** `HH:MM` for minutes after midnight (value of an `<input type="time">`). */
export function clockText(minutes: number): string {
  const m = ((Math.round(minutes) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Minutes after midnight of an `HH:MM` value; null for anything else (an emptied time field). */
export function clockMinutes(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(text);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** Milliseconds from `now` to the next start or end of the window (at least one second). */
export function msUntilEveningSwitch(now: Date, w: EveningWindow): number {
  const m = minuteOfDay(now);
  const ahead = (t: number) => ((t - m + DAY_MINUTES - 1) % DAY_MINUTES) + 1;
  const minutes = Math.min(ahead(w.start), ahead(w.end));
  const intoMinute = now.getSeconds() * 1000 + now.getMilliseconds();
  return Math.max(1000, minutes * 60_000 - intoMinute);
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

/**
 * Categorical chart colours (`--c-chart-1` … `--c-chart-8`, `--c-chart-other`), Studio-only, so
 * `colors.ts` stays the unchanged copy of the app. Slot 1 is the accent; the order passes the
 * adjacent-pair colour-vision and normal-vision checks of the dataviz palette validator on the
 * panel ground of each scheme (light 11.8 / 20.5, dark and black 10.1 / 21.1 ΔE). Light slots 2–5
 * sit under 3:1, so every chart carries a legend table with names and numbers.
 */
export const CHART_COLORS: Readonly<Record<ColorScheme, readonly string[]>> = {
  light: ['#2A46C0', '#F47230', '#00B894', '#F2A600', '#EE7FAC', '#008A17', '#6A4CE2', '#EC4647', '#8C94A3'],
  // Cream (evening): the light order passes unchanged on its sheet #F9F2E4 (11.8 / 20.5 ΔE); its own
  // accent #2440B0 falls just below the validator's lightness band, so slot 1 keeps #2A46C0.
  cream: ['#2A46C0', '#F47230', '#00B894', '#F2A600', '#EE7FAC', '#008A17', '#6A4CE2', '#EC4647', '#8F8878'],
  dark: ['#6F86F0', '#E76624', '#00A888', '#D28E05', '#E24D8B', '#0AAC23', '#9887EF', '#EB6263', '#6E7687'],
  black: ['#6F86F0', '#E76624', '#00A888', '#D28E05', '#E24D8B', '#0AAC23', '#9887EF', '#EB6263', '#676E7D'],
};

export function themeVariables(scheme: ColorScheme): Record<string, string> {
  const colors: ThemeColors = palettes[scheme];
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(colors)) {
    out[`--c-${kebab(key)}`] = value;
  }
  CHART_COLORS[scheme].forEach((value, i) => {
    out[i < 8 ? `--c-chart-${i + 1}` : '--c-chart-other'] = value;
  });
  return out;
}

/**
 * The theme for a choice; `system` follows the OS (light or dark; cream and black are deliberate
 * choices only), `evening` the local clock within the user's `evening` window. The window is
 * required: a default here once let windows ignore the user's evening hours and scheme.
 */
export function resolveScheme(mode: ThemeMode, prefersDark: boolean, evening: EveningWindow, now: Date = new Date()): ColorScheme {
  if (mode === 'system') return prefersDark ? 'dark' : 'light';
  if (mode === 'evening') return inEvening(now, evening) ? evening.scheme : 'light';
  return mode;
}

/** The theme the saved settings ask for right now: the one entry point for every window. */
export function effectiveScheme(settings: { themeMode: ThemeMode; evening: EveningWindow }, prefersDark: boolean, now: Date = new Date()): ColorScheme {
  return resolveScheme(settings.themeMode, prefersDark, settings.evening, now);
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
  // Native scrollbars, form controls and the caret follow: cream is a light scheme.
  root.style.colorScheme = isDarkScheme(scheme) ? 'dark' : 'light';
}
