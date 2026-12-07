/** Lexikon (Grundgerüst P0): Strong-Eintrag des in der Gruppe gewählten Wortes. */
import { useEffect, useState } from 'react';
import { api, type StrongEntry } from '../../ipc/api';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';

export function LexiconPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const word = useLinks((s) => (group ? s.word[group] : null));
  const [entry, setEntry] = useState<StrongEntry | null>(null);

  useEffect(() => {
    if (!word) return;
    api.getStrong(word.testament, word.strong).then(setEntry).catch(() => setEntry(null));
  }, [word]);

  const def = entry ? (uiLang === 'en' ? entry.defEn : entry.defDe ?? entry.defEn) : null;
  const gloss = entry ? (uiLang === 'en' ? entry.glossEn : entry.glossDe ?? entry.glossEn) : null;

  return (
    <div className="panel lexicon">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.lexicon')}</span>
      </PanelHeader>
      <div className="lexicon-body">
        {!entry && <p className="muted">{t('lexicon.empty')}</p>}
        {entry && (
          <>
            <div className={`lemma ${entry.testament === 'OT' ? 'hebrew' : 'greek'}`}>{entry.lemma}</div>
            <div className="lemma-meta">
              <span className="strong-no">
                {entry.testament === 'OT' ? 'H' : 'G'}
                {entry.number}
              </span>
              {entry.translit && <span>{entry.translit}</span>}
              {gloss && <span className="gloss">{gloss}</span>}
            </div>
            {/* Definitionen stammen aus dem eigenen Lexikon (HTML mit <b>/<i>), nicht aus Nutzereingaben. */}
            {def && <div className="definition" dangerouslySetInnerHTML={{ __html: sanitizeLexiconHtml(def) }} />}
          </>
        )}
      </div>
    </div>
  );
}

/** Lässt nur <b>, <i>, <br>, <p> zu; alles andere wird als Text gezeigt. */
export function sanitizeLexiconHtml(html: string): string {
  const escaped = html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return escaped
    .replace(/&lt;(\/?)(b|i|p|br)\s*\/?&gt;/gi, '<$1$2>')
    .replace(/\n/g, '<br>');
}
