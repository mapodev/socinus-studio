/** Verse list model (B5): rows, moves, text output, sermon/study/book conversion. */
import { describe, expect, it } from 'vitest';
import type { Anchor, CollectionItem, ListHeading } from '../../ipc/api';
import { bibleRanges, bookBlocksFromRows, buildRows, keyMove, moveRows, renderListText, sermonFromRows, studyFromRows, type ItemText } from './model';

const bible = (from: number, to = from): Anchor => ({ type: 'bible', version: null, canonFrom: from, canonTo: to });
const item = (id: number, position: number, anchor: Anchor, label = '', note = ''): CollectionItem => ({ id, collectionId: 1, anchor, label, note, position, addedAt: 0 });
const heading = (id: number, position: number, title: string): ListHeading => ({ id, collectionId: 1, title, position, createdAt: 0 });
const work: Anchor = { type: 'work', workSlug: 'catechesis', lang: 'pl', blockId: 4, charStart: 0, charEnd: 10 };
const label = (a: Anchor) => (a.type === 'bible' ? `ref:${a.canonFrom}` : `work:${a.workSlug}`);

const items = [item(1, 1, bible(43_001_001, 43_001_003), 'Prolog', 'Logos'), item(2, 3, bible(43_002_001)), item(3, 4, work, '', 'Zitat')];
const heads = [heading(10, 0, 'Anfang'), heading(11, 2, 'Zeichen')];

describe('buildRows', () => {
  it('follows the stored order and appends rows it does not know by position', () => {
    const rows = buildRows(items, heads, [
      { kind: 'heading', id: 10 },
      { kind: 'item', id: 1 },
    ]);
    expect(rows.map((r) => r.key)).toEqual(['h10', 'i1', 'h11', 'i2', 'i3']);
  });

  it('without an order sorts by position, headings first at the same position', () => {
    const rows = buildRows([item(1, 0, bible(1_001_001))], [heading(5, 0, 'H')], null);
    expect(rows.map((r) => r.key)).toEqual(['h5', 'i1']);
  });

  it('ignores ids of the order that no longer exist', () => {
    expect(buildRows(items, [], [{ kind: 'item', id: 99 }]).map((r) => r.key)).toEqual(['i1', 'i2', 'i3']);
  });
});

describe('moves', () => {
  const rows = buildRows(items, heads, null);
  it('drag moves one row and keeps the rest', () => {
    expect(moveRows(rows, 0, 2)).toEqual([
      { kind: 'item', id: 1 },
      { kind: 'heading', id: 11 },
      { kind: 'heading', id: 10 },
      { kind: 'item', id: 2 },
      { kind: 'item', id: 3 },
    ]);
  });
  it('keyboard: Alt+arrows one place, Home/End to the ends, nothing beyond', () => {
    expect(keyMove('ArrowUp', 2, 5)).toBe(1);
    expect(keyMove('ArrowDown', 2, 5)).toBe(3);
    expect(keyMove('Home', 2, 5)).toBe(0);
    expect(keyMove('End', 2, 5)).toBe(4);
    expect(keyMove('ArrowUp', 0, 5)).toBeNull();
    expect(keyMove('ArrowDown', 4, 5)).toBeNull();
    expect(keyMove('x', 2, 5)).toBeNull();
  });
});

describe('renderListText', () => {
  const rows = buildRows(items, heads, null);
  const texts = new Map<number, ItemText>([
    [1, { ref: 'Joh 1,1-3', text: 'Im Anfang war das Wort' }],
    [2, { ref: 'Joh 2,1', text: 'Und am dritten Tage' }],
    [3, { ref: 'Katechismus', text: '' }],
  ]);

  it('writes title, headings, text, remark and note', () => {
    const out = renderListText('Johannes', rows, texts, { headings: true, notes: true, text: true });
    expect(out.plain).toBe(
      ['Johannes', '', 'ANFANG', '', 'Joh 1,1-3 Im Anfang war das Wort', '    Prolog', '    Logos', '', 'ZEICHEN', '', 'Joh 2,1 Und am dritten Tage', 'Katechismus', '    Zitat', ''].join('\n'),
    );
    expect(out.html).toContain('<h3>Anfang</h3>');
    expect(out.html).toContain('<strong>Joh 1,1-3</strong> Im Anfang war das Wort');
  });

  it('leaves out what is switched off and escapes HTML', () => {
    const out = renderListText('<b>', rows, texts, { headings: false, notes: false, text: false });
    expect(out.plain).toBe('<b>\n\nJoh 1,1-3\nJoh 2,1\nKatechismus\n');
    expect(out.html).toContain('&lt;b&gt;');
    expect(out.html).not.toContain('Logos');
  });

  it('asks text only for Bible entries', () => {
    expect(bibleRanges(rows)).toEqual([
      { id: 1, from: 43_001_001, to: 43_001_003 },
      { id: 2, from: 43_002_001, to: 43_002_001 },
    ]);
  });
});

describe('documents', () => {
  const rows = buildRows(items, heads, null);
  it('sermon: headings are points, entries passages, notes sub-notes, work passages illustrations', () => {
    const doc = sermonFromRows(rows, 'LUT1912', 'de', label);
    expect(doc.passage).toEqual({ canonFrom: 43_001_001, canonTo: 43_001_003 });
    expect(doc.items.map((i) => [i.kind, i.level, i.text])).toEqual([
      ['point', 0, 'Anfang'],
      ['passage', 1, 'Prolog'],
      ['note', 2, 'Logos'],
      ['point', 0, 'Zeichen'],
      ['passage', 1, ''],
      ['illustration', 1, 'work:catechesis'],
      ['note', 2, 'Zitat'],
    ]);
    expect(new Set(doc.items.map((i) => i.id)).size).toBe(doc.items.length);
  });

  it('study: a section per heading, questions per passage, work passages as quotes', () => {
    const doc = studyFromRows('Johannes', rows, 'KJV', 'en', label)!;
    expect(doc.passage).toEqual({ canonFrom: 43_001_001, canonTo: 43_001_003 });
    expect(doc.sections.map((s) => [s.title, s.questions.map((q) => [q.text, q.answer])])).toEqual([
      ['Anfang', [['ref:43001001 – Prolog', 'Logos']]],
      ['Zeichen', [['ref:43002001', '']]],
    ]);
    expect(doc.quotes).toEqual([{ anchor: work, label: 'work:catechesis', note: 'Zitat' }]);
    expect(studyFromRows('Nur Werke', buildRows([item(3, 0, work)], [], null), 'KJV', 'en', label)).toBeNull();
  });

  it('book: heading blocks, a Bible block per passage, notes as text when wanted', () => {
    const blocks = bookBlocksFromRows('Johannes', rows, 'KJV', true);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'heading', 'bible', 'text', 'heading', 'bible', 'quote']);
    expect(bookBlocksFromRows('Johannes', rows, 'KJV', false).some((b) => b.kind === 'text')).toBe(false);
  });
});
