/** Undo of "Clear search history" (the history lives in the local storage, shared by all windows). */
import { clearHistory, loadHistory, setHistory } from '../../../panels/search/history';
import { recordUi, registerUndoHandler } from '../index';

interface Entries {
  entries: string[];
}

registerUndoHandler<Entries>('search.history', {
  undo: (p) => setHistory(p.entries),
  redo: () => clearHistory(),
});

/** Clears the search history as an undoable step. */
export function clearSearchHistory(): void {
  const entries = loadHistory();
  clearHistory();
  if (entries.length === 0) return;
  recordUi({ type: 'search.history', labelKey: 'undo.search.clear-history', args: { n: entries.length }, scope: 'app', undo: { entries }, redo: { entries: [] } });
}
