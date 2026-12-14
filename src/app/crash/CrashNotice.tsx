/**
 * After a start that follows an abnormal end (a Rust panic, or no clean exit): a strip with "Send
 * crash report …" until the user dismisses it. Non-modal; nothing is sent by itself.
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { crashApi, type CrashPrevious } from '../../ipc/crash';
import { useT } from '../i18n';
import { useCrashReport } from './CrashReportDialog';
import './texts';

export function CrashNotice() {
  const t = useT();
  const [previous, setPrevious] = useState<CrashPrevious | null>(null);
  const open = useCrashReport((s) => s.open);
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    let stop: (() => void) | undefined;
    // Every restored window shows the notice; dismissing it in one hides it in all.
    void crashApi
      .onDismissed(() => setPrevious(null))
      .then((u) => (alive ? (stop = u) : u()))
      .catch(() => undefined);
    crashApi
      .previous()
      .then((p) => alive && setPrevious(p))
      .catch(() => undefined);
    return () => {
      alive = false;
      stop?.();
    };
  }, []);
  if (!previous) return null;
  const dismiss = () => {
    setPrevious(null);
    void crashApi.dismiss().catch(() => undefined);
  };
  return (
    <div className="hint-strip recovery-strip crash-strip" role="status">
      <span className="hint-strip-title">{t('crash.previous.title')}</span>
      <span className="recovery-text">{t(previous.panic ? 'crash.previous.panic' : 'crash.previous.unclean')}</span>
      <span className="hint-strip-end">
        <button
          type="button"
          className="hint-done"
          onClick={() => {
            open({ kind: 'previous', message: previous.panic?.message ?? null });
            dismiss();
          }}
        >
          {t('crash.send')}
        </button>
        <button type="button" className="icon-btn" aria-label={t('crash.previous.dismiss')} onClick={dismiss}>
          <X size={14} />
        </button>
      </span>
    </div>
  );
}
