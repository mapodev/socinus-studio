/** The one-time, non-modal "Something not working? Report it on GitHub" hint (V031-PLAN P2). */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n';
import { useFocusMode } from '../appearance/focusMode';
import { useSlidesPresenting } from '../../panels/slides/lazy';
import { hintAllowed, hintDone, markHintDone, shouldShowHint, startReportHint, useReportHint } from './hintState';
import { reportProblem, showLog } from './report';
import './log.css';

export function ReportHint() {
  const t = useT();
  const pending = useReportHint((s) => s.pending);
  const focusMode = useFocusMode((s) => s.active);
  const presenting = useSlidesPresenting((s) => s.presenting);
  const logOpen = useReportHint((s) => s.logPanels > 0);
  const muted = useReportHint((s) => s.muted);
  const [focused, setFocused] = useState(() => typeof document !== 'undefined' && document.hasFocus());
  const [shown, setShown] = useState(false);

  useEffect(() => startReportHint(), []);
  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
    };
  }, []);
  useEffect(() => {
    if (shown || !shouldShowHint({ done: hintDone(), pending, focusMode, presenting, windowFocused: focused, logOpen, muted })) return;
    // Shown once per installation: marked at once, so no other window shows it too.
    markHintDone();
    setShown(true);
  }, [shown, pending, focusMode, presenting, focused, logOpen, muted]);

  if (!shown || !hintAllowed({ focusMode, presenting, logOpen, muted })) return null;
  const close = () => setShown(false);
  return (
    <div className="report-hint" role="status">
      <span className="report-hint-band" aria-hidden />
      <p className="report-hint-text">{t('log.hint.text')}</p>
      <div className="report-hint-actions">
        <button
          type="button"
          onClick={() => {
            close();
            showLog();
          }}
        >
          {t('log.hint.show')}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            close();
            void reportProblem();
          }}
        >
          {t('log.hint.report')}
        </button>
      </div>
      <button type="button" className="icon-btn report-hint-close" aria-label={t('log.hint.close')} title={t('log.hint.close')} onClick={close}>
        <X size={14} />
      </button>
    </div>
  );
}
