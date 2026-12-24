/**
 * Context-menu contributions of the Bible reader: word, verse(s), chapter and book. Every export
 * of verse text goes through `copySelectedVerses`; a single word
 * of a protected edition is never copied. In a companion pane of the split view (`host.pane`, ADR
 * 0012) the menu is about the pane's own edition and chapter and adds the pane's entries (coupling,
 * synchronise, maximise, close); the parallel mode belongs to the main pane only.
 */
import { MARK_COLORS, userApi, type Anchor, type MarkColor, type MarkStyle } from '../../ipc/api';
import { rememberMarkColor } from '../../app/sync/markColor';
import { newNote } from '../../app/actions';
import { contribute, defineGroup, provide, resolveMenu } from '../../app/contextmenu/registry';
import { SLOT } from '../../app/contextmenu/hooks';
import {
  asChildren,
  copyPlain,
  groupChildren,
  openInGroup,
  passageOf,
  refText,
  showPassageIn,
  strongLabel,
  useLemmaHighlight,
} from '../../app/contextmenu/common';
import type { BookTarget, ChapterTarget, CtxItem, TargetMap, VerseTarget, WordInfo, WordTarget } from '../../app/contextmenu/types';
import '../../app/contextmenu/hooks';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { getDockApi, openEntity, openPanel } from '../../app/workspaceApi';
import { movePanelToNewWindow } from '../../app/windows/workspace';
import { translate } from '../../app/i18n';
import { dossiersAt } from '../slides/dossiers';
import { presentFrom } from '../slides/lazy';
import { openShare } from '../share/openShare';
import { copySelectedVerses } from './MarkToolbar';
import { verseQuotable, type VerseSelection } from '../../app/cite/copy';
import { useCiteSettings } from '../../app/cite/settings';
import type { CopyFormat } from '../../core/cite/formats';
import { citeChildren } from '../../app/contextmenu/citeItems';
import { copyLink } from '../../app/deeplinks';
import { refLink } from '../../core/deeplink';
import { openDossier } from '../../app/workspaceApi';
import { replacedBy, runsOf, selectionAnchors } from './marks';
import '../slides/ctxItems';
import '../../live/ctxItems';
import './markTexts';
import { grammarFromWord } from '../search/grammar/fromWord';
import '../search/grammar/texts';
import '../wordstudy/paradigmTexts';
import './split/texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const groupOf = (t: { host?: { group: LinkGroup | null } }): LinkGroup => t.host?.group ?? 'A';

// -------------------------------------------------------------------------------------------------
// Word
// -------------------------------------------------------------------------------------------------

/** The word with a Strong number that the menu is about (first tagged one). */
export function mainWord(t: Pick<WordTarget, 'words'>): (WordInfo & { strong: number }) | null {
  return (t.words.find((w) => w.strong != null) as (WordInfo & { strong: number }) | undefined) ?? null;
}

/** Header line: surface form, lemma, Strong number and short gloss. */
export function wordHeader(w: WordInfo | null, text: string, untagged: string): string {
  if (!w) return `${text} · ${untagged}`;
  const lemma = w.lemma ? `${w.lemma}${w.translit ? ` (${w.translit})` : ''}` : null;
  return [text, lemma, w.strong != null ? strongLabel(w.testament, w.strong) : null, w.gloss].filter(Boolean).join(' · ');
}

function focusWord(t: WordTarget, g: LinkGroup): boolean {
  const w = mainWord(t);
  if (!w) return false;
  useLinks.getState().setWord(g, { testament: w.testament, strong: w.strong, srcWordId: w.srcWordId ?? undefined, canonId: t.canonId });
  return true;
}

const tagged = (t: WordTarget) => mainWord(t) != null;

/** "Find this lemma (with the same form)": the grammar tab of the search panel, prefilled. */
function openGrammar(w: WordInfo & { strong: number }, sameForm: boolean): void {
  openPanel('search', { tab: 'grammar', grammar: grammarFromWord(w, sameForm), grammarAt: Date.now() }, { reuse: true });
}

