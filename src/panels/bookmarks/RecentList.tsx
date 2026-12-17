/**
 * "Recently visited" tab: visited passages and works by local calendar day, newest first. One entry
 * can be removed (undoable), "Clear" empties the list (`user_clear_history`).
 */
import { X } from 'lucide-react';
import { useState } from 'react';
import { inTauri, userApi, type HistoryEntry } from '../../ipc/api';
import { bookmarksApi } from '../../ipc/bookmarks';
import { useSettings, type LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { LIST_DELAY_MS, errorText, useUserData } from '../../app/userData';
import { groupByDay, type DayGroup } from './model';
import { anchorTitle, openAnchor, type Catalog } from './nav';

/** Every visit kept (`model::HISTORY_KEEP`): one call shows them all. */
const LIMIT = 500;

/** `visible`: false while the panel sits in a hidden dock tab (reading adds a visit every chapter). */
export function RecentList({ group, catalog, visible = true }: { group: LinkGroup | null; catalog: Catalog; visible?: boolean }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [error, setError] = useState<string | null>(null);
  const history = useUserData(() => (inTauri() ? bookmarksApi.history(LIMIT) : Promise.resolve([] as HistoryEntry[])), ['history'], [], {
    delayMs: LIST_DELAY_MS,
    visible,
  });
  const groups = groupByDay(history.data ?? []);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      setError(null);
      await fn();
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const dayTitle = (g: DayGroup) => {
    if (g.ago === 0) return t('bookmarks.recent.today');
    if (g.ago === 1) return t('bookmarks.recent.yesterday');
    const [y, m, d] = g.day.split('-').map(Number);
    return new Date(y!, m! - 1, d!).toLocaleDateString(uiLang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  };
  const time = (ms: number) => new Date(ms).toLocaleTimeString(uiLang, { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="bm-recent">
      <div className="bm-toolbar">
        <span className="bm-flex" />
        <button type="button" className="bm-button" disabled={groups.length === 0} onClick={() => void act(() => userApi.clearHistory())}>
          {t('bookmarks.recent.clear')}
        </button>
      </div>
      {error && <p className="error bm-small bm-error">{error}</p>}
      {history.data && groups.length === 0 && <p className="muted bm-empty">{t('bookmarks.recent.empty')}</p>}
      <div className="bm-recent-days">
        {groups.map((g) => (
          <section key={g.day} className="bm-day">
            <h3 className="bm-day-title">{dayTitle(g)}</h3>
            <ul className="bm-rows">
              {g.entries.map((e) => (
                <li key={e.id} className="bm-row bm-visit">
                  <span className="bm-time">{time(e.visitedAt)}</span>
                  <button type="button" className="bm-ref" onClick={() => openAnchor(e.anchor, group, catalog.works)}>
                    {anchorTitle(e.anchor, uiLang, catalog.works)}
                  </button>
                  <span className="bm-flex" />
                  <button
                    type="button"
                    className="bm-icon bm-hover"
                    title={t('bookmarks.recent.remove')}
                    aria-label={t('bookmarks.recent.remove')}
                    onClick={() => void act(() => bookmarksApi.deleteHistory(e.id))}
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
