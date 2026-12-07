/**
 * Loads what the pure builders in `deck.ts` need: verses (and section headings) of passages,
 * Strong entries for word slides, and the text of stored protected slides.
 */
import { formatReference, type Lang } from '../../core/bibleref';
import { api, type VersionInfo, type VerseRow } from '../../ipc/api';
import type { WordFocus } from '../../app/store';
import {
  chaptersOf,
  needsText,
  versesInRange,
  verseTextForPart,
  wordSlide,
  type PassageInput,
  type PassageRange,
  type Slide,
  type WordSlide,
} from './deck';

/** Reference language of an edition: English names for English editions, German otherwise. */
export function refLang(edition: Pick<VersionInfo, 'lang'> | undefined): Lang {
  return edition?.lang === 'en' ? 'en' : 'de';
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
export async function loadWordSlide(word: WordFocus, uiLang: string): Promise<WordSlide | null> {
  const entry = await api.getStrong(word.testament, word.strong);
  if (!entry) return null;
  const en = uiLang === 'en';
  const lang: Lang = en ? 'en' : 'de';
  return wordSlide({
    testament: word.testament,
    number: word.strong,
    lemma: entry.lemma ?? '',
    translit: entry.translit ?? '',
    gloss: (en ? entry.glossEn : (entry.glossDe ?? entry.glossEn)) ?? '',
    definition: (en ? entry.defEn : (entry.defDe ?? entry.defEn)) ?? '',
    reference: word.canonId ? formatReference(word.canonId, word.canonId, lang, 'short') : '',
  });
}

/**
 * Fetches the text of slides that were stored without it: work quotes through the export guard
 * (`slides_quote`), protected verses through the chapter query. Slides that cannot be resolved
 * keep an empty text (the layout shows a placeholder for quotes).
 */
export async function resolveTexts(slides: readonly Slide[]): Promise<Slide[]> {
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
        try {
          const q = await api.slidesQuote(s.quote.workId, s.quote.blockId, s.quote.start, s.quote.end);
          return { ...s, text: q.text, author: s.author || q.author || '', work: s.work || q.workTitle };
        } catch {
          return s;
        }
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
