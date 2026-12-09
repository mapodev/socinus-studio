/**
 * Personal books in the one box (⌘K): books whose title, author or type match, then hits in the
 * text of the books (bounded module search). Selecting opens the book (at the hit's section).
 */
import { registerPaletteSource, type PaletteItem } from '../../app/palette/sources';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { inTauri } from '../../ipc/api';
import { booksApi, type PersonalBook } from '../../ipc/books';
import { modulesApi } from '../../ipc/modules';
import { filterShelf } from './model';
import './texts';

let shelf: { at: number; books: PersonalBook[] } | null = null;
let latest = 0;

/** The shelf, re-read at most every 10 s while typing. */
async function books(): Promise<PersonalBook[]> {
  if (!shelf || Date.now() - shelf.at > 10_000) shelf = { at: Date.now(), books: await booksApi.list() };
  return shelf.books;
}

const open = (moduleId: number, sectionId?: number) => openPanel('book', { moduleId, sectionId, nav: Date.now() }, { reuse: true });

export async function personalBookItems(raw: string): Promise<PaletteItem[]> {
  const q = raw.trim();
  if (!inTauri() || q.length < 2) return [];
  const id = ++latest;
  await new Promise((r) => setTimeout(r, 160));
  if (id !== latest) return [];
  const lang = useSettings.getState().uiLang;
  const tr = (k: string) => translate(lang, k);
  const [list, hits] = await Promise.all([books().catch(() => []), modulesApi.search(q, { kinds: ['book'], limit: 4 }).catch(() => [])]);
  if (id !== latest) return [];
  const items: PaletteItem[] = filterShelf(list, q, (k) => tr(`books.type.${k}`))
    .slice(0, 5)
    .map((b) => ({
      id: `pb-${b.id}`,
      label: b.author ? `${b.title} – ${b.author}` : b.title,
      hint: tr('books.palette.hint'),
      section: 'search' as const,
      fixedScore: 0.8,
      run: () => open(b.id),
    }));
  for (const h of hits) {
    items.push({
      id: `pbt-${h.module.id}-${h.id}`,
      label: `${h.module.title} · ${h.title} – ${h.snippet.replace(/\s+/g, ' ').slice(0, 70)}`,
      hint: tr('books.palette.text'),
      section: 'search',
      fixedScore: 0.6,
      run: () => open(h.module.id, h.id),
    });
  }
  return items;
}

registerPaletteSource(personalBookItems);
if (inTauri()) void booksApi.onChanged(() => (shelf = null));
