/**
 * Oberflächensprachen DE (Grundsprache), EN, PL. Schlüssel nach Bereich gruppiert; fehlt eine
 * Übersetzung, gilt Deutsch. Neue Texte immer in allen drei Sprachen eintragen.
 */
import { useCallback } from 'react';
import { useSettings } from './store';

export type UiLang = 'de' | 'en' | 'pl';
export const UI_LANGS: readonly UiLang[] = ['de', 'en', 'pl'];

type Dict = Record<string, string>;

const de: Dict = {
  'app.name': 'Socinus Studio',
  'app.search': 'Stelle, Wort, Werk oder Befehl …',
  'app.layout': 'Layout',
  'app.theme.light': 'Hell',
  'app.theme.cream': 'Creme (Abend)',
  'app.theme.dark': 'Dunkel',
  'app.theme.black': 'Schwarz',
  'app.theme.system': 'Automatisch (System)',
  'app.theme.evening': 'Automatisch (Tageszeit)',
  'content.missing': 'Inhaltspaket nicht geladen',
  'content.openUnavailable': 'Offene Daten (Grundtextwörter, Querverweise, Lexika, Atlas) nicht verfügbar: Das Paket fehlt oder wurde abgelehnt. Bibeltexte und eigene Daten funktionieren weiter; eine Neuinstallation stellt es wieder her.',
  'content.openPending': 'Offene Daten werden geprüft …',
  'panel.home': 'Start',
  'panel.reader': 'Bibel',
  'panel.lexicon': 'Lexikon',
  'reader.chapter': 'Kapitel',
  'reader.version': 'Ausgabe',
  'reader.prev': 'Vorheriges Kapitel',
  'reader.next': 'Nächstes Kapitel',
  'lexicon.empty': 'Ein Wort im Bibeltext anklicken, um es hier zu studieren.',
  'palette.go': 'Gehe zu',
  'palette.open': 'Öffnen',
  'palette.none': 'Nichts gefunden',
  'link.group': 'Verknüpfung',
  'link.none': 'nicht verknüpft',
};

const en: Dict = {
  'app.name': 'Socinus Studio',
  'app.search': 'Passage, word, work or command …',
  'app.layout': 'Layout',
  'app.theme.light': 'Light',
  'app.theme.cream': 'Cream (evening)',
  'app.theme.dark': 'Dark',
  'app.theme.black': 'Black',
  'app.theme.system': 'Automatic (System)',
  'app.theme.evening': 'Automatic (time of day)',
  'content.missing': 'Content package not loaded',
  'content.openUnavailable': 'Open data (source words, cross references, lexica, atlas) not available: the package is missing or was refused. Bible texts and your own data keep working; reinstalling restores it.',
  'content.openPending': 'Checking the open data …',
  'panel.home': 'Home',
  'panel.reader': 'Bible',
  'panel.lexicon': 'Lexicon',
  'reader.chapter': 'Chapter',
  'reader.version': 'Version',
  'reader.prev': 'Previous chapter',
  'reader.next': 'Next chapter',
  'lexicon.empty': 'Click a word in the Bible text to study it here.',
  'palette.go': 'Go to',
  'palette.open': 'Open',
  'palette.none': 'Nothing found',
  'link.group': 'Link',
  'link.none': 'not linked',
};

