import { describe, expect, it } from 'vitest';
import {
  applyGrant,
  deckForStorage,
  duplicateSlide,
  exportSources,
  formatRange,
  isReferenceLine,
  moveSlide,
  needsText,
  newDeck,
  outlineQueries,
  parseDeck,
  parseOutline,
  parseCanonRanges,
  parsePassages,
  plainMeaning,
  quoteSlide,
  removeSlide,
  slidesFromOutline,
  slidesFromPassage,
  slidesFromPassages,
  splitLongText,
  textEditable,
  updateSlide,
  verseTextForPart,
  versesInRange,
  wordSlide,
  MAX_SLIDE_CHARS,
  type PassageInput,
  type Slide,
  type VerseSlide,
} from './deck';
import { parsePolishReferences } from '../../core/bibleref';

function ids(): () => string {
  let n = 0;
  return () => `s${++n}`;
}

const LABELS = { outline: 'Gliederung' };

const ROM_8_28 = 'Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen, denen, die nach dem Vorsatz berufen sind.';
const LONG =
  'Denn ich bin gewiß, daß weder Tod noch Leben, weder Engel noch Fürstentümer noch Gewalten, weder Gegenwärtiges noch Zukünftiges, ' +
  'weder Hohes noch Tiefes noch keine andere Kreatur mag uns scheiden von der Liebe Gottes. Sie ist in Christo Jesu, unserm Herrn. ' +
  'Das ist ein zweiter Satz, der die Länge über die Grenze hebt; und noch ein Satzteil, damit es sicher zwei Folien werden.';

function passage(overrides: Partial<PassageInput> = {}): PassageInput {
  return {
    range: { book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 8, verseTo: 30 },
    lang: 'de',
    version: 'LUT1912',
    edition: 'Lutherbibel 1912',
    protected: false,
    verses: [
      { chapter: 8, verse: 28, canonId: 45008028, text: ROM_8_28 },
      { chapter: 8, verse: 29, canonId: 45008029, text: LONG },
      { chapter: 8, verse: 30, canonId: 45008030, text: 'Welche er aber verordnet hat, die hat er auch berufen.' },
    ],
    ...overrides,
  };
}

describe('splitLongText', () => {
  it('keeps short text whole and normalises spaces', () => {
    expect(splitLongText('  Am  Anfang war das Wort. ')).toEqual(['Am Anfang war das Wort.']);
    expect(splitLongText('')).toEqual([]);
  });

  it('splits at sentence boundaries into balanced parts within the limit', () => {
    const parts = splitLongText(LONG);
    expect(parts.length).toBe(2);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(MAX_SLIDE_CHARS);
    expect(parts[0]).toMatch(/Gottes\.$|Herrn\.$/);
    expect(parts.join(' ')).toBe(LONG);
  });

  it('falls back to clauses and finally words', () => {
    const clauses = Array.from({ length: 12 }, (_, i) => `Satzteil Nummer ${i} ohne Punkt`).join(', ');
    const parts = splitLongText(clauses, 100);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(100);
    expect(parts.join(' ')).toBe(clauses);
    const words = Array.from({ length: 60 }, () => 'Wort').join(' ');
    const wordParts = splitLongText(words, 50);
    for (const p of wordParts) expect(p.length).toBeLessThanOrEqual(50);
    expect(wordParts.join(' ')).toBe(words);
  });
});

