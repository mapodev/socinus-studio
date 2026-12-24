import { beforeEach, describe, expect, it } from 'vitest';
import { audiobookPaths, offerLink, openLinkText, opensWithoutConfirm, passageOf } from './deeplinks';
import { useLinks, useSettings } from './store';
import { useUi } from './ui';
import { setDockApi } from './workspaceApi';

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

  it('shows the word of a link also when the open lexicon follows another link group', async () => {
    const panel = { params: { group: 'B' } as Record<string, unknown>, api: { component: 'lexicon', updateParameters: (p: Record<string, unknown>) => void (panel.params = p), setActive: () => {} } };
    setDockApi({ panels: [panel] } as never);
    await openLinkText('socinusstudio://word/G26');
    setDockApi(null);
    expect(useLinks.getState().word.A).toEqual({ testament: 'NT', strong: 26 });
    expect(panel.params.group).toBe('A');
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

describe('links from the OS (inbox)', () => {
  beforeEach(() => {
    useUi.getState().showNotice(null);
    useSettings.getState().setUiLang('en');
    useLinks.getState().setPassage('A', { book: 1, chapter: 1 });
  });

  it('opens lexicon links at once', async () => {
    expect(opensWithoutConfirm({ kind: 'word', testament: 'NT', number: 26 })).toBe(true);
    await offerLink('socinusstudio://word/G26');
    expect(useLinks.getState().word.A).toEqual({ testament: 'NT', strong: 26 });
    expect(useUi.getState().notice).toBeNull();
  });

  it('asks before anything that may load protected text', async () => {
    for (const kind of ['ref', 'work', 'dossier', 'note', 'search'] as const) {
      expect(opensWithoutConfirm({ kind } as never)).toBe(false);
    }
    await offerLink('socinusstudio://ref/John.3.16?v=RNT1630');
    expect(useLinks.getState().passage.A).toEqual({ book: 1, chapter: 1 });
    const n = useUi.getState().notice;
    expect(n?.text).toContain('socinusstudio://ref/John.3.16');
    expect(n?.action?.label).toBe('Open link');
    n!.action!.run();
    await new Promise((r) => setTimeout(r, 0));
    expect(useLinks.getState().passage.A).toMatchObject({ book: 43, chapter: 3, verse: 16 });
  });

  it('reports links it does not understand', async () => {
    await offerLink('socinusstudio://nonsense');
    expect(useUi.getState().notice).toMatchObject({ error: true });
    expect(useUi.getState().notice?.action).toBeUndefined();
  });
});

describe('audiobooks opened with the app (AB5)', () => {
  it('imports every audiobook of a batch at once, each file once', () => {
    expect(
      audiobookPaths([
        { kind: 'link', url: 'socinusstudio://ref/John.3.16' },
        { kind: 'audiobook', path: '/a/teil-1.m4b' },
        { kind: 'pack', path: '/a/Kurs.sstudy' },
        { kind: 'audiobook', path: '/a/teil-2.m4b' },
        { kind: 'audiobook', path: '/a/teil-1.m4b' },
      ]),
    ).toEqual(['/a/teil-1.m4b', '/a/teil-2.m4b']);
    expect(audiobookPaths([{ kind: 'pack', path: '/a/Kurs.sstudy' }])).toEqual([]);
  });
});