const pl: Dict = {
  'app.name': 'Socinus Studio',
  'app.search': 'Fragment, słowo, dzieło lub polecenie …',
  'app.layout': 'Układ',
  'app.theme.light': 'Jasny',
  'app.theme.cream': 'Kremowy (wieczór)',
  'app.theme.dark': 'Ciemny',
  'app.theme.black': 'Czarny',
  'app.theme.system': 'Automatycznie (system)',
  'app.theme.evening': 'Automatycznie (pora dnia)',
  'content.missing': 'Pakiet treści nie został wczytany',
  'content.openUnavailable': 'Otwarte dane (słowa tekstu źródłowego, odsyłacze, leksykony, atlas) są niedostępne: brak pakietu lub został odrzucony. Teksty Biblii i własne dane działają dalej; ponowna instalacja go przywróci.',
  'content.openPending': 'Sprawdzanie otwartych danych …',
  'panel.home': 'Start',
  'panel.reader': 'Biblia',
  'panel.lexicon': 'Leksykon',
  'reader.chapter': 'Rozdział',
  'reader.version': 'Przekład',
  'reader.prev': 'Poprzedni rozdział',
  'reader.next': 'Następny rozdział',
  'lexicon.empty': 'Kliknij słowo w tekście Biblii, aby je tu zbadać.',
  'palette.go': 'Przejdź do',
  'palette.open': 'Otwórz',
  'palette.none': 'Nic nie znaleziono',
  'link.group': 'Powiązanie',
  'link.none': 'bez powiązania',
};

const DICTS: Record<UiLang, Dict> = { de, en, pl };

/** Fügt Texte eines Bereichs hinzu (Panels registrieren ihre Texte selbst). */
export function addTexts(texts: Partial<Record<UiLang, Dict>>): void {
  for (const lang of UI_LANGS) Object.assign(DICTS[lang], texts[lang] ?? {});
}

const pluralRules = new Map<UiLang, Intl.PluralRules>();

function category(n: number, lang: UiLang): Intl.LDMLPluralRule {
  let r = pluralRules.get(lang);
  if (!r) pluralRules.set(lang, (r = new Intl.PluralRules(lang)));
  return r.select(n);
}

/** Key of the plural form of `base` for `n` (`base.one`, `.few`, `.many`, `.other`). */
export function plural(base: string, n: number, lang: UiLang): string {
  return `${base}.${category(n, lang)}`;
}

/** The forms of `{n|…}` in a text: German and English one|other, Polish one|few|many. */
export const PLURAL_FORMS: Readonly<Record<UiLang, readonly Intl.LDMLPluralRule[]>> = { de: ['one', 'other'], en: ['one', 'other'], pl: ['one', 'few', 'many'] };

/** The number a value shows: a number, or one already written with separators ("12,345"). */
function shownNumber(v: string | number): number {
  if (typeof v === 'number') return v;
  return /^\d+$|^\d{1,3}(?:[.,\u0020\u00a0\u202f]\d{3})+$/.test(v) ? Number(v.replace(/\D/g, '')) : NaN;
}

/** `{n|hit|hits}`: the number and the form that goes with it ("1 hit", "5 hits"). */
function withForm(value: string | number, forms: string, lang: UiLang): string {
  const list = forms.split('|');
  const i = PLURAL_FORMS[lang].indexOf(category(shownNumber(value), lang));
  return `${value} ${list[i] ?? list[list.length - 1]}`;
}

/** All registered texts per language (read-only view; used by the i18n completeness check). */
export function dictionaries(): Readonly<Record<UiLang, Readonly<Dict>>> {
  return DICTS;
}

/**
 * The text of `key` with its placeholders filled in: `{name}`, or `{n|hit|hits}` for a number with
 * the word that goes with it (forms in the order of `PLURAL_FORMS`; a form may hold several words).
 */
export function translate(lang: UiLang, key: string, vars?: Record<string, string | number>): string {
  const own = DICTS[lang][key];
  let s = own ?? de[key] ?? key;
  if (vars && s.includes('|')) s = s.replace(/\{(\w+)\|([^{}]*)\}/g, (all, k: string, forms: string) => (vars[k] === undefined ? all : withForm(vars[k], forms, own === undefined ? 'de' : lang)));
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

/**
 * Translator for the current UI language. Its identity changes only with the language, so `t` is
 * safe in dependency lists: a fresh closure per render would re-run every memo and effect that
 * names it (and loop wherever such an effect sets state).
 */
export function useT(): (key: string, vars?: Record<string, string | number>) => string {
  const lang = useSettings((s) => s.uiLang);
  return useCallback((key: string, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);
}
