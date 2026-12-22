/**
 * "On air" on a dispute dossier's page (Live package S7): the dossier card by its free index fields
 * (title, question, passage). Sending or queueing costs nothing; the short excerpt of the answer
 * comes through the guard only when the Live Studio takes the card (`cards/dossier.ts`, O9).
 */
import { useSettings } from '../../app/store';
import type { UiLang } from '../../app/i18n';
import { OnAirButton } from '../../live/content/OnAirButton';
import { LiveDragHandle } from '../onair/DragHandle';
import { newId, type RunDossier } from '../../live/scene/model';
import { dossierById } from '../slides/dossiers';
import { refLabel } from '../work/refs';

/** The dossier card's entry of a dossier id (index fields only); null for an unknown id. */
export function dossierEntry(id: string, lang: UiLang): RunDossier | null {
  const d = dossierById(id, lang);
  if (!d) return null;
  return { id: newId(), kind: 'dossier', dossierId: d.id, title: d.title, question: d.question, reference: d.canonFrom > 0 ? refLabel(d.canonFrom, d.canonTo, lang) : '' };
}

export function DossierOnAir({ id }: { id: string | null }) {
  const lang = useSettings((s) => s.uiLang);
  const entry = id ? dossierEntry(id, lang) : null;
  // Built again for every send and drag: each entry of the run sheet has its own id.
  const fresh = () => {
    const e = id ? dossierEntry(id, lang) : null;
    return e ? [e] : [];
  };
  return (
    <>
      <OnAirButton build={fresh} disabled={!entry} />
      {entry ? <LiveDragHandle label={entry.title} entries={fresh} /> : null}
    </>
  );
}
