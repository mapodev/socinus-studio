/**
 * Passage pane of the sermon editor (FEATURES L64, sermon editor depth): every passage the sermon
 * cites (sermon text, chips, passages written in the text), each with its dossier badges, its
 * length when it is read aloud, the preaching-log hint when it was used before, and a button that
 * opens it in the reader of the panel's link group.
 */
import { BookOpen, ListTree, X } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { rangeLabel, type CanonRange } from '../../app/docTitle';
import { openPanel } from '../../app/workspaceApi';
import { DossierBadges } from '../dossier/DocCheck';
import { RepeatHint } from '../preachinglog/RepeatHint';
import { passageOf } from '../work/refs';
import { rangeKey } from './timing';
import './texts';

/** Most passages listed (each row may ask the preaching log once). */
export const MAX_LISTED = 60;

export function PassagePanel({
  ranges,
  readAloud,
  group,
  onClose,
}: {
  ranges: readonly CanonRange[];
  /** Words per read-aloud passage (`rangeKey`); absent: not read aloud. */
  readAloud: ReadonlyMap<string, number | null>;
  group: LinkGroup | null;
  onClose: () => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const setPassage = useLinks((s) => s.setPassage);
  const shown = ranges.slice(0, MAX_LISTED);
  return (
    <section className="sermon-passages" aria-label={t('sermon.passagesTitle', { n: ranges.length })}>
      <header className="sermon-pane-head">
        <h3>
          <ListTree size={14} aria-hidden /> {t('sermon.passagesTitle', { n: ranges.length })}
        </h3>
        <button type="button" className="icon-btn" title={t('sermon.libCancel')} aria-label={t('sermon.libCancel')} onClick={onClose}>
          <X size={13} />
        </button>
      </header>
      {ranges.length === 0 && <p className="muted small">{t('sermon.passagesNone')}</p>}
      <ul className="sermon-passage-list">
        {shown.map((r) => {
          const key = rangeKey(r);
          const words = readAloud.get(key);
          return (
            <li key={key} className="sermon-passage-row" data-range={key}>
              <div className="sermon-passage-line">
                <button
                  type="button"
                  className="icon-btn"
                  title={t('sermon.openPassage')}
                  aria-label={`${t('sermon.openPassage')}: ${rangeLabel(r, uiLang)}`}
                  onClick={() => {
                    setPassage(group ?? 'A', passageOf(r.canonFrom, r.canonTo));
                    openPanel('reader', {}, { reuse: true });
                  }}
                >
                  <BookOpen size={13} />
                </button>
                <span className="sermon-passage-label">{rangeLabel(r, uiLang)}</span>
                <DossierBadges range={r} />
                {readAloud.has(key) && words != null && <span className="muted small">{t('sermon.readAloud', { n: words })}</span>}
              </div>
              <RepeatHint ranges={[[r.canonFrom, r.canonTo]]} className="sermon-passage-repeat" />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
