/**
 * Quiz presenter (FEATURES N25/A9): a pure state machine for running a quiz in a room or on a
 * stream — title, then per question: question with countdown → answer revealed → the verse (when
 * the question has one) — and a final score board. The host enters the points of the teams; no
 * participant devices, no network.
 *
 * The pictures are ordinary slides (`panels/slides/deck`), so the presentation window of the slides
 * paints them unchanged; `streamCard` makes the lower third of the Live Studio.
 */
import type { Quiz, QuizQuestion } from '../../ipc/api';
import type { OutlineSlide, SectionSlide, Slide, TitleSlide, VerseSlide } from '../slides/deck';
import type { LowerThird } from '../../live/overlay';
import { answerLabels, letter, rightAnswer } from './model';

export type Phase = 'title' | 'question' | 'answer' | 'verse' | 'final';

export interface PresenterState {
  phase: Phase;
  /** Current question (0-based). */
  index: number;
  /** Countdown left (ms); 0 when the quiz has none or the time is up. */
  remainingMs: number;
  running: boolean;
  /** Points per team, in the order of `body.teams`. */
  scores: number[];
  /** The score board is shown over the current step. */
  scoresShown: boolean;
  blackout: boolean;
}

export type PresenterAction =
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'reveal' }
  | { type: 'timer' }
  | { type: 'tick'; ms: number }
  | { type: 'scores' }
  | { type: 'blackout' }
  | { type: 'goto'; index: number }
  | { type: 'points'; team: number; delta: number }
  /** The current question's points to a team. */
  | { type: 'award'; team: number }
  | { type: 'restart' };

/** Score bounds per team. */
export const MIN_SCORE = -999;
export const MAX_SCORE = 9999;

export function initialState(quiz: Quiz): PresenterState {
  return { phase: 'title', index: 0, remainingMs: 0, running: false, scores: quiz.body.teams.map(() => 0), scoresShown: false, blackout: false };
}

function atQuestion(s: PresenterState, quiz: Quiz, index: number): PresenterState {
  const ms = quiz.body.seconds * 1000;
  return { ...s, phase: 'question', index, remainingMs: ms, running: ms > 0, scoresShown: false };
}

function hasVerse(q: QuizQuestion | undefined): boolean {
  return !!q && q.verse.trim() !== '';
}

function step(s: PresenterState, quiz: Quiz, dir: 1 | -1): PresenterState {
  const qs = quiz.body.questions;
  const q = qs[s.index];
  const base = { ...s, scoresShown: false, running: false };
  if (s.scoresShown) return { ...s, scoresShown: false };
  if (dir === 1) {
    switch (s.phase) {
      case 'title':
        return qs.length > 0 ? atQuestion(base, quiz, 0) : { ...base, phase: 'final' };
      case 'question':
        return { ...base, phase: 'answer' };
      case 'answer':
        if (hasVerse(q)) return { ...base, phase: 'verse' };
        return s.index + 1 < qs.length ? atQuestion(base, quiz, s.index + 1) : { ...base, phase: 'final' };
      case 'verse':
        return s.index + 1 < qs.length ? atQuestion(base, quiz, s.index + 1) : { ...base, phase: 'final' };
      case 'final':
        return s;
    }
  }
  switch (s.phase) {
    case 'title':
      return s;
    case 'question':
      return s.index > 0 ? { ...base, phase: hasVerse(qs[s.index - 1]) ? 'verse' : 'answer', index: s.index - 1, remainingMs: 0 } : { ...base, phase: 'title', remainingMs: 0 };
    case 'answer':
      // Back to the question: the countdown does not start again.
      return { ...base, phase: 'question', remainingMs: 0 };
    case 'verse':
      return { ...base, phase: 'answer' };
    case 'final': {
      const last = qs.length - 1;
      if (last < 0) return { ...base, phase: 'title' };
      return { ...base, phase: hasVerse(qs[last]) ? 'verse' : 'answer', index: last };
    }
  }
}

function clampScore(n: number): number {
  return Math.max(MIN_SCORE, Math.min(MAX_SCORE, n));
}

