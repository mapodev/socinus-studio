/**
 * Groups of the context menus and the slots that features landing later fill in.
 *
 * A slot is an item that is already placed (label, group, order) but only shown once a feature
 * supplies its action with `provide(SLOT.x, run)`. Example (sessions pack):
 *
 *   provide<'verse'>(SLOT.verseOpenSession, (t) => openSessionAt(t.canonIds[0], t.version));
 *
 * Features that landed before the menus (links, citations, textcrit, apologetics) contribute their
 * items directly (`panels/reader/ctxItems.ts`, `panels/work/ctxItems.ts`, `panels/search/ctxItems.ts`).
 */
import { contribute, defineGroup, hasSlot, runSlot } from './registry';
import type { TargetKind } from './types';
import './texts';

/** Menu groups, top to bottom; separators between them. */
defineGroup('info', 0);
defineGroup('study', 100, { word: 10, lexiconEntry: 10 });
defineGroup('copy', 200, { verse: 20, verses: 20, chapter: 20, searchHit: 20, workBlock: 20 });
defineGroup('mark', 300);
defineGroup('view', 400);
defineGroup('present', 500);
defineGroup('more', 550);
defineGroup('open', 600);
defineGroup('nested', 700);

/** Slot ids (stable API for other packs). */
export const SLOT = {
  /** sessions pack. */
  verseOpenSession: 'verse.openSession',
  /** read aloud (TTS of free editions). */
  verseReadAloud: 'verse.readAloud',
  /** wordstudy-charts pack: meaning chart of the lemma. */
  wordMeaningChart: 'word.meaningChart',
  /** quick-lookup pack. */
  wordQuickLookup: 'word.quickLookup',
  /** reading plans: add a chapter to a custom plan. */
  chapterReadingPlan: 'chapter.readingPlan',
} as const;

function slotItem(id: string, kinds: readonly TargetKind[], label: string, group: string, order: number): void {
  contribute({ id, kinds, label, group, order, visible: () => hasSlot(id), run: (t) => runSlot(id, t) });
}

slotItem(SLOT.verseOpenSession, ['verse', 'verses', 'chapter'], 'ctx.verse.openSession', 'open', 30);
slotItem(SLOT.verseReadAloud, ['verse', 'verses', 'chapter'], 'ctx.verse.readAloud', 'more', 30);
slotItem(SLOT.wordMeaningChart, ['word', 'lexiconEntry'], 'ctx.word.meaningChart', 'study', 15);
slotItem(SLOT.wordQuickLookup, ['word'], 'ctx.word.quickLookup', 'study', 70);
slotItem(SLOT.chapterReadingPlan, ['chapter'], 'ctx.chapter.plan', 'more', 20);
