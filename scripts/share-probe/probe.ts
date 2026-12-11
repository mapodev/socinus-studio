/**
 * Dev tool: renders sample cards and verse images in all styles and formats and POSTs the PNGs to a
 * local receiver (`?out=http://localhost:<port>`). Open via the Vite dev server:
 * `/scripts/share-probe/index.html?out=...`. Not part of the app bundle.
 */
import '../../src/theme/fonts.css';
import { CARD_STYLES, SHARE_FORMATS, type ShareFormat } from '../../src/share/cardTheme';
import { IMAGE_TEMPLATES } from '../../src/share/imageTheme';
import { cardFits } from '../../src/share/layout';
import { passageReference, verseSegments, type BookNames, type PassageVerse } from '../../src/share/passage';
import { bibleQuote, cardTextOf, editionInfo, wordQuote, workQuote, type Quote } from '../../src/share/quote';
import { renderCard } from '../../src/share/renderCard';
import { renderVerseImage } from '../../src/share/renderImage';

const out = new URLSearchParams(location.search).get('out') ?? '';
const log = document.getElementById('log') as HTMLElement;

const JOHN: BookNames = { nameDe: 'Johannes', nameEn: 'John', abbrDe: 'Joh', abbrEn: 'John', nameLocal: null };
const GEN: BookNames = { nameDe: '1. Mose', nameEn: 'Genesis', abbrDe: '1Mo', abbrEn: 'Gen', nameLocal: null };
const v = (book: number, chapter: number, verse: number, text: string): PassageVerse => ({ book, chapter, verse, text });

const john = [
  v(43, 3, 16, 'Denn so hat Gott die Welt geliebt, dass er seinen eingeborenen Sohn gab, damit alle, die an ihn glauben, nicht verloren werden, sondern das ewige Leben haben.'),
  v(43, 3, 17, 'Denn Gott hat seinen Sohn nicht in die Welt gesandt, dass er die Welt richte, sondern dass die Welt durch ihn gerettet werde.'),
  v(43, 3, 19, 'Das ist aber das Gericht, dass das Licht in die Welt gekommen ist, und die Menschen liebten die Finsternis mehr als das Licht.'),
];
const john1 = [john[0] as PassageVerse];
const gen = [v(1, 1, 1, 'בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃')];
const long = Array.from({ length: 6 }, (_, i) => v(43, 1, i + 1, john[i % 3]?.text ?? '')).concat([]);

const lut = editionInfo('LUT1912', 'Luther', 'de');
const quotes: Record<string, Quote> = {
  verse1: bibleQuote({ names: JOHN, verses: john1, edition: lut, lang: 'de' }),
  verses3: bibleQuote({ names: JOHN, verses: john, edition: lut, lang: 'de' }),
  hebrew: bibleQuote({ names: GEN, verses: gen, edition: editionInfo('LUT1912', 'x', 'en'), lang: 'de' }),
  long: bibleQuote({ names: JOHN, verses: long, edition: lut, lang: 'de' }),
  work: workQuote(
    {
      author: 'Fausto Sozzini',
      title: 'Über Jesus Christus den Retter',
      section: 'Erstes Buch, Kapitel 1',
      lang: 'de',
    },
    'Die Heilige Schrift lehrt uns, dass Jesus Christus, der Sohn Gottes, von Gott gesandt wurde, um uns zu retten. […] Er ist der Mittler zwischen Gott und den Menschen, der Mensch Christus Jesus, der sich selbst als Lösegeld für alle gegeben hat.',
    false,
  ),
  word: wordQuote({
    lang: 'de',
    testament: 'NT',
    strong: 26,
    lemma: 'ἀγάπη',
    translit: 'agapē',
    gloss: 'Liebe',
    definition: 'Liebe, Zuneigung, Wohlwollen; in der Bibel besonders die Liebe Gottes zu den Menschen und der Menschen zueinander.',
    surface: 'ἀγάπην',
    morph: 'Substantiv, Akkusativ, Singular, feminin',
    reference: 'Johannes 3,16',
    sources: ["Strong's Dictionary", 'deutsche Erklärung maschinell übersetzt'],
  }),
};

async function post(name: string, canvas: HTMLCanvasElement): Promise<void> {
  const blob: Blob = await new Promise((res) => canvas.toBlob((b) => res(b as Blob), 'image/png'));
  await fetch(`${out}/${name}.png`, { method: 'POST', body: blob });
}

const jobs: [string, () => Promise<{ canvas: HTMLCanvasElement; fitted: boolean }>][] = [];
const add = (name: string, q: Quote, style: (typeof CARD_STYLES)[number], f: ShareFormat, brand = 'Socinus Studio') =>
  jobs.push([`card-${name}-${style}-${f}`, async () => (cardFits(f, cardTextOf(q)) ? renderCard(cardTextOf(q), style, f, brand) : Promise.reject(new Error('does not fit')))]);
for (const style of CARD_STYLES) for (const f of SHARE_FORMATS) add('verses3', quotes.verses3 as Quote, style, f);
for (const f of SHARE_FORMATS) {
  add('verse1', quotes.verse1 as Quote, 'paper', f);
  add('hebrew', quotes.hebrew as Quote, 'ink', f, 'Socinus Studio');
  add('work', quotes.work as Quote, 'carmine', f);
  add('word', quotes.word as Quote, 'ultramarine', f);
  add('long', quotes.long as Quote, 'paper', f);
}

const segs3 = verseSegments(john);
const imageContent = { segments: segs3, reference: passageReference(JOHN, john, 'de'), edition: 'Lutherbibel 1912' };
for (const t of IMAGE_TEMPLATES)
  for (const f of SHARE_FORMATS)
    jobs.push([`image-3verses-${t.id}-${f}`, () => renderVerseImage(imageContent, t, f, { numbers: true, hint: true, brand: 'Socinus Studio' })]);
const one = { segments: verseSegments(john1), reference: 'Johannes 3,16', edition: 'Lutherbibel 1912' };
for (const f of SHARE_FORMATS) {
  jobs.push([`image-1verse-night-${f}`, () => renderVerseImage(one, IMAGE_TEMPLATES[3] as (typeof IMAGE_TEMPLATES)[number], f, { numbers: false, hint: true, brand: 'Socinus Studio' })]);
  jobs.push([`image-1verse-dusk-${f}`, () => renderVerseImage(one, IMAGE_TEMPLATES[4] as (typeof IMAGE_TEMPLATES)[number], f, { numbers: false, hint: false, brand: 'Socinus Studio' })]);
}

const lines: string[] = [];
for (const [name, job] of jobs) {
  try {
    const r = await job();
    await post(name, r.canvas);
    lines.push(`${name} fitted=${r.fitted}`);
  } catch (e) {
    lines.push(`${name} FAILED ${String(e)}`);
  }
}
log.textContent = `done\n${lines.join('\n')}`;
document.title = 'done';
