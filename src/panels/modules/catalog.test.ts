import { describe, expect, it } from 'vitest';
import type { CatalogEntry } from '../../ipc/catalog';
import type { ModuleInfo } from '../../ipc/modules';
import { EMPTY_FILTER, catalogOrigin, filterEntries, installedIds, languageName, languageOptions, licenseFamily, licenseOptions, percent, shownDescription } from './catalog';

function entry(p: Partial<CatalogEntry>): CatalogEntry {
  return {
    id: `${p.source ?? 'crosswire'}:${p.key ?? 'X'}`,
    source: 'crosswire',
    key: 'X',
    kind: 'bible',
    title: 'X',
    short: 'X',
    lang: 'en',
    langName: '',
    license: 'Public Domain',
    copyright: '',
    description: '',
    size: 0,
    version: '',
    ...p,
  };
}

const ENTRIES = [
  entry({ key: 'KJV', title: 'King James Version', license: 'GPL' }),
  entry({ key: 'GerElb1871', title: 'German Elberfelder (1871)', lang: 'de' }),
  entry({ source: 'ebible', key: 'deu1912', title: 'Lutherbibel 1912', lang: 'de', langName: 'German, Standard' }),
  entry({ key: 'MAK', title: 'Matthias Ansorgs Kommentar', lang: 'de', kind: 'commentary', license: 'CC BY-SA 4.0' }),
  entry({ key: 'PolGdanska', title: 'Polish Biblia Gdańska (1881)', lang: 'pl', description: 'Gdańsk Bible' }),
  entry({ key: 'Cherokee', title: 'Cherokee NT', lang: 'chr', license: 'CC0' }),
];

describe('catalogue filters', () => {
  it('puts the UI language first, then sorts by title', () => {
    expect(filterEntries(ENTRIES, EMPTY_FILTER, 'de').map((e) => e.key)).toEqual(['GerElb1871', 'deu1912', 'MAK', 'Cherokee', 'KJV', 'PolGdanska']);
  });

  it('searches title, key and description without diacritics', () => {
    expect(filterEntries(ENTRIES, { ...EMPTY_FILTER, query: 'gdansk' }, 'en').map((e) => e.key)).toEqual(['PolGdanska']);
    expect(filterEntries(ENTRIES, { ...EMPTY_FILTER, query: 'luther 1912' }, 'en').map((e) => e.key)).toEqual(['deu1912']);
    expect(filterEntries(ENTRIES, { ...EMPTY_FILTER, query: 'standard german' }, 'en').map((e) => e.key)).toEqual(['deu1912']);
  });

  it('filters by language, type and licence family', () => {
    expect(filterEntries(ENTRIES, { ...EMPTY_FILTER, lang: 'de' }, 'en')).toHaveLength(3);
    expect(filterEntries(ENTRIES, { ...EMPTY_FILTER, lang: 'de', kind: 'commentary' }, 'en').map((e) => e.key)).toEqual(['MAK']);
    expect(filterEntries(ENTRIES, { ...EMPTY_FILTER, license: 'CC BY-SA' }, 'en').map((e) => e.key)).toEqual(['MAK']);
    expect(filterEntries(ENTRIES, { ...EMPTY_FILTER, kind: 'dictionary' }, 'en')).toEqual([]);
  });

  it('builds licence and language options', () => {
    expect(licenseFamily('CC BY-SA 4.0')).toBe('CC BY-SA');
    expect(licenseFamily('Public Domain')).toBe('Public Domain');
    expect(licenseOptions(ENTRIES)).toEqual(['Public Domain', 'CC BY-SA', 'CC0', 'GPL']);
    const langs = languageOptions(ENTRIES, 'en');
    expect(langs.find((l) => l.code === 'de')).toEqual({ code: 'de', name: 'German', count: 3 });
    expect(langs.map((l) => l.name)).toEqual(['Cherokee', 'English', 'German', 'Polish']);
    expect(languageName('pl', 'de')).toBe('Polnisch');
    expect(languageName('', 'en')).toBe('—');
    expect(languageName('qqq', 'en', 'Somelang')).toBe('Somelang');
  });
});

describe('catalogue origin of installed modules', () => {
  it('recognises the source names Rust sets, not manual imports', () => {
    expect(catalogOrigin('ebible.org · deu1912')).toEqual({ source: 'ebible', key: 'deu1912' });
    expect(catalogOrigin('crosswire.org · KJV')).toEqual({ source: 'crosswire', key: 'KJV' });
    expect(catalogOrigin('KJV.zip')).toBeNull();
    expect(catalogOrigin('crosswire.org · ')).toBeNull();
    const mods = [{ id: 7, sourceName: 'crosswire.org · KJV' }, { id: 8, sourceName: 'my.zip' }] as ModuleInfo[];
    expect([...installedIds(mods)]).toEqual([['crosswire:KJV', 7]]);
  });

  it('reports download progress only with a known size', () => {
    expect(percent(50, 200)).toBe(25);
    expect(percent(500, 200)).toBe(100);
    expect(percent(50, null)).toBeNull();
    expect(percent(50, 0)).toBeNull();
  });
});

describe('shownDescription', () => {
  it('leaves whole descriptions alone and ends a cut one with a whole word', () => {
    expect(shownDescription('A short text.')).toBe('A short text.');
    const cut = `${'word '.repeat(119)}capit`;
    expect(cut).toHaveLength(600);
    expect(shownDescription(cut)).toBe(`${'word '.repeat(119).trimEnd()} …`);
  });
});
