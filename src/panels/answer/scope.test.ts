/** Scope of cited answers (FEATURES B21, "ask this work"): params, chip labels, library filters, texts. */
import { describe, expect, it } from 'vitest';
import { dictionaries, plural, translate, UI_LANGS, type UiLang } from '../../app/i18n';
import { ALL_SCOPE, catalogScope, parseScope, scopeKey, scopeLabel, SCOPE_MAX_AUTHOR, SCOPE_MAX_WORKS } from './scope';
import './texts';

const tr = (lang: UiLang) => (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);
const pl = (lang: UiLang) => (base: string, n: number) => plural(base, n, lang);

describe('parseScope', () => {
  it('keeps well-formed scopes', () => {
    expect(parseScope({ kind: 'author', author: ' Fausto Sozzini ' })).toEqual({ kind: 'author', author: 'Fausto Sozzini' });
    expect(parseScope({ kind: 'work', workId: 7 })).toEqual({ kind: 'work', workId: 7 });
    expect(parseScope({ kind: 'works', workIds: [3, 1, 3] })).toEqual({ kind: 'works', workIds: [3, 1] });
    expect(parseScope({ kind: 'years', from: 1600, to: 1650 })).toEqual({ kind: 'years', from: 1600, to: 1650 });
  });

  it('turns a one-work set into a work scope', () => {
    expect(parseScope({ kind: 'works', workIds: [5, 5] })).toEqual({ kind: 'work', workId: 5 });
  });

  it('falls back to the whole library for anything malformed or unbounded', () => {
    for (const raw of [
      undefined,
      null,
      'all',
      { kind: 'all' },
      { kind: 'sql', where: '1=1' },
      { kind: 'work', workId: '7' },
      { kind: 'work', workId: 1.5 },
      { kind: 'works', workIds: [] },
      { kind: 'works', workIds: Array.from({ length: SCOPE_MAX_WORKS + 1 }, (_, i) => i + 1) },
      { kind: 'works', workIds: [1, 'x'] },
      { kind: 'author', author: '   ' },
      { kind: 'author', author: 'a'.repeat(SCOPE_MAX_AUTHOR + 1) },
      { kind: 'years', from: 1650, to: 1600 },
      { kind: 'years', from: 1, to: 1600 },
      { kind: 'years', from: 1600, to: 9999 },
    ]) {
      expect(parseScope(raw), JSON.stringify(raw)).toEqual(ALL_SCOPE);
    }
    expect(parseScope({ kind: 'works', workIds: Array.from({ length: SCOPE_MAX_WORKS }, (_, i) => i + 1) }).kind).toBe('works');
  });
});

