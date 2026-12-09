/**
 * Module import, delete, rename and enable/disable are undone in Rust (`CustomOp::Module…`,
 * `commands/undo_custom.rs`); afterwards Rust sends `user-data-changed {area: 'modules'}`. Here
 * the module lists (manager, commentaries, dictionaries, books) reload.
 */
import { inTauri, listenUserDataChanged } from '../../../ipc/api';
import { useModuleImport } from '../../../panels/modules/importStore';

let started = false;

export function startModuleRefresh(): void {
  if (started || !inTauri()) return;
  started = true;
  void listenUserDataChanged((area) => {
    if (area === 'modules' || area === 'all') useModuleImport.getState().bump();
  });
}
