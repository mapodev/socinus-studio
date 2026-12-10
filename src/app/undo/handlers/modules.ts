/**
 * Module import, delete, rename and enable/disable are undone in Rust (`CustomOp::Module…`,
 * `commands/undo_custom.rs`); afterwards Rust sends `user-data-changed {area: 'modules'}`. Here
 * the module lists (manager, commentaries, dictionaries, books) reload.
 *
 * Personal books (the "My books" shelf, a dropped or picked document) are modules, too: Rust sends
 * `books-changed` after every book import, update, edit or delete, in every window. The module
 * lists reload then as well, so the book reader finds a book compiled a moment ago and "Cited in
 * your books" asks again.
 */
import { inTauri, listenUserDataChanged } from '../../../ipc/api';
import { BOOKS_CHANGED_EVENT } from '../../../ipc/books';
import { useModuleImport } from '../../../panels/modules/importStore';

let started = false;

export function startModuleRefresh(): void {
  if (started || !inTauri()) return;
  started = true;
  void listenUserDataChanged((area) => {
    if (area === 'modules' || area === 'all') useModuleImport.getState().bump();
  });
  void import('@tauri-apps/api/event').then(({ listen }) => listen(BOOKS_CHANGED_EVENT, () => useModuleImport.getState().bump()));
}
