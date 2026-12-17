/**
 * Start page: a small card pointing to the Socinus Studio section of the Socinus forum. Opens the
 * forum in the system browser only on a click; "Don't show again" hides it for good.
 */
import { ArrowRight, MessagesSquare } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { FORUM_HOST, openForum } from '../../app/forum/forum';
import { dismissForumCard, useForumCard } from '../../app/forum/hintState';
import '../../app/forum/texts';

export function ForumCard() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const dismissed = useForumCard((s) => s.dismissed);
  if (dismissed) return null;
  return (
    <section className="home-section home-forum" aria-label={t('forum.card.title')}>
      <span className="home-kind kind-forum" aria-hidden>
        <MessagesSquare size={15} />
      </span>
      <div className="home-forum-body">
        <h2 className="home-forum-title">{t('forum.card.title')}</h2>
        <p className="home-forum-text">{t('forum.card.text')}</p>
        <div className="home-forum-actions">
          <button type="button" className="home-link" onClick={() => void openForum(lang)}>
            {t('forum.open')} <span className="muted">· {FORUM_HOST}</span> <ArrowRight size={14} aria-hidden />
          </button>
          <button type="button" className="home-forum-dismiss" onClick={dismissForumCard}>
            {t('forum.card.dismiss')}
          </button>
        </div>
      </div>
    </section>
  );
}