const wordItems: CtxItem<'word'>[] = [
  {
    id: 'word.info',
    kinds: ['word'],
    group: 'info',
    label: (t, trl) => wordHeader(mainWord(t) ?? t.words[0] ?? null, t.text, trl('ctx.word.untagged')),
  },
  {
    id: 'word.info.more',
    kinds: ['word'],
    group: 'info',
    order: 1,
    visible: (t) => t.words.filter((w) => w.strong != null).length > 1,
    label: (t) =>
      t.words
        .filter((w) => w.strong != null)
        .slice(1)
        .map((w) => wordHeader(w, '+', ''))
        .join('  '),
  },
  {
    id: 'word.study',
    kinds: ['word'],
    group: 'study',
    order: 10,
    visible: tagged,
    label: 'ctx.word.study',
    run: (t) => focusWord(t, groupOf(t)) && openInGroup('wordstudy', groupOf(t)),
  },
  {
    id: 'word.lexicon',
    kinds: ['word'],
    group: 'study',
    order: 20,
    visible: tagged,
    label: 'ctx.word.lexicon',
    run: (t) => focusWord(t, groupOf(t)) && openInGroup('lexicon', groupOf(t)),
  },
  {
    id: 'word.occurrences',
    kinds: ['word'],
    group: 'study',
    order: 30,
    visible: tagged,
    label: (t, trl) => trl('ctx.word.occurrences', { strong: strongLabel(mainWord(t)!.testament, mainWord(t)!.strong) }),
    run: (t) => {
      const w = mainWord(t)!;
      openPanel('search', { query: strongLabel(w.testament, w.strong), tab: 'strong', version: t.version }, { reuse: true });
    },
  },
  {
    id: 'word.searchText',
    kinds: ['word'],
    group: 'study',
    order: 35,
    label: (t, trl) => trl('ctx.word.searchText', { word: t.text }),
    run: (t) => openPanel('search', { query: t.text, tab: 'bible', version: t.version }, { reuse: true }),
  },
  {
    id: 'word.grammarLemma',
    kinds: ['word'],
    group: 'study',
    order: 36,
    visible: tagged,
    label: 'grammar.ctx.lemma',
    run: (t) => openGrammar(mainWord(t)!, false),
  },
  {
    id: 'word.grammarForm',
    kinds: ['word'],
    group: 'study',
    order: 37,
    visible: (t) => mainWord(t)?.morph != null,
    label: 'grammar.ctx.form',
    run: (t) => openGrammar(mainWord(t)!, true),
  },
  {
    id: 'word.paradigm',
    kinds: ['word'],
    group: 'study',
    order: 38,
    visible: tagged,
    label: 'paradigm.ctx',
    run: (t) => focusWord(t, groupOf(t)) && openInGroup('wordstudy', groupOf(t), { section: 'paradigm', sectionAt: Date.now() }),
  },
  {
    id: 'word.highlightLemma',
    kinds: ['word'],
    group: 'study',
    order: 40,
    visible: tagged,
    label: 'ctx.word.highlightLemma',
    checked: (t) => {
      const w = mainWord(t)!;
      const cur = useLemmaHighlight.getState().lemma;
      return cur?.testament === w.testament && cur.strong === w.strong;
    },
    run: (t) => {
      const w = mainWord(t)!;
      useLemmaHighlight.getState().toggle(w.testament, w.strong);
      if (useLemmaHighlight.getState().lemma) t.host?.message(tr('ctx.lemmaOn', { strong: strongLabel(w.testament, w.strong) }));
    },
  },
  {
    id: 'word.original',
    kinds: ['word'],
    group: 'study',
    order: 50,
    visible: (t) => t.words.length > 0,
    label: 'ctx.word.original',
    children: (t, trl) => {
      const out: ReturnType<typeof asChildren> = [];
      t.words.forEach((w, i) => {
        if (i > 0) out.push('separator');
        if (w.lemma) out.push({ label: trl('ctx.word.lemma', { v: w.translit ? `${w.lemma} (${w.translit})` : w.lemma }), enabled: false });
        if (w.surface) out.push({ label: trl('ctx.word.form', { v: w.surface }), enabled: false });
        if (w.morph || w.morphText) out.push({ label: trl('ctx.word.morph', { v: [w.morphText, w.morph ? `(${w.morph})` : null].filter(Boolean).join(' ') }), enabled: false });
        if (w.gloss) out.push({ label: trl('ctx.word.gloss', { v: w.gloss }), enabled: false });
        if (w.strong != null) {
          const strong = strongLabel(w.testament, w.strong);
          out.push({ label: trl('ctx.word.page', { strong }), run: () => openEntity('word', strong) });
        }
      });
      if (t.host && t.host.mode !== 'interlinear') {
        const host = t.host;
        out.push('separator', { label: trl('ctx.word.interlinear'), run: () => host.setMode('interlinear') });
      }
      return out;
    },
  },
  {
    id: 'word.witnesses',
    kinds: ['word'],
    group: 'study',
    order: 55,
    // Witness data (TR vs. critical text) exists for the New Testament only.
    visible: (t) => t.book >= 40 && t.words.some((w) => w.testament === 'NT'),
    label: 'ctx.word.witnesses',
    run: (t) => showPassageIn('witnesses', groupOf(t), passageOf(t.canonId)),
  },
  {
    id: 'word.renderings',
    kinds: ['word'],
    group: 'study',
    order: 60,
    label: 'ctx.word.renderings',
    run: (t) => showPassageIn('compare', groupOf(t), passageOf(t.canonId)),
  },
  {
    id: 'word.copy',
    kinds: ['word'],
    group: 'copy',
    order: 10,
    // A word of a protected edition is not copied (no export outside the guard).
    visible: (t) => !t.protected,
    label: 'ctx.word.copy',
    run: (t) => copyPlain(t.text, t.host),
  },
  {
    id: 'word.copyStrong',
    kinds: ['word'],
    group: 'copy',
    order: 20,
    visible: tagged,
    label: (t, trl) => trl('ctx.word.copyStrong', { strong: strongLabel(mainWord(t)!.testament, mainWord(t)!.strong) }),
    run: (t) => copyPlain(strongLabel(mainWord(t)!.testament, mainWord(t)!.strong), t.host),
  },
  {
    id: 'word.copyLemma',
    kinds: ['word'],
    group: 'copy',
    order: 30,
    visible: (t) => mainWord(t)?.lemma != null,
    label: (t, trl) => trl('ctx.word.copyLemma', { lemma: mainWord(t)!.lemma! }),
    run: (t) => copyPlain(mainWord(t)!.lemma!, t.host),
  },
  {
    id: 'word.copyLink',
    kinds: ['word'],
    group: 'copy',
    order: 40,
    visible: tagged,
    label: 'ctx.word.copyLink',
    run: (t) => copyLink({ kind: 'word', testament: mainWord(t)!.testament, number: mainWord(t)!.strong }),
  },
  {
    id: 'word.openNew',
    kinds: ['word'],
    group: 'open',
    order: 10,
    visible: tagged,
    label: 'ctx.word.openNew',
    run: (t) => {
      const w = mainWord(t)!;
      openPanel('wordstudy', { group: null, testament: w.testament, strong: w.strong });
    },
  },
  {
    id: 'word.group',
    kinds: ['word'],
    group: 'open',
    order: 20,
    visible: tagged,
    label: 'ctx.group',
    children: (t) => groupChildren(t.host?.group ?? null, (g) => focusWord(t, g) && openInGroup('lexicon', g)),
  },
  {
    id: 'word.verse',
    kinds: ['word'],
    group: 'nested',
    label: (t, trl) => trl('ctx.word.verse', { ref: refText(t.canonId) }),
    children: async (t, _trl, lang) => asChildren((await resolveMenu(t.verse, lang)).filter((n) => !(n.type === 'item' && n.id === 'verse.info'))),
  },
];

