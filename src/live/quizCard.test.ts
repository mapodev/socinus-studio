import { describe, expect, it } from 'vitest';
import { quizCardOf } from './verses';

describe('quiz card from a workspace window', () => {
  it('takes three strings, shortened, and nothing else', () => {
    expect(quizCardOf({ reference: 'Frage 1 von 3 · 0:20', text: 'Wer?\nA) Noah', edition: 'choice', extra: '<b>' })).toEqual({ reference: 'Frage 1 von 3 · 0:20', text: 'Wer?\nA) Noah', edition: 'choice' });
    expect(quizCardOf({ reference: 'r'.repeat(500), text: 't'.repeat(5000), edition: '' })).toEqual({ reference: 'r'.repeat(160), text: 't'.repeat(1200), edition: '' });
    for (const bad of [null, undefined, 'x', 3, {}, { reference: 'a', text: 2, edition: '' }, { reference: ' ', text: '', edition: 'e' }]) expect(quizCardOf(bad)).toBeNull();
  });
});
