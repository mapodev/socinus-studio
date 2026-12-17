/**
 * Typed calls of the sermon editor's depth features (`commands/sermon.rs`, FEATURES L64): the
 * illustration library (own text, source line, tags, passages; local to this device, in backups)
 * and the word counts of read-aloud passages for the speaking-time estimate (numbers only, never
 * text). Part of the IPC layer; `api.ts` re-exports it.
 */
import { invoke } from './invoke';
import type { CanonSpan } from './preaching';

export type IllustrationKind = 'illustration' | 'story' | 'quote';

export interface Illustration {
  id: number;
  /** Stable id; a sermon item taken from the library keeps it. */
  uid: string;
  kind: IllustrationKind;
  title: string;
  body: string;
  source: string;
  tags: string[];
  passages: CanonSpan[];
  createdAt: number;
  updatedAt: number;
}

export interface IllustrationInput {
  kind: IllustrationKind;
  title: string;
  body: string;
  source: string;
  tags: string[];
  passages: CanonSpan[];
}

/** Every given part must match: text (title, body, source, tag), a tag exactly, a passage. */
export interface IllustrationQuery {
  text?: string;
  tag?: string | null;
  ranges?: CanonSpan[];
  limit?: number;
  offset?: number;
}

export interface IllustrationPage {
  items: Illustration[];
  total: number;
}

export interface IllustrationTag {
  tag: string;
  count: number;
}

/** A sermon that used an illustration, with preaching-log entries of it being held. */
export interface IllustrationUse {
  documentId: number;
  title: string;
  updatedAt: number;
  held: { heldAt: number; place: string; title: string }[];
}

/** Most illustrations one search returns (`MAX_LIST` in `user/illustrations.rs`). */
export const ILLUSTRATION_PAGE = 100;
/** Most passages and tags of one illustration (`MAX_PASSAGES`, `MAX_TAGS`). */
export const ILLUSTRATION_MAX_PASSAGES = 20;
export const ILLUSTRATION_MAX_TAGS = 20;
/** Most ranges one word count takes (`MAX_WORD_RANGES` in `commands/sermon.rs`). */
export const SERMON_MAX_WORD_RANGES = 200;

export const illustrationApi = {
  search: (query: IllustrationQuery = {}) =>
    invoke<IllustrationPage>('illustration_search', {
      query: { text: query.text ?? '', tag: query.tag ?? null, ranges: query.ranges ?? [], limit: query.limit ?? ILLUSTRATION_PAGE, offset: query.offset ?? 0 },
    }),
  get: (id: number) => invoke<Illustration>('illustration_get', { id }),
  byUids: (uids: string[]) => invoke<Illustration[]>('illustration_by_uids', { uids: uids.slice(0, ILLUSTRATION_PAGE) }),
  create: (input: IllustrationInput) => invoke<Illustration>('illustration_create', { input }),
  update: (id: number, input: IllustrationInput) => invoke<Illustration>('illustration_update', { id, input }),
  delete: (id: number) => invoke<void>('illustration_delete', { id }),
  tags: (limit = 50) => invoke<IllustrationTag[]>('illustration_tags', { limit }),
  uses: (uid: string, exclude: number | null = null) => invoke<IllustrationUse[]>('illustration_uses', { uid, exclude }),
};

export const sermonApi = {
  /** Words of each range in `version`; `null` where the edition lacks it. */
  passageWords: (version: string, ranges: CanonSpan[]) =>
    invoke<(number | null)[]>('sermon_passage_words', { version, ranges: ranges.slice(0, SERMON_MAX_WORD_RANGES) }),
};