// -------------------------------------------------------------------------------------------------
// Verse(s)
// -------------------------------------------------------------------------------------------------

const VERSE = ['verse', 'verses'] as const;
const first = (t: VerseTarget) => t.canonIds[0]!;
const last = (t: VerseTarget) => t.canonIds.at(-1)!;
const verseRef = (t: VerseTarget) => refText(first(t), last(t));
const versePassage = (t: VerseTarget) => passageOf(first(t), last(t));
const anchorOf = (t: VerseTarget): Anchor => ({ type: 'bible', version: null, canonFrom: first(t), canonTo: last(t) });
/** The selection tools (note editor, new list) of the reader apply: a reader, not a pane whose verse the main pane lacks. */
const withTools = (t: VerseTarget): boolean => t.host != null && (!t.host.pane || t.host.pane.inMain);
/** Reference of the verse(s) for a new note (canon ids in KJV numbering). */
function noteRef(t: VerseTarget): Parameters<typeof newNote>[0] {
  const p = versePassage(t);
  const kind = p.verse == null ? 'chapter' : p.verseTo != null && p.verseTo !== p.verse ? 'range' : 'verse';
  return { raw: '', start: 0, end: 0, book: p.book, chapter: p.chapter, verseFrom: p.verse, verseTo: p.verseTo, canonFrom: first(t), canonTo: last(t), kind, confidence: 1 };
}

