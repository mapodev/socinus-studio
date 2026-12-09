/** The custom reading plans as reading plans, merged with the bundled ones (panel and home card). */
import { useMemo } from 'react';
import { inTauri } from '../../../ipc/api';
import { plansApi, type PlanScope, type PlanSpec } from '../../../ipc/plans';
import { bookAbbr } from '../../../core/bibleref';
import { useT, type UiLang } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { useUserData } from '../../../app/userData';
import { PLANS, readingLabel, type ReadingPlan } from '../plans';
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
      return scope.books.length <= 3 ? scope.books.map((b) => bookAbbr(b, lang === 'en' ? 'en' : 'de') ?? b).join('; ') : t('plans.builder.booksN', { n: scope.books.length });
    case 'ranges':
      return scope.ranges.length <= 2 ? scope.ranges.map((r) => readingLabel(r, lang)).join('; ') : t('plans.builder.rangesN', { n: scope.ranges.length });
  }
}

/** One-line description of a custom plan: "Eigener Plan · Neues Testament". */
export function describeSpec(spec: PlanSpec, t: T, lang: UiLang): string {
  return `${t('plans.builder.custom')} · ${scopeLabel(spec.scope, t, lang)}`;
}

/** Custom plans first, then the bundled plans; `loaded` once the custom plans are known. */
export function useReadingPlans(): { plans: readonly ReadingPlan[]; loaded: boolean } {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { data } = useUserData(() => (inTauri() ? plansApi.customList() : Promise.resolve([])), ['plans'], []);
  const plans = useMemo(
    () => [...(data ?? []).map((p) => customReadingPlan(p, describeSpec(p.spec, t, lang))), ...PLANS],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `t` changes identity on every render
    [data, lang],
  );
  return { plans, loaded: data !== undefined };
}