describe('passages', () => {
  it('parses single, chapter, cross-chapter and multiple passages', () => {
    expect(parsePassages('Röm 8,28–39', 'de', 'de')).toEqual([{ book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 8, verseTo: 39 }]);
    expect(parsePassages('Ps 23', 'de', 'de')).toEqual([{ book: 19, chapterFrom: 23, verseFrom: 1, chapterTo: 23, verseTo: 999 }]);
    // Polish short forms (QA 0.4.0 round 4): „Rz“ = Romans, „J“ = John, „Dz“ = Acts.
    expect(parsePassages('Rz 8,28–39', 'de', 'de')).toEqual([{ book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 8, verseTo: 39 }]);
    expect(parsePassages('J 3,16; Ps 23', 'de', 'pl')[0]).toEqual({ book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 });
    expect(parsePassages('J 3,16; Dz 2', 'de', 'de')).toEqual([
      { book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 },
      { book: 44, chapterFrom: 2, verseFrom: 1, chapterTo: 2, verseTo: 999 },
    ]);
    expect(parsePassages('Röm 8,28–9,5', 'de', 'de')).toEqual([{ book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 9, verseTo: 5 }]);
    expect(parsePassages('Joh 3,16; Röm 5,8', 'de', 'de').map((r) => r.book)).toEqual([43, 45]);
    expect(parsePassages('john 3:16', 'de', 'de')[0]?.book).toBe(43);
    expect(parsePassages('Liebe', 'de', 'de')).toEqual([]);
  });

  it('reads Polish forms first only in the Polish UI (review 0.4.0 round 4)', () => {
    const john = { book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 };
    const zeph = { book: 36, chapterFrom: 2, verseFrom: 1, chapterTo: 2, verseTo: 999 };
    // German/English UI: a German/English result is never replaced by a longer Polish reading.
    expect(parsePassages('Joh 3,16; So 2', 'de', 'de')).toEqual([john]);
    expect(parsePassages('John 3:16; So 2', 'en', 'en')).toEqual([john]);
    expect(parseCanonRanges('Joh 3,16; So 2', 'de', 'de')).toEqual([{ from: 43003016, to: 43003016 }]);
    expect(parsePassages('J 3,16; Ps 23', 'de', 'de').map((r) => r.book)).toEqual([19]);
    // … only when the tables find nothing at all.
    expect(parsePassages('J 3,16; Dz 2', 'en', 'en').map((r) => r.book)).toEqual([43, 44]);
    // Polish UI: „So“ is Zephaniah.
    expect(parsePassages('Joh 3,16; So 2', 'de', 'pl')).toEqual([john, zeph]);
    expect(parseCanonRanges('J 3,16; So 2', 'de', 'pl')).toEqual([{ from: 43003016, to: 43003016 }, { from: 36002000, to: 36002999 }]);
    expect(parsePassages('Rz 8,28–39', 'de', 'pl').map((r) => r.book)).toEqual([45]);
    // A Polish input that is not understood still falls back to the German table.
    expect(parsePassages('Röm 8,28', 'de', 'pl').map((r) => r.book)).toEqual([45]);
  });

  it('takes no guess for an ambiguous Polish part', () => {
    expect(parsePolishReferences('Ph 1')).toEqual([]);
    expect(parsePolishReferences('J 3,16; Ph 1')).toEqual([]);
    expect(parsePolishReferences('J 3,16; Rz 8').map((r) => r.book)).toEqual([43, 45]);
  });

  it('formats ranges with en dash', () => {
    expect(formatRange({ book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 8, verseTo: 39 }, 'de', 'long')).toBe('Römer 8,28–39');
    expect(formatRange({ book: 19, chapterFrom: 23, verseFrom: 1, chapterTo: 23, verseTo: 999 }, 'de', 'long')).toBe('Psalm 23');
  });

  it('filters verses of the range and drops empty ones', () => {
    const all = [
      { chapter: 8, verse: 27, canonId: 1, text: 'a' },
      { chapter: 8, verse: 28, canonId: 2, text: 'b' },
      { chapter: 9, verse: 1, canonId: 3, text: '' },
      { chapter: 9, verse: 2, canonId: 4, text: 'c' },
      { chapter: 9, verse: 6, canonId: 5, text: 'd' },
    ];
    const r = versesInRange(all, { book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 9, verseTo: 5 });
    expect(r.map((v) => v.canonId)).toEqual([2, 4]);
  });

  it('builds title slide and one slide per verse, long verses split with parts', () => {
    const slides = slidesFromPassage(passage(), LABELS, ids());
    expect(slides[0]).toMatchObject({ kind: 'title', title: 'Römer 8,28–30', subtitle: 'Lutherbibel 1912' });
    const verses = slides.filter((s): s is VerseSlide => s.kind === 'verse');
    expect(verses.map((v) => v.verseLabel)).toEqual(['28', '29', '29', '30']);
    expect(verses[0]).toMatchObject({ reference: 'Röm 8,28', part: null, source: { version: 'LUT1912', canonIds: [45008028], book: 45, chapter: 8, verse: 28 } });
    expect(verses[1]?.part).toEqual({ index: 1, count: 2 });
    expect(verses[2]?.part).toEqual({ index: 2, count: 2 });
    expect(new Set(slides.map((s) => s.id)).size).toBe(slides.length);
  });

  it('labels verses with chapter across chapters', () => {
    const p = passage({
      range: { book: 45, chapterFrom: 8, verseFrom: 39, chapterTo: 9, verseTo: 1 },
      verses: [
        { chapter: 8, verse: 39, canonId: 45008039, text: 'a' },
        { chapter: 9, verse: 1, canonId: 45009001, text: 'b' },
      ],
    });
    const labels = slidesFromPassage(p, LABELS, ids()).flatMap((s) => (s.kind === 'verse' ? [s.verseLabel] : []));
    expect(labels).toEqual(['8,39', '9,1']);
  });

  it('turns two or more section headings into outline slides', () => {
    const p = passage({
      headings: [
        { chapter: 8, verse: 28, level: 1, text: 'Gottes Vorsatz' },
        { chapter: 8, verse: 30, level: 1, text: 'Die Berufenen' },
        { chapter: 8, verse: 30, level: 2, text: 'Unterpunkt' },
      ],
    });
    const slides = slidesFromPassage(p, LABELS, ids());
    expect(slides.map((s) => s.kind)).toEqual(['title', 'outline', 'outline', 'verse', 'verse', 'verse', 'outline', 'verse']);
    expect(slides[1]).toMatchObject({ items: ['Gottes Vorsatz', 'Die Berufenen'], active: null });
    expect(slides[2]).toMatchObject({ active: 0 });
    expect(slides[6]).toMatchObject({ active: 1 });
  });

  it('builds one title for several passages', () => {
    const a = passage();
    const b = passage({
      range: { book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 },
      verses: [{ chapter: 3, verse: 16, canonId: 43003016, text: 'Also hat Gott die Welt geliebt.' }],
    });
    const slides = slidesFromPassages([a, b], LABELS, ids());
    expect(slides[0]).toMatchObject({ kind: 'title', title: 'Röm 8,28–30 · Joh 3,16', subtitle: 'Lutherbibel 1912' });
    expect(slides.filter((s) => s.kind === 'title')).toHaveLength(1);
    expect(slides.at(-1)).toMatchObject({ kind: 'verse', reference: 'Joh 3,16' });
  });
});

