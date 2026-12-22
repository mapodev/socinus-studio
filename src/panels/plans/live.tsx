/**
 * "On air" in the reading plans (Live package S7): today's reading of each running plan (or of the
 * open plan) as a plan card, and "Add today's readings", which queues the plan card and then each
 * reading as a verse entry in the default edition, ready to be taken one after the other.
 */
import { addTexts, useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { PlanProgress } from '../../ipc/api';
import { OnAirButton, sendEntries, type OnAirExtra } from '../../live/content/OnAirButton';
import { LiveDragHandle } from '../onair/DragHandle';
import { MAX_RUN_RANGES, newId, type RunItem, type RunPlan, type RunVerse } from '../../live/scene/model';
import { dayNumber, todayReadings, type ReadingPlan, type TodayReading } from './plans';

addTexts({
  de: { 'live.plans.addToday': 'Heutige Lesungen in den Ablauf' },
  en: { 'live.plans.addToday': "Add today's readings" },
  pl: { 'live.plans.addToday': 'Dodaj dzisiejsze czytania do przebiegu' },
});

/** The plan card's entry of a running plan's due day. */
export function planEntry(r: TodayReading, lang: UiLang): RunPlan {
  return { id: newId(), kind: 'plan', plan: r.plan.title[lang], day: r.day.day, readings: r.day.readings.slice(0, MAX_RUN_RANGES) };
}

/** The day's readings as verse entries (one per reading, in `edition`). */
export function readingEntries(r: TodayReading, edition: string): RunVerse[] {
  return r.day.readings.slice(0, MAX_RUN_RANGES).map((range) => ({ id: newId(), kind: 'verse', ranges: [range], edition }));
}

/** Today's readings of the running plans; only `planId`'s when a plan is open. */
export function readingsToday(progress: readonly PlanProgress[], plans: readonly ReadingPlan[], planId: string | null, today = dayNumber(new Date())): TodayReading[] {
  const all = todayReadings(progress, today, plans);
  return planId ? all.filter((r) => r.plan.id === planId) : all;
}

/** Plan cards, each followed by its readings as verse entries. */
export function todayEntries(readings: readonly TodayReading[], lang: UiLang, edition: string): RunItem[] {
  return readings.flatMap((r) => [planEntry(r, lang), ...readingEntries(r, edition)]);
}

export function PlansOnAir({ progress, plans, planId }: { progress: readonly PlanProgress[]; plans: readonly ReadingPlan[]; planId: string | null }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const edition = useSettings((s) => s.defaultVersion);
  const readings = readingsToday(progress, plans, planId);
  const extras = (): OnAirExtra[] => [
    { id: 'today', label: t('live.plans.addToday'), enabled: readings.length > 0, run: () => void sendEntries(() => todayEntries(readings, lang, edition || 'LUT1912'), 'queue') },
  ];
  const cards = () => readings.map((r) => planEntry(r, lang));
  return (
    <>
      <OnAirButton build={cards} extras={extras} disabled={readings.length === 0} />
      {readings.length > 0 ? <LiveDragHandle label={readings.map((r) => r.plan.title[lang]).join(', ')} entries={cards} /> : null}
    </>
  );
}