const selectionOf = (t: VerseTarget): VerseSelection => ({ verses: t.verses, book: t.book, chapter: t.chapter, version: t.version });

/** Copies verses plain or in a citation format (`verseQuotable`). */
async function copyVerses(t: VerseTarget, format: 'plain' | CopyFormat): Promise<void> {
  if (format === 'plain') {
    const q = await verseQuotable(selectionOf(t));
    await navigator.clipboard.writeText(q.text);
    t.host?.message(q.truncated ? `${tr('ctx.copied')} ${tr('cite.truncated')}` : tr('ctx.copied'));
    return;
  }
  const truncated = await copySelectedVerses(selectionOf(t), format);
  const msg = format === 'cited' ? tr('cite.copied') : tr('cite.copiedAs', { format: tr(`cite.format.${format}`) });
  t.host?.message(truncated ? `${msg} ${tr('cite.truncated')}` : msg);
}

/** Highlights stored for any of the target's verses. */
function marksOn(t: VerseTarget) {
  const ids = new Set(t.canonIds);
  return (t.host?.highlights ?? []).filter((h) => {
    if (h.anchor.type !== 'bible') return false;
    for (const id of ids) if (id >= h.anchor.canonFrom && id <= h.anchor.canonTo) return true;
    return false;
  });
}

async function markVerses(t: VerseTarget, color: MarkColor, style: MarkStyle): Promise<void> {
  const runs = runsOf(t.canonIds);
  await Promise.all(replacedBy(t.host?.highlights ?? [], runs, style).map((h) => userApi.deleteHighlight(h.id)));
  for (const a of selectionAnchors(t.canonIds)) await userApi.addHighlight(a, color, style);
  rememberMarkColor(color);
}

const lastColor = (): MarkColor => (localStorage.getItem('sozzini.markColor') as MarkColor | null) ?? 'blue';

function openReaderPanel(t: VerseTarget | ChapterTarget, newWindow: boolean): void {
  const passage = t.kind === 'chapter' ? { book: t.book, chapter: t.chapter } : versePassage(t);
  openPanel('reader', { group: null, version: t.version, mode: 'read', passage });
  if (newWindow) void movePanelToNewWindow(getDockApi()?.activePanel);
}

