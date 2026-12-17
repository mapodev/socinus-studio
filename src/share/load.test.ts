import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listVersions, listBooks, shareProtected, getStrong } = vi.hoisted(() => ({
  listVersions: vi.fn(),
  listBooks: vi.fn(),
  shareProtected: vi.fn(),
  getStrong: vi.fn(),
}));
vi.mock('../ipc/api', () => ({ api: { listVersions, listBooks, shareProtected, getStrong }, inTauri: () => false }));

import { translate } from '../app/i18n';
import '../panels/share/texts';
import { loadShare, shareLoadLang, ShareMissingError } from './load';

describe('loadShare: missing sources', () => {
  beforeEach(() => vi.clearAllMocks());

  it('names what is missing instead of a German message', async () => {
    listVersions.mockResolvedValue([]);
    await expect(loadShare({ kind: 'bible', version: 'XYZ', book: 43, chapter: 3, verses: [16] }, 'en')).rejects.toMatchObject({ missing: 'version' });
    listVersions.mockResolvedValue([{ code: 'KJV', lang: 'en', protected: false, title: 'KJV' }]);
    listBooks.mockResolvedValue([]);
    await expect(loadShare({ kind: 'bible', version: 'KJV', book: 43, chapter: 3, verses: [16] }, 'en')).rejects.toBeInstanceOf(ShareMissingError);
    shareProtected.mockResolvedValue({ work: null, parts: [], truncated: false });
    await expect(loadShare({ kind: 'work', workId: 9, blocks: [] }, 'pl')).rejects.toMatchObject({ missing: 'work' });
    getStrong.mockResolvedValue(null);
    await expect(loadShare({ kind: 'word', testament: 'NT', strong: 99999 }, 'pl')).rejects.toMatchObject({ missing: 'word' });
  });

  it('has a message for every missing source in every language', () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      for (const what of ['version', 'book', 'work', 'word']) {
        const key = `share.missing.${what}`;
        expect(translate(lang, key)).not.toBe(key);
      }
    }
  });
});

describe('shareLoadLang', () => {
  it('ties only word shares to the UI language, so a work share is not guarded again on a switch', () => {
    const work = { kind: 'work', workId: 7, blocks: [] } as never;
    const word = { kind: 'word', testament: 'NT', strong: 26 } as never;
    expect(shareLoadLang(work, 'de')).toBeNull();
    expect(shareLoadLang(work, 'en')).toBeNull();
    expect(shareLoadLang(word, 'de')).toBe('de');
    expect(shareLoadLang(word, 'pl')).toBe('pl');
  });
});
