/**
 * Context menu "Add to Book…" (V030 F17) for verses, chapters, search hits and work passages: one
 * entry per book plus "New Book…". Only references go into the book (canon IDs + edition code, or a
 * work anchor); texts are fetched and guarded when the book is typeset.
 */
import { contribute } from '../../app/contextmenu/registry';
import type { DynamicChild, Target, TargetMap } from '../../app/contextmenu/types';
import '../../app/contextmenu/hooks';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorText } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { bookApi, type BlockData } from '../../ipc/bookbuilder';
import { bibleBlock, passageRuns } from './model';
import './texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

type Kind = 'verse' | 'verses' | 'chapter' | 'searchHit' | 'workBlock';

/** Most characters of a work quote (the PDF sets at most 600 anyway, see `pdf::data`). */
const QUOTE_CHARS = 600;

/** The block a target becomes, or null if it carries no usable reference. */
export function blockFor(t: TargetMap[Kind]): BlockData | null {
  const fallback = useSettings.getState().defaultVersion;
  switch (t.kind) {
    case 'verse':
    case 'verses':
      if (t.canonIds.length === 0) return null;
      // Verses picked apart stay apart: one passage per run of neighbouring verses.
      return bibleBlock(passageRuns(t.canonIds), t.version, fallback);
    case 'chapter': {
      const base = t.book * 1_000_000 + t.chapter * 1000;
      return bibleBlock([{ from: base, to: base + 999 }], t.version, fallback);
    }
    case 'searchHit':
      return bibleBlock([{ from: t.canonId, to: t.canonId }], t.version, fallback);
    case 'workBlock':
      if (!t.slug || !t.lang) return null;
      return { kind: 'quote', anchor: { type: 'work', workSlug: t.slug, lang: t.lang, blockId: t.blockId, charStart: 0, charEnd: QUOTE_CHARS }, note: '' };
  }
}

function messageOf(t: Target): ((text: string, error?: boolean) => void) | undefined {
  if (t.kind === 'verse' || t.kind === 'verses' || t.kind === 'chapter') return t.host?.message;
  if (t.kind === 'workBlock') return t.message;
  return undefined;
}

async function add(t: TargetMap[Kind], projectId: number | null): Promise<void> {
  const block = blockFor(t);
  if (!block) return;
  const target = projectId == null ? { newTitle: tr('book.defaultTitle') } : { projectId };
  const say = messageOf(t);
  try {
    const r = await bookApi.addBlocks(target, [block]);
    if (projectId == null || !say) openPanel('bookbuilder', { projectId: r.project.id, nav: Date.now() }, { reuse: true });
    else say(tr('book.addedTo', { title: r.project.title }));
  } catch (e) {
    const text = tr('book.addFailed', { error: errorText(e, tr) });
    if (say) say(text, true);
    else useUi.getState().showNotice({ text, error: true });
  }
}

contribute<Kind>({
  id: 'any.book',
  kinds: ['verse', 'verses', 'chapter', 'searchHit', 'workBlock'],
  group: 'more',
  order: 40,
  label: 'ctx.verse.book',
  visible: (t) => blockFor(t) !== null,
  children: async (t) => {
    const books = await bookApi.projects().catch(() => []);
    const items: DynamicChild[] = books.map((b) => ({ label: b.title, run: () => add(t, b.id) }));
    if (items.length > 0) items.push('separator');
    items.push({ label: tr('book.addToNew'), run: () => add(t, null) });
    return items;
  },
});
