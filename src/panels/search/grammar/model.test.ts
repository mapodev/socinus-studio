import { describe, expect, it } from 'vitest';
import { grammarText, parseGrammarText, stateForWord, toDto, type GrammarState, type Vocabulary } from './model';
import type { GrammarTestament } from '../../../ipc/grammar';

const NT: Vocabulary = {
  pos: ['noun', 'verb', 'article', 'adjective', 'personal-pronoun', 'preposition'],
  tense: ['present', 'aorist', 'imperfect', 'perfect'],
  voice: ['active', 'middle', 'passive'],
  mood: ['indicative', 'participle', 'infinitive'],
  case: ['nominative', 'genitive', 'dative', 'accusative'],
  number: ['singular', 'plural'],
  gender: ['masculine', 'feminine', 'neuter'],
  person: ['1', '2', '3'],
};
const OT: Vocabulary = {
  pos: ['noun', 'verb', 'preposition'],
  stem: ['qal', 'niphal', 'hiphil'],
  form: ['perfect', 'imperfect', 'wayyiqtol', 'participle'],
  number: ['singular', 'plural', 'dual'],
  gender: ['masculine', 'feminine', 'common'],
  person: ['1', '2', '3'],
  state: ['absolute', 'construct'],
};
const vocab = (t: GrammarTestament) => (t === 'OT' ? OT : NT);

describe('grammar text form', () => {
  it('parses slots, Strong numbers, bare values and links', () => {
    const r = parseGrammarText('[art] +0 agree [G2316 dat]', vocab, 'NT');
    expect(r.error).toBeNull();
    expect(r.state).toEqual({
      testament: 'NT',
      slots: [{ strongs: [], morph: { pos: ['article'] } }, { strongs: [2316], morph: { case: ['dative'] } }],
      links: [{ kind: 'followed', distance: 0, agree: true }],
    });
  });

  it('reads the testament from H numbers and the OT vocabulary', () => {
    const r = parseGrammarText('[H1254 qal perfect 3p] ~3 [H430]', vocab, 'NT');
    expect(r.state?.testament).toBe('OT');
    expect(r.state?.slots[0]!.morph).toEqual({ stem: ['qal'], form: ['perfect'], person: ['3'] });
    expect(r.state?.links).toEqual([{ kind: 'within', distance: 3, agree: false }]);
  });

  it('accepts lemmas, dim=value lists and the anywhere link', () => {
    const r = parseGrammarText('[λόγος] & [lemma=θεος case=dat|acc]', vocab, 'NT');
    expect(r.state?.slots).toEqual([
      { strongs: [], lemma: 'λόγος', morph: {} },
      { strongs: [], lemma: 'θεος', morph: { case: ['dative', 'accusative'] } },
    ]);
    expect(r.state?.links[0]!.kind).toBe('any');
  });

  it('reports errors with the token', () => {
    expect(parseGrammarText('[G1 dative', vocab, 'NT').error?.key).toBe('unclosed');
    expect(parseGrammarText('[G1] [H2]', vocab, 'NT').error?.key).toBe('mixed');
    expect(parseGrammarText('[G1 wayyiqtol]', vocab, 'NT').error).toEqual({ key: 'value', token: 'wayyiqtol' });
    expect(parseGrammarText('[colour=red]', vocab, 'NT').error?.key).toBe('dim');
    expect(parseGrammarText('[G1] ?? [G2]', vocab, 'NT').error).toEqual({ key: 'link', token: '??' });
    expect(parseGrammarText('[]', vocab, 'NT').error?.key).toBe('emptySlot');
    expect(parseGrammarText('', vocab, 'NT').error?.key).toBe('noSlot');
    expect(parseGrammarText('+1 [G1]', vocab, 'NT').error?.key).toBe('linkFirst');
    expect(parseGrammarText('[G1] [G2] [G3] [G4] [G5] [G6] [G7]', vocab, 'NT').error?.key).toBe('tooMany');
  });

  it('round-trips builder states', () => {
    const states: GrammarState[] = [
      {
        testament: 'NT',
        slots: [
          { strongs: [], morph: { pos: ['verb'], tense: ['aorist'], mood: ['participle'], person: ['3'] } },
          { strongs: [2316], morph: { case: ['dative', 'genitive'] } },
          { strongs: [], lemma: 'λόγος', morph: {} },
        ],
        links: [
          { kind: 'within', distance: 3, agree: false },
          { kind: 'any', distance: 0, agree: true },
        ],
      },
      { testament: 'OT', slots: [{ strongs: [1254], morph: { stem: ['qal'], form: ['perfect'] } }], links: [] },
    ];
    for (const s of states) {
      const text = grammarText(s, vocab(s.testament));
      const back = parseGrammarText(text, vocab, s.testament === 'OT' ? 'NT' : 'OT');
      // testament from the H/G prefix or (without numbers) the fallback
      expect(back.error).toBeNull();
      if (s.slots.some((x) => x.strongs.length > 0)) expect(back.state).toEqual(s);
    }
    expect(grammarText(states[1]!, OT)).toBe('[H1254 qal perfect]');
  });

  it('builds the backend query and skips empty slots', () => {
    const s: GrammarState = {
      testament: 'NT',
      slots: [{ strongs: [2316], morph: {} }, { strongs: [], morph: {} }, { strongs: [], morph: { pos: ['verb'] } }],
      links: [{ kind: 'within', distance: 2, agree: false }, { kind: 'followed', distance: 1, agree: false }],
    };
    expect(toDto(s, 'tr', [[40_000_000, 43_999_999]])).toEqual({
      testament: 'NT',
      basis: 'tr',
      slots: [{ strongs: [2316], morph: {} }, { strongs: [], morph: { pos: ['verb'] } }],
      links: [{ kind: 'followed', distance: 1, agree: false }],
      ranges: [[40_000_000, 43_999_999]],
    });
    expect(toDto({ testament: 'OT', slots: [{ strongs: [], morph: {} }], links: [] }, 'na', [])).toBeNull();
    expect(toDto({ testament: 'OT', slots: [{ strongs: [430], morph: {} }], links: [] }, 'na', [])?.basis).toBe('all');
  });

  it('prefills a word from the reader', () => {
    expect(stateForWord({ testament: 'NT', strong: 2316, lemma: 'θεός' }, { pos: 'noun', case: 'dative', number: 'singular' })).toEqual({
      testament: 'NT',
      slots: [{ strongs: [2316], lemmaLabel: 'θεός', morph: { pos: ['noun'], case: ['dative'], number: ['singular'] } }],
      links: [],
    });
    expect(stateForWord({ testament: 'OT', strong: 430 }, null).slots[0]!.morph).toEqual({});
  });
});