export function reduce(s: PresenterState, quiz: Quiz, a: PresenterAction): PresenterState {
  switch (a.type) {
    case 'next':
      return step(s, quiz, 1);
    case 'prev':
      return step(s, quiz, -1);
    case 'reveal':
      return s.phase === 'question' ? { ...s, phase: 'answer', running: false, scoresShown: false } : s;
    case 'timer':
      if (s.phase !== 'question') return s;
      if (s.remainingMs <= 0) {
        // Time up or no countdown: start a fresh one (if the quiz has one).
        const ms = quiz.body.seconds * 1000;
        return ms > 0 ? { ...s, remainingMs: ms, running: true } : s;
      }
      return { ...s, running: !s.running };
    case 'tick': {
      if (!s.running || s.phase !== 'question') return s;
      const left = Math.max(0, s.remainingMs - Math.max(0, a.ms));
      return { ...s, remainingMs: left, running: left > 0 };
    }
    case 'scores':
      return { ...s, scoresShown: !s.scoresShown };
    case 'blackout':
      return { ...s, blackout: !s.blackout };
    case 'goto': {
      if (a.index < 0 || a.index >= quiz.body.questions.length) return s;
      return atQuestion({ ...s, blackout: false }, quiz, a.index);
    }
    case 'points': {
      if (a.team < 0 || a.team >= s.scores.length || !Number.isFinite(a.delta)) return s;
      const scores = s.scores.map((v, i) => (i === a.team ? clampScore(v + Math.trunc(a.delta)) : v));
      return { ...s, scores };
    }
    case 'award': {
      const q = quiz.body.questions[s.index];
      if (!q || s.phase === 'title' || s.phase === 'final') return s;
      return reduce(s, quiz, { type: 'points', team: a.team, delta: q.points });
    }
    case 'restart':
      return initialState(quiz);
  }
}

/** Keyboard of the presenter (both windows, presenter remotes included); null for other keys. */
export function keyAction(key: string): PresenterAction | null {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
    case 'PageDown':
    case ' ':
    case 'Enter':
    case 'n':
    case 'N':
      return { type: 'next' };
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'PageUp':
    case 'Backspace':
    case 'p':
    case 'P':
      return { type: 'prev' };
    case 'r':
    case 'R':
    case 'a':
    case 'A':
      return { type: 'reveal' };
    case 't':
    case 'T':
      return { type: 'timer' };
    case 's':
    case 'S':
      return { type: 'scores' };
    case 'b':
    case 'B':
    case '.':
      return { type: 'blackout' };
    default:
      if (/^[1-9]$/.test(key)) return { type: 'award', team: Number(key) - 1 };
      return null;
  }
}

/** `m:ss` of a countdown (rounded up: 0.2 s left still shows 0:01). */
export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Teams with their points, best first (ties keep the team order). */
export function ranking(teams: readonly string[], scores: readonly number[]): { team: string; score: number; index: number }[] {
  return teams.map((team, index) => ({ team, score: scores[index] ?? 0, index })).sort((a, b) => b.score - a.score || a.index - b.index);
}

/** Texts of the pictures, in the UI language. */
export interface PresenterLabels {
  questionOf: (n: number, total: number) => string;
  kind: (q: QuizQuestion) => string;
  answer: string;
  scores: string;
  finalScores: string;
  timeUp: string;
  trueFalse: readonly [string, string];
  questions: (n: number) => string;
  reference: (q: QuizQuestion) => string;
  edition: string;
}

let ids = 0;
const sid = () => `quiz-${++ids}`;

function scoreSlide(quiz: Quiz, s: PresenterState, title: string): OutlineSlide | TitleSlide {
  const rows = ranking(quiz.body.teams, s.scores);
  if (rows.length === 0) return { kind: 'title', id: sid(), notes: '', title, subtitle: quiz.title };
  return { kind: 'outline', id: sid(), notes: '', title, items: rows.map((r) => `${r.team} — ${r.score}`), active: rows[0]!.score > 0 ? 0 : null, numbered: true };
}

