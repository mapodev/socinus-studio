import { describe, expect, it } from 'vitest';
import { slidesFromOutline, outlineQueries, type PassageInput } from '../slides/deck';
import {
  addChips,
  hiddenItems,
  insertIllustration,
  insertItem,
  itemNumbers,
  linkIllustration,
  mainPoints,
  moveBlock,
  moveItem,
  setDocOption,
  toggleCollapsed,
  toggleMain,
  newSermon,
  parseChips,
  parseSermon,
  removeChip,
  sermonExportAnchors,
  sermonMarkdown,
  sermonOutline,
  sermonPdfData,
  shiftItem,
  updateItem,
  type SermonDoc,
} from './model';

function ids(prefix = 'i'): () => string {
  let n = 0;
  return () => `${prefix}${++n}`;
}

const ROM8 = { canonFrom: 45_008_028, canonTo: 45_008_039 };
const LABELS = { kind: 'Predigt', sermonText: 'Predigttext', illustration: 'Illustration', note: 'Notiz' };

/** Röm 8,28–39 with three points, a sub-point with a chip, an illustration and a note. */
function sample(): SermonDoc {
  const id = ids();
  let d = newSermon(ROM8, 'LUT1912', 'de', id);
  const first = d.items[0]!.id;
  d = updateItem(d, first, { text: 'Gott wirkt alles zum Guten' });
  let r = insertItem(d, 0, 'point', id);
  d = updateItem(shiftItem(r.doc, r.id, 1), r.id, { text: 'Denen, die Gott lieben' });
  d = addChips(d, r.id, parseChips('Joh 3,16', 'de'));
  r = insertItem(d, 1, 'illustration', id);
  d = updateItem(r.doc, r.id, { text: 'Der Weber und die Rückseite des Teppichs' });
  r = insertItem(d, 2, 'note', id);
  d = updateItem(r.doc, r.id, { text: 'Hier langsamer werden' });
  r = insertItem(d, 3, 'point', id);
  d = updateItem(shiftItem(r.doc, r.id, -1), r.id, { text: 'Nichts kann uns scheiden' });
  return d;
}

