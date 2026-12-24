/** The own reading plans (Studio's and Socinus Bible's) as reading plans, merged with the bundled ones (panel and home card). */
import { useMemo } from 'react';
import { inTauri } from '../../../ipc/api';
import { plansApi, type AppPlan, type PlanScope, type PlanSpec } from '../../../ipc/plans';
import { bookAbbr } from '../../../core/bibleref';
import { useT, type UiLang } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { useUserData } from '../../../app/userData';
import { PLANS, appReadingPlan, readingLabel, type ReadingPlan } from '../plans';
import '../texts';
import { customReadingPlan } from './generate';
import './texts';

type T = ReturnType<typeof useT>;

/** Short name of a scope ("Neues Testament", "Röm; Gal", "12 Bücher"). */
export function scopeLabel(scope: PlanScope, t: T, lang: UiLang): string {
  switch (scope.kind) {
    case 'bible':
    case 'ot':
    case 'nt':
      return t(`plans.builder.scope.${scope.kind}`);
    case 'books':
      return scope.books.length <= 3 ? scope.books.map((b) => bookAbbr(b, lang) ?? b).join('; ') : t('plans.builder.booksN', { n: scope.books.length });
    case 'ranges':
      return scope.ranges.length <= 2 ? scope.ranges.map((r) => readingLabel(r, lang)).join('; ') : t('plans.builder.rangesN', { n: scope.ranges.length });
  }
}

/** One-line description of a custom plan: "Eigener Plan · Neues Testament". */
export function describeSpec(spec: PlanSpec, t: T, lang: UiLang): string {
  return `${t('plans.builder.custom')} · ${scopeLabel(spec.scope, t, lang)}`;
}

/** One-line description of a plan of Socinus Bible: "Aus Socinus Bible · importiert · <source>". */
export function describeAppPlan(plan: AppPlan, t: T): string {
  return [t(`plans.app.${plan.origin}`), plan.sourceLabel].filter(Boolean).join(' · ');
}

/**
 * Custom plans first, then the plans of Socinus Bible from sync, then the bundled plans; `loaded`
 * once both kinds of own plans are known. `error`: why one of the two lists could not be read (it
 * stays not loaded, so no plan's progress is taken for an orphan).
 */
export function useReadingPlans(): { plans: readonly ReadingPlan[]; loaded: boolean; error: unknown } {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { data, error: customError } = useUserData(() => (inTauri() ? plansApi.customList() : Promise.resolve([])), ['plans'], []);
  const { data: app, error: appError } = useUserData(() => (inTauri() ? plansApi.appList() : Promise.resolve([])), ['plans'], []);
  const plans = useMemo(
    () => [
      ...(data ?? []).map((p) => customReadingPlan(p, describeSpec(p.spec, t, lang))),
      ...(app ?? []).map((p) => appReadingPlan(p, describeAppPlan(p, t))),
      ...PLANS,
    ],
    [data, app, lang, t],
  );
  return { plans, loaded: data !== undefined && app !== undefined, error: customError || appError || null };
}