/** The picture of the current state for the presentation window; null = black. */
export function frameSlide(quiz: Quiz, s: PresenterState, l: PresenterLabels): Slide | null {
  if (s.blackout) return null;
  const qs = quiz.body.questions;
  if (s.scoresShown) return scoreSlide(quiz, s, l.scores);
  const q = qs[s.index];
  switch (s.phase) {
    case 'title':
      return { kind: 'title', id: sid(), notes: '', title: quiz.title, subtitle: l.questions(qs.length) };
    case 'final':
      return scoreSlide(quiz, s, l.finalScores);
    case 'question': {
      if (!q) return null;
      const timed = quiz.body.seconds > 0;
      const head = `${l.questionOf(s.index + 1, qs.length)} · ${l.kind(q)}`;
      const options = answerLabels(q, l.trueFalse).map((o, i) => (q.kind === 'trueFalse' ? o : `${letter(i)}) ${o}`));
      const slide: SectionSlide = {
        kind: 'section',
        id: sid(),
        notes: q.note,
        number: timed ? (s.remainingMs > 0 ? clock(s.remainingMs) : l.timeUp) : String(s.index + 1),
        title: q.prompt,
        subtitle: [head, ...options].join('\n'),
      };
      return slide;
    }
    case 'answer': {
      if (!q) return null;
      const items = answerLabels(q, l.trueFalse).map((o, i) => (q.kind === 'trueFalse' ? o : `${letter(i)}) ${o}`));
      return { kind: 'outline', id: sid(), notes: q.note, title: `${l.questionOf(s.index + 1, qs.length)} · ${l.answer}`, items, active: q.answer, numbered: false };
    }
    case 'verse': {
      if (!q || !q.range) return null;
      const slide: VerseSlide = {
        kind: 'verse',
        id: sid(),
        notes: q.note,
        text: q.verse,
        reference: l.reference(q),
        edition: l.edition,
        verseLabel: '',
        source: { version: quiz.body.version, canonIds: [q.range[0]], book: Math.floor(q.range[0] / 1_000_000), chapter: Math.floor(q.range[0] / 1000) % 1000, verse: q.range[0] % 1000 },
        part: null,
        protected: false,
      };
      return slide;
    }
  }
}

/** Lower third for the Live Studio ("show on stream"); null hides it. */
export function streamCard(quiz: Quiz, s: PresenterState, l: PresenterLabels): LowerThird | null {
  if (s.blackout) return null;
  const qs = quiz.body.questions;
  const q = qs[s.index];
  const board = () => {
    const rows = ranking(quiz.body.teams, s.scores);
    return rows.length > 0 ? rows.map((r) => `${r.team} ${r.score}`).join(' · ') : quiz.title;
  };
  if (s.scoresShown) return { reference: l.scores, text: board(), edition: quiz.title };
  switch (s.phase) {
    case 'title':
      return { reference: quiz.title, text: l.questions(qs.length), edition: '' };
    case 'final':
      return { reference: l.finalScores, text: board(), edition: quiz.title };
    case 'question': {
      if (!q) return null;
      const timer = quiz.body.seconds > 0 ? ` · ${s.remainingMs > 0 ? clock(s.remainingMs) : l.timeUp}` : '';
      const options = q.kind === 'trueFalse' ? l.trueFalse.join(' / ') : q.options.map((o, i) => `${letter(i)}) ${o}`).join('   ');
      return { reference: `${l.questionOf(s.index + 1, qs.length)}${timer}`, text: `${q.prompt}\n${options}`, edition: l.kind(q) };
    }
    case 'answer':
    case 'verse': {
      if (!q) return null;
      const shown = q.verse.trim() ? q.verse : q.prompt;
      const ref = q.range ? l.reference(q) : '';
      return { reference: `${l.answer}: ${rightAnswer(q, l.trueFalse)}`, text: shown, edition: [ref, q.verse.trim() ? l.edition : ''].filter(Boolean).join(' · ') };
    }
  }
}
