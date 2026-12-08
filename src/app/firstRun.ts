/**
 * Zero-config first run (FEATURES B02): the UI language comes from the operating system, the
 * default Bible from the UI language, and the workspace opens the study layout at John 1. No
 * questions; everything can be changed later in Settings.
 */
import type { UiLang } from './i18n';

/** Default Bible per UI language (FEATURES L30). */
export const DEFAULT_BIBLE: Readonly<Record<UiLang, string>> = Object.freeze({ de: 'LUT1912', en: 'BSB', pl: 'PLBG' });

/** Passage of the first start. */
export const FIRST_PASSAGE = { book: 43, chapter: 1 } as const;

/**
 * UI language from the OS's preferred languages (`navigator.languages`): the first one we
 * support wins; German-speaking regions and unknown languages fall back as noted.
 */
export function detectUiLang(languages: readonly string[]): UiLang {
  for (const tag of languages) {
    const base = tag.toLowerCase().split(/[-_]/)[0];
    if (base === 'de' || base === 'gsw') return 'de';
    if (base === 'pl') return 'pl';
    if (base === 'en') return 'en';
  }
  // No supported language among the preferences: English is the international default.
  return languages.length > 0 ? 'en' : 'de';
}
