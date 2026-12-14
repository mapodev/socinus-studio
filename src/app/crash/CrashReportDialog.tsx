/**
 * The crash report before anything leaves the computer: the whole redacted text (built by Rust,
 * `applog::crash`), then "Send by e-mail" (opens the mail program with the report, or its summary
 * and the full report on the clipboard), "Copy report" and "Save report …". Nothing is sent
 * automatically. Usable without the shell (the top-level error fallback renders it too).
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { inTauri } from '../../ipc/api';
import { citeApi } from '../../ipc/cite';
import { crashApi, type CrashInput } from '../../ipc/crash';
import { useT } from '../i18n';
import { crashMail } from './mail';
import './texts';
import './crash.css';

/** The open report dialog of the shell (`CrashHost`). */
export const useCrashReport = create<{ input: CrashInput | null; open: (input: CrashInput) => void; close: () => void }>()((set) => ({
  input: null,
  open: (input) => set({ input }),
  close: () => set({ input: null }),
}));

export function CrashReportDialog({ input, onClose }: { input: CrashInput; onClose: () => void }) {
  const t = useT();
  const [report, setReport] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    if (!inTauri()) {
      setStatus({ text: t('crash.failed'), error: true });
      return;
    }
    crashApi
      .report(input)
      .then((r) => live && setReport(r))
      .catch(() => live && setStatus({ text: t('crash.failed'), error: true }));
    return () => {
      live = false;
    };
    // the input of one opening does not change
  }, []);
  const version = report ? (/^Version: (.+)$/m.exec(report)?.[1] ?? '') : '';
  const copy = async (text: string) => navigator.clipboard.writeText(text);
  const run = (f: () => Promise<string | null>) => () => {
    f()
      .then((text) => text && setStatus({ text }))
      .catch(() => setStatus({ text: t('crash.actionFailed'), error: true }));
  };
  const mail = run(async () => {
    if (!report) return null;
    const { url, truncated } = crashMail(report, version, t('crash.mailNote'));
    if (truncated) await copy(report);
    await citeApi.openMail(url);
    return truncated ? t('crash.mailLong') : null;
  });
  const copyAll = run(async () => {
    if (!report) return null;
    await copy(report);
    return t('crash.copied');
  });
  const save = run(async () => {
    if (!report) return null;
    const stamp = new Date().toISOString().slice(0, 10);
    const path = await citeApi.saveFile('txt', `Socinus Studio crash report ${stamp}`, report);
    return path ? t('crash.saved') : null;
  });
  return (
    <div className="backup-backdrop crash-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="backup-dialog crash-dialog" role="dialog" aria-modal="true" aria-label={t('crash.title')} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
        <h2>{t('crash.title')}</h2>
        <p className="crash-intro">{t('crash.intro')}</p>
        <textarea className="crash-text" readOnly value={report ?? t('crash.loading')} spellCheck={false} aria-label={t('crash.title')} />
        {status && (
          <p className={`crash-status${status.error ? ' error' : ''}`} role={status.error ? 'alert' : 'status'}>
            {status.text}
          </p>
        )}
        <div className="backup-actions end">
          <button type="button" onClick={onClose}>
            {t('crash.close')}
          </button>
          <button type="button" onClick={save} disabled={!report}>
            {t('crash.save')}
          </button>
          <button type="button" onClick={copyAll} disabled={!report}>
            {t('crash.copy')}
          </button>
          <button type="button" className="primary" onClick={mail} disabled={!report}>
            {t('crash.mail')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The shell's crash report dialog, opened through [`useCrashReport`]. */
export function CrashHost() {
  const input = useCrashReport((s) => s.input);
  const close = useCrashReport((s) => s.close);
  return input ? <CrashReportDialog input={input} onClose={close} /> : null;
}
