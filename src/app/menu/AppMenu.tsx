/**
 * The menus in the shell: the in-app menu bar on Windows and Linux (macOS has the native bar) and
 * the small dialogs menu entries open (name prompt, backup, problem report, notices).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { version as APP_VERSION } from '../../../package.json';
import { api, inTauri, openAppLink, type ContentStatus } from '../../ipc/api';
import { BackupDialog } from '../../panels/notes/BackupDialog';
import { useBackupAgent } from '../../panels/notes/backupAgent';
import { PackDialog } from '../studypack/PackDialog';
import { CopyVersesDialog } from '../copyverses/CopyVersesDialog';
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

/** In-app menu bar (Windows/Linux only). */
export function AppMenuBar() {
  const v = useMenuVersion();
  const lang = useSettings((s) => s.uiLang);
  const menus = useMemo(() => {
    const { plat, env } = menuEnv();
    return resolveMenus(plat, lang, env);
    // `v` changes whenever any store the menus read changes.
  }, [v, lang]);
  if (PLATFORM === 'macos') return null;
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

function Report() {
  const t = useT();
  const open = useUi((s) => s.report);
  const setOpen = useUi((s) => s.openReport);
  const uiLang = useSettings((s) => s.uiLang);
  const [status, setStatus] = useState<ContentStatus | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (open && inTauri()) api.contentStatus().then(setStatus).catch(() => setStatus(null));
    setCopied(false);
  }, [open]);
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog, open, { onClose: () => setOpen(false), modal: true });
  if (!open) return null;
  const facts: [string, string][] = [
    [t('menu.report.version'), APP_VERSION],
    [t('menu.report.build'), status?.buildId ?? '–'],
    [t('menu.report.platform'), `${PLATFORM} · ${navigator.userAgent}`],
    [t('menu.report.lang'), uiLang],
  ];
  const text = facts.map(([k, v]) => `${k}: ${v}`).join('\n');
  return (
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div ref={dialog} className="backup-dialog menu-report" role="dialog" aria-modal="true" aria-label={t('menu.report.title')} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
        <h2>{t('menu.report.title')}</h2>
        <p className="small">{t('menu.report.intro')}</p>
        <dl className="menu-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="backup-actions end">
          {copied && <span className="small">{t('menu.report.copied')}</span>}
          <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>
            {t('menu.report.copy')}
          </button>
          {inTauri() && (
            <button type="button" className="primary" onClick={() => void openAppLink('report')}>
              {t('menu.report.open')}
            </button>
          )}
          <button type="button" onClick={() => setOpen(false)}>
            {t('menu.close')}
          </button>
        </div>
      </div>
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
  // Automatic backups and reload after a restore (F19).
  useBackupAgent();
  return (
    <>
      <Prompt />
      <Report />
      <NoticeToast />
      {backup && <BackupDialog mode={backup} onClose={() => openBackup(null)} />}
      <PackDialog />
      <CopyVersesDialog />
    </>
  );
}
