import { beforeEach, describe, expect, it } from 'vitest';
import { openLinkText, passageOf } from './deeplinks';
import { useLinks, useSettings } from './store';
import { useUi } from './ui';

describe('passageOf', () => {
  it('maps canon ranges to reader passages', () => {
    expect(passageOf(43_003_016, 43_003_016)).toEqual({ book: 43, chapter: 3, verse: 16, verseTo: undefined });
    expect(passageOf(43_003_016, 43_003_018)).toEqual({ book: 43, chapter: 3, verse: 16, verseTo: 18 });
    // A whole chapter, as OSIS (0..999) or as typed (1..last verse), selects no verse.
    expect(passageOf(45_008_000, 45_008_999)).toEqual({ book: 45, chapter: 8 });
    expect(passageOf(46_013_001, 46_013_013)).toEqual({ book: 46, chapter: 13 });
    // Across chapters: starts at the first verse.
    expect(passageOf(43_003_016, 43_004_002)).toEqual({ book: 43, chapter: 3, verse: 16, verseTo: undefined });
  });
});

describe('openLinkText', () => {
  beforeEach(() => {
    useUi.getState().showNotice(null);
    useSettings.getState().setUiLang('de');
  });

  it('sets the group-A passage for passage links, also typed ones', async () => {
    expect(await openLinkText('socinusstudio://ref/John.3.16-John.3.18')).toBe(true);
    expect(useLinks.getState().passage.A).toEqual({ book: 43, chapter: 3, verse: 16, verseTo: 18 });
    await openLinkText('socinusstudio://ref/Röm 8,28');
    expect(useLinks.getState().passage.A).toMatchObject({ book: 45, chapter: 8, verse: 28 });
  });

  it('sets the group-A word for word links', async () => {
    await openLinkText('socinusstudio://word/H430');
    expect(useLinks.getState().word.A).toEqual({ testament: 'OT', strong: 430 });
  });

  it('says so when a link is not understood', async () => {
    expect(await openLinkText('socinusstudio://nonsense')).toBe(false);
    expect(useUi.getState().notice?.error).toBe(true);
  });

  it('reports a dossier that does not exist', async () => {
    await openLinkText('socinusstudio://dossier/does-not-exist');
    expect(useUi.getState().notice).toMatchObject({ error: true });
  });
});
