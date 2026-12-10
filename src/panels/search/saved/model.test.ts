import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../app/workspaceApi', () => ({ openPanel: vi.fn() }));

import { openPanel } from '../../../app/workspaceApi';
import type { BookInfo, VersionInfo, WorkFacet } from '../../../ipc/api';
import type { SavedSearch } from '../../../ipc/searches';
import { canSave, checkFilters, cleanFilters, defaultName, fold, matchSaved, namesFeature, runParams, sanitizeFilters, savedRunOf, sortSaved } from './model';
import { savedSearchItems } from './palette';

const saved = (id: number, name: string, query: string, kind: SavedSearch['kind'] = 'bible'): SavedSearch => ({
  id,
  name,
  kind,
  query,
  filters: kind === 'works' ? { author: 'Crell' } : { version: 'LUT1912', scope: { testament: 'NT' } },
  createdAt: 1,
  updatedAt: 1,
});

const version = (code: string, lang = 'de', prot = false) => ({ code, lang, protected: prot, title: code }) as VersionInfo;
const book = (n: number, testament: 'OT' | 'NT', chapterCount: number) => ({ book: n, testament, chapterCount }) as BookInfo;
const work = (id: number, slug: string, title: string, author: string, lang = 'de'): WorkFacet => ({ id, slug, title, author, lang });

describe('saved grammar searches', () => {
  const grammar = {
    testament: 'NT',
    slots: [{ strongs: [], morph: { pos: ['article'] } }, { strongs: [], morph: {} }, { strongs: [2316], lemmaLabel: 'θεός', morph: { case: ['dative'] } }],
    links: [{ kind: 'within', distance: 3, agree: false }, { kind: 'followed', distance: 0, agree: true }],
  };

  it('keeps the builder state, basis and range; drops empty words with their link', () => {
    const f = sanitizeFilters('grammar', { grammar, basis: 'tr', range: 'builtin:pauline', version: 'KJV' });
    expect(f).toEqual({
      grammar: {
        testament: 'NT',
        slots: [{ strongs: [], morph: { pos: ['article'] } }, { strongs: [2316], lemmaLabel: 'θεός', morph: { case: ['dative'] } }],
        links: [{ kind: 'followed', distance: 0, agree: true }],
      },
      basis: 'tr',
      range: 'builtin:pauline',
    });
  });

  it('rejects damaged grammar state from a hand-made backup', () => {
    expect(sanitizeFilters('grammar', { grammar: { testament: 'XX', slots: [] } })).toEqual({});
    const bad = sanitizeFilters('grammar', {
      grammar: { testament: 'OT', slots: [{ strongs: [0, 1254, 'x', 1e9], morph: { stem: ['qal', 'DROP TABLE'], bogus: ['x'] } }], links: [] },
      basis: 'na',
    });
    expect(bad).toEqual({ grammar: { testament: 'OT', slots: [{ strongs: [1254], morph: { stem: ['qal'] } }], links: [] } });
    const many = { testament: 'NT', slots: Array.from({ length: 9 }, (_, i) => ({ strongs: [i + 1], morph: {} })), links: [{ kind: 'nope', distance: 999 }] };
    const g = sanitizeFilters('grammar', { grammar: many }).grammar!;
    expect(g.slots).toHaveLength(6);
    expect(g.links[0]).toEqual({ kind: 'followed', distance: 0, agree: false });
  });

  it('can be saved only with a word, runs in the grammar tab', () => {
    expect(canSave({ kind: 'grammar', query: '', filters: {} })).toBe(false);
    expect(canSave({ kind: 'grammar', query: '[G2316]', filters: { grammar: { testament: 'NT', slots: [{ strongs: [2316], morph: {} }], links: [] } } })).toBe(true);
    const p = runParams({ kind: 'grammar', query: '[G2316]', filters: { grammar: { testament: 'NT', slots: [{ strongs: [2316], morph: {} }], links: [] } } }, 5);
    expect(p?.tab).toBe('grammar');
    expect(savedRunOf(p!)?.filters.grammar?.slots[0]?.strongs).toEqual([2316]);
  });
});

