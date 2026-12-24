import { describe, expect, it, vi } from 'vitest';
import { resolveMenu } from '../../app/contextmenu/registry';
import type { MenuNode } from '../../app/contextmenu/types';
import './ctxItems';
import '../work/ctxItems';

const ids = (nodes: MenuNode[]) => nodes.flatMap((n) => (n.type === 'item' ? [n.id] : []));

describe('context menus of search hits, lexicon entries and work blocks', () => {
  it('a search hit opens in the reader and keeps the Present submenu', async () => {
    const open = vi.fn();
    const nodes = await resolveMenu({ kind: 'searchHit', canonId: 43003016, version: 'KJV', query: 'love', group: 'A', open }, 'en');
    expect(ids(nodes)).toEqual(expect.arrayContaining(['searchHit.info', 'searchHit.copyRef', 'searchHit.compare', 'searchHit.present', 'searchHit.open']));
    const item = nodes.find((n) => n.type === 'item' && n.id === 'searchHit.open');
    if (item?.type === 'item') item.run?.();
    expect(open).toHaveBeenCalled();
  });

  it('a lexicon entry starts with the study entries and offers selected text', async () => {
    const list = ids(await resolveMenu({ kind: 'lexiconEntry', testament: 'NT', strong: 25, lemma: 'ἀγαπάω', group: 'A', textSelection: 'to love' }, 'en'));
    expect(list[0]).toBe('lexicon.info');
    expect(list).toEqual(expect.arrayContaining(['lexicon.study', 'lexicon.occurrences', 'lexicon.copySelection', 'lexicon.copyStrong', 'lexicon.present']));
  });

  it('a work block copies only through the citations pack (guarded quote), never plain text', async () => {
    const list = ids(await resolveMenu({ kind: 'workBlock', workId: 1, blockId: 2, title: 'De Jesu Christo Servatore' }, 'en'));
    // "Show on stream" / "Add to run sheet" (Live S6) send the block's reference, never its text.
    expect(list).toEqual(['workBlock.info', 'workBlock.cite', 'workBlock.citeAs', 'workBlock.live', 'workBlock.liveQueue', 'workBlock.echoes', 'workBlock.openPanel', 'workBlock.openWindow']);
  });
});
