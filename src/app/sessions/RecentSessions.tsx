/** "Recent sessions" on the start page: reopen a closed session (layout and passages), rename, delete. */
import { ArrowRight, Pencil, Trash2 } from 'lucide-react';
import { FIRST_PASSAGE } from '../firstRun';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { displayName, parseLinks, passageTitle, recentSessions, relativeTime } from './model';
import { deleteSession, openSession, promptRename, useSession } from './sessions';
import './sessions.css';

export function RecentSessions({ max = 6 }: { max?: number }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const list = useSession((s) => s.list);
  const self = useSession((s) => s.id);
  const items = recentSessions(list, self, max);
  if (items.length === 0) return null;
  return (
    <section className="home-section session-recent" aria-label={t('session.recent')}>
      <h2 className="home-h">{t('session.recent')}</h2>
      <ul className="session-cards">
        {items.map((s) => {
          const links = parseLinks(s.links, { ...FIRST_PASSAGE });
          const where = links ? passageTitle(links.passage.A, lang) : '';
          return (
            <li key={s.id} className={`session-card${s.window ? ' is-open' : ''}`}>
              <button type="button" className="session-card-main" onClick={() => openSession(s.id)} title={t('session.open')}>
                <span className="session-card-name">{displayName(s.name, t('session.untitled'))}</span>
                <span className="session-card-sub">
                  {[where, s.panels > 1 ? t('session.panels', { n: s.panels }) : s.panels === 1 ? t('session.onePanel') : '', s.window ? t('session.openNow') : relativeTime(s.lastUsed, lang)].filter(Boolean).join(' · ')}
                </span>
                <ArrowRight size={14} className="session-card-go" aria-hidden />
              </button>
              <span className="session-card-tools">
                <button type="button" className="icon-btn" title={t('session.rename')} aria-label={t('session.rename')} onClick={() => promptRename(s.id, s.name)}>
                  <Pencil size={13} />
                </button>
                {!s.window && (
                  <button type="button" className="icon-btn" title={t('session.delete')} aria-label={t('session.delete')} onClick={() => deleteSession(s.id)}>
                    <Trash2 size={13} />
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