describe('scopeKey', () => {
  it('differs per scope and is stable for equal scopes', () => {
    const keys = [ALL_SCOPE, { kind: 'author', author: 'A' }, { kind: 'work', workId: 1 }, { kind: 'works', workIds: [1, 2] }, { kind: 'years', from: 1600, to: 1610 }].map((s) =>
      scopeKey(parseScope(s)),
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(scopeKey({ kind: 'work', workId: 1 })).toBe(scopeKey(parseScope({ kind: 'work', workId: 1 })));
  });
});

describe('scope chip label', () => {
  it('has no chip for the whole library', () => {
    expect(scopeLabel(ALL_SCOPE, tr('en'), pl('en'), 'ignored')).toBeNull();
  });

  it('prefers the label of the entry point', () => {
    expect(scopeLabel({ kind: 'work', workId: 3 }, tr('en'), pl('en'), 'De Christo servatore')).toBe('De Christo servatore');
    expect(scopeLabel({ kind: 'author', author: 'Johann Crell' }, tr('en'), pl('en'))).toBe('Johann Crell');
  });

  it('names the scope in every UI language', () => {
    expect(scopeLabel({ kind: 'work', workId: 3 }, tr('de'), pl('de'))).toBe('Werk 3');
    expect(scopeLabel({ kind: 'work', workId: 3 }, tr('en'), pl('en'))).toBe('Work 3');
    expect(scopeLabel({ kind: 'work', workId: 3 }, tr('pl'), pl('pl'))).toBe('Dzieło 3');
    expect(scopeLabel({ kind: 'works', workIds: [1, 2, 3] }, tr('de'), pl('de'))).toBe('3 Werke');
    expect(scopeLabel({ kind: 'works', workIds: [1, 2, 3] }, tr('en'), pl('en'))).toBe('3 works');
    expect(scopeLabel({ kind: 'works', workIds: [1, 2, 3] }, tr('pl'), pl('pl'))).toBe('3 dzieła');
    expect(scopeLabel({ kind: 'works', workIds: [1, 2, 3, 4, 5] }, tr('pl'), pl('pl'))).toBe('5 dzieł');
    expect(scopeLabel({ kind: 'years', from: 1600, to: 1650 }, tr('en'), pl('en'))).toBe('1600–1650');
    expect(scopeLabel({ kind: 'years', from: 1604, to: 1604 }, tr('en'), pl('en'))).toBe('1604');
  });
});

describe('catalogScope (library "Ask these works")', () => {
  const works = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
  const f = (patch: Partial<{ query: string; author: string; year: string }>) => ({ query: '', author: '', year: '', ...patch });

  it('needs a narrowing filter and something shown', () => {
    expect(catalogScope(f({}), works(3))).toBeNull();
    expect(catalogScope(f({ author: 'A' }), [])).toBeNull();
  });

  it('asks the works the filter shows', () => {
    expect(catalogScope(f({ query: 'servatore' }), works(1))).toEqual({ kind: 'work', workId: 1 });
    expect(catalogScope(f({ author: 'A' }), works(3))).toEqual({ kind: 'works', workIds: [1, 2, 3] });
    expect(catalogScope(f({ year: '1604' }), works(SCOPE_MAX_WORKS))).toEqual({ kind: 'works', workIds: works(SCOPE_MAX_WORKS).map((w) => w.id) });
  });

  it('falls back to the author or the year for long lists, never to an unbounded set', () => {
    expect(catalogScope(f({ author: 'A' }), works(SCOPE_MAX_WORKS + 1))).toEqual({ kind: 'author', author: 'A' });
    expect(catalogScope(f({ year: '1604' }), works(SCOPE_MAX_WORKS + 1))).toEqual({ kind: 'years', from: 1604, to: 1604 });
    expect(catalogScope(f({ query: 'de' }), works(SCOPE_MAX_WORKS + 1))).toBeNull();
    expect(catalogScope(f({ author: 'A', year: '1604' }), works(SCOPE_MAX_WORKS + 1))).toBeNull();
  });
});

describe('scope texts', () => {
  const keys = [
    'answer.scope.label',
    'answer.scope.remove',
    'answer.scope.work',
    'answer.scope.works.one',
    'answer.scope.works.few',
    'answer.scope.works.many',
    'answer.scope.works.other',
    'answer.scope.empty',
    'answer.scope.noWorks',
    'answer.askWork',
    'answer.askAuthor',
    'answer.askWorks',
  ];

  it('exist in German, English and Polish and differ from the key', () => {
    for (const lang of UI_LANGS) {
      for (const k of keys) {
        const text = dictionaries()[lang][k];
        expect(text, `${lang} ${k}`).toBeTruthy();
        expect(text).not.toBe(k);
      }
    }
    expect(dictionaries().en['answer.askWork']).toBe('Ask this work');
    expect(dictionaries().de['answer.askAuthor']).toBe('Diesen Autor fragen');
    expect(dictionaries().pl['answer.askWorks']).toBe('Zapytaj te dzieła');
  });

  it('keep their placeholders', () => {
    for (const lang of UI_LANGS) {
      expect(dictionaries()[lang]['answer.scope.empty']).toContain('{scope}');
      expect(dictionaries()[lang]['answer.scope.work']).toContain('{id}');
    }
  });
});
