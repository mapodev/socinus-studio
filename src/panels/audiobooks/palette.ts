/**
 * Audiobooks in the one box (plan 1.0.0 §4.3 acceptance 2, AB3): a book by its title or author
 * opens its page; a chapter by its title plays from there and shows the chapter on the book's page.
 * The chapters come from the books' details, read once per book version and kept while the
 * library does not change.
 */
import { translate } from '../../app/i18n';
import { fold } from '../../app/palette/intents';
import type { PaletteItem } from '../../app/palette/sources';
import { useSettings } from '../../app/store';
import { libraryList } from '../../app/audio/library';
import { openAudiobooks, player } from '../../app/audio/store';
import { audiobooksApi, inTauri, type AudiobookItem } from '../../ipc/api';
import { filterBooks } from './model';
import '../../app/audio/texts';

/** Chapter titles of a book version (`<id>:<updatedAt>`). */
const chapterCache = new Map<string, { title: string; startMs: number }[]>();
const CACHE_MAX = 64;

async function chaptersOf(b: AudiobookItem): Promise<{ title: string; startMs: number }[]> {
  const key = `${b.id}:${b.updatedAt}`;
  const hit = chapterCache.get(key);
  if (hit) return hit;
  const d = await audiobooksApi.get(b.id);
  const list = d.chapters.map((c) => ({ title: c.title, startMs: c.globalStartMs }));
  if (chapterCache.size >= CACHE_MAX) chapterCache.delete(chapterCache.keys().next().value!);
  chapterCache.set(key, list);
  return list;
}

/** Chapters whose title holds every word of `query` (accents and case ignored), book by book. */
export function matchChapters(titles: readonly { title: string }[], query: string): number[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const out: number[] = [];
  titles.forEach((c, i) => {
    const hay = fold(c.title);
    if (words.every((w) => hay.includes(w))) out.push(i);
  });
  return out;
}

export default async function audiobookItems(raw: string, signal?: AbortSignal): Promise<PaletteItem[]> {
  const q = raw.trim();
  if (!inTauri() || q.length < 2) return [];
  const lang = useSettings.getState().uiLang;
  const tr = (k: string) => translate(lang, k);
  let books: AudiobookItem[];
  try {
    books = await libraryList();
  } catch {
    return [];
  }
  if (signal?.aborted || books.length === 0) return [];
  const items: PaletteItem[] = filterBooks(books, q)
    .slice(0, 4)
    .map((b, n) => ({
      id: `ab-${b.id}`,
      label: b.author ? `${b.title} – ${b.author}` : b.title,
      hint: tr('audio.palette.book'),
      section: 'go' as const,
      fixedScore: 650 - n,
      run: () => openAudiobooks({ bookId: b.id }),
    }));
  if (q.length < 3) return items;
  const chapters: PaletteItem[] = [];
  for (const b of books) {
    if (chapters.length >= 6 || signal?.aborted) break;
    if (b.chapters <= 1) continue;
    let list: { title: string; startMs: number }[];
    try {
      list = await chaptersOf(b);
    } catch {
      continue;
    }
    for (const i of matchChapters(list, q)) {
      if (chapters.length >= 6) break;
      const c = list[i]!;
      chapters.push({
        id: `abc-${b.id}-${i}`,
        label: `${c.title} · ${b.title}`,
        hint: tr('audio.palette.chapter'),
        section: 'go',
        fixedScore: 600 - chapters.length,
        run: () => {
          if (!b.missing) void player.play(b.id, c.startMs);
          openAudiobooks({ bookId: b.id, chapter: i });
        },
      });
    }
  }
  return signal?.aborted ? [] : [...items, ...chapters];
}
