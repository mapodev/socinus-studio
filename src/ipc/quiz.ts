/**
 * Typed calls of the Bible quiz (`commands/quiz.rs`, FEATURES N25/A9): quizzes stored in user.db
 * (local to this device, in backups) and question drafts generated from a passage in a free Bible
 * edition. Part of the IPC layer; `api.ts` re-exports it.
 */
import { invoke } from './invoke';

export type QuizKind = 'choice' | 'trueFalse' | 'reference' | 'gap' | 'speaker' | 'book';
export const QUIZ_KINDS: readonly QuizKind[] = ['choice', 'trueFalse', 'reference', 'gap', 'speaker', 'book'];
/** Kinds the generator makes. */
export type QuizGenKind = 'gap' | 'trueFalse' | 'reference' | 'book';
export const QUIZ_GEN_KINDS: readonly QuizGenKind[] = ['gap', 'trueFalse', 'reference', 'book'];

export interface QuizQuestion {
  id: string;
  kind: QuizKind;
  prompt: string;
  /** Empty for true/false. */
  options: string[];
  /** Index of the right option; true/false: 0 = true, 1 = false. */
  answer: number;
  /** The verse the question is about (canon ids, inclusive). */
  range: [number, number] | null;
  /** That verse in the quiz's edition (free editions only), shown with the answer. */
  verse: string;
  points: number;
  /** Host note, never shown to the participants. */
  note: string;
}

export interface QuizBody {
  /** Edition of the quoted verses; empty when none is quoted. */
  version: string;
  lang: '' | 'de' | 'en' | 'pl';
  /** Countdown per question (seconds); 0 = none. */
  seconds: number;
  teams: string[];
  questions: QuizQuestion[];
}

export interface Quiz {
  id: number;
  uid: string;
  title: string;
  body: QuizBody;
  createdAt: number;
  updatedAt: number;
}

export interface QuizSummary {
  id: number;
  title: string;
  questions: number;
  updatedAt: number;
}

export interface QuizInput {
  title: string;
  body: QuizBody;
}

export interface QuizGenRequest {
  version: string;
  ranges: [number, number][];
  kinds: QuizGenKind[];
  count: number;
  lang: 'de' | 'en' | 'pl';
  seed: number;
}

/** Bounds of `user::quiz` and `commands::quiz` (Rust refuses more). */
export const QUIZ_LIMITS = {
  title: 200,
  questions: 200,
  prompt: 1000,
  option: 300,
  minOptions: 2,
  maxOptions: 6,
  verse: 2000,
  note: 2000,
  teams: 12,
  team: 40,
  points: 10,
  minSeconds: 5,
  maxSeconds: 600,
  genRanges: 20,
  genCount: 50,
} as const;

export const quizApi = {
  list: () => invoke<QuizSummary[]>('quiz_list'),
  get: (id: number) => invoke<Quiz>('quiz_get', { id }),
  create: (input: QuizInput) => invoke<Quiz>('quiz_create', { input }),
  update: (id: number, input: QuizInput) => invoke<Quiz>('quiz_update', { id, input }),
  delete: (id: number) => invoke<void>('quiz_delete', { id }),
  /** Question drafts from a passage (free editions only); not stored. */
  generate: (request: QuizGenRequest) => invoke<QuizQuestion[]>('quiz_generate', { request }),
};
