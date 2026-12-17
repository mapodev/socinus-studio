/**
 * Stations of own topic paths (A7) from what the user is looking at: verses, a chapter, a passage
 * of a link group, a work block, a dossier, an entity page, a note document or a verse list.
 * Light (start bundle: the context menu and the palette action use it). Pure.
 */
import type { StationInput } from '../../ipc/topicpaths';

/** A Bible station of verses (a verse or a selection). */
export function verseStation(canonIds: readonly number[]): StationInput | null {
  if (canonIds.length === 0) return null;
  return { kind: 'bible', range: [Math.min(...canonIds), Math.max(...canonIds)] };
}

/** A Bible station of a whole chapter (`…000`–`…999`, like reading plans). */
export function chapterStation(book: number, chapter: number): StationInput {
  const base = book * 1_000_000 + chapter * 1000;
  return { kind: 'bible', range: [base, base + 999] };
}

/** A Bible station of a link-group passage: its verses, else the chapter. */
export function passageStation(p: { book: number; chapter: number; verse?: number; verseTo?: number }): StationInput {
  if (!p.verse) return chapterStation(p.book, p.chapter);
  const base = p.book * 1_000_000 + p.chapter * 1000;
  return { kind: 'bible', range: [base + p.verse, base + Math.max(p.verse, p.verseTo ?? p.verse)] };
}

/** What the active panel shows, as a station (`null`: nothing a path can take). */
export function stationOfPanel(
  kind: string,
  params: Record<string, unknown>,
  ctx: { passage: (group: string) => { book: number; chapter: number; verse?: number; verseTo?: number }; workSlug: (workId: number) => { slug: string; lang: string } | null },
): StationInput | null {
  const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  switch (kind) {
    case 'reader':
    case 'guide':
    case 'context':
    case 'crossrefs':
    case 'compare':
      return passageStation(ctx.passage(str(params.group) ?? 'A'));
    case 'work': {
      const workId = num(params.workId);
      const blockId = num(params.blockId);
      const w = workId ? ctx.workSlug(workId) : null;
      return w && blockId ? { kind: 'work', work: { workSlug: w.slug, lang: w.lang, blockId } } : null;
    }
    case 'dossier': {
      const id = str(params.id);
      return id ? { kind: 'dossier', target: id } : null;
    }
    case 'entity': {
      const k = str(params.kind);
      const id = str(params.id);
      return k && id && ['word', 'author', 'work', 'book'].includes(k) ? { kind: 'entity', target: `${k}:${id}` } : null;
    }
    case 'notes':
    case 'study':
    case 'sermon': {
      const id = num(params.documentId);
      return id ? { kind: 'note', target: String(id) } : null;
    }
    case 'collections': {
      const id = num(params.collectionId);
      return id ? { kind: 'list', target: String(id) } : null;
    }
    default:
      return null;
  }
}
