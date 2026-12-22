/**
 * Reading plans in the one box (PLAN-1.0.0 §4.2 PT1): a plan by its title in any language (or its
 * description in the UI language) opens it in the plans panel; "start plan …" ("Leseplan
 * starten …", "rozpocznij plan …") starts it today (a custom plan on its chosen start day) and
 * opens it. A plan with progress is never started again (that clears its ticked days, which the
 * panel does only after asking): a running one is opened, a paused one resumed. Without the
 * progress list (not in the app, or it failed to load) the command only opens plans.
 */
import { translate, UI_LANGS, type UiLang } from '../../app/i18n';
import { fold } from '../../app/palette/intents';
import type { PaletteItem } from '../../app/palette/sources';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorTextNow } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { inTauri, userApi, type PlanProgress } from '../../ipc/api';
import { plansApi, type AppPlan, type CustomPlan } from '../../ipc/plans';
import { customReadingPlan } from './builder/generate';
import { PLANS, appReadingPlan, dayNumber, startDayFor, type ReadingPlan } from './plans';
import './texts';
import '../../app/palette/texts';

/** Prefixes of the start command, folded; longest first. */
const START_PREFIXES = [
  'rozpocznij plan czytania',
  'start reading plan',
  'starte leseplan',
  'leseplan starten',
  'rozpocznij plan',
  'zacznij plan',
  'plan starten',
  'starte plan',
  'start plan',
];

/** The rest after a start prefix ("start plan year" → "year"), or null without one. */
export function startQuery(raw: string): string | null {
  const q = raw.trimStart();
  const f = fold(q);
  for (const p of START_PREFIXES) {
    if (!f.startsWith(p)) continue;
    const next = f.charAt(p.length);
    if (next !== '' && next !== ' ' && next !== ':') continue;
    // Folding keeps the length of these prefixes (ASCII, or ł → l).
    return q.slice(p.length).replace(/^\s*:?\s*/, '').trim();
  }
  return null;
}

/** Plans whose title (any language) or description (UI language) holds every word of `query`; all for an empty query. */
export function matchPlans(plans: readonly ReadingPlan[], query: string, lang: UiLang): ReadingPlan[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...plans];
  return plans.filter((p) => {
    const hay = fold(`${UI_LANGS.map((l) => p.title[l]).join(' ')} ${p.description[lang]}`);
    return words.every((w) => hay.includes(w));
  });
}

/** Own plans (Studio's, Socinus Bible's) and progress (`null`: unknown, so nothing may be started). Failures are not kept. */
let cache: { at: number; custom: CustomPlan[]; app: AppPlan[]; progress: PlanProgress[] } | null = null;

async function state(): Promise<{ custom: CustomPlan[]; app: AppPlan[]; progress: PlanProgress[] | null }> {
  if (!inTauri()) return { custom: [], app: [], progress: null };
  if (cache && Date.now() - cache.at <= 5_000) return cache;
  const [custom, app, progress] = await Promise.all([
    plansApi.customList().catch(() => null),
    plansApi.appList().catch(() => null),
    userApi.plans().catch(() => null),
  ]);
  if (custom && app && progress) cache = { at: Date.now(), custom, app, progress };
  return { custom: custom ?? [], app: app ?? [], progress };
}

const openPlan = (id: string) => openPanel('plans', { planId: id, builder: null }, { reuse: true });

/**
 * Starts (no progress yet) or resumes (paused) a plan, then opens it. The item was made from a list
 * up to seconds old: the progress is read again first, so a plan started meanwhile (with the days
 * ticked since) is opened, never started over.
 */
async function startOrResume(plan: ReadingPlan): Promise<void> {
  cache = null;
  try {
    const own = (await userApi.plans()).find((x) => x.planId === plan.id);
    if (own && !own.active) await userApi.planSetActive(plan.id, true);
    else if (!own) await userApi.planStart(plan.id, startDayFor(plan, dayNumber(new Date())));
  } catch (e) {
    useUi.getState().showNotice({ text: errorTextNow(e), error: true });
    return;
  }
  openPlan(plan.id);
}

export async function planItems(raw: string): Promise<PaletteItem[]> {
  const lang = useSettings.getState().uiLang;
  const tr = (k: string, v?: Record<string, string>) => translate(lang, k, v);
  const startText = startQuery(raw);
  const query = (startText ?? raw).trim();
  if (startText === null && query.length < 3) return [];
  const { custom, app, progress } = await state();
  const plans = [...PLANS, ...custom.map((c) => customReadingPlan(c, '')), ...app.map((a) => appReadingPlan(a, ''))];
  const hits = matchPlans(plans, query, lang).slice(0, startText === null ? 4 : 10);
  if (startText === null) {
    return hits.map((p, n) => ({
      id: `plan-${p.id}`,
      label: p.title[lang],
      hint: tr('palette.plan'),
      section: 'go' as const,
      fixedScore: 700 - n,
      run: () => openPlan(p.id),
    }));
  }
  return hits.map((p, n) => {
    const own = progress?.find((x) => x.planId === p.id);
    // Unknown progress: open only. Running: open. Paused: resume. None: start.
    const kind = !progress ? 'open' : own?.active ? 'running' : own ? 'resume' : 'start';
    return {
      id: `plan-start-${p.id}`,
      label: kind === 'open' ? p.title[lang] : tr(`palette.plan.${kind}`, { name: p.title[lang] }),
      hint: tr('palette.plan'),
      section: 'command' as const,
      fixedScore: 1500 - n,
      run: () => (kind === 'open' || kind === 'running' ? openPlan(p.id) : void startOrResume(p)),
    };
  });
}

export default planItems;
