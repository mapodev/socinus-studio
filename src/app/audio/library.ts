/**
 * The audiobook library as the shell needs it (plan 1.0.0 AB3): a short-lived cache of the list and
 * the catalogue for the top-bar control and the palette, and the covers. Catalogue editions use the
 * bundled `/audiobooks/covers/<file>`; a book's own cover arrives as JPEG bytes and becomes an
 * object URL, kept per book until the book changes (`updatedAt`) or is gone.
 */
import { useEffect, useState } from 'react';
import { audiobooksApi, catalogCoverUrl, inTauri, listenUserDataChanged, type AudiobookCatalogItem, type AudiobookItem } from '../../ipc/api';

/** What a cover needs to know about a book. */
export interface CoverOf {
  id: string;
  cover: 'catalog' | 'file' | null;
  catalogId: string | null;
  updatedAt: number;
}

let list: { at: number; books: Promise<AudiobookItem[]> } | null = null;
let catalog: Promise<AudiobookCatalogItem[]> | null = null;
let watching = false;

function watch(): void {
  if (watching || !inTauri()) return;
  watching = true;
  void listenUserDataChanged((area) => {
    if (area === 'audiobooks' || area === 'all') invalidateLibrary();
  }).catch(() => {
    watching = false;
  });
}

/** Forgets the cached list and catalogue (an import, delete or bookmark changed them). */
export function invalidateLibrary(): void {
  list = null;
  catalog = null;
}

/** The library (the last played first), at most `maxAgeMs` old; a failed read is not kept. */
export function libraryList(maxAgeMs = 10_000): Promise<AudiobookItem[]> {
  if (!inTauri()) return Promise.resolve([]);
  watch();
  if (!list || Date.now() - list.at > maxAgeMs) {
    const books = audiobooksApi.list();
    list = { at: Date.now(), books };
    books.catch(() => {
      if (list?.books === books) list = null;
    });
  }
  return list.books;
}

/** The bundled catalogue with what the library owns (cached until the library changes). */
export function catalogList(): Promise<AudiobookCatalogItem[]> {
  if (!inTauri()) return Promise.resolve([]);
  watch();
  if (!catalog) {
    const items = audiobooksApi.catalog();
    catalog = items;
    items.catch(() => {
      if (catalog === items) catalog = null;
    });
  }
  return catalog;
}

const fileCovers = new Map<string, { stamp: number; url: Promise<string | null> }>();
/** Most own covers kept as object URLs (the oldest is released first). */
const FILE_COVERS_MAX = 120;

/** Object URL of a book's own cover, or null without one. */
export function fileCoverUrl(id: string, stamp: number): Promise<string | null> {
  const known = fileCovers.get(id);
  if (known && known.stamp === stamp) return known.url;
  if (known) void known.url.then((u) => u && URL.revokeObjectURL(u));
  const url = audiobooksApi
    .cover(id)
    .then((bytes) => (bytes && bytes.byteLength > 0 ? URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })) : null))
    .catch(() => null);
  fileCovers.delete(id);
  fileCovers.set(id, { stamp, url });
  if (fileCovers.size > FILE_COVERS_MAX) {
    const [oldest, entry] = fileCovers.entries().next().value as [string, { url: Promise<string | null> }];
    fileCovers.delete(oldest);
    void entry.url.then((u) => u && URL.revokeObjectURL(u));
  }
  return url;
}

/** The bundled cover file of a catalogue edition. */
export async function catalogCoverOf(catalogId: string): Promise<string | null> {
  const items = await catalogList().catch(() => [] as AudiobookCatalogItem[]);
  const file = items.find((c) => c.id === catalogId)?.cover;
  return file ? catalogCoverUrl(file) : null;
}

/** URL of a book's cover, or null (the caller shows its placeholder). */
export async function coverUrl(book: CoverOf): Promise<string | null> {
  if (book.cover === 'catalog' && book.catalogId) return catalogCoverOf(book.catalogId);
  if (book.cover === 'file') return fileCoverUrl(book.id, book.updatedAt);
  return null;
}

/** The cover of `book` once loaded (null meanwhile, without one, or for no book). */
export function useCoverSrc(book: CoverOf | null): string | null {
  const [src, setSrc] = useState<{ key: string; url: string | null } | null>(null);
  const key = book ? `${book.id}:${book.cover ?? ''}:${book.catalogId ?? ''}:${book.updatedAt}` : '';
  useEffect(() => {
    if (!book || !inTauri()) return;
    let alive = true;
    void coverUrl(book).then((url) => alive && setSrc({ key, url }));
    return () => {
      alive = false;
    };
    // `key` names everything of `book` the cover depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return src && src.key === key ? src.url : null;
}
