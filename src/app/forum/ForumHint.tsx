/** The one-time, non-modal "talk it over in the forum" hint (rules in `hintState.ts`). */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { useFocusMode } from '../appearance/focusMode';
import { useSlidesPresenting } from '../../panels/slides/lazy';
import { useReportHint } from '../log/hintState';
import { forumHintDone, markForumHintDone, shouldShowForumHint, startForumHint, useForumHint } from './hintState';
import { openForum } from './forum';
import './texts';
import '../log/log.css';

export function ForumHint() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const pending = useForumHint((s) => s.pending);
  const focusMode = useFocusMode((s) => s.active);
  const presenting = useSlidesPresenting((s) => s.presenting);
  const reportHint = useReportHint((s) => s.pending);
  const muted = useReportHint((s) => s.muted);
  const [focused, setFocused] = useState(() => typeof document !== 'undefined' && document.hasFocus());
  const [shown, setShown] = useState(false);

  useEffect(() => startForumHint(), []);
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
    if (shown || !shouldShowForumHint({ done: forumHintDone(), pending, focusMode, presenting, windowFocused: focused, reportHint, muted })) return;
    // Shown once per installation: marked at once, so no other window shows it too.
    markForumHintDone();
    setShown(true);
  }, [shown, pending, focusMode, presenting, focused, reportHint, muted]);

  if (!shown || focusMode || presenting || muted) return null;
  const close = () => setShown(false);
  return (
    <div className="report-hint forum-hint" role="status">
      <span className="report-hint-band" aria-hidden />
      <p className="report-hint-text">{t('forum.hint.text')}</p>
      <div className="report-hint-actions">
        <button
          type="button"
          className="primary"
          onClick={() => {
            close();
            void openForum(lang);
          }}
        >
          {t('forum.open')}
        </button>
      </div>
      <button type="button" className="icon-btn report-hint-close" aria-label={t('forum.hint.close')} title={t('forum.hint.close')} onClick={close}>
        <X size={14} />
      </button>
    </div>
  );
}