describe('outline', () => {
  const TEXT = [
    '# Gottes Liebe',
    'Einleitender Gedanke',
    '## Die Liebe des Vaters',
    '- Er hat zuerst geliebt',
    'Joh 3,16',
    '2. Unsere Antwort',
    'Röm 5,8; 1 Joh 4,9-10',
    'Gott ist Liebe (1 Joh 4,8)',
    '1. Kor 13,4',
  ].join('\n');

  it('reads title, headings, points and reference lines', () => {
    const doc = parseOutline(TEXT, 'de');
    expect(doc.title).toBe('Gottes Liebe');
    expect(doc.sections.map((s) => s.heading)).toEqual(['', 'Die Liebe des Vaters', 'Unsere Antwort']);
    expect(doc.sections[1]?.entries).toEqual([
      { kind: 'point', text: 'Er hat zuerst geliebt' },
      { kind: 'passage', query: 'Joh 3,16' },
    ]);
    expect(doc.sections[2]?.entries[1]).toEqual({ kind: 'point', text: 'Gott ist Liebe (1 Joh 4,8)' });
    expect(doc.sections[2]?.entries[2]).toEqual({ kind: 'passage', query: '1. Kor 13,4' });
    expect(outlineQueries(doc)).toEqual(['Joh 3,16', 'Röm 5,8; 1 Joh 4,9-10', '1. Kor 13,4']);
    expect(isReferenceLine('Röm 5,8; 1 Joh 4,9-10', 'de')).toBe(true);
    expect(isReferenceLine('Gott ist Liebe', 'de')).toBe(false);
  });

  it('builds title, overview, section slides and verses', () => {
    const doc = parseOutline(TEXT, 'de');
    const john = passage({
      range: { book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 16 },
      verses: [{ chapter: 3, verse: 16, canonId: 43003016, text: 'Also hat Gott die Welt geliebt.' }],
    });
    const slides = slidesFromOutline(doc, new Map([['Joh 3,16', [john]]]), LABELS, ids());
    expect(slides.map((s) => s.kind)).toEqual(['title', 'outline', 'title', 'outline', 'title', 'verse', 'outline', 'title', 'title', 'title']);
    expect(slides[1]).toMatchObject({ items: ['Die Liebe des Vaters', 'Unsere Antwort'], active: null });
    expect(slides[3]).toMatchObject({ active: 0 });
    expect(slides[6]).toMatchObject({ active: 1 });
    // Unloaded passage stays visible as its reference.
    expect(slides[7]).toMatchObject({ kind: 'title', title: 'Röm 5,8; 1 Joh 4,9-10' });
  });
});

