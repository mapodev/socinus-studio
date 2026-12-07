/**
 * Topic paths (FEATURES L25, curated part; ADR 0081 of Socinus Bible): guided ways through the core
 * questions of Socinian teaching. Each station has Bible passages (canon ranges, KJV numbering), a
 * sentence why it stands there, and usually a work passage that expounds it. The data
 * (`topics.json`, imported by `scripts/import-study.mjs`) holds identifiers only — work slug,
 * section slug and block ordinal per language — never work text; titles come from the content
 * package at runtime (`locateApi.works`).
 */
import data from './topics.json';
import type { UiLang } from '../../app/i18n';
import type { WorkLocator } from '../../ipc/api';

export type Localized = Record<UiLang, string>;

export interface StationWorkAnchor {
  section: string;
  block: number;
}

export interface TopicStation {
  id: string;
  /** Canon ranges [from, to]. */
  refs: [number, number][];
  work?: { slug: string; de: StationWorkAnchor; en: StationWorkAnchor; pl?: StationWorkAnchor };
  why: Localized;
}

export interface TopicPath {
  id: string;
  title: Localized;
  question: Localized;
  intro: Localized;
  stations: TopicStation[];
}

export const TOPIC_PATHS: readonly TopicPath[] = (data as unknown as { paths: TopicPath[] }).paths;

export function pathById(id: string): TopicPath | undefined {
  return TOPIC_PATHS.find((p) => p.id === id);
}

/** Work passage of a station in the UI language; Polish opens the English edition when the work has no Polish one. */
export function stationLocator(station: TopicStation, lang: UiLang): WorkLocator | null {
  const w = station.work;
  if (!w) return null;
  const anchor = lang === 'pl' ? (w.pl ?? w.en) : w[lang];
  const workLang = lang === 'pl' && !w.pl ? 'en' : lang;
  return { slug: w.slug, lang: workLang, section: anchor.section, block: anchor.block };
}

/** Topic paths whose title or question contain the query (palette). */
export function matchPaths(query: string, lang: UiLang): TopicPath[] {
  const q = query.trim().toLocaleLowerCase(lang);
  if (q.length < 3) return [];
  return TOPIC_PATHS.filter((p) =>
    (['de', 'en', 'pl'] as UiLang[]).some((l) => p.title[l].toLocaleLowerCase(l).includes(q) || (l === lang && p.question[l].toLocaleLowerCase(l).includes(q))),
  );
}
