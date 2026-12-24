/**
 * Package S4 acceptance 1, 6 and 7 (docs/livestream/PLAN.md §13.5): a sermon, a note document and a
 * book-builder project as run-sheet entries; personal-book passages (O10). The entries also pass
 * the show's cleaners unchanged (they travel through `sendToLive` and the receiver).
 */
import { describe, expect, it } from 'vitest';
import { parseSermon, type SermonDoc, type SermonItem } from '../../../panels/sermon/model';
import { addCue, buildRunSheet, type RunSheet } from '../../../panels/sermon/runsheet';
import type { BlockData } from '../../../ipc/bookbuilder';
import type { DocJson } from '../../../ipc/user';
import { cleanRunItem, MAX_RUN_ITEMS, type RunItem } from '../../scene/model';
import { bookEntries, bookText, PERSONAL_PASSAGE_CHARS, personalPassageEntry } from './book';
import { bookDocId, noteDocId, OUTLINE_CUE, RECAP_CUE, sermonDocId } from './ids';
import { noteEntries } from './note';
import { sermonEntries } from './sermon';

const ids = () => {
  let n = 0;
  return () => `e${++n}`;
};
const item = (id: string, kind: SermonItem['kind'], level: number, text: string, extra: Partial<SermonItem> = {}): SermonItem => ({ id, kind, level, text, refs: [], ...extra });
const R = (from: number, to = from) => ({ canonFrom: from, canonTo: to });
const ROM_5_8 = 45_005_008;
const JOHN_3_16 = 43_003_016;
const t = (k: string) => ({ 'runsheet.kind.song': 'Lied', 'runsheet.kind.announcement': 'Abkündigung', 'runsheet.kind.illustration': 'Beispiel', 'runsheet.kind.reading': 'Lesung', 'runsheet.kind.prayer': 'Gebet' })[k] ?? k;
const pairs = (e: RunItem) => (e.kind === 'verse' ? e.ranges : null);

/** Five main points with chips and two typed references, a reading, a song and an announcement. */
function sermon(): { doc: SermonDoc; sheet: RunSheet } {
  const doc = parseSermon({
    type: 'sermon',
    passage: R(45_005_001, 45_005_011),
    version: 'LUT1912',
    lang: 'de',
    items: [
      item('a', 'point', 0, 'Gottes Liebe', { refs: [R(JOHN_3_16)] }),
      item('a1', 'point', 1, 'Er liebt uns, als wir noch Sünder waren (Röm 5,8), wie Joh 3,16 sagt.'),
      item('a2', 'note', 1, 'Langsam sprechen. Röm 12,1 nicht lesen.'),
      item('b', 'point', 0, 'Unsere Antwort', { refs: [R(45_012_001, 45_012_002), R(JOHN_3_16)] }),
      item('c', 'point', 0, 'Glaube'),
      item('d', 'point', 0, 'Hoffnung', { refs: [R(45_008_024)] }),
      item('ill', 'illustration', 0, 'Ein Vater wartet am Tor.\nJeden Abend.'),
      item('e', 'point', 0, 'Liebe'),
    ],
  })!;
  let sheet = buildRunSheet(doc, 130, new Map(), 'de', ids());
  sheet = addCue(sheet, -1, 'song', 'Großer Gott', () => 'song1').sheet;
  sheet = addCue(sheet, sheet.cues.length - 1, 'announcement', 'Termine', () => 'ann1').sheet;
  sheet = { ...sheet, cues: sheet.cues.map((c) => (c.id === 'song1' ? { ...c, notes: 'EG 331, alle Strophen' } : c)) };
  return { doc, sheet };
}