const verseItems: CtxItem<'verse' | 'verses'>[] = [
  {
    id: 'verse.info',
    kinds: VERSE,
    group: 'info',
    label: (t, trl) =>
      t.kind === 'verses' && t.verses.length > 1
        ? trl('ctx.verses.info', { ref: verseRef(t), n: t.verses.length, version: t.version })
        : trl('ctx.verse.info', { ref: verseRef(t), version: t.version }),
  },
  { id: 'verse.copy', kinds: VERSE, group: 'copy', order: 10, label: 'ctx.verse.copy', run: (t) => copyVerses(t, 'plain') },
  { id: 'verse.copyCited', kinds: VERSE, group: 'copy', order: 20, label: 'ctx.verse.copyCited', accel: 'mod+shift+c', run: (t) => copyVerses(t, 'cited') },
  { id: 'verse.copyFootnote', kinds: VERSE, group: 'copy', order: 30, label: 'ctx.verse.copyFootnote', run: (t) => copyVerses(t, useCiteSettings.getState().footnoteFormat) },
  {
    id: 'verse.citeAs',
    kinds: VERSE,
    group: 'copy',
    order: 35,
    label: 'cite.copyAs',
    children: (t) => citeChildren(() => verseQuotable(selectionOf(t)), t.host?.message),
  },
  { id: 'verse.copyLink', kinds: VERSE, group: 'copy', order: 40, label: 'ctx.verse.copyLink', run: (t) => copyLink(refLink(first(t), last(t), t.version)) },
  { id: 'verse.copyRef', kinds: VERSE, group: 'copy', order: 50, label: 'ctx.verse.copyRef', run: (t) => copyPlain(verseRef(t), t.host) },
  {
    id: 'verse.share',
    kinds: VERSE,
    group: 'mark',
    order: 5,
    label: 'ctx.verse.share',
    run: (t) => openShare({ kind: 'bible', version: t.version, book: t.book, chapter: t.chapter, verses: t.verses.map((v) => v.verse) }),
  },
  {
    id: 'verse.highlight',
    kinds: VERSE,
    group: 'mark',
    order: 10,
    label: 'ctx.verse.highlight',
    children: (t, trl) => [
      ...MARK_COLORS.map((c) => ({ label: trl(`mark.${c}`), run: () => markVerses(t, c, 'fill') })),
      'separator' as const,
      { label: trl('mark.underline'), run: () => markVerses(t, lastColor(), 'underline') },
    ],
  },
  {
    id: 'verse.unmark',
    kinds: VERSE,
    group: 'mark',
    order: 15,
    visible: (t) => marksOn(t).length > 0,
    label: 'ctx.verse.unmark',
    run: async (t) => {
      await Promise.all(marksOn(t).map((h) => userApi.deleteHighlight(h.id)));
    },
  },
  {
    id: 'verse.note',
    kinds: VERSE,
    group: 'mark',
    order: 20,
    label: 'ctx.verse.note',
    run: (t) => {
      if (!t.host) return newNote(null);
      // A pane's verse the main pane does not show: a note titled after it (the main pane's note tool works on its own verses).
      if (t.host.pane && !t.host.pane.inMain) return newNote(noteRef(t));
      t.host.select(t.canonIds);
      t.host.openTool('note');
    },
  },
  {
    id: 'verse.list',
    kinds: VERSE,
    group: 'mark',
    order: 30,
    label: 'ctx.verse.list',
    children: async (t, trl) => {
      const lists = await userApi.listCollections().catch(() => []);
      const ref = verseRef(t);
      return [
        ...lists.map((c) => ({
          label: c.name,
          run: async () => {
            await userApi.addCollectionItem(c.id, anchorOf(t), ref);
            t.host?.message(trl('mark.listAdded', { name: c.name }));
          },
        })),
        ...(lists.length > 0 && withTools(t) ? ['separator' as const] : []),
        ...(withTools(t)
          ? [
              {
                label: trl('ctx.verse.newList'),
                run: () => {
                  t.host!.select(t.canonIds);
                  t.host!.openTool('list');
                },
              },
            ]
          : []),
      ];
    },
  },
  {
    id: 'verse.favourite',
    kinds: VERSE,
    group: 'mark',
    order: 40,
    label: 'ctx.verse.favourite',
    run: async (t) => {
      await userApi.addBookmark(anchorOf(t), verseRef(t));
      t.host?.message(tr('mark.favourited'));
    },
  },
  {
    id: 'verse.compare',
    kinds: VERSE,
    group: 'view',
    order: 10,
    label: 'ctx.verse.compare',
    run: (t) => showPassageIn('compare', groupOf(t), versePassage(t)),
  },
  {
    id: 'verse.parallel',
    kinds: VERSE,
    group: 'view',
    order: 20,
    visible: (t) => t.host != null && !t.host.pane,
    label: 'ctx.verse.parallel',
    checked: (t) => t.host!.mode === 'parallel',
    run: (t) => t.host!.setMode(t.host!.mode === 'parallel' ? 'read' : 'parallel'),
  },
  {
    id: 'verse.interlinear',
    kinds: VERSE,
    group: 'view',
    order: 30,
    visible: (t) => t.host != null,
    label: 'ctx.verse.interlinear',
    checked: (t) => t.host!.mode === 'interlinear',
    run: (t) => t.host!.setMode(t.host!.mode === 'interlinear' ? 'read' : 'interlinear'),
  },
  {
    id: 'verse.xrefs',
    kinds: VERSE,
    group: 'view',
    order: 40,
    label: 'ctx.verse.xrefs',
    run: (t) => {
      t.host?.select(t.canonIds);
      openPanel('crossrefs', { group: t.host?.group ?? null, canonId: first(t), version: t.version }, { reuse: true });
    },
  },
  { id: 'verse.guide', kinds: VERSE, group: 'view', order: 50, label: 'ctx.verse.guide', run: (t) => showPassageIn('guide', groupOf(t), versePassage(t)) },
  {
    id: 'verse.rail',
    kinds: VERSE,
    group: 'view',
    order: 60,
    label: 'ctx.verse.rail',
    run: (t) => {
      if (t.host) {
        t.host.select(t.canonIds);
        t.host.showRail();
      } else showPassageIn('context', groupOf(t), versePassage(t));
    },
  },
  {
    id: 'verse.dossiers',
    kinds: VERSE,
    group: 'more',
    order: 20,
    label: 'ctx.verse.dossiers',
    children: (t, _trl, lang) =>
      dossiersAt(first(t), last(t), lang).map((d) => ({
        label: `${d.title} · ${d.label}`,
        run: () => openDossier(d.id),
      })),
  },
  { id: 'verse.openPanel', kinds: VERSE, group: 'open', order: 10, label: 'ctx.verse.openPanel', run: (t) => openReaderPanel(t, false) },
  { id: 'verse.openWindow', kinds: VERSE, group: 'open', order: 20, label: 'ctx.verse.openWindow', run: (t) => openReaderPanel(t, true) },
  {
    id: 'verse.group',
    kinds: VERSE,
    group: 'open',
    order: 40,
    label: 'ctx.group',
    children: (t) => groupChildren(t.host?.group ?? null, (g) => showPassageIn('reader', g, versePassage(t))),
  },
];

