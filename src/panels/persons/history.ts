/**
 * Persons & history (FEATURES L53, L74, L13; ADR 0082/0099 of Socinus Bible): life pictures of the
 * authors of the library, a timeline of the Polish Brethren (about 1530–1700), places on a
 * schematic map, and public-domain portraits (Rijksmuseum Amsterdam, Public Domain Mark) for the
 * persons that have one. All texts are the app's own summaries, never work text (`history.json`,
 * imported by `scripts/import-study.mjs`; portraits under `public/history/`).
 *
 * The mobile data has no biblical persons and no verse links, so there is no "people in this
 * passage" (L54) yet.
 */
import data from './history.json';
import type { UiLang } from '../../app/i18n';

export type Localized = Record<UiLang, string>;

export interface LifeEvent {
  year: number | null;
  approx?: true;
  date?: Localized;
  place?: Localized;
}

export interface Person {
  id: string;
  name: Localized;
  otherNames: string;
  initials: string;
  born: LifeEvent;
  died: LifeEvent;
  summary: Localized;
  bio: Localized;
  significance: Localized;
  places: string[];
  works: string[];
}

export interface TimelineEvent {
  id: string;
  year: number;
  yearLabel?: Localized;
  title: Localized;
  text: Localized;
  persons: string[];
  works: string[];
  places: string[];
}

export interface Place {
  id: string;
  name: Localized;
  lat: number;
  lon: number;
  text: Localized;
  /** Map coordinates (viewBox units). */
  x: number;
  y: number;
  /** Label side on the map. */
  side: 'left' | 'right';
}

export interface Portrait {
  technique: Localized;
  date: string;
  objectNumber: string;
}

interface HistoryData {
  persons: Person[];
  timeline: TimelineEvent[];
  places: Place[];
  map: { width: number; height: number; seas: string[]; islands: string[]; rivers: string[] };
  portraits: Record<string, Portrait>;
}

const DATA = data as unknown as HistoryData;

export const PERSONS: readonly Person[] = DATA.persons;
export const TIMELINE: readonly TimelineEvent[] = [...DATA.timeline].sort((a, b) => a.year - b.year);
export const PLACES: readonly Place[] = DATA.places;
export const MAP = DATA.map;

export const personById = (id: string): Person | undefined => PERSONS.find((p) => p.id === id);
export const placeById = (id: string): Place | undefined => PLACES.find((p) => p.id === id);

/** Portrait files and credit, or `null` (then the monogram is shown). */
export function portraitOf(id: string): (Portrait & { header: string; thumb: string }) | null {
  const p = DATA.portraits[id];
  return p ? { ...p, header: `/history/${id}.jpg`, thumb: `/history/${id}-rund.jpg` } : null;
}

const APPROX: Localized = { de: 'um', en: 'c.', pl: 'ok.' };

export function yearText(e: LifeEvent, lang: UiLang): string {
  if (e.year === null) return '?';
  return e.approx ? `${APPROX[lang]} ${e.year}` : String(e.year);
}

const UNKNOWN: Localized = { de: 'unbekannt', en: 'unknown', pl: 'nieznane' };

/** "1539–1604" / "um 1511–1553" / "† 1618" / "1590–unbekannt"; "unbekannt" without either year (as the app). */
export function lifeSpan(p: Person, lang: UiLang): string {
  if (p.born.year === null) return p.died.year === null ? UNKNOWN[lang] : `† ${yearText(p.died, lang)}`;
  return `${yearText(p.born, lang)}–${p.died.year === null ? UNKNOWN[lang] : yearText(p.died, lang)}`;
}

/** Full text of a birth or death: date (or year) and place. `null` when nothing is known. */
export function lifeEventText(e: LifeEvent, lang: UiLang): string | null {
  const when = e.date?.[lang] ?? (e.year === null ? null : yearText(e, lang));
  const where = e.place?.[lang];
  if (!when && !where) return null;
  return [when, where].filter(Boolean).join(', ');
}

export const paragraphs = (text: string): string[] => text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);

export const eventsForPerson = (id: string): TimelineEvent[] => TIMELINE.filter((e) => e.persons.includes(id));
export const eventsForPlace = (id: string): TimelineEvent[] => TIMELINE.filter((e) => e.places.includes(id));
export const personsAt = (placeId: string): Person[] => PERSONS.filter((p) => p.places.includes(placeId));

export function eventYear(e: TimelineEvent, lang: UiLang): string {
  return e.yearLabel?.[lang] ?? String(e.year);
}

/** The edition of a work slug to open: UI language first, then English, German, Polish. */
export function editionFor<T extends { slug: string; lang: string }>(works: readonly T[], slug: string, lang: UiLang): T | undefined {
  const order = [lang, 'en', 'de', 'pl'];
  return works.filter((w) => w.slug === slug).sort((a, b) => order.indexOf(a.lang) - order.indexOf(b.lang))[0];
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase();

/** How well a query matches names: 2 = a word starts with it, 1 = contains it, 0 = no match. */
export function nameMatch(query: string, names: readonly string[]): number {
  const q = fold(query.trim());
  if (q.length < 2) return 0;
  let best = 0;
  for (const n of names) {
    const f = fold(n);
    if (f.split(/[\s·,.()-]+/).some((w) => w.startsWith(q)) || f.startsWith(q)) return 2;
    if (q.length >= 3 && f.includes(q)) best = 1;
  }
  return best;
}

export const personNames = (p: Person): string[] => [p.name.de, p.name.en, p.name.pl, p.otherNames];
export const placeNames = (p: Place): string[] => [p.name.de, p.name.en, p.name.pl];
