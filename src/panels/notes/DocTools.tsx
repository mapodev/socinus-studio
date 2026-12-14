/**
 * Shared tools of the document editors (notes, Bible study, sermon): the folder a document lives
 * in (notebooks, L69) and its export as Markdown or PDF (B35).
 */
import { useEffect, useRef, useState } from 'react';
import type { DockviewPanelApi } from 'dockview-react';
import { FileDown, FileText, Printer } from 'lucide-react';
import { userApi } from '../../ipc/api';
import { useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { LIST_DELAY_MS, errorText, isDocumentEdit, useUserData } from '../../app/userData';
import { printPdf, saveMarkdown, savePdf } from '../../app/docExport';
import './docTexts';
import './notes.css';

export function FolderSelect({ documentId, folderId }: { documentId: number; folderId: number | null }) {
  const t = useT();
  // folders and their counts change with documents created, moved or deleted, never with typing
  const folders = useUserData(() => userApi.listFolders(), ['documents'], [], { delayMs: LIST_DELAY_MS, ignore: isDocumentEdit });
  const [value, setValue] = useState<number | null>(folderId);
  return (
    <label className="doc-folder">
      <span>{t('doc.folder')}</span>
      <select
        value={value ?? ''}
        onChange={(e) => {
          const next = e.target.value === '' ? null : Number(e.target.value);
          setValue(next);
          void userApi.moveDocument(documentId, next).catch(() => setValue(value));
        }}
      >
        <option value="">{t('doc.noFolder')}</option>
        {folders.data?.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
    </label>
  );
}

interface ExportProps {
  documentId: number;
  /** Saves pending edits first. */
  beforeExport?: () => Promise<void>;
  /** Bible studies: leader version (answers, notes) or participant version. */
  leader?: boolean;
  /** Shown before the buttons ("Leader", "Participants"). */
  label?: string;
  onStatus: (message: string | null, error?: boolean) => void;
  /** The panel's API: File › Export and Print in the menus act on the active panel's document. */
  panelApi?: DockviewPanelApi;
}

/** Markdown, PDF and print of one document (one variant). */
export function ExportButtons({ documentId, beforeExport, leader = true, label, onStatus, panelApi }: ExportProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [busy, setBusy] = useState(false);

  const run = async (kind: 'md' | 'pdf' | 'print') => {
    setBusy(true);
    onStatus(null);
    try {
      await beforeExport?.();
      const d = await userApi.getDocument(documentId);
      const ctx = {
        lang,
        defaultVersion,
        leader,
        referenceOnly: t('doc.referenceOnly'),
        sermon: { kind: t('doc.kind.sermon'), sermonText: t('doc.sermonText'), illustration: t('doc.illustration'), note: t('doc.note') },
      };
      if (kind === 'md') {
        const path = await saveMarkdown(d, ctx);
        if (path) onStatus(t('doc.exported', { path }));
      } else if (kind === 'pdf') {
        const saved = await savePdf(d, ctx, label);
        if (saved) onStatus(t('doc.exported', { path: saved.path }));
      } else {
        await printPdf(d, ctx);
      }
    } catch (e) {
      onStatus(errorText(e, t), true);
    } finally {
      setBusy(false);
    }
  };

  // Menu entries reach the buttons of the active panel.
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!panelApi) return;
    const kinds: Record<string, 'md' | 'pdf' | 'print'> = { 'export-pdf': 'pdf', 'export-markdown': 'md', print: 'print' };
    const onAction = (e: Event) => {
      const kind = kinds[(e as CustomEvent<string>).detail];
      if (kind && panelApi.isActive) void runRef.current(kind);
    };
    window.addEventListener('sozzini:action', onAction);
    return () => window.removeEventListener('sozzini:action', onAction);
  }, [panelApi]);

  return (
    <span className="doc-export" role="group" aria-label={label ?? t('doc.export')}>
      {label && <span className="doc-export-label">{label}</span>}
      <button type="button" className="note-tool" disabled={busy} title={t('doc.print')} aria-label={`${t('doc.print')}${label ? ` – ${label}` : ''}`} onClick={() => void run('print')}>
        <Printer size={16} />
      </button>
      <button type="button" className="note-tool" disabled={busy} title={t('doc.exportPdf')} aria-label={`${t('doc.exportPdf')}${label ? ` – ${label}` : ''}`} onClick={() => void run('pdf')}>
        <FileText size={16} />
      </button>
      <button
        type="button"
        className="note-tool"
        disabled={busy}
        title={t('doc.exportMarkdown')}
        aria-label={`${t('doc.exportMarkdown')}${label ? ` – ${label}` : ''}`}
        onClick={() => void run('md')}
      >
        <FileDown size={16} />
      </button>
    </span>
  );
}