describe('word and quote slides', () => {
  it('builds a word slide with plain, shortened meaning', () => {
    const s = wordSlide({
      testament: 'NT',
      number: 26,
      lemma: 'ἀγάπη',
      translit: 'agapē',
      gloss: 'Liebe',
      definition: '<b>Liebe</b>, Zuneigung; ' + 'sehr lange Erklärung '.repeat(30),
      reference: 'Joh 3,16',
    }, ids());
    expect(s).toMatchObject({ kind: 'word', strong: 'G26', hebrew: false, gloss: 'Liebe' });
    expect(s.meaning.startsWith('Liebe, Zuneigung;')).toBe(true);
    expect(s.meaning.length).toBeLessThanOrEqual(262);
    expect(wordSlide({ testament: 'OT', number: 157, lemma: 'אָהַב', translit: 'ʾāhab', gloss: '', definition: '', reference: '' }).strong).toBe('H157');
    expect(plainMeaning('a &amp; b<br>c')).toBe('a & b c');
    expect(plainMeaning(`${'x'.repeat(30)}; ${'y'.repeat(30)}`, 40)).toBe(`${'x'.repeat(30)} …`);
  });

  it('keeps quote text out of storage and asks for it again', () => {
    const q = { ...quoteSlide({ workId: 7, blockId: 99, start: 0, end: 120 }, 'Fausto Sozzini', 'Über Christus', ids()), text: 'geschützter Text' };
    const guarded: VerseSlide = { ...(slidesFromPassage(passage({ protected: true, version: 'PROTECTED_TEST' }), LABELS, ids())[1] as VerseSlide) };
    const free = slidesFromPassage(passage(), LABELS, ids())[1] as VerseSlide;
    const deck = newDeck('Predigt', [q, guarded, free], 1000, 'deck-a');
    const stored = deckForStorage(deck);
    expect('text' in (stored.slides[0] as object)).toBe(false);
    expect('text' in (stored.slides[1] as object)).toBe(false);
    expect((stored.slides[2] as VerseSlide).text).toBe(ROM_8_28);
    const loaded = parseDeck(JSON.parse(JSON.stringify(stored)));
    expect(loaded?.slides.map(needsText)).toEqual([true, true, false]);
    expect(textEditable(q)).toBe(false);
    expect(textEditable(guarded)).toBe(false);
    expect(textEditable(free)).toBe(true);
  });

  it('restores the text of a split part', () => {
    const parts = splitLongText(LONG);
    expect(verseTextForPart(LONG, { index: 2, count: 2 })).toBe(parts[1]);
    expect(verseTextForPart(ROM_8_28, null)).toBe(ROM_8_28);
  });
});

