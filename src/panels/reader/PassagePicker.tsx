/**
 * Fast book/chapter grid popover (in the spirit of Logos/Accordance, but simpler): type a passage
 * ("Joh 3,16", "Jana 1,1", "Księga Rodzaju 1") or a book prefix, or click a book, then a chapter.
 * Dots mark favourites (bookmarks) and the last-read chapter of each book (L36); the last-read
 * chapter opens at its verse. Book cells show short forms (`bookLabels.ts`), full names as tooltip.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BookInfo } from '../../ipc/api';
import { parseQuery } from '../../core/bibleref';
import { parseReferenceHits, resolvePhrase } from '../../core/bibleref/query';
import { foldKey } from '../../core/bibleref/nativeNames';
import { ensureNativeBookNames } from '../../ipc/lookup';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { Spots } from './lastRead';
import { bookAbbrLabel, bookNameLabel, bookSearchKeys } from './bookLabels';

export interface PickTarget {
  book: number;
  chapter: number;
  verse?: number;
}

interface Props {
  books: BookInfo[];
  current: { book: number; chapter: number };
  onPick: (p: PickTarget) => void;
  onClose: () => void;
  /** "book:chapter" keys with favourites. */
  favourites?: ReadonlySet<string>;
  lastRead?: Spots;
  /** Language of the edition whose books are shown (its abbreviations come first). */
  editionLang?: string;
}

/** Full book name for titles: the edition's own name, else the UI language's. */
export function bookLong(b: BookInfo, lang: UiLang): string {
  return bookNameLabel(b, undefined, lang);
}

/** Books a typed text may mean: prefix of any of their names, or a resolvable name ("Jana"). */
export function filterBooks(books: BookInfo[], query: string, lang: UiLang): BookInfo[] {
  const q = foldKey(query).replace(/ /g, '');
  if (!q || /\d\s*[,:.]/.test(query) || /\s\d/.test(query.trim())) return books;
  const named = new Set(/\p{L}/u.test(query) ? resolvePhrase(query, lang) : []);
  return books.filter((b) => named.has(b.book) || bookSearchKeys(b).some((k) => k.startsWith(q)));
}

/** The passage typed in the box, if it names a book of `books`. */
export function typedPassage(books: BookInfo[], query: string, lang: UiLang): PickTarget | null {
  const has = (book: number) => books.some((b) => b.book === book);
  // The strict parser first: it reads chapters of editions with own numbering (Luther 1912 Joel 4).
  const strict = parseQuery(query, lang, { checkChapterCount: false });
  if (strict && has(strict.book)) return { book: strict.book, chapter: strict.chapter, verse: strict.verseFrom ?? undefined };
  const hit = parseReferenceHits(query, lang).find((h) => has(h.ref.book));
  return hit ? { book: hit.ref.book, chapter: hit.ref.chapter, verse: hit.ref.verseFrom ?? undefined } : null;
}

export function PassagePicker({ books, current, onPick, onClose, favourites, lastRead, editionLang }: Props) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [query, setQuery] = useState('');
  const [book, setBook] = useState<BookInfo | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);
  useEffect(() => {
    void ensureNativeBookNames();
  }, []);

  const filtered = useMemo(() => filterBooks(books, query, lang), [books, query, lang]);

  const submit = () => {
    const typed = typedPassage(books, query, lang);
    if (typed) {
      onPick(typed);
      return;
    }
    if (filtered.length === 1) setBook(filtered[0]!);
  };

  const ot = filtered.filter((b) => b.testament === 'OT');
  const nt = filtered.filter((b) => b.testament === 'NT');

  return (
    <div
      ref={ref}
      className="rd-picker"
      role="dialog"
      aria-label={t('reader.pick')}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') (book ? setBook(null) : onClose());
      }}
    >
      <input
        autoFocus
        className="rd-picker-input"
        placeholder={t('reader.pickInput')}
        aria-label={t('reader.pickInput')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setBook(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
      />
      {book ? (
        <div className="rd-picker-section">
          <button type="button" className="rd-picker-back" onClick={() => setBook(null)}>
            ‹ {bookNameLabel(book, editionLang, lang)}
          </button>
          <div className="rd-grid rd-grid-chapters">
            {Array.from({ length: book.chapterCount }, (_, i) => i + 1).map((c) => {
              const last = lastRead?.[book.book]?.chapter === c ? lastRead[book.book] : undefined;
              const fav = favourites?.has(`${book.book}:${c}`);
              const cls = [book.book === current.book && c === current.chapter ? 'current' : '', fav ? 'fav' : '', last ? 'last' : ''].filter(Boolean).join(' ');
              return (
                <button
                  key={c}
                  type="button"
                  className={cls}
                  title={[fav ? t('reader.favourite') : '', last ? t('reader.lastRead', { verse: last.verse }) : ''].filter(Boolean).join(' · ') || undefined}
                  onClick={() => onPick({ book: book.book, chapter: c, verse: last?.verse })}
                >
                  {c}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        [
          { key: 'ot', label: t('reader.ot'), list: ot },
          { key: 'nt', label: t('reader.nt'), list: nt },
        ]
          .filter((g) => g.list.length > 0)
          .map((g) => (
            <div key={g.key} className="rd-picker-section">
              <div className="rd-picker-label">{g.label}</div>
              <div className="rd-grid rd-grid-books">
                {g.list.map((b) => (
                  <button
                    key={b.book}
                    type="button"
                    title={bookNameLabel(b, editionLang, lang)}
                    aria-label={bookNameLabel(b, editionLang, lang)}
                    className={[b.book === current.book ? 'current' : '', lastRead?.[b.book] ? 'last' : ''].filter(Boolean).join(' ')}
                    onClick={() => (b.chapterCount === 1 ? onPick({ book: b.book, chapter: 1 }) : setBook(b))}
                  >
                    {bookAbbrLabel(b, editionLang, lang)}
                  </button>
                ))}
              </div>
            </div>
          ))
      )}
    </div>
  );
}
