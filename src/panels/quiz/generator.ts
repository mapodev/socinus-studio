/**
 * Draft generation of the quiz builder: turns what the user typed (a passage such as „Röm 8“ or
 * „John 3:16-21; 1 John 4“) or picked (a verse list) into a request for `quiz_generate` (Rust picks
 * the key words and distractors in a free edition), and merges the drafts into a quiz: fresh ids,
 * the quiz's edition taken over, at most `QUIZ_LIMITS.questions`. Work passages of a verse list are
 * left out — a quiz quotes Bible text only.
 */
import { QUIZ_LIMITS, type Anchor, type QuizBody, type QuizGenKind, type QuizGenRequest, type QuizQuestion } from '../../ipc/api';
import type { UiLang } from '../../app/i18n';
import { parseSpans } from '../preachinglog/passages';
import { freshId } from './model';

export type GenProblem = 'noPassage' | 'tooManyPassages' | 'noKinds' | 'noEdition' | 'editionMismatch';

/** Canon ranges of a typed passage list (whole chapters end in verse 999). */
export function rangesOf(text: string, lang: UiLang): [number, number][] {
  return parseSpans(text, lang).map(([a, b]) => [a, b]);
}

/** Bible passages of a verse list (work passages are left out), without duplicates. */
export function rangesOfAnchors(anchors: readonly Anchor[]): [number, number][] {
  const out: [number, number][] = [];
  for (const a of anchors) {
    if (a.type !== 'bible') continue;
    if (!out.some(([x, y]) => x === a.canonFrom && y === a.canonTo)) out.push([a.canonFrom, a.canonTo]);
  }
  return out;
}

export interface GenInput {
  ranges: [number, number][];
  version: string;
  kinds: readonly QuizGenKind[];
  count: number;
  lang: UiLang;
  seed: number;
  /** The quiz's edition: drafts of another edition would mix two editions in one quiz. */
  quizVersion: string;
  /** The quiz has questions already (then its edition stays). */
  hasQuestions: boolean;
}

/** The request for `quiz_generate`, or what is wrong with the input. */
export function genRequest(input: GenInput): { request: QuizGenRequest } | { problem: GenProblem } {
  if (input.ranges.length === 0) return { problem: 'noPassage' };
  if (input.ranges.length > QUIZ_LIMITS.genRanges) return { problem: 'tooManyPassages' };
  if (input.kinds.length === 0) return { problem: 'noKinds' };
  if (!input.version) return { problem: 'noEdition' };
  if (input.hasQuestions && input.quizVersion && input.quizVersion !== input.version) return { problem: 'editionMismatch' };
  const count = Math.max(1, Math.min(QUIZ_LIMITS.genCount, Math.round(input.count) || 1));
  return {
    request: {
      version: input.version,
      ranges: input.ranges,
      kinds: [...new Set(input.kinds)],
      count,
      lang: input.lang,
      seed: Math.abs(Math.trunc(input.seed)) % Number.MAX_SAFE_INTEGER,
    },
  };
}

/**
 * The quiz with the drafts appended: each gets a fresh id; the edition becomes the drafts' one
 * when the quiz had none. `added` says how many fit (at most `QUIZ_LIMITS.questions` in all).
 */
export function mergeDrafts(body: QuizBody, drafts: readonly QuizQuestion[], version: string): { body: QuizBody; added: number } {
  const room = Math.max(0, QUIZ_LIMITS.questions - body.questions.length);
  const taken = body.questions.map((q) => q.id);
  const fresh: QuizQuestion[] = [];
  for (const d of drafts.slice(0, room)) {
    const id = freshId(taken);
    taken.push(id);
    fresh.push({ ...d, id });
  }
  return {
    body: { ...body, version: body.version || (fresh.length > 0 ? version : body.version), questions: [...body.questions, ...fresh] },
    added: fresh.length,
  };
}