describe('export guard', () => {
  it('collects only protected sources and filters by the grant', () => {
    const guarded = slidesFromPassage(passage({ protected: true, version: 'PROTECTED_TEST' }), LABELS, ids()).filter((s) => s.kind === 'verse');
    const q = quoteSlide({ workId: 7, blockId: 99, start: null, end: null }, 'A', 'W', ids());
    const free = slidesFromPassage(passage(), LABELS, ids());
    const slides: Slide[] = [...free, ...guarded, q];
    const sources = exportSources(slides);
    expect(sources).toEqual([
      { type: 'bible', version: 'PROTECTED_TEST', canon_ids: [45008028, 45008029, 45008030] },
      { type: 'work', work_id: 7, blocks: [[99, null]] },
    ]);
    const grant = { citationRequired: true, citation: null, citations: [] };
    const kept = applyGrant(slides, { ...grant, sources: [{ type: 'bible', version: 'PROTECTED_TEST', canon_ids: [45008028] }], truncated: true, quotes: [null] });
    expect(kept.length).toBe(free.length + 1);
    expect(applyGrant(slides, { ...grant, sources, truncated: false, quotes: [{ text: 'Zitat', truncated: false }] })).toHaveLength(slides.length);
  });

  it('exports exactly the granted text of each quote, never the text on screen', () => {
    // Two quotes of one section, 1000 characters each: the rule grants the first in full and only a
    // shortened second one (the section limit); a third one is refused.
    const long = 'x'.repeat(1000);
    const a = { ...quoteSlide({ workId: 7, blockId: 1, start: 0, end: 1000 }, 'A', 'W', ids()), text: long };
    const b = { ...quoteSlide({ workId: 7, blockId: 1, start: 1000, end: 2000 }, 'A', 'W', ids()), text: long };
    const c = { ...quoteSlide({ workId: 7, blockId: 2, start: 0, end: 50 }, 'A', 'W', ids()), text: 'y'.repeat(50) };
    const out = applyGrant([a, b, c], {
      sources: [{ type: 'work', work_id: 7, blocks: [[1, [0, 1000]], [1, [1000, 1198]]] }],
      truncated: true,
      citationRequired: true,
      citation: null,
      citations: [],
      quotes: [{ text: long, truncated: false }, { text: `${'x'.repeat(196)} …`, truncated: true }, null],
    });
    expect(out.map((s) => (s.kind === 'quote' ? s.text.length : 0))).toEqual([1000, 198]);
    expect(out.map((s) => s.id)).toEqual([a.id, b.id]);
  });

  it('gives a granted quote without source line the citation of its section', () => {
    const bare = quoteSlide({ workId: 7, blockId: 99, start: 0, end: 40 }, '', '', ids());
    const named = quoteSlide({ workId: 7, blockId: 98, start: 0, end: 40 }, 'Crell', 'Ethica', ids());
    const out = applyGrant([bare, named], {
      sources: [{ type: 'work', work_id: 7, blocks: [[99, [0, 40]], [98, [0, 40]]] }],
      truncated: false,
      citationRequired: true,
      citation: 'Crell, Ethica – I 2',
      citations: [{ type: 'work', workId: 7, sectionId: 3, blockIds: [99, 98], citation: 'Crell, Ethica – I 2' }],
      quotes: [{ text: 'eins', truncated: false }, { text: 'zwei', truncated: false }],
    });
    expect(out.map((s) => (s.kind === 'quote' ? [s.author, s.work] : []))).toEqual([
      ['', 'Crell, Ethica – I 2'],
      ['Crell', 'Ethica'],
    ]);
  });
});

describe('editing', () => {
  const s = (id: string): Slide => ({ id, kind: 'blank', notes: '' });

  it('moves, removes, duplicates and updates', () => {
    const list = [s('a'), s('b'), s('c')];
    expect(moveSlide(list, 0, 2).map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(moveSlide(list, 2, 0).map((x) => x.id)).toEqual(['c', 'a', 'b']);
    expect(moveSlide(list, 5, 0).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(removeSlide(list, 1).map((x) => x.id)).toEqual(['a', 'c']);
    const dup = duplicateSlide(list, 1, () => 'b2');
    expect(dup.map((x) => x.id)).toEqual(['a', 'b', 'b2', 'c']);
    expect(dup[2]).not.toBe(dup[1]);
    const upd = updateSlide([{ id: 't', kind: 'title', notes: '', title: 'A', subtitle: '' }], 't', { title: 'B', notes: 'n' });
    expect(upd[0]).toMatchObject({ title: 'B', notes: 'n', kind: 'title' });
  });

  it('rejects unusable decks and fills defaults', () => {
    expect(parseDeck(null)).toBeNull();
    expect(parseDeck({ id: 'x' })).toBeNull();
    const d = parseDeck({ id: 'x', slides: [{ id: '1', kind: 'blank' }, { id: '2', kind: 'nope' }], style: 'neon' });
    expect(d).toMatchObject({ style: 'paper', format: '16:9', title: '' });
    expect(d?.slides).toHaveLength(1);
    expect(d?.slides[0]?.notes).toBe('');
  });
});