// -------------------------------------------------------------------------------------------------
// Chapter and book
// -------------------------------------------------------------------------------------------------

const chapterBase = (t: { book: number; chapter: number }) => t.book * 1_000_000 + t.chapter * 1000;
const chapterRef = (t: ChapterTarget) => refText(chapterBase(t) + 1, chapterBase(t) + Math.max(1, t.verseCount));

const chapterItems: CtxItem<'chapter'>[] = [
  {
    id: 'chapter.info',
    kinds: ['chapter'],
    group: 'info',
    label: (t, trl) => trl('ctx.chapter.info', { ref: `${t.bookName} ${t.chapter}`, n: t.verseCount, version: t.version }),
  },
  { id: 'chapter.copyRef', kinds: ['chapter'], group: 'copy', order: 10, label: 'ctx.chapter.copyRef', run: (t) => copyPlain(`${t.bookName} ${t.chapter}`, t.host) },
  {
    id: 'chapter.copyLink',
    kinds: ['chapter'],
    group: 'copy',
    order: 15,
    label: 'ctx.verse.copyLink',
    run: (t) => copyLink(refLink(chapterBase(t) + 1, chapterBase(t) + Math.max(1, t.verseCount), t.version)),
  },
  {
    id: 'chapter.copyText',
    kinds: ['chapter'],
    group: 'copy',
    order: 20,
    visible: (t) => t.verses.length > 0,
    label: 'ctx.chapter.copyText',
    run: (t) => {
      const canonIds = t.verses.flatMap((v) => v.canonIds).sort((a, b) => a - b);
      return copyVerses({ kind: 'verses', version: t.version, protected: t.protected, book: t.book, chapter: t.chapter, host: t.host, canonIds, verses: t.verses }, 'cited');
    },
  },
  {
    id: 'chapter.guide',
    kinds: ['chapter'],
    group: 'study',
    order: 10,
    label: 'ctx.chapter.guide',
    run: (t) => showPassageIn('guide', groupOf(t), { book: t.book, chapter: t.chapter }),
  },
  { id: 'chapter.bookPage', kinds: ['chapter'], group: 'study', order: 20, label: 'ctx.book.page', run: (t) => openEntity('book', t.book) },
  {
    id: 'chapter.parallel',
    kinds: ['chapter'],
    group: 'view',
    order: 10,
    visible: (t) => t.host != null && !t.host.pane,
    label: 'ctx.verse.parallel',
    checked: (t) => t.host!.mode === 'parallel',
    run: (t) => t.host!.setMode(t.host!.mode === 'parallel' ? 'read' : 'parallel'),
  },
  {
    id: 'chapter.interlinear',
    kinds: ['chapter'],
    group: 'view',
    order: 20,
    visible: (t) => t.host != null,
    label: 'ctx.verse.interlinear',
    checked: (t) => t.host!.mode === 'interlinear',
    run: (t) => t.host!.setMode(t.host!.mode === 'interlinear' ? 'read' : 'interlinear'),
  },
  {
    id: 'chapter.present',
    kinds: ['chapter'],
    group: 'present',
    order: 10,
    visible: (t) => t.verseCount > 0,
    label: 'ctx.chapter.present',
    run: async (t) => {
      const err = await presentFrom({ kind: 'range', from: chapterBase(t) + 1, to: chapterBase(t) + t.verseCount, version: t.version });
      if (err) throw new Error(err);
    },
  },
  {
    id: 'chapter.pdf',
    kinds: ['chapter'],
    group: 'more',
    order: 10,
    label: 'ctx.chapter.pdf',
    run: (t) => openPanel('pdf', { template: 'studyFolder', passages: chapterRef(t), version: t.version, nav: Date.now() }, { reuse: true }),
  },
  {
    id: 'chapter.favourite',
    kinds: ['chapter'],
    group: 'more',
    order: 30,
    label: 'ctx.chapter.favourite',
    run: async (t) => {
      await userApi.addBookmark({ type: 'bible', version: null, canonFrom: chapterBase(t) + 1, canonTo: chapterBase(t) + Math.max(1, t.verseCount) }, `${t.bookName} ${t.chapter}`);
      t.host?.message(tr('mark.favourited'));
    },
  },
  { id: 'chapter.goto', kinds: ['chapter'], group: 'more', order: 40, visible: (t) => t.host != null, label: 'ctx.chapter.goto', accel: 'mod+l', run: (t) => t.host!.pick() },
  { id: 'chapter.openPanel', kinds: ['chapter'], group: 'open', order: 10, label: 'ctx.verse.openPanel', run: (t) => openReaderPanel(t, false) },
  { id: 'chapter.openWindow', kinds: ['chapter'], group: 'open', order: 20, label: 'ctx.verse.openWindow', run: (t) => openReaderPanel(t, true) },
  {
    id: 'chapter.book',
    kinds: ['chapter'],
    group: 'nested',
    label: (t, trl) => trl('ctx.chapter.book', { book: t.bookName }),
    children: async (t, _trl, lang) => {
      const book: BookTarget = { kind: 'book', version: t.version, book: t.book, bookName: t.bookName, chapterCount: t.chapterCount, host: t.host };
      return asChildren((await resolveMenu(book, lang)).filter((n) => !(n.type === 'item' && n.id === 'book.info')));
    },
  },
];

