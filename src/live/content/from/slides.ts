/**
 * Decks for the Live Studio (package S5), workspace side and pure:
 *
 * - `slideMessage`: the bridge's `slide` frame of what the presentation shows (follow mode), with
 *   the text of quote slides, protected Bible slides and protected compare columns emptied. Rust
 *   empties them again (`live/bridge.rs`); the Live Studio fetches quote text through the guard.
 * - `deckEntries`: "Send deck to run sheet", one `slide` entry per slide of a saved deck (its
 *   speaker notes as the entries' private notes, never painted).
 */
import type { LiveMessage } from '../../../ipc/liveBridge';
import type { Deck, Slide } from '../../../panels/slides/deck';
import { MAX_RUN_ITEMS, MAX_RUN_LABEL, MAX_RUN_NOTES, MAX_SLIDE_INDEX, newId as makeId, type RunSlide } from '../../scene/model';

/** The `group.docId` of a deck. */
export const deckDocId = (id: string): string => `deck:${id}`;

/** A slide with the text of quote slides, protected Bible slides and protected columns emptied. */
export function withoutProtectedText(s: Slide): Slide {
  if (s.kind === 'quote' || (s.kind === 'verse' && s.protected)) return { ...s, text: '' };
  if (s.kind === 'compare' && s.columns.some((c) => c.protected)) return { ...s, columns: s.columns.map((c) => (c.protected ? { ...c, text: '' } : c)) };
  return s;
}

/** What the presentation shows (the fields of the slides store this needs). */
export interface PresentedState {
  presenting: boolean;
  mode: 'edit' | 'present' | 'live';
  deck: Deck;
  liveSlides: readonly Slide[];
  current: number;
  blackout: boolean;
}

/**
 * The `slide` frame of a presentation: the slide shown (null at the end of the deck and while
 * blacked out), its deck (null in live mode) and design. `count: 0` says no presentation runs.
 * Speaker notes stay in the workspace.
 */
export function slideMessage(s: PresentedState): Extract<LiveMessage, { type: 'slide' }> {
  const design = { style: s.deck.style, theme: s.deck.theme ?? 'socinus', format: s.deck.format };
  if (!s.presenting) return { type: 'slide', deckId: null, index: 0, count: 0, design, slide: null };
  const slides = s.mode === 'live' ? s.liveSlides : s.deck.slides;
  const shown = s.blackout ? null : (slides[s.current] ?? null);
  const slide = shown ? { ...withoutProtectedText(shown), notes: '' } : null;
  return { type: 'slide', deckId: s.mode === 'live' ? null : s.deck.id, index: Math.min(s.current, MAX_SLIDE_INDEX), count: Math.max(1, slides.length), design, slide };
}

/** One `slide` entry per slide of a saved deck (at most the run sheet's length), in one group. */
export function deckEntries(deck: Deck, newId: () => string = makeId): RunSlide[] {
  const group = { docId: deckDocId(deck.id), cueId: '', title: deck.title.slice(0, MAX_RUN_LABEL), plannedS: null };
  return deck.slides.slice(0, Math.min(MAX_RUN_ITEMS, MAX_SLIDE_INDEX + 1)).map((slide, index) => {
    const notes = slide.notes.trim().slice(0, MAX_RUN_NOTES);
    return { id: newId(), kind: 'slide', deckId: deck.id, index, group, ...(notes ? { notes } : {}) };
  });
}
