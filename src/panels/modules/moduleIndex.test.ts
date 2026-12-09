import { describe, expect, it } from 'vitest';
import { buildTree } from './ModuleIndex';
import { concordanceWord } from '../search/ImportedTab';
import type { OutlineNode } from '../../ipc/modindex';

const node = (level: number, title: string): OutlineNode => ({ level, title, sectionId: 1, anchor: null, book: null, chapters: null });

describe('buildTree', () => {
  it('nests deeper levels under the previous shallower node', () => {
    const tree = buildTree([node(1, 'Teil 1'), node(2, '1.1'), node(3, '1.1.1'), node(2, '1.2'), node(1, 'Teil 2'), node(3, '2.0.1')]);
    expect(tree.map((t) => t.node.title)).toEqual(['Teil 1', 'Teil 2']);
    expect(tree[0]!.children.map((t) => t.node.title)).toEqual(['1.1', '1.2']);
    expect(tree[0]!.children[0]!.children.map((t) => t.node.title)).toEqual(['1.1.1']);
    expect(tree[1]!.children.map((t) => t.node.title)).toEqual(['2.0.1']);
  });

  it('keeps a flat list flat', () => {
    expect(buildTree([node(1, 'a'), node(1, 'b')]).every((t) => t.children.length === 0)).toBe(true);
    expect(buildTree([])).toEqual([]);
  });
});

describe('concordanceWord', () => {
  it('accepts one word in any script, rejects phrases and operators', () => {
    expect(concordanceWord(' Gott ')).toBe('Gott');
    expect(concordanceWord('Łukasza')).toBe('Łukasza');
    expect(concordanceWord('λόγος')).toBe('λόγος');
    expect(concordanceWord('Gott Welt')).toBeNull();
    expect(concordanceWord('"Gott"')).toBeNull();
    expect(concordanceWord('a')).toBeNull();
    expect(concordanceWord('G2316')).toBeNull();
    // The index splits these into two terms: normal search instead of a concordance.
    expect(concordanceWord('Jesu-Christi')).toBeNull();
    expect(concordanceWord("Gott's")).toBeNull();
  });
});
