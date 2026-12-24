/**
 * Unsaved changes that a close would drop: editors without autosave (the quiz builder, FEATURES
 * N25/A9: owner decision 2026-12-17, warn instead of autosave), and editors with autosave whose
 * last save failed (full disk, a title over the limit). Such an editor registers what it holds;
 * quitting, closing its window (`quitSave.ts`, held by Rust while the question is open:
 * `app_quit_hold` / `app_quit_cancel`), closing its panel (`closePanel`), a step that replaces
 * every panel (`replaceLayout`) and switching the document in the panel ask first. Edits that were
 * not tried yet are written by the quit-save round and need no question.
 */
import { addTexts, translate } from './i18n';
import { confirmPart, confirmStep } from './confirm';
import { useSettings } from './store';

addTexts({
  de: {
    'unsaved.message': 'Nicht gespeicherte Änderungen: {items}.',
    'unsaved.quit': 'Socinus Studio trotzdem beenden? Die Änderungen gehen verloren.',
    'unsaved.close': 'Fenster trotzdem schließen? Die Änderungen gehen verloren.',
    'unsaved.closePanel': 'Bereich trotzdem schließen? Die Änderungen gehen verloren.',
    'unsaved.leave': 'Änderungen verwerfen?',
    'unsaved.quitAnyway': 'Beenden ohne Speichern',
    'unsaved.closeAnyway': 'Schließen ohne Speichern',
    'unsaved.discard': 'Verwerfen',
  },
  en: {
    'unsaved.message': 'Unsaved changes: {items}.',
    'unsaved.quit': 'Quit Socinus Studio anyway? The changes will be lost.',
    'unsaved.close': 'Close the window anyway? The changes will be lost.',
    'unsaved.closePanel': 'Close the panel anyway? The changes will be lost.',
    'unsaved.leave': 'Discard the changes?',
    'unsaved.quitAnyway': 'Quit Without Saving',
    'unsaved.closeAnyway': 'Close Without Saving',
    'unsaved.discard': 'Discard',
  },
  pl: {
    'unsaved.message': 'Niezapisane zmiany: {items}.',
    'unsaved.quit': 'Mimo to zamknąć Socinus Studio? Zmiany zostaną utracone.',
    'unsaved.close': 'Mimo to zamknąć okno? Zmiany zostaną utracone.',
    'unsaved.closePanel': 'Mimo to zamknąć panel? Zmiany zostaną utracone.',
    'unsaved.leave': 'Odrzucić zmiany?',
    'unsaved.quitAnyway': 'Zakończ bez zapisywania',
    'unsaved.closeAnyway': 'Zamknij bez zapisywania',
    'unsaved.discard': 'Odrzuć',
  },
});

/** What an editor holds unsaved: a name for the question and the panel it belongs to. */
export interface UnsavedWork {
  /** Shown in the question, e.g. "Quiz „Römer 8“". */
  title: string;
  /** Dockview panel id; closing that panel asks. */
  panelId?: string;
}

/** What is being done when the question comes. */
export type UnsavedAction = 'quit' | 'close' | 'closePanel' | 'leave';

const sources = new Set<() => UnsavedWork | null>();

/**
 * Registers an editor's unsaved state (`get` returns null while everything is saved). Returns the
 * function that removes it (on unmount).
 */
export function registerUnsaved(get: () => UnsavedWork | null): () => void {
  sources.add(get);
  return () => void sources.delete(get);
}

/** The unsaved work of this window, or only of one panel. */
export function unsavedWork(panelId?: string): UnsavedWork[] {
  const out: UnsavedWork[] = [];
  for (const get of sources) {
    let w: UnsavedWork | null = null;
    try {
      w = get();
    } catch {
      // a broken editor must not keep the others from asking (nor the app from quitting)
    }
    if (w && (panelId == null || w.panelId === panelId)) out.push(w);
  }
  return out;
}

/** At most this many titles are named in the question; the rest is counted. */
export const UNSAVED_NAMED = 3;

/** The question for `work` and `action` in `lang`, with the confirming button's label. */
export function unsavedQuestion(work: readonly UnsavedWork[], action: UnsavedAction, lang: 'de' | 'en' | 'pl'): { message: string; ok: string } {
  const names = work.slice(0, UNSAVED_NAMED).map((w) => confirmPart(w.title));
  const rest = work.length - names.length;
  const items = rest > 0 ? `${names.join(', ')} (+${rest})` : names.join(', ');
  const head = translate(lang, 'unsaved.message', { items });
  const ok = action === 'quit' ? 'unsaved.quitAnyway' : action === 'leave' ? 'unsaved.discard' : 'unsaved.closeAnyway';
  return { message: `${head}\n\n${translate(lang, `unsaved.${action}`)}`, ok: translate(lang, ok) };
}

/**
 * Runs `go` at once when `work` is empty, otherwise once the user agreed to drop it (`keep` when
 * the user keeps it).
 */
export function afterDiscard(work: readonly UnsavedWork[], action: UnsavedAction, go: () => void, keep?: () => void): void {
  if (work.length === 0) go();
  else void confirmDiscard(work, action).then((ok) => (ok ? go() : keep?.()));
}

/** True when there is nothing unsaved, or the user agrees to drop it. */
export async function confirmDiscard(work: readonly UnsavedWork[], action: UnsavedAction): Promise<boolean> {
  if (work.length === 0) return true;
  const { message, ok } = unsavedQuestion(work, action, useSettings.getState().uiLang);
  return confirmStep(message, ok);
}
