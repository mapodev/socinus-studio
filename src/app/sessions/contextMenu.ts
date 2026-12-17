/**
 * "Open … in new session" in the context menus of verses (reader, search hits), searches and
 * lexicon words: the entries ride along in the shared floating menu (`PresentMenu`).
 */
import { fromCanonId } from '../../core/bibleref';
import { inTauri } from '../../ipc/api';
import type { PresentContext } from '../../panels/slides/PresentMenu';
import { registerPresentExtras, type ExtraEntry } from '../../panels/slides/presentExtras';
import { translate } from '../i18n';
import { useSettings, type Passage } from '../store';
import { openInNewSession } from './sessions';
import { contribute, provide } from '../contextmenu/registry';
import { SLOT } from '../contextmenu/hooks';
import './texts';

/** The passage of a verse range (verse span only within one chapter). */
export function passageOfCanon(from: number, to = from): Passage {
  const a = fromCanonId(from);
  const b = fromCanonId(to);
  const p: Passage = { book: a.book, chapter: a.chapter };
  if (a.verse) p.verse = a.verse;
  if (a.verse && b.book === a.book && b.chapter === a.chapter && b.verse > a.verse) p.verseTo = b.verse;
  return p;
}

/** The entries for a context (pure apart from the UI language). */
export function newSessionEntries(ctx: PresentContext, run = openInNewSession): ExtraEntry[] {
  const lang = useSettings.getState().uiLang;
  const tr = (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);
  const search = (query: string, version?: string): ExtraEntry[] =>
    query.trim().length >= 2 ? [{ label: tr('session.openSearchNew', { q: query.trim() }), run: () => run({ kind: 'search', query, version }) }] : [];
  switch (ctx.kind) {
    case 'verses': {
      const ids = [...ctx.canonIds].sort((a, b) => a - b);
      const first = ids[0];
      if (first == null) return search(ctx.query ?? '', ctx.version);
      const passage = passageOfCanon(first, ids.at(-1));
      return [{ label: tr('session.openPassageNew'), run: () => run({ kind: 'passage', passage, version: ctx.version }) }, ...search(ctx.query ?? '', ctx.version)];
    }
    case 'guide':
      return [{ label: tr('session.openPassageNew'), run: () => run({ kind: 'passage', passage: passageOfCanon(ctx.from, ctx.to), version: ctx.version }) }];
    case 'search':
      return search(ctx.query, ctx.version);
    case 'word': {
      const word = { testament: ctx.testament, strong: ctx.number, ...(ctx.canonId ? { canonId: ctx.canonId } : {}) };
      const passage = ctx.canonId ? passageOfCanon(ctx.canonId) : undefined;
      return [{ label: tr('session.openWordNew'), run: () => run({ kind: 'word', word, passage }) }];
    }
    case 'collection':
      return [];
  }
}

registerPresentExtras((ctx) => (inTauri() ? newSessionEntries(ctx) : []));

// Native context menus (src/app/contextmenu): "Open in new session" as its own item in the "open" group.
provide<'verse' | 'verses' | 'chapter'>(SLOT.verseOpenSession, (t) => {
  if (t.kind === 'chapter') return openInNewSession({ kind: 'passage', passage: { book: t.book, chapter: t.chapter }, version: t.version });
  const ids = [...t.canonIds].sort((a, b) => a - b);
  const first = ids[0];
  if (first == null) return;
  openInNewSession({ kind: 'passage', passage: passageOfCanon(first, ids.at(-1)), version: t.version });
});
contribute<'word'>({
  id: 'word.openSession',
  kinds: ['word'],
  label: 'session.openWordNew',
  group: 'open',
  order: 30,
  visible: (t) => inTauri() && t.words.some((w) => w.strong != null),
  run: (t) => {
    const w = t.words.find((x) => x.strong != null);
    if (!w || w.strong == null) return;
    openInNewSession({ kind: 'word', word: { testament: w.testament, strong: w.strong, canonId: t.canonId }, passage: passageOfCanon(t.canonId) });
  },
});
