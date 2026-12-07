import { describe, expect, it } from 'vitest';
import { corpusBooks, corpusLevel, donutArcs, foldSlices, lexiconSenses, nextIndex, OTHER_KEY, percent, toggleSelection } from './chartModel';

const s = (key: string, n: number) => ({ key, n, label: key });

describe('foldSlices', () => {
  it('folds slices under 2 % and past eight into Other, with stable slots', () => {
    const input = [s('a', 500), s('b', 200), s('c', 100), s('d', 5), s('e', 3), s('f', 2)];
    const out = foldSlices(input, { otherLabel: 'Other' });
    expect(out.map((x) => x.key)).toEqual(['a', 'b', 'c', OTHER_KEY]);
    expect(out.map((x) => x.slot)).toEqual([1, 2, 3, null]);
    const other = out[3]!;
    expect(other.n).toBe(10);
    expect(other.members).toEqual(['d', 'e', 'f']);
    expect(out.reduce((a, x) => a + x.share, 0)).toBeCloseTo(1);
  });

  it('never uses more than eight colour slots', () => {
    const input = Array.from({ length: 12 }, (_, i) => s(`k${i}`, 100 - i));
    const out = foldSlices(input, { otherLabel: 'Other' });
    expect(out.filter((x) => x.slot !== null)).toHaveLength(8);
    expect(out[8]!.members).toHaveLength(4);
  });

  it('keeps a lone small remainder as itself', () => {
    const out = foldSlices([s('a', 99), s('b', 1)], { otherLabel: 'Other' });
    expect(out.map((x) => [x.key, x.slot])).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
  });

  it('expands Other into grey members and counts unlisted occurrences', () => {
    const input = [s('a', 900), s('b', 5), s('c', 4)];
    const out = foldSlices(input, { otherLabel: 'Other', expanded: true, extraN: 3 });
    expect(out.map((x) => [x.key, x.slot, x.folded])).toEqual([
      ['a', 1, false],
      ['b', null, true],
      ['c', null, true],
      [OTHER_KEY, null, true],
    ]);
    expect(out[3]!.members).toEqual([]);
    expect(out.reduce((a, x) => a + x.n, 0)).toBe(912);
  });

  it('assigns the colour by count, not by input order (colour follows the entity)', () => {
    const a = foldSlices([s('x', 10), s('y', 30)], { otherLabel: 'O' });
    const b = foldSlices([s('y', 30), s('x', 10)], { otherLabel: 'O' });
    expect(a).toEqual(b);
    expect(a[0]!.key).toBe('y');
  });
});

describe('percent', () => {
  it('formats shares', () => {
    expect(percent(0.5, 'en')).toBe('50 %');
    expect(percent(0.0123, 'en')).toBe('1.2 %');
    expect(percent(0.0123, 'de')).toBe('1,2 %');
    expect(percent(0.0001, 'en')).toBe('0.1 %');
  });
});

describe('donutArcs', () => {
  it('splits the circle proportionally with gaps', () => {
    const arcs = donutArcs([s('a', 3), s('b', 1)], 50, 50, 30, 45, 2);
    expect(arcs).toHaveLength(2);
    expect(arcs[0]!.a1).toBeLessThan((Math.PI * 3) / 2);
    expect(arcs[1]!.a0).toBeGreaterThan((Math.PI * 3) / 2);
    expect(arcs[1]!.a1).toBeLessThan(Math.PI * 2);
    expect(arcs[0]!.d.startsWith('M ')).toBe(true);
  });
  it('draws a single slice as a full ring', () => {
    const [arc] = donutArcs([s('a', 3)], 50, 50, 30, 45);
    expect(arc!.a1 - arc!.a0).toBeCloseTo(Math.PI * 2);
    expect(arc!.d.match(/M /g)).toHaveLength(2);
  });
});

describe('selection', () => {
  it('toggles a slice and clears on a second click', () => {
    const slice = { key: 'God', label: 'Gott', members: ['God'] };
    const sel = toggleSelection(null, slice);
    expect(sel).toEqual({ slice: 'God', label: 'Gott', keys: ['God'] });
    expect(toggleSelection(sel, slice)).toBeNull();
    const other = toggleSelection(sel, { key: OTHER_KEY, label: 'Other', members: ['god', 'gods'] });
    expect(other?.keys).toEqual(['god', 'gods']);
  });
  it('ignores Other without filterable members', () => {
    expect(toggleSelection(null, { key: OTHER_KEY, label: 'Other', members: [] })).toBeNull();
  });
  it('moves focus around the ring', () => {
    expect(nextIndex(0, 3, 'ArrowRight')).toBe(1);
    expect(nextIndex(2, 3, 'ArrowRight')).toBe(0);
    expect(nextIndex(0, 3, 'ArrowLeft')).toBe(2);
    expect(nextIndex(1, 3, 'End')).toBe(2);
    expect(nextIndex(1, 3, 'x')).toBe(1);
  });
});