describe('a sermon on air', () => {
  const { doc, sheet } = sermon();
  const entries = sermonEntries(doc, sheet, { docId: 12, title: 'Predigt zu Röm 5', edition: 'LUT1912', t, newId: ids() });
  const byCue = (cueId: string) => entries.filter((e) => e.group?.cueId === cueId);

  it('makes one group per cue, between an outline and a recap', () => {
    const cueIds = [...new Set(entries.map((e) => e.group!.cueId))];
    expect(cueIds).toEqual([OUTLINE_CUE, ...sheet.cues.map((c) => c.id), RECAP_CUE]);
    expect(entries.every((e) => e.group?.docId === sermonDocId(12) && e.group.title === 'Predigt zu Röm 5')).toBe(true);
    // Numbers as the sermon editor shows them (the illustration at level 0 counts there too).
    expect(entries[0]).toMatchObject({ kind: 'outline', points: ['I. Gottes Liebe', 'II. Unsere Antwort', 'III. Glaube', 'IV. Hoffnung', 'VI. Liebe'], active: null });
    expect(entries.at(-1)).toMatchObject({ kind: 'outline', group: { cueId: RECAP_CUE } });
    // Planned lengths travel for the presenter's run clock.
    for (const c of sheet.cues) expect(byCue(c.id)[0]!.group!.plannedS).toBe(c.plannedS);
  });

  it("puts a point's passages under it in speaking order, typed references included, each once", () => {
    const first = sheet.cues.find((c) => c.src === 'a')!;
    const group = byCue(first.id);
    expect(group[0]).toMatchObject({ kind: 'point', number: 'I.', title: 'Gottes Liebe' });
    // Chip of the point, then "Röm 5,8" typed in the sub-point; "Joh 3,16" (typed again) only once;
    // Röm 12,1 stands in a note to self, which is not spoken.
    expect(group.slice(1).map(pairs)).toEqual([[[JOHN_3_16, JOHN_3_16]], [[ROM_5_8, ROM_5_8]]]);
    expect(group[0]!.notes).toBe('Langsam sprechen. Röm 12,1 nicht lesen.');
    const second = byCue(sheet.cues.find((c) => c.src === 'b')!.id);
    expect(second.map((e) => e.kind)).toEqual(['point', 'verse', 'verse']);
    expect(pairs(second[1]!)).toEqual([[45_012_001, 45_012_002]]);
  });

  it('shows the reading as verses, the song and the announcement as title lower thirds, the illustration as text', () => {
    const reading = byCue(sheet.cues.find((c) => c.kind === 'reading')!.id);
    expect(reading).toEqual([expect.objectContaining({ kind: 'verse', ranges: [[45_005_001, 45_005_011]], edition: 'LUT1912' })]);
    expect(byCue('song1')).toEqual([expect.objectContaining({ kind: 'point', number: 'Lied', title: 'Großer Gott', notes: 'EG 331, alle Strophen' })]);
    expect(byCue('ann1')).toEqual([expect.objectContaining({ kind: 'point', number: 'Abkündigung', title: 'Termine' })]);
    const ill = byCue(sheet.cues.find((c) => c.kind === 'illustration')!.id);
    expect(ill).toEqual([expect.objectContaining({ kind: 'text', title: 'Beispiel', text: 'Ein Vater wartet am Tor.\nJeden Abend.', source: '' })]);
  });

  it('holds only own text and references, and passes the show cleaners unchanged', () => {
    for (const e of entries) expect(cleanRunItem(e)).toEqual(e);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it('stays within the run sheet, keeping the recap', () => {
    const many = parseSermon({ ...doc, items: Array.from({ length: 150 }, (_, i) => item(`p${i}`, 'point', 0, `Punkt ${i}`, { refs: [R(JOHN_3_16 + i)] })) })!;
    const out = sermonEntries(many, buildRunSheet(many, 130, new Map(), 'de', ids()), { docId: 1, title: 'Lang', edition: 'KJV', t });
    expect(out).toHaveLength(MAX_RUN_ITEMS);
    expect(out.at(-1)!.group!.cueId).toBe(RECAP_CUE);
    expect(out[0]).toMatchObject({ kind: 'outline' });
    expect((out[0] as { points: string[] }).points).toHaveLength(40);
  });
});

const text = (s: string, marks?: unknown[]) => ({ type: 'text', text: s, ...(marks ? { marks } : {}) });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const heading = (s: string) => ({ type: 'heading', attrs: { level: 1 }, content: [text(s)] });
const WORKS = [{ id: 7, slug: 'servatore', lang: 'la', title: 'De Jesu Christo servatore', author: 'Faustus Socinus' }];

describe('a note document on air', () => {
  const doc: DocJson = {
    type: 'doc',
    content: [
      para(text('Einleitung, siehe '), text('Röm 5,8', [{ type: 'passageLink', attrs: { from: ROM_5_8, to: ROM_5_8, auto: true } }])),
      { type: 'heading', attrs: { level: 1 }, content: [text('Gott ist'), { type: 'hardBreak' }, text('Liebe')] },
      { type: 'verseEmbed', attrs: { anchor: { type: 'bible', version: 'KJV', canonFrom: JOHN_3_16, canonTo: JOHN_3_16 }, text: 'For God so loved the world' } },
      heading('Der Retter'),
      { type: 'verseEmbed', attrs: { anchor: { type: 'work', workSlug: 'servatore', lang: 'la', blockId: 42, charStart: 10, charEnd: 220 }, text: null } },
      { type: 'verseEmbed', attrs: { anchor: { type: 'bible', canonFrom: 43_001_001, canonTo: 43_001_003 }, text: null } },
      heading('Streitfrage'),
      { type: 'dossierEmbed', attrs: { dossierId: 'joh-1-1', lang: 'de' } },
      { type: 'verseEmbed', attrs: { anchor: { type: 'work', workSlug: 'unknown', lang: 'la', blockId: 1, charStart: 0, charEnd: 5 }, text: null } },
    ],
  };
  const entries = noteEntries(doc, { docId: noteDocId(3), title: 'Notiz', edition: 'LUT1912', works: WORKS, lang: 'de', newId: ids() });
  const of = (kind: RunItem['kind']) => entries.filter((e) => e.kind === kind);

  it('gives 3 points, 3 verse entries, 1 quote reference and 1 dossier entry (acceptance 6)', () => {
    expect(of('point').map((e) => (e as { title: string }).title)).toEqual(['Gott ist Liebe', 'Der Retter', 'Streitfrage']);
    expect(of('verse').map((e) => [pairs(e), (e as { edition: string }).edition])).toEqual([
      [[[ROM_5_8, ROM_5_8]], 'LUT1912'],
      [[[JOHN_3_16, JOHN_3_16]], 'KJV'],
      [[[43_001_001, 43_001_003]], 'LUT1912'],
    ]);
    expect(of('quote')).toEqual([{ id: expect.any(String), kind: 'quote', workId: 7, blockId: 42, start: 10, end: 220, author: 'Faustus Socinus', work: 'De Jesu Christo servatore', group: expect.anything() }]);
    expect(of('dossier')).toEqual([expect.objectContaining({ kind: 'dossier', dossierId: 'joh-1-1', reference: 'Joh 1,1' })]);
    // The quote carries no text: nothing of the work travels.
    expect(JSON.stringify(of('quote'))).not.toMatch(/"text"/);
  });

  it('groups by heading (before the first: top) with outline and recap', () => {
    expect(entries.map((e) => e.group!.cueId)).toEqual([OUTLINE_CUE, 'top', 'h1', 'h1', 'h2', 'h2', 'h2', 'h3', 'h3', RECAP_CUE]);
    expect(entries.every((e) => cleanRunItem(e) !== null)).toBe(true);
  });
});

describe('a book-builder project on air', () => {
  const blocks: BlockData[] = [
    { kind: 'heading', text: 'Teil 1', level: 1 },
    { kind: 'text', text: 'Ein **wichtiger** Gedanke.\n- erstens\n- zweitens' },
    { kind: 'bible', passages: [{ from: JOHN_3_16, to: 43_003_018 }], versions: ['KJV', 'LUT1912'], layout: 'sequential', verseNumbers: true },
    { kind: 'pageBreak' },
    { kind: 'heading', text: 'Teil 2', level: 2 },
    { kind: 'quote', anchor: { type: 'work', workSlug: 'servatore', lang: 'la', blockId: 9, charStart: 0, charEnd: 600 }, note: '' },
  ];

  it('maps headings, own text, passages and quotes like a note (acceptance 7)', () => {
    const entries = bookEntries(blocks, { docId: bookDocId(5), title: 'Mein Buch', edition: 'LUT1912', works: WORKS, lang: 'de', newId: ids() });
    expect(entries.map((e) => [e.kind, e.group!.cueId])).toEqual([
      ['outline', OUTLINE_CUE],
      ['point', 'h1'],
      ['text', 'h1'],
      ['verse', 'h1'],
      ['point', 'h2'],
      ['quote', 'h2'],
      ['outline', RECAP_CUE],
    ]);
    expect(entries[2]).toMatchObject({ text: 'Ein wichtiger Gedanke.\nerstens\nzweitens' });
    expect(entries[3]).toMatchObject({ ranges: [[JOHN_3_16, 43_003_018]], edition: 'KJV' });
    expect(entries[5]).toMatchObject({ workId: 7, blockId: 9, start: 0, end: 600 });
    expect(entries.every((e) => e.group!.docId === 'book:5')).toBe(true);
  });

  it('strips the Markdown subset of own text', () => {
    expect(bookText('**a** and *b*\n1. one')).toBe('a and b\none');
  });
});

describe('a personal-book passage on air (O10)', () => {
  it('becomes one text card with title and author, cut to 1,200 characters', () => {
    const made = personalPassageEntry({ title: 'Mein Buch', author: 'A. Autor', text: 'Ein Satz.  \n\n\n\nNoch einer.' }, () => 'x')!;
    expect(made).toEqual({ entry: { id: 'x', kind: 'text', title: 'Mein Buch', text: 'Ein Satz.\n\nNoch einer.', source: 'A. Autor: Mein Buch' }, cut: false });
    const long = personalPassageEntry({ title: 'datei.pdf', author: null, text: 'Wort '.repeat(400) })!;
    expect(long.cut).toBe(true);
    expect(Array.from(long.entry.text).length).toBeLessThanOrEqual(PERSONAL_PASSAGE_CHARS);
    expect(long.entry.text.endsWith('Wort …')).toBe(true);
    expect(long.entry.source).toBe('datei.pdf');
    expect(cleanRunItem(long.entry)).toEqual(long.entry);
    expect(personalPassageEntry({ title: 'x', author: null, text: '   ' })).toBeNull();
  });
});
