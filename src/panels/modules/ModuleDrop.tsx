/**
 * Drag-and-drop of files anywhere on the window (Tauri file drop): shows an overlay while files
 * hover; documents (DOCX, ODT, Markdown, text, HTML, PDF, EPUB) become personal books in one step
 * on the shelf, everything else is queued for the module manager. Rust approved the dropped files
 * before this runs (`windows::on_window_event`, ADR 0009).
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
import { isBookFile } from '../mybooks/model';
import { requestShelf } from '../mybooks/requests';
import { unclaimed } from '../../app/dropClaims';
import { useModuleImport } from './importStore';
import { usePack } from '../../app/studypack/store';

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
        (all) => {
          // A visible reference auditor takes its manuscript; study packs (N53) open the pack
          // import, documents become books, everything else is a module.
          const dropped = unclaimed(all);
          const pack = dropped.find((p) => /\.sstudy$/i.test(p));
          if (pack) usePack.getState().openImport(pack);
          const rest = dropped.filter((p) => !/\.sstudy$/i.test(p));
          const books = rest.filter(isBookFile);
          if (books.length > 0) requestShelf({ kind: 'files', paths: books });
          const paths = rest.filter((p) => !isBookFile(p));
          if (paths.length === 0) return;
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