describe('corpusLevel', () => {
  const nt = [
    { book: 40, n: 5 },
    { book: 43, n: 7 },
    { book: 45, n: 10 },
    { book: 46, n: 2 },
    { book: 66, n: 1 },
  ];
  it('skips a single testament and shows book groups', () => {
    const { nodes, path } = corpusLevel(nt, []);
    expect(path).toEqual(['NT']);
    expect(nodes.map((n) => [n.key, n.n])).toEqual([
      ['g:gospels', 12],
      ['g:pauline', 12],
      ['g:revelation', 1],
    ]);
  });
  it('drills into a group and back', () => {
    const { nodes, path } = corpusLevel(nt, ['NT', 'g:pauline']);
    expect(path).toEqual(['NT', 'g:pauline']);
    expect(nodes.map((n) => [n.key, n.n])).toEqual([
      ['b:45', 10],
      ['b:46', 2],
    ]);
    expect(corpusBooks(corpusLevel(nt, []).nodes, ['g:gospels', 'g:revelation'])).toEqual([40, 43, 66]);
  });
  it('shows both testaments when both occur', () => {
    const { nodes, path } = corpusLevel([{ book: 1, n: 3 }, ...nt], []);
    expect(path).toEqual([]);
    expect(nodes.map((n) => n.key)).toEqual(['OT', 'NT']);
    expect(corpusLevel([{ book: 1, n: 3 }, ...nt], ['OT']).path).toEqual(['OT', 'g:law']);
  });
});

describe('lexiconSenses', () => {
  const theos = `<b>θεός</b>, -οῦ, ὁ, ἡ (Act.19:37 only),
[in LXX chiefly for אֱלֹהִים;]
<b>a god or deity, God</b>.
1. In polytheistic sense, <b>a god</b> or <b>deity</b>: Act.28:6, 1Co.8:4, 2Th.2:4, al.; pl., Ac. 14:11 19:26, Gal.4:8, al.
2. Of the one true <b>God</b>;
(a) <b>anarthrous</b>: Mat.6:24, Luk.20:38, al.; ἀπὸ θ., Jhn.3:2;
(b) more freq., with art.: Mat.1:23, Mrk.2:7, al.
SYN.: see Rom.1:1`;

  it('finds numbered senses with their citations', () => {
    const senses = lexiconSenses(theos, 'NT');
    expect(senses.map((x) => x.num)).toEqual(['1', '2']);
    expect(senses[0]!.heading).toBe('In polytheistic sense, a god or deity');
    expect(senses[0]!.ranges).toContainEqual([44028006, 44028006]);
    expect(senses[0]!.ranges).toContainEqual([48004008, 48004008]);
    expect(senses[1]!.heading).toBe('Of the one true God');
    expect(senses[1]!.ranges).toContainEqual([43003002, 43003002]);
    expect(senses[1]!.ranges).toContainEqual([41002007, 41002007]);
    // The SYN. paragraph after the list is not part of sense 2.
    expect(senses[1]!.ranges).not.toContainEqual([45001001, 45001001]);
  });

  it('reads Strong/BDB outlines without citations', () => {
    const elohim = 'plural of H433;\n1) (plural)\n1a) rulers, judges\n1b) divine ones\n2) (plural intensive-singular meaning)\n2a) god, goddess';
    const senses = lexiconSenses(elohim, 'OT');
    expect(senses.map((x) => [x.num, x.heading, x.ranges.length])).toEqual([
      ['1', '(plural)', 0],
      ['2', '(plural intensive-singular meaning)', 0],
    ]);
  });

  it('ends a heading at its colon', () => {
    const agape = '1. Of men\'s love: to one another, Jhn.13:35\n2. Of divine love: Rom.5:8';
    expect(lexiconSenses(agape, 'NT').map((x) => x.heading)).toEqual(["Of men's love", 'Of divine love']);
  });

  it('needs at least two senses', () => {
    expect(lexiconSenses('1. only one: Mat.1:1', 'NT')).toEqual([]);
  });
});
