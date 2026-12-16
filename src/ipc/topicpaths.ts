/**
 * Typed calls of the own topic paths (`commands/topicpaths.rs`, feature A7). Part of the IPC layer;
 * `api.ts` re-exports it. Only references (canon ranges, work slug + language + block id, dossier
 * and entity identifiers, local note/list ids) and the user's own text travel here, never text of a
 * work, an edition or a dossier.
 */
import { invoke } from './invoke';

export type StationKind = 'bible' | 'work' | 'dossier' | 'entity' | 'note' | 'list';

/** A work passage by reference (no character range, no text). */
export interface StationWorkRef {
  workSlug: string;
  lang: string;
  blockId: number;
}

/**
 * What a station points to and the user's own text. `range` for `bible`, `work` for `work`;
 * `target`: dossier id, entity (`word:G3056`, `author:<name>`, `work:<id>`, `book:<1-66>`) or the
 * local note document / verse list id (empty: not available on this computer).
 */
export interface StationInput {
  kind: StationKind;
  range?: [number, number] | null;
  work?: StationWorkRef | null;
  target?: string;
  title?: string;
  comment?: string;
  question?: string;
}

export interface Station {
  id: number;
  kind: StationKind;
  range: [number, number] | null;
  work: StationWorkRef | null;
  target: string;
  title: string;
  comment: string;
  question: string;
}

export interface OwnTopicPath {
  id: number;
  title: string;
  intro: string;
  /** Id of the curated path it was duplicated from ('' = own or imported). */
  origin: string;
  stations: Station[];
  createdAt: number;
  updatedAt: number;
}

export interface OwnPathSummary {
  id: number;
  title: string;
  intro: string;
  origin: string;
  stationCount: number;
  updatedAt: number;
}

export interface OwnPathInput {
  title: string;
  intro?: string;
  origin?: string;
  stations?: StationInput[];
}

export interface StationText {
  title: string;
  comment: string;
  question: string;
}

/** Bounds of `user/topicpaths.rs`. */
export const TOPIC_PATH_LIMITS = { paths: 500, stations: 200, title: 200, intro: 4000, comment: 4000, question: 1000 } as const;

export const topicPathsApi = {
  list: () => invoke<OwnPathSummary[]>('topicpath_list'),
  get: (id: number) => invoke<OwnTopicPath>('topicpath_get', { id }),
  create: (input: OwnPathInput) => invoke<OwnTopicPath>('topicpath_create', { input }),
  update: (id: number, title: string, intro: string) => invoke<OwnTopicPath>('topicpath_update', { id, title, intro }),
  delete: (id: number) => invoke<void>('topicpath_delete', { id }),
  addStation: (pathId: number, station: StationInput, at: number | null = null) => invoke<OwnTopicPath>('topicpath_station_add', { pathId, station, at }),
  updateStation: (stationId: number, text: StationText) => invoke<OwnTopicPath>('topicpath_station_update', { stationId, text }),
  deleteStation: (stationId: number) => invoke<OwnTopicPath>('topicpath_station_delete', { stationId }),
  reorder: (pathId: number, ids: number[]) => invoke<OwnTopicPath>('topicpath_reorder', { pathId, ids }),
  /** Save dialog + share file; the chosen file path, or `null` when cancelled. */
  exportFile: (id: number) => invoke<string | null>('topicpath_export', { id }),
  /** Open dialog + import as a new path; `null` when cancelled. */
  importFile: () => invoke<OwnTopicPath | null>('topicpath_import'),
};
