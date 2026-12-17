/**
 * Typed calls of the study views over the open data package (`src-tauri/src/commands/openviews/`,
 * V040 features 7–10): atlas, Gospel synopsis and OT parallels, Nave's Topical Bible, OT quotations
 * in the NT. References only; Bible text comes through `lookupApi.verses` (read guard for protected
 * editions). Part of the IPC layer; panels never call `invoke` directly.
 */
import { invoke } from './invoke';
import type { DossierLink } from './context';

export interface BasemapPath {
  /** `land`, `lake`, `coast` or `river`. */
  layer: string;
  /** SVG path data in lon/−lat units. */
  path: string;
}

export interface AtlasPlace {
  id: string;
  name: string;
  types: string;
  lon: number | null;
  lat: number | null;
  verses: number;
}

export interface SocinianPlace {
  id: string;
  name: string;
  nameHist: string;
  lon: number;
  lat: number;
  note: string;
  source: string;
}

/** The language-independent atlas (outlines ~1.3 MB, ~1,340 places); see `openViewsApi.atlasMap`. */
export interface AtlasMap {
  available: boolean;
  basemap: BasemapPath[];
  places: AtlasPlace[];
}

let atlasMapCache: Promise<AtlasMap> | null = null;
let atlasMapWatched = false;

/**
 * The atlas map, asked for once per window and shared by every atlas panel (it does not depend on
 * the UI language). An answer without the open data package or a failure is not kept; a change
 * of the open data package drops the kept map.
 */
function cachedAtlasMap(): Promise<AtlasMap> {
  if (!atlasMapWatched) {
    atlasMapWatched = true;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen('open-data-changed', () => (atlasMapCache = null)))
      .catch(() => (atlasMapWatched = false));
  }
  if (!atlasMapCache) {
    const p = invoke<AtlasMap>('atlas_map');
    atlasMapCache = p;
    const drop = () => {
      if (atlasMapCache === p) atlasMapCache = null;
    };
    p.then((m) => !m.available && drop(), drop);
  }
  return atlasMapCache;
}

export interface PlaceDetail {
  id: string;
  name: string;
  types: string;
  lon: number | null;
  lat: number | null;
  url: string;
  canonIds: number[];
  more: boolean;
}

export interface PlaceHit {
  id: string;
  name: string;
  lon: number | null;
  lat: number | null;
  canonIds: number[];
}

export type HarmonyId = 'robertson-harmony' | 'crockett-harmony';

export interface SectionRef {
  /** `mt`, `mk`, `lk`, `jn`, `other` (Robertson) or `samkgs`, `chr`, `other` (Crockett). */
  col: string;
  from: number;
  to: number;
}

export interface HarmonySection {
  id: number;
  harmony: HarmonyId;
  no: string;
  part: string;
  title: string;
  notes: string;
  refs: SectionRef[];
}

export interface SectionHit {
  id: number;
  harmony: HarmonyId;
  no: string;
  title: string;
}

export interface OtQuote {
  id: number;
  ntFrom: number;
  ntTo: number;
  otFrom: number;
  otTo: number;
  /** The passages of each side (`[from, to]` canon ranges); the fields above are their hull. */
  ntRefs: [number, number][];
  otRefs: [number, number][];
  /** Masoretic numbering where it differs (OSIS), else empty. */
  otMt: string;
  /** LXX numbering where it differs (OSIS), else empty. */
  lxx: string;
  source: 'both' | 'swete' | 'toy';
  swetePage: string;
  notes: string;
}

export interface TopicHit {
  id: number;
  topic: string;
  refs: number;
}

export interface NaveTopic {
  id: number;
  topic: string;
  seeAlso: TopicHit[];
  seeAlsoMissing: string[];
  groups: { subtopic: string; refs: [number, number][] }[];
  total: number;
  truncated: boolean;
  doctrinal: boolean;
  dossiers: DossierLink[];
}

export interface StudyLinks {
  available: boolean;
  places: { id: string; name: string }[];
  placesTotal: number;
  sections: SectionHit[];
  topics: TopicHit[];
  topicsTotal: number;
  quotes: OtQuote[];
}

export const openViewsApi = {
  links: (canonId: number) => invoke<StudyLinks>('study_links', { canonId }),
  atlasMap: () => cachedAtlasMap(),
  /** The Socinian places with names and notes in `lang` (the language-dependent part of the atlas). */
  atlasSocinian: (lang: string) => invoke<SocinianPlace[]>('atlas_socinian', { lang }),
  atlasPlace: (id: string) => invoke<PlaceDetail | null>('atlas_place', { id }),
  placesAt: (canonFrom: number, canonTo: number) => invoke<PlaceHit[]>('atlas_places_at', { canonFrom, canonTo }),
  harmonySections: (harmony: HarmonyId) => invoke<HarmonySection[]>('harmony_sections', { harmony }),
  otQuotes: (canonFrom?: number, canonTo?: number) => invoke<OtQuote[]>('ot_quotes', { canonFrom: canonFrom ?? null, canonTo: canonTo ?? null }),
  naveSearch: (query: string, limit?: number) => invoke<TopicHit[]>('nave_search', { query, limit: limit ?? null }),
  naveTopic: (id: number, uiLang: string) => invoke<NaveTopic | null>('nave_topic', { id, uiLang }),
  naveTopicsAt: (canonFrom: number, canonTo: number) => invoke<TopicHit[]>('nave_topics_at', { canonFrom, canonTo }),
};
