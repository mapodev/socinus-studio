/**
 * Own topic paths (feature A7), pure part: walk steps shared by curated and own paths, the
 * conversion of a curated path into an own one ("Duplicate to edit"), stations from context-menu
 * targets, labels, reordering and the print outline. References and the user's own text only.
 */
import type { UiLang } from '../../app/i18n';
import type { EntityKind } from '../../app/workspaceApi';
import { bookName } from '../../core/bibleref/books';
import type { LocatedWork, OwnPathInput, OwnTopicPath, Station, StationInput, StationWorkRef, WorkInfo, WorkLocator } from '../../ipc/api';
import type { PdfDocBlock } from '../../ipc/pdf';
import { readingLabel } from '../plans/plans';
import { dossierById } from '../slides/dossiers';
import { stationLocator, type TopicPath } from './topics';

/** One thing a walk step points to. */
export type StepTarget =
  | { kind: 'bible'; range: [number, number] }
  | { kind: 'work'; work: StationWorkRef }
  | { kind: 'workLocator'; locator: WorkLocator }
  | { kind: 'dossier'; id: string }
  | { kind: 'entity'; entity: EntityKind; id: string }
  | { kind: 'note'; id: number | null }
  | { kind: 'list'; id: number | null };

/** A station as walked: its targets, the user's (or the curator's) text and a question. */
export interface WalkStep {
  key: string;
  title: string;
  targets: StepTarget[];
  comment: string;
  question: string;
}

const ENTITY_KINDS: readonly EntityKind[] = ['word', 'author', 'work', 'book'];

/** `word:G3056` → `{ entity: 'word', id: 'G3056' }`; `null` if malformed. */
export function parseEntity(target: string): { entity: EntityKind; id: string } | null {
  const at = target.indexOf(':');
  if (at <= 0) return null;
  const entity = target.slice(0, at) as EntityKind;
  const id = target.slice(at + 1);
  return ENTITY_KINDS.includes(entity) && id ? { entity, id } : null;
}

function localId(target: string): number | null {
  return /^[1-9]\d{0,11}$/.test(target) ? Number(target) : null;
}

/** The target of an own station. */
export function stationTarget(s: Pick<Station, 'kind' | 'range' | 'work' | 'target'>): StepTarget | null {
  switch (s.kind) {
    case 'bible':
      return s.range ? { kind: 'bible', range: s.range } : null;
    case 'work':
      return s.work ? { kind: 'work', work: s.work } : null;
    case 'dossier':
      return s.target ? { kind: 'dossier', id: s.target } : null;
    case 'entity': {
      const e = parseEntity(s.target);
      return e ? { kind: 'entity', ...e } : null;
    }
    case 'note':
      return { kind: 'note', id: localId(s.target) };
    case 'list':
      return { kind: 'list', id: localId(s.target) };
  }
}

/** Walk steps of a curated path: every station with its passages, its work passage and why it stands there. */
export function curatedSteps(path: TopicPath, lang: UiLang): WalkStep[] {
  return path.stations.map((st) => {
    const locator = stationLocator(st, lang);
    const targets: StepTarget[] = st.refs.map((r) => ({ kind: 'bible', range: r }));
    if (locator) targets.push({ kind: 'workLocator', locator });
    return { key: st.id, title: '', targets, comment: st.why[lang], question: '' };
  });
}

/** Walk steps of an own path: one target per station. */
export function ownSteps(path: OwnTopicPath): WalkStep[] {
  return path.stations.map((s) => {
    const target = stationTarget(s);
    return { key: String(s.id), title: s.title, targets: target ? [target] : [], comment: s.comment, question: s.question };
  });
}

/** The step index kept in range (`null` = overview). */
export function clampStep(step: unknown, count: number): number | null {
  if (typeof step !== 'number' || !Number.isInteger(step) || count === 0) return null;
  return Math.min(Math.max(step, 0), count - 1);
}

/**
 * A curated path as an own path to edit: title, question and introduction; per station its
 * passages (the reason on the first) and its work passage where the content package has it
 * (`located`, one per station as `locateApi.works` returns them).
 */
