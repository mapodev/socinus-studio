/** Kopfzeile eines Panels: Inhalt links, Verknüpfungsgruppe rechts (A/B/C oder keine). */
import type { ReactNode } from 'react';
import { LINK_GROUPS, type LinkGroup } from '../app/store';
import { useT } from '../app/i18n';
import { recordGroupChange } from '../app/undo/handlers/panels';
import type { PanelProps } from './registry';

export function usePanelGroup(props: PanelProps): [LinkGroup | null, (g: LinkGroup | null) => void] {
  const group = (props.params.group ?? null) as LinkGroup | null;
  const set = (g: LinkGroup | null) => {
    recordGroupChange(props.api.id, props.api.title ?? '', group, g);
    props.api.updateParameters({ ...props.params, group: g });
  };
  return [group, set];
}

export function PanelHeader({ children, props }: { children?: ReactNode; props: PanelProps }) {
  const t = useT();
  const [group, setGroup] = usePanelGroup(props);
  return (
    <div className="panel-header">
      <div className="panel-header-main">{children}</div>
      <div className="link-chips" title={t('link.group')}>
        {LINK_GROUPS.map((g) => (
          <button
            key={g}
            type="button"
            className={`link-chip link-${g}${group === g ? ' active' : ''}`}
            onClick={() => setGroup(group === g ? null : g)}
            aria-pressed={group === g}
            aria-label={`${t('link.group')} ${g}`}
          >
            {g}
          </button>
        ))}
      </div>
    </div>
  );
}
