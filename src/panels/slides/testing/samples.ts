/** Sample slides of every kind from real (free) data, for layout, theme and PDF tests. */
import passages from './passages.json';
import { verseSlides, wordSlide, type PassageInput, type Slide } from '../deck';
import type { GenContext, GenLabels } from '../generators';

export const LABELS = { wordmark: 'Socinus Studio', wordStudy: 'Wortstudie', quotePending: '…' };

export const GEN_LABELS: GenLabels = {
  outline: 'Gliederung',
  crossRefs: 'Querverweise',
  context: 'Kontext',
  readAgain: 'Zum Nachlesen',
  question: 'Die Frage',
  socinians: 'Was die Sozinianer sagen',
  keyWords: 'Schlüsselwörter',
  keyVerses: 'Schlüsselstellen',
  comparison: 'Vergleich',
  renderings: 'Wiedergaben',
  occurrences: '{n}× in {v} Versen',
  search: 'Suche: {q}',
  hits: '{n} Treffer, die ersten {k}',
  dossier: 'Streitstelle',
  topicPath: 'Themenpfad',
  wordStudy: 'Wortstudie',
  guide: 'Stellenführer',
};

export function ctx(maxChars = 280, closingUrl = 'https://socinianism.com/'): GenContext {
  let n = 0;
  return { lang: 'de', labels: GEN_LABELS, maxChars, closingUrl, newId: () => `s${++n}` };
}

type Row = (typeof passages.LUT1912.john3)[number];

function passage(version: string, edition: string, rows: Row[], lang: 'de' | 'en' = 'de', isProtected = false): PassageInput {
  const first = rows[0]!;
  const last = rows.at(-1)!;
  return {
    range: { book: first.book, chapterFrom: first.chapter, verseFrom: first.verse, chapterTo: last.chapter, verseTo: last.verse },
    lang,
    version,
    edition,
    protected: isProtected,
    verses: rows.map((r) => ({ chapter: r.chapter, verse: r.verse, canonId: r.canonId, text: r.text })),
    headings: [],
  };
}

/** John 3:16–21 in the Luther Bible 1912 (real text from the content package). */
export const JOHN3_LUT = passage('LUT1912', passages.LUT1912.title, passages.LUT1912.john3);
export const JOHN3_KJV = passage('KJV', passages.KJV.title, passages.KJV.john3, 'en');
/** Esther 8:9, the longest verse of the Bible (split over several slides). */
export const ESTHER8_9 = passage('LUT1912', passages.LUT1912.title, passages.LUT1912.esther8_9);

export const JOHN3_ROWS = { LUT1912: passages.LUT1912.john3, KJV: passages.KJV.john3 };

/** One slide of every kind (and the long and quiet variants of a verse slide). */
export function sampleSlides(): Slide[] {
  let n = 0;
  const id = () => `x${++n}`;
  const [v16] = verseSlides(JOHN3_LUT, id);
  const quiet = verseSlides({ ...JOHN3_LUT, quiet: true }, id)[1]!;
  const long = verseSlides(ESTHER8_9, id)[0]!;
  const lut = passages.LUT1912.john3;
  const kjv = passages.KJV.john3;
  return [
    { id: id(), kind: 'title', notes: '', title: 'Johannes 3,16–21', subtitle: 'Lutherbibel 1912' },
    { id: id(), kind: 'title', notes: '', title: 'Also hat Gott die Welt geliebt – eine Predigt über das Licht und das Gericht', subtitle: 'Gottesdienst am 2. Advent · Lutherbibel 1912 · King James Version' },
    v16!,
    quiet,
    long,
    { id: id(), kind: 'quote', notes: '', text: lut[4]!.text + ' ' + lut[5]!.text, author: 'Fausto Sozzini', work: 'De Jesu Christo Servatore', quote: { workId: 1, blockId: 1, start: 0, end: 10 } },
    { id: id(), kind: 'quote', notes: '', text: '', author: 'Johannes Crell', work: 'De uno Deo Patre', quote: { workId: 2, blockId: 2, start: null, end: null } },
    {
      id: id(),
      kind: 'compare',
      notes: '',
      reference: 'Joh 3,16',
      columns: [
        { version: 'LUT1912', edition: 'Lutherbibel 1912', text: lut[0]!.text, protected: false, source: { version: 'LUT1912', canonIds: [43003016], book: 43, chapter: 3, verse: 16 } },
        { version: 'KJV', edition: 'King James Version (1769)', text: kjv[0]!.text, protected: false, source: { version: 'KJV', canonIds: [43003016], book: 43, chapter: 3, verse: 16 } },
        { version: 'KJV', edition: 'King James Version (1769)', text: kjv[2]!.text, protected: false, source: { version: 'KJV', canonIds: [43003018], book: 43, chapter: 3, verse: 18 } },
      ],
    },
    wordSlide({ testament: 'NT', number: 26, lemma: 'ἀγάπη', translit: 'agápē', gloss: 'love', definition: '<b>love, goodwill, esteem</b>. Of men\'s love to one another, Jhn.13:35; to God, 1Jn.2:5. Of divine love: God\'s love to men, Rom.5:8.', reference: 'Joh 3,16' }, id),
    wordSlide({ testament: 'OT', number: 157, lemma: 'אָהַב', translit: 'ʼâhab', gloss: 'to love (lover)', definition: 'to love; human love for another; human love for or to God; God\'s love toward man.', reference: '' }, id),
    { id: id(), kind: 'outline', notes: '', title: 'Gliederung', items: ['Die Liebe Gottes', 'Die Sendung des Sohnes', 'Glaube und Gericht', 'Licht und Finsternis', 'Die Wahrheit tun'], active: 2, numbered: true },
    { id: id(), kind: 'outline', notes: '', title: 'Querverweise', items: ['Röm 5,8', '1 Joh 4,9–10', 'Joh 1,4–5', 'Joh 12,46–48'], active: null, numbered: false },
    { id: id(), kind: 'section', notes: '', number: '2', title: 'Glaube und Gericht', subtitle: 'Wer an ihn glaubt, der wird nicht gerichtet.' },
    { id: id(), kind: 'section', notes: '', number: '', title: 'Was die Sozinianer sagen', subtitle: '' },
    { id: id(), kind: 'closing', notes: '', title: 'Zum Nachlesen', subtitle: 'Joh 3,16–21\nRöm 5,8\n1 Joh 4,9–10', url: 'https://socinianism.com/' },
    { id: id(), kind: 'closing', notes: '', title: 'Danke', subtitle: '', url: '' },
    { id: id(), kind: 'blank', notes: '' },
  ];
}