export function curatedToInput(path: TopicPath, lang: UiLang, located: readonly (LocatedWork | null | undefined)[], copySuffix: string): OwnPathInput {
  const stations: StationInput[] = [];
  path.stations.forEach((st, i) => {
    st.refs.forEach((r, j) => stations.push({ kind: 'bible', range: r, comment: j === 0 ? st.why[lang] : '' }));
    const locator = stationLocator(st, lang);
    const found = located[i];
    if (locator && found) {
      stations.push({ kind: 'work', work: { workSlug: locator.slug, lang: locator.lang, blockId: found.blockId }, comment: st.refs.length === 0 ? st.why[lang] : '' });
    }
  });
  if (stations[0]) stations[0] = { ...stations[0], question: path.question[lang] };
  return { title: `${path.title[lang]} ${copySuffix}`.slice(0, 200), intro: `${path.question[lang]}\n\n${path.intro[lang]}`.slice(0, 4000), origin: path.id, stations };
}

/** The station order after moving station `index` by `delta` (unchanged at the ends). */
export function moved(ids: readonly number[], index: number, delta: -1 | 1): number[] {
  const to = index + delta;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return [...ids];
  const out = [...ids];
  [out[index], out[to]] = [out[to]!, out[index]!];
  return out;
}

/** Names of local and content things a label may need (loaded by the panel). */
export interface LabelContext {
  lang: UiLang;
  works: readonly WorkInfo[];
  notes: ReadonlyMap<number, { title: string; kind: 'note' | 'study' | 'sermon' }>;
  lists: ReadonlyMap<number, string>;
  /** Curated work passages already located (title and section). */
  located?: ReadonlyMap<string, LocatedWork | null>;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

export function locatorKey(l: WorkLocator): string {
  return `${l.slug}|${l.lang}|${l.section}|${l.block}`;
}

/** What a target is called in the UI language. */
export function targetLabel(target: StepTarget, ctx: LabelContext): string {
  const { t, lang } = ctx;
  switch (target.kind) {
    case 'bible':
      return readingLabel(target.range, lang);
    case 'work': {
      const w = ctx.works.find((x) => x.slug === target.work.workSlug && x.lang === target.work.lang);
      return w ? [w.author, w.title].filter(Boolean).join(', ') : t('topics.own.workMissing');
    }
    case 'workLocator': {
      const w = ctx.located?.get(locatorKey(target.locator));
      return w ? [w.workAuthor, w.workTitle].filter(Boolean).join(', ') + (w.sectionTitle ? ` – ${w.sectionTitle}` : '') : t('topics.workMissing');
    }
    case 'dossier':
      return dossierById(target.id, lang)?.title ?? target.id;
    case 'entity': {
      if (target.entity === 'book') return bookName(Number(target.id), lang) ?? target.id;
      if (target.entity === 'work') return ctx.works.find((w) => String(w.id) === target.id)?.title ?? target.id;
      return target.id;
    }
    case 'note':
      return (target.id != null ? ctx.notes.get(target.id)?.title : undefined) ?? t('topics.own.notHere');
    case 'list':
      return (target.id != null ? ctx.lists.get(target.id) : undefined) ?? t('topics.own.notHere');
  }
}

/** i18n key of a station kind. */
export function kindKey(kind: StepTarget['kind'] | Station['kind']): string {
  return `topics.own.kind.${kind === 'workLocator' ? 'work' : kind}`;
}

/** Print/PDF outline of an own path (template `document`): own text and reference labels only. */
export function outlineBlocks(path: OwnTopicPath, ctx: LabelContext): PdfDocBlock[] {
  const { t } = ctx;
  const blocks: PdfDocBlock[] = [{ kind: 'heading', level: 1, text: path.title }];
  for (const para of path.intro.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) blocks.push({ kind: 'paragraph', level: 0, text: para });
  path.stations.forEach((s, i) => {
    const target = stationTarget(s);
    const label = target ? targetLabel(target, ctx) : '';
    const head = [t('topics.station', { n: i + 1 }), s.title || label].filter(Boolean).join(': ');
    blocks.push({ kind: 'heading', level: 2, text: head });
    if (s.title && label) blocks.push({ kind: 'paragraph', level: 0, text: `${t(kindKey(s.kind))}: ${label}` });
    else if (!s.title) blocks.push({ kind: 'paragraph', level: 0, text: t(kindKey(s.kind)) });
    for (const para of s.comment.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) blocks.push({ kind: 'paragraph', level: 0, text: para });
    if (s.question) blocks.push({ kind: 'paragraph', level: 0, text: `${t('topics.own.question')}: ${s.question}` });
  });
  return blocks;
}
