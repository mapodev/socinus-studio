/** List / Analysis / KWIC switch of the Bible, Strong and grammar tabs (V040-ACCORDANCE #6). */
import { lazy } from 'react';
import { useT } from '../../../app/i18n';
import { passageOf } from '../../../app/contextmenu/common';
import { getDockApi, openPanel } from '../../../app/workspaceApi';
import type { LinkGroup } from '../../../app/store';
import { useLinks } from '../../../app/store';
import './viewTexts';

export type HitView = 'list' | 'analysis' | 'kwic';

export const HitAnalysisView = lazy(() => import('./HitAnalysisView').then((m) => ({ default: m.HitAnalysisView })));
export const KwicView = lazy(() => import('./KwicView').then((m) => ({ default: m.KwicView })));

export function ViewSwitch({ value, onChange, kwic }: { value: HitView; onChange: (v: HitView) => void; kwic: boolean }) {
  const t = useT();
  const views: HitView[] = kwic ? ['list', 'analysis', 'kwic'] : ['list', 'analysis'];
  return (
    <div className="meaning-scope search-view" role="radiogroup" aria-label={t('hits.view')}>
      {views.map((v) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          className={value === v ? 'on' : ''}
          title={v === 'list' ? t('hits.view.list') : t(`hits.view.${v}.title`)}
          onClick={() => onChange(v)}
        >
          {t(`hits.view.${v}`)}
        </button>
      ))}
    </div>
  );
}

/** Moves the link group to a verse (canon ID) and opens a reader if there is none. */
export function openVerse(group: LinkGroup | null, canonId: number, version: string): void {
  useLinks.getState().setPassage(group ?? 'A', passageOf(canonId));
  const dock = getDockApi();
  if (dock && !dock.panels.some((p) => p.api.component === 'reader')) openPanel('reader', { version });
}
