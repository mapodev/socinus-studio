/**
 * Fast book/chapter grid popover (in the spirit of Logos/Accordance, but simpler): type a passage
 * ("Joh 3,16") or a book prefix, or click a book, then a chapter. Dots mark favourites (bookmarks)
 * and the last-read chapter of each book (L36); the last-read chapter opens at its verse.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BookInfo } from '../../ipc/api';
import { parseQuery } from '../../core/bibleref';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { Spots } from './lastRead';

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
}

export function bookShort(b: BookInfo, lang: string): string {
  return lang === 'en' ? b.abbrEn : b.abbrDe;
}

export function bookLong(b: BookInfo, lang: string): string {
  return b.nameLocal ?? (lang === 'en' ? b.nameEn : b.nameDe);
}

export function PassagePicker({ books, current, onPick, onClose, favourites, lastRead }: Props) {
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || /\d\s*[,:.]/.test(q) || /\s\d/.test(q)) return books;
    return books.filter((b) =>
      [b.nameDe, b.nameEn, b.abbrDe, b.abbrEn, b.nameLocal ?? ''].some((n) => n.toLowerCase().replace(/\s/g, '').startsWith(q.replace(/\s/g, ''))),
    );
  }, [books, query]);

  const submit = () => {
    const parsed = parseQuery(query, lang === 'en' ? 'en' : 'de', { checkChapterCount: false });
    if (parsed && books.some((b) => b.book === parsed.book)) {
      onPick({ book: parsed.book, chapter: parsed.chapter, verse: parsed.verseFrom ?? undefined });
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
            ‹ {bookLong(book, lang)}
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
                    title={bookLong(b, lang)}
                    className={[b.book === current.book ? 'current' : '', lastRead?.[b.book] ? 'last' : ''].filter(Boolean).join(' ')}
                    onClick={() => (b.chapterCount === 1 ? onPick({ book: b.book, chapter: 1 }) : setBook(b))}
                  >
                    {b.nameLocal ? b.nameLocal.slice(0, 6) : bookShort(b, lang)}
                  </button>
                ))}
              </div>
            </div>
          ))
      )}
    </div>
  );
}
