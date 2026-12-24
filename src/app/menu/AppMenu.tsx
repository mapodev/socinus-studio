/**
 * The menus in the shell: the in-app menu bar on Windows and Linux (macOS has the native bar) and
 * the small dialogs menu entries open (name prompt, backup, notices).
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useBackupAgent } from '../../panels/notes/backupAgent';
// The dialog frame (`.backup-backdrop`, `.backup-dialog`) of the prompt below and of other app
// dialogs; it came with the backup dialog before that loaded on demand.
import '../../panels/notes/notes.css';
import { usePack } from '../studypack/store';
import { useCopyVerses } from '../copyverses/store';
import { useLinkDialog } from '../crosslinks/store';
import { useRntEdition } from '../rntedition/store';
import { useTemplateGallery } from '../templates/store';
import { useT } from '../i18n';
import { PLATFORM } from '../platform';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { refreshMenuData } from './dynamic';
import { menuEnv, useMenuVersion } from './env';
import { MenuBar } from './MenuBar';
import { runMenuEntry } from './menuActions';
import { resolveMenus } from './state';
import './texts';
import { useDialogFocus } from '../focusTrap';

// Rarely used dialogs load when they open: every window parses the start bundle.
const BackupDialog = lazy(() => import('../../panels/notes/BackupDialog').then((m) => ({ default: m.BackupDialog })));
const PackDialog = lazy(() => import('../studypack/PackDialog').then((m) => ({ default: m.PackDialog })));
const CopyVersesDialog = lazy(() => import('../copyverses/CopyVersesDialog').then((m) => ({ default: m.CopyVersesDialog })));
const LinkDialog = lazy(() => import('../crosslinks/LinkDialog').then((m) => ({ default: m.LinkDialog })));
const RntEditionDialog = lazy(() => import('../rntedition/RntEditionDialog').then((m) => ({ default: m.RntEditionDialog })));
const TemplateGallery = lazy(() => import('../templates/TemplateGallery').then((m) => ({ default: m.TemplateGallery })));

/** In-app menu bar (Windows/Linux only; macOS has the native bar and renders nothing here). */
export function AppMenuBar() {
  return PLATFORM === 'macos' ? null : <InAppMenuBar />;
}

/** The menu model is resolved again whenever a store it reads changes: only where it is shown. */
function InAppMenuBar() {
  const v = useMenuVersion();
  const lang = useSettings((s) => s.uiLang);
  const menus = useMemo(() => {
    const { plat, env } = menuEnv();
    return resolveMenus(plat, lang, env);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `v` changes whenever a store the menus read changes
  }, [v, lang]);
  return <MenuBar menus={menus} onRun={(item) => runMenuEntry(item)} onOpen={() => void refreshMenuData()} />;
}

function Prompt() {
  const t = useT();
  const prompt = useUi((s) => s.prompt);
  const close = useUi((s) => s.closePrompt);
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!prompt) return;
    setValue(prompt.value ?? '');
    requestAnimationFrame(() => input.current?.select());
  }, [prompt]);
  const dialog = useRef<HTMLFormElement>(null);
  useDialogFocus(dialog, !!prompt, { onClose: close, modal: true, autoFocus: false });
  if (!prompt) return null;
  const submit = () => {
    const v = value.trim();
    if (!v) return;
    close();
    prompt.onSubmit(v);
  };
  return (
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        ref={dialog}
        className="backup-dialog menu-prompt"
        role="dialog"
        aria-modal="true"
        aria-label={prompt.title}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}
      >
        <h2>{prompt.title}</h2>
        <input ref={input} value={value} onChange={(e) => setValue(e.target.value)} aria-label={prompt.title} autoFocus />
        <div className="backup-actions end">
          <button type="button" onClick={close}>
            {t('menu.cancel')}
          </button>
          <button type="submit" className="primary" disabled={!value.trim()}>
            {t('menu.ok')}
          </button>
        </div>
      </form>
    </div>
  );
}

function NoticeToast() {
  const t = useT();
  const notice = useUi((s) => s.notice);
  const show = useUi((s) => s.showNotice);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => show(null), notice.action ? 15000 : notice.error ? 9000 : 5000);
    return () => window.clearTimeout(id);
  }, [notice, show]);
  if (!notice) return null;
  return (
    <div className={`menu-notice${notice.error ? ' error' : ''}`} role={notice.error ? 'alert' : 'status'}>
      <span>{notice.text}</span>
      {notice.action && (
        <button
          type="button"
          className="menu-notice-action"
          onClick={() => {
            show(null);
            notice.action!.run();
          }}
        >
          {notice.action.label}
        </button>
      )}
      <button type="button" className="icon-btn" aria-label={t('menu.close')} onClick={() => show(null)}>
        <X size={14} />
      </button>
    </div>
  );
}

/** Dialogs and notices of menu entries. */
export function MenuDialogs() {
  const backup = useUi((s) => s.backup);
  const openBackup = useUi((s) => s.openBackup);
  const packOpen = usePack((s) => s.mode !== null);
  const copyOpen = useCopyVerses((s) => s.request !== null);
  const linkOpen = useLinkDialog((s) => s.request !== null);
  const rntOpen = useRntEdition((s) => s.open);
  const templatesOpen = useTemplateGallery((s) => s.open);
  // Automatic backups and reload after a restore (F19).
  useBackupAgent();
  return (
    <>
      <Prompt />
      <NoticeToast />
      {backup && (
        <Suspense fallback={null}>
          <BackupDialog mode={backup} onClose={() => openBackup(null)} />
        </Suspense>
      )}
      {packOpen && (
        <Suspense fallback={null}>
          <PackDialog />
        </Suspense>
      )}
      {copyOpen && (
        <Suspense fallback={null}>
          <CopyVersesDialog />
        </Suspense>
      )}
      {linkOpen && (
        <Suspense fallback={null}>
          <LinkDialog />
        </Suspense>
      )}
      {rntOpen && (
        <Suspense fallback={null}>
          <RntEditionDialog />
        </Suspense>
      )}
      {templatesOpen && (
        <Suspense fallback={null}>
          <TemplateGallery />
        </Suspense>
      )}
    </>
  );
}
