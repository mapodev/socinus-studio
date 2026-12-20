/**
 * Custom reading plans (src-tauri/src/commands/plans.rs, V030-PLAN F7). Only the spec is stored;
 * the days are computed from it (`src/panels/plans/builder/generate.ts`). Progress uses the plan
 * progress commands of `userApi` with the plan id `u-…`.
 */
import { invoke } from './invoke';

export type PlanScope =
  | { kind: 'bible' }
  | { kind: 'ot' }
  | { kind: 'nt' }
  | { kind: 'books'; books: number[] }
  /** KJV canon ids with real verses (1…count). */
  | { kind: 'ranges'; ranges: [number, number][] };

export type PlanPace = { kind: 'days'; days: number } | { kind: 'until'; endDay: number } | { kind: 'chapters'; perDay: number };

export interface PlanSpec {
  /** Generator version; v1 is frozen (see `builder/generate.ts`). */
  v: 1;
  scope: PlanScope;
  pace: PlanPace;
  /** Reading days: bit 0 = Monday … bit 6 = Sunday. */
  weekdays: number;
  /** Calendar day of the first reading day (or the day from which it is searched), days since 1970-01-01. */
  startDay: number;
  /** Long chapters may be split between days. */
  splitLong: boolean;
  /**
   * After an edit: the verse counts of days 1…k exactly as they were before (days already read keep
   * their passages); the rest is spread anew.
   */
  keep?: number[];
}

export interface CustomPlan {
  id: string;
  name: string;
  spec: PlanSpec;
  createdAt: number;
  updatedAt: number;
}

/**
 * A reading plan of Socinus Bible that came through sync (sync format §7.10), read-only in Studio.
 * Its days are the app's readings (morning and evening joined), split at book ends and limited to
 * the KJV chapters; progress uses the plan progress commands of `userApi` with the app's plan id
 * (`custom:…`, `import:…`).
 */
export interface AppPlan {
  id: string;
  name: string;
  abbreviation: string;
  /** `custom`: made in the app; `import`: imported there from a file. */
  origin: 'custom' | 'import';
  sourceLabel: string | null;
  createdAt: number;
  days: { day: number; readings: [number, number][]; verses: number }[];
}

export const plansApi = {
  customList: () => invoke<CustomPlan[]>('custom_plans_list'),
  /** Plans of Socinus Bible from sync (read-only). */
  appList: () => invoke<AppPlan[]>('custom_plans_app_list'),
  /** With `start`, the plan also starts on `spec.startDay` (one undo step). */
  customCreate: (name: string, spec: PlanSpec, start: boolean) => invoke<CustomPlan>('custom_plans_create', { name, spec, start }),
  /** `startDay` moves a running plan so the re-spread days start there. */
  customUpdate: (id: string, name: string, spec: PlanSpec, startDay: number | null) =>
    invoke<CustomPlan>('custom_plans_update', { id, name, spec, startDay }),
  customDelete: (id: string) => invoke<void>('custom_plans_delete', { id }),
};
