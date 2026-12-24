/**
 * Shared names of the document builders (`from/*.ts`, package S4) that the Live Studio's cards and
 * the workspace's prompter read too; kept apart (no imports) so neither loads the other's code.
 */
import type { DisplayLang } from '../../../core/bibleref';
import type { LiveBridgeState } from '../../../ipc/liveBridge';

/** `group.cueId` of the outline entry before a document's cues. */
export const OUTLINE_CUE = 'outline';
/** `group.cueId` of the recap entry after a document's cues (an `outline` entry shown as recap). */
export const RECAP_CUE = 'recap';

/** The reference language of a UI language (German for any other). */
export const refLang = (lang: string): DisplayLang => (lang === 'en' || lang === 'pl' ? lang : 'de');

/** The label of a point as the outline lists it (and the outline card finds it again). */
export const pointLabel = (p: { number: string; title: string; sub?: string }): string => [p.number.trim(), p.title.trim()].filter(Boolean).join(' ') || (p.sub ?? '').trim();

/** The `group.docId` of a sermon document. */
export const sermonDocId = (id: number): string => `sermon:${id}`;
/** The `group.docId` of a note document. */
export const noteDocId = (id: number): string => `note:${id}`;
/** The `group.docId` of a book-builder project. */
export const bookDocId = (id: number): string => `book:${id}`;

/** The prompter's live line (package S8): labels of the entries on air and next, and whether the stream is live. */
export interface LiveLine {
  onAir: string;
  next: string;
  live: boolean;
}

/** Workspace side: the live line of the Live Studio's state, null while it is closed. Labels only. */
export function liveLineOf(state: LiveBridgeState | null): LiveLine | null {
  if (!state || !Array.isArray(state.entries)) return null;
  const label = (id: unknown) => {
    if (typeof id !== 'string') return '';
    const l = state.entries.find((e) => e?.id === id)?.label;
    return typeof l === 'string' ? l : '';
  };
  return { onAir: label(state.onAir), next: label(state.next), live: state.phase === 'live' };
}

/**
 * Workspace side: the prompter cue matching the Live Studio's entry on air, or null (no state,
 * nothing on air, another document, an outline or recap entry, or a cue the run does not have).
 */
export function liveCueIndex(state: LiveBridgeState | null, docId: string, blocks: readonly { cueId: string }[]): number | null {
  // From another window: checked before use.
  if (!state || typeof state.onAir !== 'string' || !Array.isArray(state.entries)) return null;
  const g = state.entries.find((e) => e?.id === state.onAir)?.group;
  if (!g || g.docId !== docId || typeof g.cueId !== 'string' || !g.cueId) return null;
  const i = blocks.findIndex((b) => b.cueId === g.cueId);
  return i >= 0 ? i : null;
}
