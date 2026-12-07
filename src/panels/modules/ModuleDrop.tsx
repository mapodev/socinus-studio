/**
 * Drag-and-drop of module files anywhere on the window (Tauri file drop): shows an overlay while
 * files hover, then queues them for import and opens the module manager.
 */
import './modules.css';
import './texts';
import { useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { openPanel } from '../../app/workspaceApi';
import { registerAction } from '../../app/actions';
import { useUi } from '../../app/ui';
import { inTauri } from '../../ipc/api';
import { modulesApi } from '../../ipc/modules';
import { useModuleImport } from './importStore';

registerAction('modules', {
  labelKey: 'action.modules',
  keywords: 'modules module import mybible esword theword sword zefania osis usfm epub pdf commentary dictionary kommentar wörterbuch moduły',
  run: () => {
    useUi.getState().closeSettings();
    openPanel('modules', {}, { reuse: true });
  },
});

export function ModuleDrop() {
  const t = useT();
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | null = null;
    let cancelled = false;
    modulesApi
      .onDrop(
        (paths) => {
          useModuleImport.getState().enqueue(paths);
          openPanel('modules', {}, { reuse: true });
        },
        setOver,
      )
      .then((f) => {
        if (cancelled) f();
        else off = f;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);
  if (!over) return null;
  return (
    <div className="mm-overlay" aria-hidden="true">
      <span>{t('modules.dropHere')}</span>
    </div>
  );
}
