import { describe, expect, it } from 'vitest';
import { formOf, grammarFromWord } from './fromWord';

describe('grammar search from a reader word', () => {
  it('decodes the form of NT and OT words', () => {
    expect(formOf('V-AAP-NSM', 'NT')).toEqual({ pos: 'verb', tense: 'aorist', voice: 'active', mood: 'participle', case: 'nominative', number: 'singular', gender: 'masculine' });
    expect(formOf('HVqp3ms', 'OT')).toEqual({ pos: 'verb', stem: 'qal', form: 'perfect', person: '3', gender: 'masculine', number: 'singular' });
    expect(formOf('???', 'NT')).toBeNull();
  });

  it('builds the lemma and the same-form query', () => {
    const w = { testament: 'NT' as const, strong: 2316, lemma: 'θεός', morph: 'N-DSM' };
    expect(grammarFromWord(w, false).slots[0]).toEqual({ strongs: [2316], lemmaLabel: 'θεός', morph: {} });
    expect(grammarFromWord(w, true).slots[0]!.morph).toEqual({ pos: ['noun'], case: ['dative'], number: ['singular'], gender: ['masculine'] });
  });
});
