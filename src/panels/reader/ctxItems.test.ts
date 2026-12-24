import { describe, expect, it, vi } from 'vitest';
import { resolveMenu } from '../../app/contextmenu/registry';
import type { MenuNode, ReaderHost, VerseTarget, WordTarget } from '../../app/contextmenu/types';
import { wordHeader } from './ctxItems';

const host: ReaderHost = {
  group: 'A',
  mode: 'read',
  setMode: () => undefined,
  select: () => undefined,
  showRail: () => undefined,
  openTool: () => undefined,
  message: () => undefined,
  highlights: [],
  go: () => undefined,
  pick: () => undefined,
};

function verse(protectedEdition = false, canonIds = [43003016]): VerseTarget {
  return {
    kind: canonIds.length > 1 ? 'verses' : 'verse',
    version: protectedEdition ? 'PROTECTED_TEST' : 'KJV',
    protected: protectedEdition,
    book: 43,
    chapter: 3,
    host,
    canonIds,
    verses: canonIds.map((c) => ({ verse: c % 1000, canonIds: [c], text: 'For God so loved the world' })),
  };
}

function word(protectedEdition = false): WordTarget {
  return {
    kind: 'word',
    version: protectedEdition ? 'PROTECTED_TEST' : 'KJV',
    protected: protectedEdition,
    book: 43,
    chapter: 3,
    host,
    text: 'loved',
    canonId: 43003016,
    token: 4,
    words: [{ testament: 'NT', strong: 25, lemma: 'ἀγαπάω', surface: 'ἠγάπησεν', translit: 'agapaō', gloss: 'to love', morph: 'V-AAI-3S', morphText: 'verb, aorist active indicative, 3rd singular', srcWordId: 7 }],
    verse: verse(protectedEdition),
  };
}

const ids = (nodes: MenuNode[]) => nodes.flatMap((n) => (n.type === 'item' ? [n.id] : []));
const find = (nodes: MenuNode[], id: string) => nodes.find((n): n is Extract<MenuNode, { type: 'item' }> => n.type === 'item' && n.id === id);

describe('reader context menu items', () => {
  it('word header: surface form, lemma, Strong number and gloss', () => {
    expect(wordHeader(word().words[0]!, 'loved', '–')).toBe('loved · ἀγαπάω (agapaō) · G25 · to love');
    expect(wordHeader(null, 'the', 'no link')).toBe('the · no link');
  });

  it('the word menu starts with the header and the study entries, has a Present and a Verse submenu', async () => {
    const nodes = await resolveMenu(word(), 'en');
    const list = ids(nodes);
    expect(list[0]).toBe('word.info');
    expect(find(nodes, 'word.info')?.enabled).toBe(false);
    expect(list.indexOf('word.study')).toBeLessThan(list.indexOf('word.copy'));
    expect(list).toEqual(expect.arrayContaining(['word.lexicon', 'word.occurrences', 'word.highlightLemma', 'word.original', 'word.copyStrong', 'word.present', 'word.verse']));
    const original = find(nodes, 'word.original')!.children!;
    expect(original.some((n) => n.type === 'item' && n.label.includes('aorist'))).toBe(true);
    const verseSub = find(nodes, 'word.verse')!.children!;
    expect(verseSub.some((n) => n.type === 'item' && n.label === 'Copy with Citation')).toBe(true);
  });

  it('a word of a protected edition is not offered for copying (only lemma and Strong number)', async () => {
    const list = ids(await resolveMenu(word(true), 'en'));
    expect(list).not.toContain('word.copy');
    expect(list).toContain('word.copyStrong');
    expect(list).toContain('word.copyLemma');
  });

  it('selected text is offered only in free editions', async () => {
    const free = { ...verse(), textSelection: 'so loved' };
    expect(ids(await resolveMenu(free, 'en'))[1]).toBe('text.copySelection');
    const prot = { ...verse(true), textSelection: 'so loved' };
    expect(ids(await resolveMenu(prot, 'en'))).not.toContain('text.copySelection');
  });

  it('the verse menu starts with copy entries and keeps the presentation entries as a submenu', async () => {
    const nodes = await resolveMenu(verse(), 'en');
    const list = ids(nodes);
    expect(list.slice(0, 4)).toEqual(['verse.info', 'verse.copy', 'verse.copyCited', 'verse.copyFootnote']);
    expect(list).toEqual(expect.arrayContaining(['verse.share', 'verse.highlight', 'verse.note', 'verse.compare', 'verse.parallel', 'verse.xrefs', 'verse.guide', 'verse.rail', 'verse.openWindow']));
    const present = find(nodes, 'verse.present')!.children!;
    expect(present.filter((n) => n.type === 'item').length).toBeGreaterThanOrEqual(3);
    // No removal entry without a highlight on the verse.
    expect(list).not.toContain('verse.unmark');
  });

  it('several selected verses get a range header', async () => {
    const nodes = await resolveMenu(verse(false, [43003016, 43003017, 43003018]), 'en');
    expect(find(nodes, 'verse.info')!.label).toMatch(/3 verses/);
  });

  it('remove highlight appears when the verse has one', async () => {
    const marked: VerseTarget = { ...verse(), host: { ...host, highlights: [{ id: 1, anchor: { type: 'bible', version: null, canonFrom: 43003016, canonTo: 43003016 }, color: 'blue', style: 'fill', createdAt: 0 } as never] } };
    expect(ids(await resolveMenu(marked, 'en'))).toContain('verse.unmark');
  });

  it('in a split-view pane: the pane entries, no parallel mode; the pane runs them', async () => {
    const pane = { n: 2, coupled: true, maximised: false, inMain: true, toggleCoupled: vi.fn(), syncThis: vi.fn(), toggleMaximise: vi.fn(), close: vi.fn() };
    const inPane: VerseTarget = { ...verse(), host: { ...host, pane } };
    const nodes = await resolveMenu(inPane, 'en');
    const list = ids(nodes);
    expect(list).toEqual(expect.arrayContaining(['pane.coupled', 'pane.sync', 'pane.maximise', 'pane.close']));
    expect(list).not.toContain('verse.parallel');
    expect(find(nodes, 'pane.coupled')?.checked).toBe(true);
    expect(find(nodes, 'pane.maximise')?.label).toBe('Maximise pane');
    expect(ids(await resolveMenu(verse(), 'en'))).not.toContain('pane.close');
  });

  it('a pane’s verse the main pane does not show: no list entries of the main pane’s selection', async () => {
    const pane = { n: 3, coupled: false, maximised: true, inMain: false, toggleCoupled: vi.fn(), syncThis: vi.fn(), toggleMaximise: vi.fn(), close: vi.fn() };
    const nodes = await resolveMenu({ ...verse(), host: { ...host, pane } }, 'en');
    expect(find(nodes, 'pane.coupled')?.checked).toBe(false);
    expect(find(nodes, 'pane.maximise')?.label).toBe('Show all panes');
    expect(ids(nodes)).toContain('verse.note');
  });
});
