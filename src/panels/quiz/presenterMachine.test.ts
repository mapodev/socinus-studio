import { describe, expect, it } from 'vitest';
import type { Quiz, QuizQuestion } from '../../ipc/api';
import { clock, frameSlide, initialState, keyAction, ranking, reduce, streamCard, type PresenterAction, type PresenterLabels, type PresenterState } from './presenterMachine';

const q = (id: string, patch: Partial<QuizQuestion> = {}): QuizQuestion => ({
  id,
  kind: 'choice',
  prompt: `Frage ${id}`,
  options: ['Noah', 'Mose', 'Abraham'],
  answer: 1,
  range: null,
  verse: '',
  points: 2,
  note: '',
  ...patch,
});

const QUIZ: Quiz = {
  id: 1,
  uid: 'abcdef0123456789',
  title: 'Römer 8',
  body: {
    version: 'LUT1912',
    lang: 'de',
    seconds: 20,
    teams: ['Rot', 'Blau'],
    questions: [q('a', { range: [45008028, 45008028], verse: 'Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen.' }), q('b', { kind: 'trueFalse', options: [], answer: 0 })],
  },
  createdAt: 0,
  updatedAt: 0,
};

const L: PresenterLabels = {
  questionOf: (n, total) => `Frage ${n} von ${total}`,
  kind: (x) => x.kind,
  answer: 'Lösung',
  scores: 'Punktestand',
  finalScores: 'Endstand',
  timeUp: 'Zeit!',
  trueFalse: ['Wahr', 'Falsch'],
  questions: (n) => `Fragen: ${n}`,
  reference: (x) => (x.range ? 'Röm 8,28' : ''),
  edition: 'LUT1912',
};

function run(s: PresenterState, ...actions: PresenterAction[]): PresenterState {
  return actions.reduce((acc, a) => reduce(acc, QUIZ, a), s);
}

const next: PresenterAction = { type: 'next' };
const prev: PresenterAction = { type: 'prev' };

