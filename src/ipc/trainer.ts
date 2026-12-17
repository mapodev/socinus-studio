/**
 * Vocabulary and parsing trainer (FEATURES N13; `src-tauri/src/commands/trainer.rs`,
 * `user/trainer.rs`). Deck words and parsing items come from the free lexicon and the tagged
 * original text (TAGNT/TAHOT); the verse shown with an item is from a free edition. Results are
 * bounded (2,000 words per deck, 20 parsing items per call). Progress lives in user.db (local,
 * in backups).
 */
import { invoke } from './invoke';
import type { LText, Seg, Testament } from './bible';
import type { WordListEntry } from './wordlist';

export const TRAINER_MAX_DECK_WORDS = 2000;
export const TRAINER_MAX_PARSE_ITEMS = 20;
export const TRAINER_MAX_RANGES = 200;

/** Where the words of a deck come from. */
export type DeckSpec =
  | { kind: 'frequency'; testament: Testament; minTotal: number; maxTotal?: number | null }
  | { kind: 'range'; canonFrom: number; canonTo: number; minTotal?: number | null }
  | { kind: 'verses'; ranges: [number, number][]; minTotal?: number | null }
  | { kind: 'lookups' };

export interface TrainerDeck {
  id: number;
  name: string;
  spec: DeckSpec;
  position: number;
  createdAt: number;
  updatedAt: number;
}

/** SM-2 state of one lemma (`src/panels/trainer/scheduler.ts`). */
export interface VocabCard {
  testament: Testament;
  strong: number;
  ease: number;
  interval: number;
  reps: number;
  lapses: number;
  dueDay: number;
  lastDay: number;
  /** 0 again, 1 hard, 2 good, 3 easy. */
  lastGrade: number;
  updatedAt: number;
}

export interface DayTally {
  day: number;
  kind: 'vocab' | 'parse';
  reviews: number;
  correct: number;
}

export type ParseCategory = 'verb' | 'participle' | 'infinitive' | 'noun' | 'adjective' | 'pronoun';

export interface ParseStat {
  testament: Testament;
  category: ParseCategory;
  attempts: number;
  correct: number;
}

export interface TrainerState {
  decks: TrainerDeck[];
  cards: VocabCard[];
  /** Tally of the last 60 days. */
  days: DayTally[];
  parse: ParseStat[];
  goal: number;
  /** Looked-up words recorded. */
  lookups: number;
}

export interface DeckWords {
  words: WordListEntry[];
  truncated: boolean;
}

export interface ParseRequest {
  testament: Testament;
  categories: ParseCategory[];
  /** Only forms of these lemmas (a deck). */
  strongs?: number[];
  ranges?: [number, number][];
  /** Only lemmas at least this frequent in the testament. */
  minTotal?: number | null;
  count: number;
  seed: number;
  lang: 'de' | 'en' | 'pl';
}

export interface ParseItem {
  canonId: number;
  testament: Testament;
  strong: number;
  surface: string;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
  category: ParseCategory;
  pos: string;
  /** Dimensions to give, in order. */
  dims: string[];
  answer: Record<string, string>;
  /** The original verse, the form marked. */
  segs: Seg[];
  translation: { version: string; text: string } | null;
}

export interface ParseSet {
  items: ParseItem[];
  /** Category → dimension → values that occur. */
  choices: Record<string, Record<string, string[]>>;
  candidates: number;
}

export type ResetScope = 'vocab' | 'parse' | 'all';

export const trainerApi = {
  state: (today: number) => invoke<TrainerState>('trainer_state', { today }),
  deckWords: (spec: DeckSpec, lang: string) => invoke<DeckWords>('trainer_deck_words', { spec, lang }),
  deckSave: (name: string, spec: DeckSpec, id?: number | null) => invoke<TrainerDeck>('trainer_deck_save', { id: id ?? null, name, spec }),
  deckDelete: (id: number) => invoke<void>('trainer_deck_delete', { id }),
  cardSave: (card: VocabCard) => invoke<VocabCard>('trainer_card_save', { card }),
  parseItems: (request: ParseRequest) => invoke<ParseSet>('trainer_parse_items', { request }),
  parseRecord: (testament: Testament, category: ParseCategory, correct: boolean, day: number) =>
    invoke<void>('trainer_parse_record', { testament, category, correct, day }),
  goalSet: (goal: number) => invoke<number>('trainer_goal_set', { goal }),
  reset: (scope: ResetScope) => invoke<number>('trainer_reset', { scope }),
  lookupAdd: (testament: Testament, strong: number) => invoke<void>('trainer_lookup_add', { testament, strong }),
};