const bookItems: CtxItem<'book'>[] = [
  { id: 'book.info', kinds: ['book'], group: 'info', label: (t, trl) => trl('ctx.book.info', { book: t.bookName, n: t.chapterCount }) },
  { id: 'book.page', kinds: ['book'], group: 'study', order: 10, label: 'ctx.book.page', run: (t) => openEntity('book', t.book) },
  { id: 'book.overview', kinds: ['book'], group: 'study', order: 20, label: 'ctx.book.overview', run: () => openPanel('explore', { tab: 'books' }, { reuse: true }) },
  { id: 'book.first', kinds: ['book'], group: 'more', order: 10, visible: (t) => t.host != null, label: 'ctx.book.first', run: (t) => t.host!.go({ book: t.book, chapter: 1 }) },
  { id: 'book.copyName', kinds: ['book'], group: 'copy', order: 10, label: 'ctx.book.copyName', run: (t) => copyPlain(t.bookName, t.host) },
];

contribute<'word' | 'verse' | 'verses' | 'chapter'>({
  id: 'text.copySelection',
  kinds: ['word', 'verse', 'verses', 'chapter'],
  group: 'copy',
  order: 0,
  visible: (t) => !t.protected && !!t.textSelection,
  label: 'ctx.copySelection',
  accel: 'mod+c',
  run: (t) => copyPlain(t.textSelection!, t.host),
});
// -------------------------------------------------------------------------------------------------
// Split view pane (plan 1.0.0 PC3)
// -------------------------------------------------------------------------------------------------

