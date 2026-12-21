/**
 * Times, durations, speeds and sizes of the audiobook UI (plan 1.0.0 AB3): plain functions shared by
 * the top-bar control, the panel and the palette.
 */
import { translate, type UiLang } from '../i18n';
import './texts';

/** "3:05", "1:23:45" (never negative). */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** "5 h 45 min", "12 min", "40 s" in the UI language (rounded to the minute from one minute on). */
export function formatDuration(ms: number, lang: UiLang): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return translate(lang, 'audio.dur.s', { s: sec });
  const min = Math.round(sec / 60);
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return translate(lang, 'audio.dur.m', { m });
  if (m === 0) return translate(lang, 'audio.dur.h', { h });
  return translate(lang, 'audio.dur.hm', { h, m });
}

/** "1×", "1.25×" / "1,25×" (locale decimals, at most two). */
export function formatRate(rate: number, lang: UiLang): string {
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(rate)}×`;
}

/** "1.2 GB", "830 MB" (decimal units, like the file managers of macOS and Linux). */
export function formatBytes(bytes: number, lang: UiLang): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Math.max(0, bytes);
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  const digits = i === 0 || v >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(v)} ${units[i]}`;
}

/** Time left of `totalMs` from `positionMs` at `rate` (what the listener waits, not content time). */
export function remainingAt(totalMs: number, positionMs: number, rate: number): number {
  const left = Math.max(0, totalMs - positionMs);
  return rate > 0 ? left / rate : left;
}

/** Share of `positionMs` in `totalMs`, 0–1. */
export function fraction(positionMs: number, totalMs: number): number {
  if (!(totalMs > 0)) return 0;
  return Math.min(1, Math.max(0, positionMs / totalMs));
}

/** "today", "yesterday", "3 days ago", or a date (for "last played"). */
export function whenPlayed(at: number, lang: UiLang, now = Date.now()): string {
  const midnight = (t: number) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  // Rounded: a day with a clock change is 23 or 25 hours long.
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days <= 0) return translate(lang, 'audio.when.today');
  if (days === 1) return translate(lang, 'audio.when.yesterday');
  if (days < 7) return translate(lang, 'audio.when.days', { n: days });
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined }).format(new Date(at));
}

/** "Deutsch", "English", "polski": the name of a book's language (`de`, `en-GB` …) in `lang`; the code if unknown. */
export function languageName(code: string, lang: UiLang): string {
  try {
    const name = new Intl.DisplayNames([lang], { type: 'language' }).of(code);
    return name && name !== code ? name.charAt(0).toLocaleUpperCase(lang) + name.slice(1) : code;
  } catch {
    return code;
  }
}