describe('sermon outline editing', () => {
  it('inserts, indents and numbers items like the printed outline', () => {
    const d = sample();
    expect(d.items.map((i) => [i.kind, i.level])).toEqual([
      ['point', 0],
      ['point', 1],
      ['illustration', 2],
      ['note', 2],
      ['point', 1],
    ]);
    // The last point was shifted out once: from level 2 (after the note) to 1.
    expect(itemNumbers(d.items)).toEqual(['I.', '1.', 'a)', 'b)', '2.']);
    const out = shiftItem(d, d.items[4]!.id, -1);
    expect(itemNumbers(out.items)).toEqual(['I.', '1.', 'a)', 'b)', 'II.']);
    // An item is at most one level deeper than the one before.
    expect(shiftItem(d, d.items[1]!.id, 1).items[1]!.level).toBe(1);
    expect(shiftItem(d, d.items[0]!.id, 1).items[0]!.level).toBe(0);
  });

  it('keeps passage chips unique and removable', () => {
    const d = sample();
    const sub = d.items[1]!;
    expect(sub.refs).toEqual([{ canonFrom: 43_003_016, canonTo: 43_003_016 }]);
    const again = addChips(d, sub.id, parseChips('Joh 3,16; 1 Kor 13,4–7', 'de'));
    expect(again.items[1]!.refs).toHaveLength(2);
    expect(removeChip(again, sub.id, 0).items[1]!.refs).toEqual([{ canonFrom: 46_013_004, canonTo: 46_013_007 }]);
    expect(moveItem(d, d.items[0]!.id, -1)).toBe(d);
    expect(parseSermon(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });
});

describe('sermon outputs', () => {
  it('turns the outline into slides: sermon text, sections, points and passages', () => {
    const d = sample();
    const outline = sermonOutline(d, 'Nichts kann uns scheiden', 'de');
    expect(outline.sections.map((s) => s.heading)).toEqual(['', 'Gott wirkt alles zum Guten']);
    expect(outline.sections[1]!.entries).toEqual([
      { kind: 'point', text: 'Denen, die Gott lieben' },
      { kind: 'passage', query: 'Joh 3,16' },
      { kind: 'point', text: 'Nichts kann uns scheiden' },
    ]);
    // Illustrations and notes stay off the slides.
    expect(JSON.stringify(outline)).not.toContain('Weber');
    expect(outlineQueries(outline)).toEqual(['Röm 8,28-39', 'Joh 3,16']);

    const john: PassageInput = {
      range: { book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 },
      lang: 'de',
      version: 'LUT1912',
      edition: 'Lutherbibel 1912',
      protected: false,
      verses: [{ chapter: 3, verse: 16, canonId: 43_003_016, text: 'Also hat Gott die Welt geliebt …' }],
    };
    const slides = slidesFromOutline(outline, new Map([['Joh 3,16', [john]]]), { outline: 'Gliederung' }, ids('s'));
    expect(slides[0]).toMatchObject({ kind: 'title', title: 'Nichts kann uns scheiden' });
    expect(slides.some((s) => s.kind === 'verse')).toBe(true);
    expect(slides.some((s) => s.kind === 'title' && s.title === 'Denen, die Gott lieben')).toBe(true);
  });

  it('writes passage queries in the reference language of the edition', () => {
    expect(outlineQueries(sermonOutline(sample(), 'x', 'en'))).toEqual(['Rom 8:28-39', 'John 3:16']);
  });

  it('gives the sermon PDF template every kind of item', () => {
    const data = sermonPdfData(sample(), 'Röm 8');
    expect(data.passages).toEqual([{ from: ROM8.canonFrom, to: ROM8.canonTo }]);
    expect(data.outline!.map((o) => o.kind)).toEqual(['point', 'point', 'illustration', 'note', 'point']);
    expect(data.outline![1]!.refs).toEqual([{ from: 43_003_016, to: 43_003_016 }]);
  });

  it('exports the outline as Markdown', () => {
    const d = sample();
    expect(sermonExportAnchors(d)).toEqual([{ type: 'bible', version: 'LUT1912', ...ROM8 }]);
    const md = sermonMarkdown(d, 'Nichts kann uns scheiden', LABELS, [
      { text: 'Wir wissen aber, dass denen, die Gott lieben …', citation: 'Röm 8,28–39 (LUT1912)', protected: false, truncated: false },
    ]);
    expect(md).toBe(
      [
        '# Nichts kann uns scheiden',
        '',
        '*Predigt*',
        '',
        '## Predigttext: Röm 8,28-39 (LUT1912)',
        '',
        '> Wir wissen aber, dass denen, die Gott lieben …',
        '> — Röm 8,28–39 (LUT1912)',
        '',
        '- I. **Gott wirkt alles zum Guten**',
        '   - 1. Denen, die Gott lieben (Joh 3,16)',
        '      - a) *Illustration:* Der Weber und die Rückseite des Teppichs',
        '      - b) *Notiz:* Hier langsamer werden',
        '   - 2. Nichts kann uns scheiden',
        '',
      ].join('\n'),
    );
  });
});

describe('chips in Polish (QA 0.4.0 round 4)', () => {
  it('reads Polish short forms', () => {
    expect(parseChips('J 3,16; Rz 8,28', 'pl')).toEqual([
      { canonFrom: 43003016, canonTo: 43003016 },
      { canonFrom: 45008028, canonTo: 45008028 },
    ]);
  });
});

describe('outline structure tools', () => {
  /** I (1, 1.a, 2), II (1), III. */
  function sections(): SermonDoc {
    const id = ids('s');
    let d = newSermon(null, 'KJV', 'en', id);
    const set = (i: number, level: number, text: string) => {
      d = updateItem(d, d.items[i]!.id, { level, text });
    };
    set(0, 0, 'I');
    for (const [level, text] of [[1, 'I.1'], [2, 'I.1.a'], [1, 'I.2'], [0, 'II'], [1, 'II.1'], [0, 'III']] as const) {
      d = insertItem(d, d.items.length - 1, 'point', id).doc;
      set(d.items.length - 1, level, text);
    }
    return d;
  }
  const texts = (d: SermonDoc) => d.items.map((i) => i.text);

  it('numbers in four styles', () => {
    const d = sections();
    expect(itemNumbers(d.items)).toEqual(['I.', '1.', 'a)', '2.', 'II.', '1.', 'III.']);
    expect(itemNumbers(d.items, 'outline')).toEqual(['I.', 'A.', '1.', 'B.', 'II.', 'A.', 'III.']);
    expect(itemNumbers(d.items, 'decimal')).toEqual(['1.', '1.1', '1.1.1', '1.2', '2.', '2.1', '3.']);
    expect(itemNumbers(d.items, 'none')).toEqual(['', '', '', '', '', '', '']);
  });

  it('moves a whole section up and down past its neighbour', () => {
    const d = sections();
    const ii = d.items[4]!.id;
    expect(texts(moveBlock(d, ii, -1))).toEqual(['II', 'II.1', 'I', 'I.1', 'I.1.a', 'I.2', 'III']);
    expect(texts(moveBlock(d, ii, 1))).toEqual(['I', 'I.1', 'I.1.a', 'I.2', 'III', 'II', 'II.1']);
    // a sub-point moves with its own sub-points, only among its siblings
    const i1 = d.items[1]!.id;
    expect(texts(moveBlock(d, i1, 1))).toEqual(['I', 'I.2', 'I.1', 'I.1.a', 'II', 'II.1', 'III']);
    expect(moveBlock(d, i1, -1)).toBe(d);
    expect(moveBlock(d, d.items[0]!.id, -1)).toBe(d);
    expect(moveBlock(d, d.items[6]!.id, 1)).toBe(d);
    expect(moveBlock(d, 'nope', 1)).toBe(d);
  });

  it('collapses an item with sub-items and hides them', () => {
    const d = sections();
    const c = toggleCollapsed(d, d.items[0]!.id);
    expect(c.items[0]!.collapsed).toBe(true);
    expect([...hiddenItems(c.items)]).toEqual([d.items[1]!.id, d.items[2]!.id, d.items[3]!.id]);
    // nested collapse inside a collapsed section hides nothing more
    const both = toggleCollapsed(c, d.items[1]!.id);
    expect(hiddenItems(both.items).size).toBe(3);
    // a leaf does not collapse; expanding removes the field
    expect(toggleCollapsed(d, d.items[6]!.id)).toBe(d);
    expect('collapsed' in toggleCollapsed(c, d.items[0]!.id).items[0]!).toBe(false);
  });

  it('marks main points for the run sheet', () => {
    const d = sections();
    const m = toggleMain(toggleMain(d, d.items[0]!.id), d.items[3]!.id);
    expect(mainPoints(m).map((i) => i.text)).toEqual(['I', 'I.2']);
    expect('main' in toggleMain(m, d.items[0]!.id).items[0]!).toBe(false);
    // the marker and the collapse survive a save and load
    const c = toggleCollapsed(m, d.items[0]!.id);
    expect(parseSermon(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });

  it('keeps numbering, rate and target only when valid', () => {
    const d = sections();
    const o = setDocOption(d, { numbering: 'decimal', wpm: 128.4, targetMin: 25 });
    expect([o.numbering, o.wpm, o.targetMin]).toEqual(['decimal', 128, 25]);
    const back = parseSermon(JSON.parse(JSON.stringify(o)));
    expect(back).toEqual(o);
    const cleared = setDocOption(o, { numbering: 'classic', wpm: null, targetMin: 0 });
    expect(['numbering' in cleared, 'wpm' in cleared, 'targetMin' in cleared]).toEqual([false, false, false]);
    expect(setDocOption(d, { wpm: 5000 }).wpm).toBeUndefined();
    expect(parseSermon({ ...JSON.parse(JSON.stringify(d)), numbering: 'fancy', wpm: 'fast' })).toEqual(d);
  });

  it('inserts an illustration from the library and links a line to it', () => {
    const d = sections();
    const r = insertIllustration(d, 0, { uid: '0123456789abcdef', title: 'Weaver', body: ' The weaver ', passages: [[45_008_028, 45_008_028]] }, () => 'new');
    const it = r.doc.items[1]!;
    expect(it).toMatchObject({ id: 'new', kind: 'illustration', level: 1, text: 'The weaver', illustration: '0123456789abcdef' });
    expect(it.refs).toEqual([{ canonFrom: 45_008_028, canonTo: 45_008_028 }]);
    const titleOnly = insertIllustration(d, 6, { uid: '0123456789abcdef', title: 'Only a title', body: '', passages: [] }, () => 'x').doc;
    expect(titleOnly.items.at(-1)!.text).toBe('Only a title');
    expect('illustration' in linkIllustration(r.doc, 'new', null).items[1]!).toBe(false);
    expect(linkIllustration(d, d.items[0]!.id, 'abcdef0123456789').items[0]!.illustration).toBe('abcdef0123456789');
  });

  it('writes the chosen numbering into the PDF data and the Markdown', () => {
    const d = setDocOption(sections(), { numbering: 'decimal' });
    expect(sermonPdfData(d, 'x').outline!.map((o) => o.number)).toEqual(['1.', '1.1', '1.1.1', '1.2', '2.', '2.1', '3.']);
    expect(sermonPdfData(sections(), 'x').outline!.every((o) => o.number === undefined)).toBe(true);
    const md = sermonMarkdown(d, 'T', LABELS, []);
    expect(md).toContain('   - 1.1 I.1\n');
    expect(sermonMarkdown(setDocOption(d, { numbering: 'none' }), 'T', LABELS, [])).toContain('\n- **I**\n');
  });
});
