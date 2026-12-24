/**
 * Automatic titles of documents (FEATURES L65): passage + kind + date, so that no study ends up as
 * one of "193 untitled Bible studies". Pure; the kind label comes from the caller (localized).
 */
import { formatReference, type DisplayLang } from '../core/bibleref';
import type { UiLang } from './i18n';

export interface CanonRange {
  canonFrom: number;
  canonTo: number;
}

/** Longest document title Rust stores (`user::model` MAX_NAME); a longer one fails every save. */
export const TITLE_MAX = 200;

const LOCALE: Record<UiLang, string> = { de: 'de-DE', en: 'en-GB', pl: 'pl-PL' };

/** Reference language of the reference formatter: Polish has its own short forms ("J 3,16"). */
export function refLangOf(lang: UiLang): DisplayLang {
  return lang;
}

/** "Jak 1,19–27" / "Jas 1:19–27"; a whole chapter (verse 0 … 999) as "Jak 1". */
export function rangeLabel(range: CanonRange, lang: UiLang): string {
  return formatReference(range.canonFrom, range.canonTo, refLangOf(lang), 'short');
}

export function dateLabel(date: Date, lang: UiLang): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'numeric', year: 'numeric' }).format(date);
}

/** "Jak 1,19–27 · Bibelarbeit · 7.12.2026"; without passage "Bibelarbeit · 7.12.2026". */
export function autoTitle(kindLabel: string, range: CanonRange | null, lang: UiLang, date: Date): string {
  return [range ? rangeLabel(range, lang) : null, kindLabel, dateLabel(date, lang)].filter(Boolean).join(' · ');
}

/** Is the title empty or one of the placeholder titles ("Ohne Titel", "Untitled" …)? */
export function isUntitled(title: string, placeholders: readonly string[]): boolean {
  const t = title.trim().toLowerCase();
  return t === '' || placeholders.some((p) => p.trim().toLowerCase() === t);
}
