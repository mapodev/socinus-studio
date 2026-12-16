/**
 * Walking a topic path moves the linked panels along: a Bible passage moves link group A (every
 * reader, guide and context panel of the group follows; a reader opens if none is), a work passage
 * opens in the work reader, a dossier, entity page, note or verse list in its panel (each reused).
 */
import { openDocument, openDossier, openEntity, openPanel, openWork } from '../../app/workspaceApi';
import type { LocatedWork, WorkInfo } from '../../ipc/api';
import { openReading } from '../plans/openReading';
import { locatorKey, type LabelContext, type StepTarget, type WalkStep } from './own';

/** Opens one target; `false` when it cannot be shown here (missing work, note or list). */
export function showTarget(target: StepTarget, ctx: Pick<LabelContext, 'works' | 'notes' | 'located'>): boolean {
  switch (target.kind) {
    case 'bible':
      openReading(target.range);
      return true;
    case 'work': {
      const w: WorkInfo | undefined = ctx.works.find((x) => x.slug === target.work.workSlug && x.lang === target.work.lang);
      if (!w) return false;
      openWork(w.id, target.work.blockId);
      return true;
    }
    case 'workLocator': {
      const w: LocatedWork | null | undefined = ctx.located?.get(locatorKey(target.locator));
      if (!w) return false;
      openWork(w.workId, w.blockId);
      return true;
    }
    case 'dossier':
      openDossier(target.id);
      return true;
    case 'entity':
      openEntity(target.entity, target.entity === 'book' ? Number(target.id) : target.id);
      return true;
    case 'note': {
      const doc = target.id != null ? ctx.notes.get(target.id) : undefined;
      if (!doc || target.id == null) return false;
      openDocument(target.id, doc.kind);
      return true;
    }
    case 'list':
      if (target.id == null) return false;
      openPanel('collections', { collectionId: target.id }, { reuse: true });
      return true;
  }
}

/** Moves the linked panels to a step: its first Bible passage and its first other target. */
export function followStep(step: WalkStep, ctx: Pick<LabelContext, 'works' | 'notes' | 'located'>): void {
  const bible = step.targets.find((t) => t.kind === 'bible');
  const other = step.targets.find((t) => t.kind !== 'bible');
  if (bible) showTarget(bible, ctx);
  if (other) showTarget(other, ctx);
}
