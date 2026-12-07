/** Standalone context panel: the context rail for the verse of the link group. */
import './texts';
import { useLinks, useSettings, type Passage } from '../../app/store';
import { useT } from '../../app/i18n';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { ContextRail } from './ContextRail';
import { canonOfPassage } from './rail';

export function ContextPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const passage = useLinks((s) => (group ? s.passage[group] : null));
  const setPassage = useLinks((s) => s.setPassage);
  const canonId = group ? canonOfPassage(passage) : ((props.params.canonId as number | undefined) ?? null);
  const onPassage = (p: Passage) => group && setPassage(group, p);

  return (
    <div className="panel context">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.context')}</span>
      </PanelHeader>
      <ContextRail canonId={canonId} group={group} version={(props.params.version as string | undefined) ?? defaultVersion} onPassage={onPassage} />
    </div>
  );
}
