/** The word study on air (package S6): the studied word's free lexicon fields as a word entry. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    api: {
      ...real.api,
      getStrong: async (testament: 'OT' | 'NT', number: number) =>
        number === 430
          ? { testament, number, lemma: 'אֱלֹהִים', translit: 'ʼĕlôhîym', gloss: { text: 'Gott', lang: 'de' }, def: { text: 'Götter im gewöhnlichen Sinn. Besonders der höchste Gott.', lang: 'de' } }
          : number === 26
            ? { testament, number, lemma: 'ἀγάπη', translit: 'agapē', gloss: { text: 'love', lang: 'en' }, def: { text: 'Love, goodwill.', lang: 'en' } }
            : null,
    },
  };
});

const { wordEntries } = await import('./live');

describe('word study entries', () => {
  it('resolves G26 and H430 with script, Strong number, gloss, meaning and licence', async () => {
    const [g] = await wordEntries('NT', 26, 'en', (k) => k);
    expect(g).toMatchObject({ kind: 'word', lemma: 'ἀγάπη', hebrew: false, strong: 'G26', gloss: 'love', meaning: 'Love, goodwill.', licence: "Strong's Dictionary; STEPBible.org, CC BY 4.0" });
    const [h] = await wordEntries('OT', 430, 'de', () => 'maschinell übersetzt');
    expect(h).toMatchObject({ lemma: 'אֱלֹהִים', hebrew: true, strong: 'H430', licence: "Strong's Dictionary (maschinell übersetzt); STEPBible.org, CC BY 4.0" });
  });

  it('sends nothing for a number the lexicon does not know', async () => {
    expect(await wordEntries('NT', 99999, 'en', (k) => k)).toEqual([]);
  });
});
