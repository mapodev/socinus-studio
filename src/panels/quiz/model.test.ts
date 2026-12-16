import { describe, expect, it } from 'vitest';
import type { QuizBody, QuizQuestion } from '../../ipc/api';
import { addOption, answerLabels, clampSeconds, cleanBody, cleanTeams, emptyBody, freshId, letter, maxPoints, move, newQuestion, questionProblem, removeOption, rightAnswer, withKind } from './model';

const TF = ['Wahr', 'Falsch'] as const;

function q(patch: Partial<QuizQuestion> = {}): QuizQuestion {
  return { id: 'q1', kind: 'choice', prompt: 'Wer baute die Arche?', options: ['Noah', 'Mose', 'Abraham'], answer: 0, range: null, verse: '', points: 1, note: '', ...patch };
}

describe('quiz model', () => {
  it('letters, fresh ids and new questions', () => {
    expect([0, 1, 5].map(letter)).toEqual(['A', 'B', 'F']);
    expect(freshId([])).toBe('q1');
    expect(freshId(['q1', 'q2', 'g1'])).toBe('q3');
    expect(newQuestion('trueFalse', 'x').options).toEqual([]);
    expect(newQuestion('book', 'x').options).toEqual(['', '']);
    expect(emptyBody('de', 'LUT1912')).toEqual({ version: 'LUT1912', lang: 'de', seconds: 30, teams: [], questions: [] });
  });

  it('changes the kind keeping what fits', () => {
    const tf = withKind(q({ answer: 2 }), 'trueFalse');
    expect(tf.options).toEqual([]);
    expect(tf.answer).toBe(1);
    const back = withKind(tf, 'choice');
    expect(back.options).toEqual(['', '']);
    expect(withKind(q(), 'book').options).toEqual(['Noah', 'Mose', 'Abraham']);
    expect(withKind(q(), 'choice')).toEqual(q());
  });

  it('adds and removes options within the bounds, keeping the right answer', () => {
    let x = q({ answer: 2 });
    x = addOption(addOption(addOption(x)));
    expect(x.options).toHaveLength(6);
    expect(addOption(x)).toBe(x);
    const removed = removeOption(q({ answer: 2 }), 0);
    expect(removed.options).toEqual(['Mose', 'Abraham']);
    expect(removed.answer).toBe(1);
    expect(removeOption(q({ answer: 1 }), 1).answer).toBe(0);
    const two = q({ options: ['a', 'b'] });
    expect(removeOption(two, 0)).toBe(two);
    expect(addOption(q({ kind: 'trueFalse', options: [] })).options).toEqual([]);
  });

  it('moves items', () => {
    expect(move(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(move(['a', 'b', 'c'], 2, 5)).toEqual(['a', 'b', 'c']);
    expect(move(['a', 'b', 'c'], 2, -2)).toEqual(['c', 'a', 'b']);
  });

  it('names the first problem of a question like Rust refuses it', () => {
    expect(questionProblem(q())).toBeNull();
    expect(questionProblem(q({ prompt: '  ' }))).toBe('prompt');
    expect(questionProblem(q({ prompt: 'x'.repeat(1001) }))).toBe('promptLong');
    expect(questionProblem(q({ options: ['a'] }))).toBe('options');
    expect(questionProblem(q({ options: Array(7).fill('a') }))).toBe('options');
    expect(questionProblem(q({ options: ['a', ' '] }))).toBe('optionEmpty');
    expect(questionProblem(q({ options: ['a', 'b'.repeat(301)] }))).toBe('optionLong');
    expect(questionProblem(q({ answer: 3 }))).toBe('answer');
    expect(questionProblem(q({ kind: 'trueFalse', options: [], answer: 2 }))).toBe('answer');
    expect(questionProblem(q({ kind: 'trueFalse', options: [], answer: 1 }))).toBeNull();
    expect(questionProblem(q({ points: 0 }))).toBe('points');
    expect(questionProblem(q({ points: 11 }))).toBe('points');
    expect(questionProblem(q({ verse: 'v'.repeat(2001) }))).toBe('verseLong');
    expect(questionProblem(q({ note: 'n'.repeat(2001) }))).toBe('noteLong');
  });

  it('cleans the body for saving', () => {
    expect([0, -3, 2, 30, 9999, NaN].map(clampSeconds)).toEqual([0, 0, 5, 30, 600, 0]);
    expect(cleanTeams([' Rot ', '', 'Blau', ...Array(20).fill('x')])).toHaveLength(12);
    expect(cleanTeams(['t'.repeat(50)])[0]).toHaveLength(40);
    const body: QuizBody = { version: '', lang: 'de', seconds: 3, teams: [' A ', ''], questions: [q({ prompt: ' p ', options: [' a ', 'b'], verse: 'Text', note: ' n ' })] };
    const clean = cleanBody(body);
    expect(clean.seconds).toBe(5);
    expect(clean.teams).toEqual(['A']);
    expect(clean.questions[0]).toMatchObject({ prompt: 'p', options: ['a', 'b'], verse: '', note: 'n' });
    expect(cleanBody({ ...body, version: 'KJV' }).questions[0]!.verse).toBe('Text');
  });

  it('says the right answer and the points', () => {
    expect(rightAnswer(q({ answer: 1 }), TF)).toBe('B) Mose');
    expect(rightAnswer(q({ kind: 'trueFalse', options: [], answer: 1 }), TF)).toBe('Falsch');
    expect(answerLabels(q({ kind: 'trueFalse', options: [] }), TF)).toEqual(['Wahr', 'Falsch']);
    expect(maxPoints({ ...emptyBody('de', ''), questions: [q({ points: 2 }), q({ points: 3 })] })).toBe(5);
  });
});