describe('saved searches', () => {
  it('drops empty filter fields so the same search serializes alike', () => {
    expect(cleanFilters({ version: 'KJV', scope: { testament: undefined, bookFrom: 45, bookTo: 45 }, strong: undefined, lang: '', author: '', workId: undefined })).toEqual({
      version: 'KJV',
      scope: { bookFrom: 45, bookTo: 45 },
    });
    expect(cleanFilters({ lang: 'la', workId: 0 })).toEqual({ lang: 'la', workId: 0 });
  });

  it('suggests the query, else the Strong number, else the filters as name', () => {
    expect(defaultName({ kind: 'bible', query: '  Gnade   ODER Liebe ', filters: {} })).toBe('Gnade ODER Liebe');
    expect(defaultName({ kind: 'strong', query: '', filters: { strong: { testament: 'OT', number: 430 } } })).toBe('H430');
    expect(defaultName({ kind: 'bible', query: 'x'.repeat(80), filters: {} })).toHaveLength(60);
    expect(defaultName({ kind: 'works', query: '', filters: { author: 'Crell', lang: 'de' } })).toBe('Crell · DE');
    expect(defaultName({ kind: 'meaning', query: '', filters: { area: 'works', lang: 'pl' } }, (a) => `<${a}>`)).toBe('<works> · PL');
  });

  it('saves a query, a Strong entry, or (Works, Meaning) filters alone', () => {
    expect(canSave({ kind: 'bible', query: ' ', filters: { version: 'KJV', scope: { testament: 'NT' } } })).toBe(false);
    expect(canSave({ kind: 'strong', query: '', filters: { strong: { testament: 'NT', number: 26 } } })).toBe(true);
    expect(canSave({ kind: 'works', query: '', filters: {} })).toBe(false);
    expect(canSave({ kind: 'works', query: '', filters: { author: '', lang: '' } })).toBe(false);
    expect(canSave({ kind: 'works', query: '', filters: { author: 'Crell' } })).toBe(true);
    expect(canSave({ kind: 'meaning', query: '', filters: { area: 'all', lang: 'de', version: 'LUT1912' } })).toBe(false);
    expect(canSave({ kind: 'meaning', query: '', filters: { area: 'works', lang: 'de' } })).toBe(true);
  });

  it('runs through panel parameters and reads them back', () => {
    const p = runParams(saved(1, 'Liebe', 'liebe'), 42)!;
    expect(p).toMatchObject({ tab: 'bible', query: 'liebe' });
    expect(p).not.toHaveProperty('version');
    expect(savedRunOf(p)).toEqual({ kind: 'bible', query: 'liebe', filters: { version: 'LUT1912', scope: { testament: 'NT' } }, nonce: 42 });
    expect(savedRunOf({ savedRun: { kind: 'meaning', query: 'x', nonce: 1 } })).toEqual({ kind: 'meaning', query: 'x', filters: {}, nonce: 1 });
    expect(savedRunOf({ savedRun: { kind: 'lexicon', query: 'x', nonce: 1 } })).toBeNull();
    expect(savedRunOf({})).toBeNull();
    expect(runParams({ ...saved(3, 'Karte', 'rom'), kind: 'maps' })).toBeNull();
  });

  it('sanitizes filters: types, ranges and only the fields of the tab', () => {
    expect(
      sanitizeFilters('bible', {
        version: 'KJV',
        scope: { testament: 'XT', bookFrom: 40, bookTo: 40, chapterFrom: 3, chapterTo: '9' },
        strong: { testament: 'NT', number: 26 },
        author: 'Crell',
      }),
    ).toEqual({ version: 'KJV', scope: { bookFrom: 40, bookTo: 40, chapterFrom: 3 } });
    expect(sanitizeFilters('bible', { scope: { bookFrom: 40, bookTo: 41, chapterFrom: 3 } })).toEqual({ scope: { bookFrom: 40, bookTo: 41 } });
    expect(sanitizeFilters('bible', { scope: { testament: 'NT', bookFrom: 45, bookTo: 40, chapterFrom: 1 } }), 'reversed books').toEqual({ scope: { testament: 'NT' } });
    expect(sanitizeFilters('bible', { scope: { bookFrom: 45, bookTo: 45, chapterFrom: 9, chapterTo: 3 } }), 'reversed chapters').toEqual({ scope: { bookFrom: 45, bookTo: 45 } });
    expect(sanitizeFilters('strong', { strong: { testament: 'NT', number: 26.5 } })).toEqual({});
    expect(sanitizeFilters('strong', { strong: { testament: 'OT', number: 430 }, version: 7 })).toEqual({ strong: { testament: 'OT', number: 430 } });
    expect(sanitizeFilters('works', { lang: 'de', author: ['x'], workId: -1, work: { slug: 's', lang: 'de', title: 'T' }, version: 'KJV' })).toEqual({
      lang: 'de',
      work: { slug: 's', lang: 'de', title: 'T' },
    });
    expect(sanitizeFilters('meaning', { area: 'everything', lang: 'pl', version: 'BSB' })).toEqual({ lang: 'pl', version: 'BSB' });
    expect(sanitizeFilters('works', null)).toEqual({});
    expect(sanitizeFilters('works', [1, 2])).toEqual({});
  });

  it('replaces an edition that is gone by the default, with a hint', () => {
    const versions = [version('LUT1912'), version('KJV', 'en'), version('RNT1630', 'de', true)];
    const r = checkFilters('bible', { version: 'ELB1871', scope: {} }, { versions, defaultVersion: 'KJV' });
    expect(r.filters.version).toBe('KJV');
    expect(r.issues).toEqual([{ key: 'search.saved.noVersion', args: { v: 'ELB1871' } }]);
    expect(checkFilters('bible', { version: 'LUT1912' }, { versions, defaultVersion: 'KJV' }).issues).toEqual([]);
    // Meaning: protected editions are not usable; the tab picks one itself.
    const m = checkFilters('meaning', { version: 'RNT1630', area: 'bible' }, { versions });
    expect(m.filters).toEqual({ area: 'bible' });
    expect(m.issues.map((i) => i.key)).toEqual(['search.saved.noVersion']);
    expect(checkFilters('meaning', { lang: 'la' }, {}).issues.map((i) => i.key)).toEqual(['search.saved.noLang']);
  });

  it('drops a book or chapter range the edition does not have', () => {
    const rnt = [book(40, 'NT', 28), book(41, 'NT', 16)];
    const otRange = checkFilters('bible', { version: 'RNT1630', scope: { testament: 'OT', bookFrom: 1, bookTo: 5 } }, { books: rnt });
    expect(otRange.filters.scope).toEqual({});
    expect(otRange.issues).toEqual([{ key: 'search.saved.noRange' }]);
    const chapters = checkFilters('bible', { scope: { bookFrom: 41, bookTo: 41, chapterFrom: 10, chapterTo: 20 } }, { books: rnt });
    expect(chapters).toEqual({ filters: { scope: { bookFrom: 41, bookTo: 41 } }, issues: [{ key: 'search.saved.noChapters' }] });
    const otBooks = checkFilters('bible', { scope: { bookFrom: 1, bookTo: 5 } }, { books: rnt });
    expect(otBooks).toEqual({ filters: { scope: {} }, issues: [{ key: 'search.saved.noRange' }] });
    const keepTestament = checkFilters('bible', { scope: { testament: 'NT', bookFrom: 45, bookTo: 45 } }, { books: rnt });
    expect(keepTestament).toEqual({ filters: { scope: { testament: 'NT' } }, issues: [{ key: 'search.saved.noBooks' }] });
    const full = [book(1, 'OT', 50), ...rnt];
    const mismatch = checkFilters('bible', { scope: { testament: 'NT', bookFrom: 1, bookTo: 1, chapterFrom: 1, chapterTo: 2 } }, { books: full });
    expect(mismatch, 'testament and books disagree').toEqual({ filters: { scope: {} }, issues: [{ key: 'search.saved.noRange' }] });
    const fine = { scope: { testament: 'NT' as const, bookFrom: 40, bookTo: 40, chapterFrom: 5, chapterTo: 7 } };
    expect(checkFilters('bible', fine, { books: rnt })).toEqual({ filters: fine, issues: [] });
    expect(checkFilters('bible', fine, {}).issues, 'nothing loaded: unchecked').toEqual([]);
  });

  it('finds a saved work by its slug after a content update changed the id', () => {
    const works = [work(11, 'de-uno-deo', 'Über den einen Gott', 'Crell'), work(12, 'ethik', 'Ethik', 'Crell'), work(13, 'ethik', 'Ethics', 'Crell', 'en')];
    const old = { workId: 3, work: { slug: 'ethik', lang: 'en', title: 'Ethics' } };
    expect(checkFilters('works', old, { works })).toEqual({ filters: { workId: 13, work: { slug: 'ethik', lang: 'en', title: 'Ethics' } }, issues: [] });
    // An id alone counts only with the same title.
    expect(checkFilters('works', { workId: 12, work: { slug: 'gone', lang: 'de', title: 'Ethik' } }, { works }).filters.workId).toBe(12);
    const gone = checkFilters('works', { workId: 11, work: { slug: 'x', lang: 'de', title: 'Weg' }, author: 'Sozzini', lang: 'la' }, { works });
    expect(gone.filters).toEqual({});
    expect(gone.issues).toEqual([
      { key: 'search.saved.noWork', args: { title: 'Weg' } },
      { key: 'search.saved.noAuthor', args: { name: 'Sozzini' } },
      { key: 'search.saved.noWorkLang', args: { lang: 'LA' } },
    ]);
  });

  it('sorts by name in the UI language', () => {
    const list = [saved(1, 'Zorn', 'zorn'), saved(2, 'ägypten', 'ägypten'), saved(3, 'Abba', 'abba')];
    expect(sortSaved(list, 'de').map((s) => s.name)).toEqual(['Abba', 'ägypten', 'Zorn']);
  });

  it('matches names and queries in the one box, ignoring case and accents', () => {
    const s = saved(1, 'Agape im NT', 'ἀγάπη OR liebe');
    expect(matchSaved(s, 'agape', false)).toBe(3);
    expect(matchSaved(s, 'LIEBE nt', false)).toBe(2);
    expect(matchSaved(s, 'αγαπη', false)).toBe(2);
    expect(matchSaved(s, 'zorn', false)).toBe(0);
    expect(matchSaved(s, 'zorn', true)).toBe(1);
    expect(namesFeature('gespeich', ['Gespeicherte Suche'])).toBe(true);
    expect(namesFeature('ges', ['Gespeicherte Suche'])).toBe(false);
  });

  it('folds letters without a decomposition (ł, ø, ß, đ)', () => {
    expect(fold('Łódź')).toBe('lodz');
    expect(fold('Søren Straße Đakovo')).toBe('soren strasse dakovo');
    expect(matchSaved(saved(1, 'Łódź 1565', 'zbór'), 'lodz', false)).toBe(3);
    expect(matchSaved(saved(2, 'Gnade', 'Großmut'), 'grossmut', false)).toBe(2);
  });

  it('offers saved searches as one-box items that open the Search panel', () => {
    const list = [saved(1, 'Liebe', 'liebe'), saved(2, 'Glaube bei Crell', 'glaube', 'works'), { ...saved(3, 'Glaube Karte', 'glaube'), kind: 'maps' }];
    const items = savedSearchItems(list, 'glaube', 'de');
    expect(
      items.map((i) => i.label),
      'tabs of newer versions are left out',
    ).toEqual(['Gespeicherte Suche: Glaube bei Crell']);
    expect(items[0]!.hint).toBe('Werke · glaube');
    items[0]!.run();
    expect(openPanel).toHaveBeenCalledWith('search', expect.objectContaining({ tab: 'works', query: 'glaube' }), { reuse: true });
    expect(savedSearchItems(list, 'saved sea', 'en')).toHaveLength(2);
    expect(savedSearchItems(list, 'zapisane', 'pl').map((i) => i.label)).toEqual(['Zapisane wyszukiwanie: Glaube bei Crell', 'Zapisane wyszukiwanie: Liebe']);
  });
});
