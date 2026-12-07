/** Startseite: Status des Inhaltspakets, Layouts, Einstieg. Ausbau: Weiterlesen, Vers des Tages. */
import { useEffect, useState } from 'react';
import { api, type ContentStatus } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { PRESETS, applyPreset } from '../../app/layouts';
import { getDockApi } from '../../app/workspaceApi';
import type { PanelProps } from '../registry';

export function HomePanel(_props: PanelProps) {
  const t = useT();
  const [status, setStatus] = useState<ContentStatus | null>(null);
  useEffect(() => {
    api.contentStatus().then(setStatus).catch(() => setStatus(null));
  }, []);
  return (
    <div className="panel home">
      <div className="home-body">
        <h1 className="home-title">{t('app.name')}</h1>
        {status && !status.ok && <p className="error">{t('content.missing')}: {status.error}</p>}
        <div className="preset-grid">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" className="preset" onClick={() => { const d = getDockApi(); if (d) applyPreset(d, p.id); }}>
              {t(p.titleKey)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
