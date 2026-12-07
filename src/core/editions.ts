/**
 * Bible editions grouped by language for every version selector (reader, search, compare, parallel,
 * notes, slides, PDF, settings). The backend delivers the versions in package order (main editions of
 * `bible.szdb` first, then the Racovian NT, the Septuagint and the further editions of `bibles.szdb`);
 * that order is kept inside each language group.
 */

/** Language names in the language itself. */
export const LANGUAGE_NAMES: Readonly<Record<string, string>> = Object.freeze({
  de: 'Deutsch',
  en: 'English',
  pl: 'Polski',
  la: 'Latina',
  grc: 'Ἑλληνική',
  hbo: 'עברית',
  fr: 'Français',
  es: 'Español',
  it: 'Italiano',
  nl: 'Nederlands',
  sv: 'Svenska',
  cs: 'Čeština',
  ru: 'Русский',
  uk: 'Українська',
  hu: 'Magyar',
  ja: '日本語',
  he: 'עברית',
  el: 'Ελληνικά',
  pt: 'Português',
  ro: 'Română',
  fi: 'Suomi',
  da: 'Dansk',
  no: 'Norsk',
});

/** Order of the language groups after the UI language. */
const GROUP_ORDER = ['de', 'en', 'pl', 'grc', 'hbo', 'la', 'fr', 'es', 'it', 'nl', 'sv', 'cs', 'ru', 'uk', 'hu', 'ja', 'he', 'el', 'pt', 'ro', 'fi', 'da', 'no'];

export function languageName(lang: string): string {
  return LANGUAGE_NAMES[lang] ?? lang;
}

export interface EditionGroup<V> {
  lang: string;
  name: string;
  versions: V[];
}

/**
 * Groups versions by language: the UI language first, then the fixed group order, unknown languages
 * last (alphabetically). Inside a group the given order stays.
 */
export function groupByLanguage<V extends { lang?: string }>(versions: readonly V[], uiLang: string): EditionGroup<V>[] {
  const groups = new Map<string, V[]>();
  for (const v of versions) {
    const lang = v.lang ?? '';
    const list = groups.get(lang);
    if (list) list.push(v);
    else groups.set(lang, [v]);
  }
  const rank = (lang: string) => {
    if (lang === uiLang) return -1;
    const i = GROUP_ORDER.indexOf(lang);
    return i < 0 ? GROUP_ORDER.length : i;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([lang, list]) => ({ lang, name: languageName(lang), versions: list }));
}

/** The versions in display order (flattened groups), e.g. for checkbox lists. */
export function sortByLanguage<V extends { lang?: string }>(versions: readonly V[], uiLang: string): V[] {
  return groupByLanguage(versions, uiLang).flatMap((g) => g.versions);
}