describe('quiz presenter', () => {
  it('walks title → question → answer → verse → next question → final, and back', () => {
    let s = initialState(QUIZ);
    expect(s).toMatchObject({ phase: 'title', scores: [0, 0] });
    const path: string[] = [];
    for (let i = 0; i < 7; i++) {
      s = run(s, next);
      path.push(`${s.phase}${s.index}`);
    }
    // the second question has no verse; final stays final
    expect(path).toEqual(['question0', 'answer0', 'verse0', 'question1', 'answer1', 'final1', 'final1']);
    const back: string[] = [];
    for (let i = 0; i < 6; i++) {
      s = run(s, prev);
      back.push(`${s.phase}${s.index}`);
    }
    expect(back).toEqual(['answer1', 'question1', 'verse0', 'answer0', 'question0', 'title0']);
  });

  it('counts down, stops at zero and can be paused and started again', () => {
    let s = run(initialState(QUIZ), next);
    expect(s).toMatchObject({ remainingMs: 20_000, running: true });
    s = run(s, { type: 'tick', ms: 5_000 });
    expect(s.remainingMs).toBe(15_000);
    s = run(s, { type: 'timer' });
    expect(s.running).toBe(false);
    expect(run(s, { type: 'tick', ms: 5_000 }).remainingMs).toBe(15_000);
    s = run(s, { type: 'timer' }, { type: 'tick', ms: 99_000 });
    expect(s).toMatchObject({ remainingMs: 0, running: false });
    s = run(s, { type: 'timer' });
    expect(s).toMatchObject({ remainingMs: 20_000, running: true });
    // ticks outside a question change nothing
    const t = run(initialState(QUIZ), { type: 'tick', ms: 1000 });
    expect(t).toEqual(initialState(QUIZ));
    // no countdown in the quiz
    const plain = { ...QUIZ, body: { ...QUIZ.body, seconds: 0 } };
    const p = reduce(initialState(plain), plain, next);
    expect(p).toMatchObject({ remainingMs: 0, running: false });
    expect(reduce(p, plain, { type: 'timer' })).toBe(p);
  });

  it('reveals only from a question and stops the countdown', () => {
    const s = run(initialState(QUIZ), next, { type: 'reveal' });
    expect(s).toMatchObject({ phase: 'answer', running: false });
    expect(run(s, { type: 'reveal' })).toBe(s);
    expect(run(initialState(QUIZ), { type: 'reveal' }).phase).toBe('title');
  });

  it('scores: points per team, the question’s points, bounds, ranking', () => {
    let s = run(initialState(QUIZ), next, { type: 'award', team: 1 }, { type: 'points', team: 0, delta: 1 }, { type: 'points', team: 0, delta: -3 });
    expect(s.scores).toEqual([-2, 2]);
    expect(run(s, { type: 'points', team: 5, delta: 1 })).toBe(s);
    expect(run(s, { type: 'points', team: 0, delta: 1e9 }).scores[0]).toBe(9999);
    expect(run(initialState(QUIZ), { type: 'award', team: 0 }).scores).toEqual([0, 0]);
    expect(ranking(QUIZ.body.teams, s.scores).map((r) => r.team)).toEqual(['Blau', 'Rot']);
    expect(ranking(['A', 'B'], [1, 1]).map((r) => r.team)).toEqual(['A', 'B']);
    s = run(s, { type: 'scores' });
    expect(s.scoresShown).toBe(true);
    const after = run(s, next);
    expect(after).toMatchObject({ scoresShown: false, phase: 'question', index: 0 });
    expect(run(s, { type: 'restart' })).toEqual(initialState(QUIZ));
    expect(run(s, { type: 'goto', index: 1 })).toMatchObject({ phase: 'question', index: 1, remainingMs: 20_000 });
    expect(run(s, { type: 'goto', index: 9 })).toBe(s);
  });

  it('maps keys of keyboards and presenter remotes', () => {
    expect(keyAction('ArrowRight')).toEqual({ type: 'next' });
    expect(keyAction('PageUp')).toEqual({ type: 'prev' });
    expect(keyAction('r')).toEqual({ type: 'reveal' });
    expect(keyAction('t')).toEqual({ type: 'timer' });
    expect(keyAction('S')).toEqual({ type: 'scores' });
    expect(keyAction('b')).toEqual({ type: 'blackout' });
    expect(keyAction('3')).toEqual({ type: 'award', team: 2 });
    expect(keyAction('0')).toBeNull();
    expect(keyAction('x')).toBeNull();
    expect([0, 200, 1000, 20_000, 61_000].map(clock)).toEqual(['0:00', '0:01', '0:01', '0:20', '1:01']);
  });

  it('draws the steps as slides', () => {
    let s = initialState(QUIZ);
    expect(frameSlide(QUIZ, s, L)).toMatchObject({ kind: 'title', title: 'Römer 8', subtitle: 'Fragen: 2' });
    s = run(s, next);
    expect(frameSlide(QUIZ, s, L)).toMatchObject({ kind: 'section', number: '0:20', title: 'Frage a', subtitle: 'Frage 1 von 2 · choice\nA) Noah\nB) Mose\nC) Abraham' });
    s = run(s, { type: 'tick', ms: 30_000 });
    expect(frameSlide(QUIZ, s, L)).toMatchObject({ number: 'Zeit!' });
    s = run(s, next);
    expect(frameSlide(QUIZ, s, L)).toMatchObject({ kind: 'outline', items: ['A) Noah', 'B) Mose', 'C) Abraham'], active: 1, numbered: false });
    s = run(s, next);
    expect(frameSlide(QUIZ, s, L)).toMatchObject({ kind: 'verse', text: QUIZ.body.questions[0]!.verse, reference: 'Röm 8,28', edition: 'LUT1912', protected: false });
    s = run(s, next, next);
    expect(frameSlide(QUIZ, s, L)).toMatchObject({ kind: 'outline', items: ['Wahr', 'Falsch'], active: 0 });
    s = run(s, { type: 'award', team: 1 }, next);
    expect(frameSlide(QUIZ, s, L)).toMatchObject({ kind: 'outline', title: 'Endstand', items: ['Blau — 2', 'Rot — 0'], active: 0 });
    expect(frameSlide(QUIZ, run(s, { type: 'blackout' }), L)).toBeNull();
    const noTeams = { ...QUIZ, body: { ...QUIZ.body, teams: [] } };
    expect(frameSlide(noTeams, { ...initialState(noTeams), phase: 'final' }, L)).toMatchObject({ kind: 'title' });
  });

  it('makes the lower third for the stream', () => {
    let s = run(initialState(QUIZ), next);
    expect(streamCard(QUIZ, s, L)).toEqual({ reference: 'Frage 1 von 2 · 0:20', text: 'Frage a\nA) Noah   B) Mose   C) Abraham', edition: 'choice' });
    s = run(s, next);
    expect(streamCard(QUIZ, s, L)).toEqual({ reference: 'Lösung: B) Mose', text: QUIZ.body.questions[0]!.verse, edition: 'Röm 8,28 · LUT1912' });
    s = run(s, next, next);
    expect(streamCard(QUIZ, s, L)!.text).toBe('Frage b\nWahr / Falsch');
    s = run(s, next);
    expect(streamCard(QUIZ, s, L)).toEqual({ reference: 'Lösung: Wahr', text: 'Frage b', edition: '' });
    expect(streamCard(QUIZ, run(s, { type: 'scores' }), L)).toEqual({ reference: 'Punktestand', text: 'Rot 0 · Blau 0', edition: 'Römer 8' });
    expect(streamCard(QUIZ, run(s, { type: 'blackout' }), L)).toBeNull();
  });
});