defineGroup('pane', 650);
const PANE = ['word', 'verse', 'verses', 'chapter'] as const;
type PaneKind = (typeof PANE)[number];
const inPane = (t: TargetMap[PaneKind]) => t.host?.pane != null;
const paneItems: CtxItem<PaneKind>[] = [
  { id: 'pane.coupled', kinds: PANE, group: 'pane', order: 10, visible: inPane, label: 'ctx.pane.coupled', checked: (t) => t.host!.pane!.coupled, run: (t) => t.host!.pane!.toggleCoupled() },
  { id: 'pane.sync', kinds: PANE, group: 'pane', order: 20, visible: inPane, label: 'ctx.pane.sync', run: (t) => t.host!.pane!.syncThis() },
  {
    id: 'pane.maximise',
    kinds: PANE,
    group: 'pane',
    order: 30,
    visible: inPane,
    label: (t, trl) => trl(t.host!.pane!.maximised ? 'ctx.pane.restore' : 'ctx.pane.maximise'),
    run: (t) => t.host!.pane!.toggleMaximise(),
  },
  { id: 'pane.close', kinds: PANE, group: 'pane', order: 40, visible: inPane, label: 'ctx.pane.close', run: (t) => t.host!.pane!.close() },
];

contribute(paneItems);
contribute(wordItems);
contribute(verseItems);
contribute(chapterItems);
contribute(bookItems);

/** For the "Open in new window" fallback of other panels. */
export { openReaderPanel };

// Meaning chart (wordstudy-charts): word study opens with the "meaning" donut first.
provide<'word' | 'lexiconEntry'>(SLOT.wordMeaningChart, (t) => {
  const w = t.kind === 'word' ? mainWord(t) : { testament: t.testament, strong: t.strong };
  if (!w || w.strong == null) return;
  openPanel('wordstudy', { group: null, testament: w.testament, strong: w.strong, devDim: 'sense' });
});
