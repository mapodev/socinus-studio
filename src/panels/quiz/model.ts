/**
 * Bible quiz model (FEATURES N25/A9): pure helpers for the quiz builder, no React, no IPC. The
 * bounds mirror `user::quiz` (Rust refuses more); `questionProblem` names the first problem of a
 * question so the builder can say it before saving.
 */
import { QUIZ_LIMITS, type QuizBody, type QuizKind, type QuizQuestion } from '../../ipc/quiz';

/** Option letter: A, B, C … */
export function letter(i: number): string {
  return String.fromCharCode(65 + i);
}

export function emptyBody(lang: QuizBody['lang'], version: string): QuizBody {
  return { version, lang, seconds: 30, teams: [], questions: [] };
}

/** An id not used by `taken` ("q1", "q2" …). */
export function freshId(taken: Iterable<string>, prefix = 'q'): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) {
    const id = `${prefix}${n}`;
    if (!used.has(id)) return id;
  }
}

/** A new, empty question of `kind` (true/false without options, the others with two). */
export function newQuestion(kind: QuizKind, id: string): QuizQuestion {
  return { id, kind, prompt: '', options: kind === 'trueFalse' ? [] : ['', ''], answer: 0, range: null, verse: '', points: 1, note: '' };
}

/** The question as another kind: options are kept where they fit. */
export function withKind(q: QuizQuestion, kind: QuizKind): QuizQuestion {
  if (kind === q.kind) return q;
  if (kind === 'trueFalse') return { ...q, kind, options: [], answer: Math.min(q.answer, 1) };
  const options = q.kind === 'trueFalse' ? ['', ''] : q.options;
  return { ...q, kind, options, answer: Math.min(q.answer, options.length - 1) };
}

export function addOption(q: QuizQuestion): QuizQuestion {
  if (q.kind === 'trueFalse' || q.options.length >= QUIZ_LIMITS.maxOptions) return q;
  return { ...q, options: [...q.options, ''] };
}

export function removeOption(q: QuizQuestion, i: number): QuizQuestion {
  if (q.options.length <= QUIZ_LIMITS.minOptions || i < 0 || i >= q.options.length) return q;
  const options = q.options.filter((_, j) => j !== i);
  const answer = q.answer === i ? 0 : q.answer > i ? q.answer - 1 : q.answer;
  return { ...q, options, answer };
}

/** Moves item `i` by `delta` places (clamped); the same array if nothing moves. */
export function move<T>(list: readonly T[], i: number, delta: number): T[] {
  const j = Math.max(0, Math.min(list.length - 1, i + delta));
  if (i < 0 || i >= list.length || i === j) return [...list];
  const out = [...list];
  const [it] = out.splice(i, 1);
  out.splice(j, 0, it!);
  return out;
}

export type QuestionProblem = 'prompt' | 'promptLong' | 'options' | 'optionEmpty' | 'optionLong' | 'answer' | 'points' | 'verseLong' | 'noteLong';

/** The first problem of a question (as Rust would refuse it), or null. */
export function questionProblem(q: QuizQuestion): QuestionProblem | null {
  const prompt = q.prompt.trim();
  if (!prompt) return 'prompt';
  if (prompt.length > QUIZ_LIMITS.prompt) return 'promptLong';
  if (q.kind === 'trueFalse') {
    if (q.answer !== 0 && q.answer !== 1) return 'answer';
  } else {
    if (q.options.length < QUIZ_LIMITS.minOptions || q.options.length > QUIZ_LIMITS.maxOptions) return 'options';
    if (q.options.some((o) => !o.trim())) return 'optionEmpty';
    if (q.options.some((o) => o.trim().length > QUIZ_LIMITS.option)) return 'optionLong';
    if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) return 'answer';
  }
  if (!Number.isInteger(q.points) || q.points < 1 || q.points > QUIZ_LIMITS.points) return 'points';
  if (q.verse.trim().length > QUIZ_LIMITS.verse) return 'verseLong';
  if (q.note.trim().length > QUIZ_LIMITS.note) return 'noteLong';
  return null;
}

/** Countdown within the bounds: 0 (none) or 5–600 seconds. */
export function clampSeconds(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(QUIZ_LIMITS.minSeconds, Math.min(QUIZ_LIMITS.maxSeconds, Math.round(n)));
}

/** Team names trimmed, empty ones dropped, at most 12 of at most 40 characters. */
export function cleanTeams(teams: readonly string[]): string[] {
  return teams
    .map((t) => t.trim().slice(0, QUIZ_LIMITS.team))
    .filter(Boolean)
    .slice(0, QUIZ_LIMITS.teams);
}

/**
 * The body as Rust takes it: texts trimmed, team names cleaned, countdown clamped. Verse texts stay
 * only with an edition (Rust refuses verse text without one).
 */
export function cleanBody(body: QuizBody): QuizBody {
  const keepVerse = body.version.trim() !== '';
  return {
    ...body,
    version: body.version.trim(),
    seconds: clampSeconds(body.seconds),
    teams: cleanTeams(body.teams),
    questions: body.questions.map((q) => ({
      ...q,
      prompt: q.prompt.trim(),
      options: q.kind === 'trueFalse' ? [] : q.options.map((o) => o.trim()),
      verse: keepVerse ? q.verse.trim() : '',
      note: q.note.trim(),
    })),
  };
}

/** Labels of the answers a participant sees: the options, or true/false for that kind. */
export function answerLabels(q: QuizQuestion, trueFalse: readonly [string, string]): string[] {
  return q.kind === 'trueFalse' ? [...trueFalse] : q.options;
}

/** The right answer as text ("B) Hoffnung", or "Wahr"). */
export function rightAnswer(q: QuizQuestion, trueFalse: readonly [string, string]): string {
  const labels = answerLabels(q, trueFalse);
  const text = labels[q.answer] ?? '';
  return q.kind === 'trueFalse' ? text : `${letter(q.answer)}) ${text}`;
}

/** Total points a quiz can give (for the score board). */
export function maxPoints(body: QuizBody): number {
  return body.questions.reduce((a, q) => a + q.points, 0);
}
