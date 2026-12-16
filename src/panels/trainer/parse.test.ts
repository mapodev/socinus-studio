import { describe, expect, it } from 'vitest';
import type { ParseItem } from '../../ipc/api';
import { CATEGORIES, checkAnswer, choicesFor, newSeed, ordered } from './parse';

const en: ParseItem = {
  canonId: 43_001_001,
  testament: 'NT',
  strong: 1510,
  surface: 'ἦν',
  lemma: 'εἰμί',
  translit: 'eimi',
  gloss: null,
  category: 'verb',
  pos: 'verb',
  dims: ['tense', 'voice', 'mood', 'person', 'number'],
  answer: { tense: 'imperfect', voice: 'active', mood: 'indicative', person: '3', number: 'singular' },
  segs: [],
  translation: null,
};

describe('parsing answers', () => {
  it('needs every asked feature right', () => {
    const all = { tense: 'imperfect', voice: 'active', mood: 'indicative', person: '3', number: 'singular' };
    expect(checkAnswer(en, all)).toEqual({ correct: true, wrong: [], missing: [] });
    expect(checkAnswer(en, { ...all, tense: 'aorist', person: '1' })).toEqual({ correct: false, wrong: ['tense', 'person'], missing: [] });
    expect(checkAnswer(en, { tense: 'imperfect' })).toEqual({ correct: false, wrong: [], missing: ['voice', 'mood', 'person', 'number'] });
    // Picks for features that are not asked do not count.
    expect(checkAnswer(en, { ...all, case: 'dative' }).correct).toBe(true);
  });

  it('Hebrew: stem and conjugation', () => {
    const bara = { dims: ['stem', 'form', 'person', 'gender', 'number'], answer: { stem: 'qal', form: 'perfect', person: '3', gender: 'masculine', number: 'singular' } };
    expect(checkAnswer(bara, { stem: 'qal', form: 'wayyiqtol', person: '3', gender: 'masculine', number: 'singular' }).wrong).toEqual(['form']);
  });

  it('offers the values in textbook order, always with the right one', () => {
    expect(ordered('case', ['vocative', 'accusative', 'dative', 'genitive', 'nominative'])).toEqual(['nominative', 'genitive', 'dative', 'accusative', 'vocative']);
    expect(ordered('tense', ['aorist', 'present', 'zzz', 'future'])).toEqual(['present', 'future', 'aorist', 'zzz']);
    const choices = choicesFor({ choices: { verb: { tense: ['aorist', 'present'], person: ['3', '1', '2'] } } }, en);
    expect(choices.tense).toEqual(['present', 'imperfect', 'aorist']);
    expect(choices.person).toEqual(['1', '2', '3']);
    expect(choices.mood).toEqual(['indicative']);
  });

  it('knows the categories per testament and draws integer seeds', () => {
    expect(CATEGORIES.OT).toEqual(['verb', 'noun', 'adjective']);
    expect(CATEGORIES.NT).toContain('participle');
    const s = newSeed();
    expect(Number.isSafeInteger(s) && s >= 0).toBe(true);
  });
});
