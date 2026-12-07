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

export function themeVariables(scheme: ColorScheme): Record<string, string> {
  const colors: ThemeColors = palettes[scheme];
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(colors)) {
    out[`--c-${kebab(key)}`] = value;
  }
  return out;
}

/**
 * The theme for a choice; `system` follows the OS (light or dark; cream and black are deliberate
 * choices only), `evening` the local clock.
 */
export function resolveScheme(mode: ThemeMode, prefersDark: boolean, evening: EveningWindow = EVENING_DEFAULT, now: Date = new Date()): ColorScheme {
  if (mode === 'system') return prefersDark ? 'dark' : 'light';
  if (mode === 'evening') return inEvening(now, evening) ? evening.scheme : 'light';
  return mode;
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
