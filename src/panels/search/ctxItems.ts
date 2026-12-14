/** Context-menu contributions of the search panel (Bible hits) and the lexicon (entries). */
import { contribute } from '../../app/contextmenu/registry';
import { copyPlain, openInGroup, passageOf, refText, showPassageIn, strongLabel, useLemmaHighlight } from '../../app/contextmenu/common';
import '../../app/contextmenu/hooks';
import { useLinks } from '../../app/store';
import { openEntity, openPanel } from '../../app/workspaceApi';
import { presentFrom } from '../slides/gather';
import { presentEntries } from '../slides/PresentMenu';
import '../slides/ctxItems';
import '../../live/ctxItems';
import { citeChildren } from '../../app/contextmenu/citeItems';
import { copyLink } from '../../app/deeplinks';
import { refLink } from '../../core/deeplink';

contribute<'searchHit'>([
  { id: 'searchHit.info', kinds: ['searchHit'], group: 'info', label: (t) => `${refText(t.canonId)} · ${t.version}` },
  { id: 'searchHit.open', kinds: ['searchHit'], group: 'open', order: 1, label: 'ctx.searchHit.open', run: (t) => t.open() },
  {
    id: 'searchHit.newPanel',
    kinds: ['searchHit'],
    group: 'open',
    order: 2,
    label: 'ctx.searchHit.newPanel',
    run: (t) => openPanel('reader', { group: null, version: t.version, mode: 'read', passage: passageOf(t.canonId) }),
  },
  { id: 'searchHit.copyRef', kinds: ['searchHit'], group: 'copy', order: 10, label: 'ctx.searchHit.copyRef', run: (t) => copyPlain(refText(t.canonId)) },
  { id: 'searchHit.copyLink', kinds: ['searchHit'], group: 'copy', order: 20, label: 'ctx.verse.copyLink', run: (t) => copyLink(refLink(t.canonId, t.canonId, t.version)) },
  { id: 'searchHit.compare', kinds: ['searchHit'], group: 'view', order: 10, label: 'ctx.searchHit.compare', run: (t) => showPassageIn('compare', t.group ?? 'A', passageOf(t.canonId)) },
  { id: 'searchHit.guide', kinds: ['searchHit'], group: 'view', order: 20, label: 'ctx.searchHit.guide', run: (t) => showPassageIn('guide', t.group ?? 'A', passageOf(t.canonId)) },
]);

const focus = (t: { testament: 'OT' | 'NT'; strong: number; group: 'A' | 'B' | 'C' | null }) => {
  const g = t.group ?? 'A';
  useLinks.getState().setWord(g, { testament: t.testament, strong: t.strong });
  return g;
};

contribute<'lexiconEntry'>([
  { id: 'lexicon.info', kinds: ['lexiconEntry'], group: 'info', label: (t) => [t.lemma, strongLabel(t.testament, t.strong)].filter(Boolean).join(' · ') },
  { id: 'lexicon.copySelection', kinds: ['lexiconEntry'], group: 'copy', order: 0, visible: (t) => !!t.textSelection, label: 'ctx.copySelection', accel: 'mod+c', run: (t) => copyPlain(t.textSelection!) },
  { id: 'lexicon.study', kinds: ['lexiconEntry'], group: 'study', order: 10, label: 'ctx.lexicon.study', run: (t) => openInGroup('wordstudy', focus(t)) },
  {
    id: 'lexicon.occurrences',
    kinds: ['lexiconEntry'],
    group: 'study',
    order: 20,
    label: 'ctx.lexicon.occurrences',
    run: (t) => openPanel('search', { query: strongLabel(t.testament, t.strong), tab: 'strong' }, { reuse: true }),
  },
  {
    id: 'lexicon.highlight',
    kinds: ['lexiconEntry'],
    group: 'study',
    order: 30,
    label: 'ctx.lexicon.highlight',
    checked: (t) => {
      const cur = useLemmaHighlight.getState().lemma;
      return cur?.testament === t.testament && cur.strong === t.strong;
    },
    run: (t) => useLemmaHighlight.getState().toggle(t.testament, t.strong),
  },
  { id: 'lexicon.page', kinds: ['lexiconEntry'], group: 'study', order: 40, label: 'ctx.lexicon.page', run: (t) => openEntity('word', strongLabel(t.testament, t.strong)) },
  { id: 'lexicon.copyStrong', kinds: ['lexiconEntry'], group: 'copy', order: 10, label: 'ctx.lexicon.copyStrong', run: (t) => copyPlain(strongLabel(t.testament, t.strong)) },
  { id: 'lexicon.citeAs', kinds: ['lexiconEntry'], group: 'copy', order: 5, visible: (t) => t.quote != null, label: 'cite.copyAs', children: (t) => citeChildren(t.quote!, t.message) },
  {
    id: 'lexicon.copyLink',
    kinds: ['lexiconEntry'],
    group: 'copy',
    order: 30,
    label: 'ctx.word.copyLink',
    run: (t) => copyLink({ kind: 'word', testament: t.testament, number: t.strong }),
  },
  { id: 'lexicon.copyLemma', kinds: ['lexiconEntry'], group: 'copy', order: 20, visible: (t) => !!t.lemma, label: 'ctx.lexicon.copyLemma', run: (t) => copyPlain(t.lemma!) },
  {
    id: 'lexicon.present',
    kinds: ['lexiconEntry'],
    group: 'present',
    label: 'ctx.verse.present',
    children: (t) =>
      presentEntries({ kind: 'word', testament: t.testament, number: t.strong }).map((e) => ({
        label: e.label,
        run: async () => {
          const err = await presentFrom(e.source, { append: e.append });
          if (err) throw new Error(err);
        },
      })),
  },
]);
