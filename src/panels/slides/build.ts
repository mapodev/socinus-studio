/**
 * Loads what the pure builders in `deck.ts` need: verses (and section headings) of passages,
 * Strong entries for word slides, and the text of stored protected slides.
 */
import { formatReference, referenceLang, type DisplayLang } from '../../core/bibleref';
import { api, type QuoteText, type VersionInfo, type VerseRow } from '../../ipc/api';
import { useSettings, type WordFocus } from '../../app/store';
import type { UiLang } from '../../app/i18n';
import {
  chaptersOf,
  needsText,
  versesInRange,
  verseTextForPart,
  wordSlide,
  type PassageInput,
  type PassageRange,
  type QuoteSlide,
  type Slide,
  type WordSlide,
} from './deck';

/**
 * Reference language of an edition's verses (slides, Live Studio layers and their labels): the
 * edition's own book forms for German, English and Polish editions ("Joh 3,16", "John 3:16",
 * "J 3,16"), the UI language's for any other edition and for none.
 */
export function refLang(edition: Pick<VersionInfo, 'lang'> | undefined, uiLang: UiLang = useSettings.getState().uiLang): DisplayLang {
  return referenceLang(edition?.lang, uiLang);
}

export async function loadPassage(range: PassageRange, edition: VersionInfo): Promise<PassageInput> {
  const chapters = chaptersOf(range);
  const rows = (await Promise.all(chapters.map((c) => api.getChapter(edition.code, range.book, c)))).flat();
  const verses = versesInRange(
    rows.map((r) => ({ chapter: r.chapter, verse: r.verse, canonId: r.canonId, text: r.text })),
    range,
  );
  const headings = await api.slidesHeadings(edition.code, range.book, range.chapterFrom, range.chapterTo).catch(() => []);
  return {
    range,
    lang: refLang(edition),
    version: edition.code,
    edition: edition.title,
    protected: edition.protected,
    verses,
    headings,
  };
}

export async function loadPassages(ranges: PassageRange[], edition: VersionInfo): Promise<PassageInput[]> {
  const loaded = await Promise.all(ranges.map((r) => loadPassage(r, edition)));
  return loaded.filter((p) => p.verses.length > 0);
}

/** A word slide for the word focused in a link group. */
export async function loadWordSlide(word: WordFocus, uiLang: UiLang): Promise<WordSlide | null> {
  const entry = await api.getStrong(word.testament, word.strong, uiLang);
  if (!entry) return null;
  return wordSlide({
    testament: word.testament,
    number: word.strong,
    lemma: entry.lemma ?? '',
    translit: entry.translit ?? '',
    gloss: entry.gloss?.text ?? '',
    definition: entry.def?.text ?? '',
    reference: word.canonId ? formatReference(word.canonId, word.canonId, uiLang, 'short') : '',
  });
}

/**
 * Fetches the text of slides that were stored without it: work quotes through the export guard
 * (all of them in one `slides_quotes` call), protected verses through the chapter query. Slides
 * that cannot be resolved keep an empty text (the layout shows a placeholder for quotes).
 */
export async function resolveTexts(slides: readonly Slide[]): Promise<Slide[]> {
  const asked = slides.filter((s): s is QuoteSlide => s.kind === 'quote' && needsText(s));
  const quotes = new Map<QuoteSlide, QuoteText | null>();
  if (asked.length > 0) {
    const texts = await api
      .slidesQuotes(asked.map((s) => ({ workId: s.quote.workId, blockId: s.quote.blockId, start: s.quote.start, end: s.quote.end })))
      .catch(() => []);
    asked.forEach((s, i) => quotes.set(s, texts[i] ?? null));
  }
  const chapters = new Map<string, Promise<VerseRow[]>>();
  const chapter = (version: string, book: number, ch: number) => {
    const key = `${version}:${book}:${ch}`;
    let p = chapters.get(key);
    if (!p) {
      p = api.getChapter(version, book, ch).catch(() => []);
      chapters.set(key, p);
    }
    return p;
  };
  return Promise.all(
    slides.map(async (s): Promise<Slide> => {
      if (!needsText(s)) return s;
      if (s.kind === 'quote') {
        const q = quotes.get(s);
        return q ? { ...s, text: q.text, author: s.author || q.author || '', work: s.work || q.workTitle } : s;
      }
      if (s.kind === 'verse') {
        const rows = await chapter(s.source.version, s.source.book, s.source.chapter);
        const row = rows.find((r) => r.verse === s.source.verse);
        return row ? { ...s, text: verseTextForPart(row.text, s.part, s.splitAt) } : s;
      }
      if (s.kind === 'compare') {
        const columns = await Promise.all(
          s.columns.map(async (c) => {
            if (!c.protected || c.text) return c;
            const rows = await chapter(c.source.version, c.source.book, c.source.chapter);
            return { ...c, text: rows.find((r) => r.verse === c.source.verse)?.text ?? '' };
          }),
        );
        return { ...s, columns };
      }
      return s;
    }),
  );
}
